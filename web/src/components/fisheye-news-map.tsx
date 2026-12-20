'use client'

// フィッシュアイ 3D ニュース地図（Focus + Context Treemap）。
// 画面幅・縦横比に合わせて上下左右の余白ゼロで全面充填し、
// 注目した1ジャンルだけを固定BSPツリー上で膨張させて記事を1枚ずつ段階増殖させる。
// 周辺ジャンルは最小枠を保証した1枚タイル/リボンとして周囲に残り続ける。

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { Image as ImageIcon, ImageOff, X } from 'lucide-react'
import { PackArticle } from '@/lib/client/types'
import { useLayoutPrefs } from '@/lib/client/layout-prefs'
import { useFontPrefs } from '@/lib/client/font-prefs'
import {
    MapGenreNode,
    MapArticleItem,
    MapRelTag,
    BspNode,
    SEARCH_GENRE_ID,
    buildNewsMapGenres,
    buildSearchFocusItems,
    buildSearchGenreNode,
    buildSquarifyTree,
    buildTopicDiveItems,
    calcTargetWeights,
    computeAdaptiveMaxShare,
    computeDiveCardCount,
    DIVE_DEPTH_THRESHOLD,
    evalTreeRects,
    computeInnerTreemap,
    computeFocusCardCount,
    matchSearchPackArticles,
} from '@/lib/client/news-map'
import { ArticleDetail } from '@/components/article-detail'
import { ImpressionProbe } from '@/components/impression-probe'
import { WatchTagChip } from '@/components/watch-tag-chip'
import { noteOpenSurface } from '@/lib/client/events'
import { triggerHaptic } from '@/lib/client/native-bridge'
import { extractSourceName, stripHtml } from '@/lib/news'

export interface FisheyeNewsMapProps {
    articles: PackArticle[]
    allArticles?: PackArticle[]
    userVector: number[] | null
    filterStrength: number
    onFilterStrengthChange: (v: number) => void
    seenIds: Set<string>
    dismissedIds: Set<string>
    headerLeft?: React.ReactNode
    searchQuery?: string | null
    selectedCategory?: string | null
    dateLabel?: string | null
    onClearSearch?: () => void
    onClearCategory?: () => void
    onClearDate?: () => void
}

const PRESETS = [
    { label: '1.0x 全体', depth: 0 },
    { label: '1.7x ジャンル', depth: 0.45 },
    { label: '2.4x 深掘り', depth: 0.76 },
    { label: '3.0x バブル核', depth: 1.0 },
] as const

const REL_TAG_STYLE: Record<MapRelTag, string> = {
    '続報': 'bg-blue-100 text-blue-800',
    '背景': 'bg-amber-100 text-amber-800',
    '別視点': 'bg-violet-100 text-violet-800',
    '他紙': 'bg-emerald-100 text-emerald-800',
    '波及': 'bg-fuchsia-100 text-fuchsia-800',
    '関連': 'bg-slate-100 text-slate-700',
}

function formatTimeShort(raw?: string): string {
    if (!raw) return ''
    const d = new Date(raw)
    if (isNaN(d.getTime())) return ''
    const now = new Date()
    if (d.toDateString() === now.toDateString()) {
        return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
    }
    return `${d.getMonth() + 1}/${d.getDate()}`
}

function sourceNameOf(a: PackArticle): string {
    return a.source || extractSourceName(a.link)
}

function cleanSourceName(a: PackArticle): string {
    const raw = sourceNameOf(a).trim()
    return /^ceek(\.jp)?$/i.test(raw) ? '' : raw
}

function displayGenreName(name: string, narrow: boolean): string {
    return narrow ? name.replace('🎲 ', '') : name
}

function sumNutrients(a: PackArticle) {
    return {
        fact: a.fact_score ?? 0,
        context: a.context_score ?? 0,
        perspective: a.perspective_score ?? 0,
    }
}

function clampNum(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v))
}

function visualTextLen(text: string): number {
    let n = 0
    for (let i = 0; i < text.length; i++) {
        n += text.charCodeAt(i) <= 0x7f ? 0.56 : 1
    }
    return n
}

interface ThumbBox {
    tw: number
    th: number
}

function computeThumbBox(w: number, h: number, isHeroOrLead: boolean, wasShown: boolean): ThumbBox | null {
    const ok = wasShown ? (w >= 162 && h >= 94) : (w >= 178 && h >= 106)
    if (!ok) return null
    if (isHeroOrLead && w >= 420 && h >= 320) {
        const tw = Math.min(168, Math.round(w * 0.31))
        const th = Math.min(112, Math.round(tw * 0.67))
        return { tw, th }
    }
    if (isHeroOrLead && w >= 360 && h >= 230) {
        const tw = Math.min(152, Math.round(w * 0.31))
        const th = Math.min(102, Math.round(tw * 0.67))
        return { tw, th }
    }
    if (isHeroOrLead && w >= 250 && h >= 170) {
        const tw = Math.min(122, Math.max(86, Math.round(w * 0.30)))
        const th = Math.min(82, Math.max(58, Math.round(tw * 0.67)))
        return { tw, th }
    }
    if (!isHeroOrLead && w >= 250 && h >= 170) {
        const tw = Math.min(116, Math.max(82, Math.round(w * 0.34)))
        const th = Math.min(80, Math.max(56, Math.round(tw * 0.69)))
        return { tw, th }
    }
    const tw = Math.min(86, Math.max(58, Math.round(w * 0.27)))
    const th = Math.min(60, Math.max(44, Math.round(tw * 0.70)))
    return { tw, th }
}

function scaleFont(raw: number, min: number, max: number, fontScale: number, minFontSize: number): number {
    const floor = Math.max(min, minFontSize)
    const ceil = Math.max(floor, Math.round(max * Math.max(1, fontScale) * 2) / 2)
    return clampNum(Math.round(raw * fontScale * 2) / 2, floor, ceil)
}

function computeFocusHeaderMetrics(zoneW: number, zoneH: number, fontScale: number, minFontSize: number) {
    const s = Math.sqrt(Math.max(1, zoneW * zoneH))
    const titleFs = scaleFont(s * 0.020, 13.5, 16.5, fontScale, minFontSize)
    const badgeFloor = Math.max(10.5, minFontSize)
    const badgeCeil = Math.max(badgeFloor, Math.round(13.5 * Math.max(1, fontScale) * 2) / 2)
    const badgeFs = clampNum(Math.round((titleFs - 3) * 2) / 2, badgeFloor, badgeCeil)
    const barH = Math.round(titleFs * 1.45 + 14)
    const topOff = barH + 5
    return { titleFs, badgeFs, barH, topOff }
}

export function FisheyeNewsMap({
    articles,
    allArticles,
    userVector,
    filterStrength,
    seenIds,
    dismissedIds,
    headerLeft,
    searchQuery,
    selectedCategory,
    dateLabel,
    onClearSearch,
    onClearCategory,
    onClearDate,
}: FisheyeNewsMapProps) {
    const { mapThumbs, setMapThumbs } = useLayoutPrefs()
    const { minSize: minFontSize, fontScale } = useFontPrefs()
    const vpRef = useRef<HTMLDivElement>(null)
    const [vpSize, setVpSize] = useState({ w: 0, h: 0 })
    const [focusId, setFocusId] = useState<string | null>(null)
    const [depth, setDepth] = useState(0)
    const [curWeights, setCurWeights] = useState<Record<string, number>>({})
    const [modalArticleId, setModalArticleId] = useState<string | null>(null)
    const [diveArticleId, setDiveArticleId] = useState<string | null>(null)
    const [diveHistory, setDiveHistory] = useState<string[]>([])
    const [genrePage, setGenrePage] = useState(0)
    const [newIds, setNewIds] = useState<Set<string>>(() => new Set())
    const [failedImgIds, setFailedImgIds] = useState<Set<string>>(() => new Set())

    const animRef = useRef<number | null>(null)
    const targetDepthRef = useRef(0)
    const depthRef = useRef(0)
    const focusIdRef = useRef<string | null>(null)
    const diveArticleIdRef = useRef<string | null>(null)
    const l2TotalPagesRef = useRef(1)
    const weightsRef = useRef<Record<string, number>>({})
    const prevVisibleIdsRef = useRef<Set<string>>(new Set())
    const thumbShownRef = useRef<Set<string>>(new Set())
    const lastFocusCountRef = useRef(1)
    const vpSizeRef = useRef(vpSize)
    useEffect(() => { vpSizeRef.current = vpSize }, [vpSize])
    const prevGenreKeyRef = useRef<string | null>(null)
    const prevGenresRef = useRef<MapGenreNode[] | null>(null)
    const prevSearchRef = useRef<string | null>(null)
    const prevCategoryRef = useRef<string | null>(null)

    const markImgFailed = useCallback((id: string) => {
        setFailedImgIds(prev => {
            if (prev.has(id)) return prev
            const next = new Set(prev)
            next.add(id)
            return next
        })
    }, [])

    const renderThumb = (articleId: string, imageUrl: string, tw: number, th: number, extraClass = '') => (
        <div
            className={`shrink-0 rounded-[6px] overflow-hidden bg-[#F4F6F2] border border-black/[0.06] flex items-center justify-center ${extraClass}`}
            style={{ width: tw, height: th }}
        >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={imageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => markImgFailed(articleId)}
                className="w-full h-full object-contain"
            />
        </div>
    )
    const dragStartRef = useRef<{ x: number; y: number } | null>(null)
    const dragMovedRef = useRef(0)
    const hadMultiTouchRef = useRef(false)
    const touchMultiActiveRef = useRef(false)
    const suppressClickUntilRef = useRef(0)
    const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
    const twoFingerRef = useRef<{
        dist0: number
        lastDist: number
        mid0: { x: number; y: number }
        mode: 'undecided' | 'pinch' | 'pan'
        genreId: string | null
        articleId: string | null
        panApplied: boolean
    } | null>(null)
    const handlersRef = useRef<{
        animateTo: (nextFocusId: string | null, nextDepth: number) => void
        setDepthImmediate: (nextFocusId: string | null, nextDepth: number) => void
        handleDepthTransition: (nextDepth: number, targetGenreId: string | null, hitArticleId: string | null) => number
        stepGenrePage: (delta: number) => void
        switchGenreByVector: (dx: number, dy: number) => boolean
        exitDiveToGenre: () => void
        setDiveAnchor: (articleId: string | null, pushPrev?: boolean) => void
    } | null>(null)

    const setDiveAnchor = useCallback((articleId: string | null, pushPrev = false) => {
        if (!articleId) {
            diveArticleIdRef.current = null
            setDiveArticleId(null)
            setDiveHistory([])
            return
        }
        const prevId = diveArticleIdRef.current
        if (pushPrev && prevId && prevId !== articleId) {
            setDiveHistory(prev => (prev[prev.length - 1] === prevId ? prev : [...prev.slice(-11), prevId]))
        }
        diveArticleIdRef.current = articleId
        setDiveArticleId(articleId)
    }, [])

    useEffect(() => {
        setGenrePage(0)
    }, [focusId])

    const searchPool = allArticles ?? articles
    const trimmedQuery = (searchQuery || '').trim()
    const trimmedCategory = (selectedCategory || '').trim()

    const searchHits = useMemo(
        () => trimmedQuery ? matchSearchPackArticles(searchPool, trimmedQuery, dismissedIds) : [],
        [searchPool, trimmedQuery, dismissedIds]
    )

    const genres = useMemo(() => {
        const base = buildNewsMapGenres(
            articles,
            userVector,
            filterStrength,
            seenIds,
            dismissedIds,
            10,
            trimmedCategory || null
        )
        if (trimmedQuery && searchHits.length > 0) {
            const searchNode = buildSearchGenreNode(trimmedQuery, searchHits, userVector)
            if (searchNode) {
                return [searchNode, ...base.slice(0, 10)]
            }
        }
        return base
    }, [articles, userVector, filterStrength, seenIds, dismissedIds, trimmedCategory, trimmedQuery, searchHits])

    const genreKey = useMemo(() => genres.map(g => g.id).join('|'), [genres])

    const targetMaxShareFor = useCallback((focusGenreId: string | null, targetDepth?: number) => {
        const fg = genres.find(g => g.id === focusGenreId) || genres[0]
        const effectiveDepth = targetDepth ?? depthRef.current
        const isDiveTarget = effectiveDepth >= DIVE_DEPTH_THRESHOLD
        const isSearchTarget = focusGenreId === SEARCH_GENRE_ID && effectiveDepth > 0.04
        const count = (isDiveTarget || isSearchTarget) ? Math.max(18, fg?.articles.length ?? 20) : (fg?.articles.length ?? 20)
        const base = computeAdaptiveMaxShare(count, vpSizeRef.current.w, vpSizeRef.current.h, fontScale)
        return (isDiveTarget || isSearchTarget) ? Math.max(0.76, base) : base
    }, [genres, fontScale])

    // ジャンル集合・ビューポートサイズ・文字サイズが変化したとき、フォーカスと重みを安全に初期化・更新
    useEffect(() => {
        if (genres.length === 0) {
            prevGenreKeyRef.current = genreKey
            prevGenresRef.current = genres
            focusIdRef.current = null
            setFocusId(null)
            return
        }
        const isLayoutOnly = prevGenreKeyRef.current === genreKey && prevGenresRef.current === genres
        prevGenreKeyRef.current = genreKey
        prevGenresRef.current = genres
        if (isLayoutOnly && animRef.current !== null) return

        const exists = focusIdRef.current && genres.some(g => g.id === focusIdRef.current)
        const nextFocus = exists ? focusIdRef.current! : genres[0].id
        focusIdRef.current = nextFocus
        setFocusId(nextFocus)
        const fg = genres.find(g => g.id === nextFocus) || genres[0]
        const isDiveTarget = depthRef.current >= DIVE_DEPTH_THRESHOLD
        const isSearchTarget = nextFocus === SEARCH_GENRE_ID && depthRef.current > 0.04
        const baseShare = computeAdaptiveMaxShare((isDiveTarget || isSearchTarget) ? Math.max(18, fg.articles.length) : fg.articles.length, vpSize.w, vpSize.h, fontScale)
        const maxShare = (isDiveTarget || isSearchTarget) ? Math.max(0.76, baseShare) : baseShare
        const nextW = calcTargetWeights(genres, nextFocus, depthRef.current, maxShare)
        weightsRef.current = nextW
        setCurWeights(nextW)
    }, [genreKey, genres, vpSize.w, vpSize.h, fontScale])

    const hasGenres = genres.length > 0

    // ResizeObserver + visualViewport でビューポート実測サイズを追従（iPad Safari ツールバー伸縮対応）
    useEffect(() => {
        const el = vpRef.current
        if (!el) return
        const update = () => {
            const w = el.clientWidth
            const h = el.clientHeight
            if (w > 0 && h > 0) {
                setVpSize(prev => (Math.abs(prev.w - w) > 1 || Math.abs(prev.h - h) > 1 ? { w, h } : prev))
            }
        }
        update()
        const ro = new ResizeObserver(update)
        ro.observe(el)
        window.addEventListener('resize', update)
        window.visualViewport?.addEventListener('resize', update)
        return () => {
            ro.disconnect()
            window.removeEventListener('resize', update)
            window.visualViewport?.removeEventListener('resize', update)
        }
    }, [hasGenres])

    // 基準レイアウトから固定 BSP ツリーを生成（リサイズ時／ジャンル構成変更時のみ再構築）
    const tree: BspNode | null = useMemo(() => {
        if (vpSize.w <= 0 || vpSize.h <= 0 || genres.length === 0) return null
        return buildSquarifyTree(genres, Math.max(10, vpSize.w - 10), Math.max(10, vpSize.h - 10))
    }, [genres, vpSize.w, vpSize.h])

    const rects = useMemo(() => {
        if (!tree || vpSize.w <= 0 || vpSize.h <= 0) return []
        const pad = 5
        const minW = Math.min(60, Math.max(36, (vpSize.w - pad * 2) / 9))
        const minH = Math.min(34, Math.max(26, (vpSize.h - pad * 2) / 10))
        return evalTreeRects(tree, pad, pad, vpSize.w - pad * 2, vpSize.h - pad * 2, curWeights, minW, minH)
    }, [tree, vpSize.w, vpSize.h, curWeights])

    const rectsRef = useRef(rects)
    useEffect(() => { rectsRef.current = rects }, [rects])

    const stopAnim = useCallback(() => {
        if (animRef.current !== null) {
            cancelAnimationFrame(animRef.current)
            animRef.current = null
        }
    }, [])

    useEffect(() => () => stopAnim(), [stopAnim])

    const animateTo = useCallback((nextFocusId: string | null, nextDepth: number) => {
        const clamped = Math.max(0, Math.min(1, nextDepth))
        if (nextFocusId) {
            focusIdRef.current = nextFocusId
            setFocusId(nextFocusId)
        }
        targetDepthRef.current = clamped
        stopAnim()

        const step = () => {
            const targetW = calcTargetWeights(
                genres,
                focusIdRef.current,
                targetDepthRef.current,
                targetMaxShareFor(focusIdRef.current, targetDepthRef.current)
            )
            const curD = depthRef.current
            const nextD = curD + (targetDepthRef.current - curD) * 0.24
            const curW = weightsRef.current
            const nextW: Record<string, number> = {}
            let maxDiff = Math.abs(targetDepthRef.current - curD)

            for (const g of genres) {
                const c = curW[g.id] ?? g.weight
                const t = targetW[g.id] ?? g.weight
                const diff = t - c
                if (Math.abs(diff) > maxDiff) maxDiff = Math.abs(diff)
                nextW[g.id] = c + diff * 0.24
            }

            if (maxDiff < 0.08 && Math.abs(targetDepthRef.current - curD) < 0.005) {
                depthRef.current = targetDepthRef.current
                weightsRef.current = targetW
                setDepth(targetDepthRef.current)
                setCurWeights(targetW)
                animRef.current = null
                return
            }

            depthRef.current = nextD
            weightsRef.current = nextW
            setDepth(nextD)
            setCurWeights(nextW)
            animRef.current = requestAnimationFrame(step)
        }
        animRef.current = requestAnimationFrame(step)
    }, [genres, stopAnim, targetMaxShareFor])

    const setDepthImmediate = useCallback((nextFocusId: string | null, nextDepth: number) => {
        stopAnim()
        const clamped = Math.max(0, Math.min(1, nextDepth))
        if (nextFocusId) {
            focusIdRef.current = nextFocusId
            setFocusId(nextFocusId)
        }
        depthRef.current = clamped
        targetDepthRef.current = clamped
        const nextW = calcTargetWeights(
            genres,
            focusIdRef.current,
            clamped,
            targetMaxShareFor(focusIdRef.current, clamped)
        )
        weightsRef.current = nextW
        setDepth(clamped)
        setCurWeights(nextW)
    }, [genres, stopAnim, targetMaxShareFor])

    const enterDive = useCallback((articleId: string, genreId?: string | null, pushPrev = false) => {
        setDiveAnchor(articleId, pushPrev)
        triggerHaptic('selection')
        animateTo(genreId ?? focusIdRef.current, Math.max(0.76, targetDepthRef.current))
    }, [animateTo, setDiveAnchor])

    const exitDiveToGenre = useCallback(() => {
        const inSearch = focusIdRef.current === SEARCH_GENRE_ID
        setDiveAnchor(null)
        triggerHaptic('selection')
        animateTo(focusIdRef.current, inSearch ? 0.68 : 0.45)
    }, [animateTo, setDiveAnchor])

    // 検索語・カテゴリ絞り込みが変化したときのみ自動フォーカス（手動の俯瞰／他ジャンル移動を邪魔しない）
    useEffect(() => {
        const isInitialSearch = prevSearchRef.current === null
        if (prevSearchRef.current !== trimmedQuery) {
            const hadPrevSearch = !!(prevSearchRef.current && prevSearchRef.current.length > 0)
            prevSearchRef.current = trimmedQuery
            setDiveAnchor(null)
            setGenrePage(0)
            if (trimmedQuery && searchHits.length > 0) {
                if (isInitialSearch) setDepthImmediate(SEARCH_GENRE_ID, 0.68)
                else animateTo(SEARCH_GENRE_ID, 0.68)
                return
            }
            if (!trimmedQuery && hadPrevSearch) {
                const fallbackId = trimmedCategory && genres.some(g => g.id === trimmedCategory)
                    ? trimmedCategory
                    : (genres[0]?.id ?? null)
                const nextDepth = trimmedCategory && genres.some(g => g.id === trimmedCategory) ? 0.52 : 0
                animateTo(fallbackId, nextDepth)
                return
            }
        }

        const isInitialCat = prevCategoryRef.current === null
        if (!trimmedQuery && prevCategoryRef.current !== trimmedCategory) {
            const hadPrevCat = !!(prevCategoryRef.current && prevCategoryRef.current.length > 0)
            prevCategoryRef.current = trimmedCategory
            if (trimmedCategory && genres.some(g => g.id === trimmedCategory)) {
                setDiveAnchor(null)
                setGenrePage(0)
                if (isInitialCat) setDepthImmediate(trimmedCategory, 0.52)
                else animateTo(trimmedCategory, 0.52)
            } else if (!trimmedCategory && hadPrevCat) {
                setDiveAnchor(null)
                setGenrePage(0)
                animateTo(genres[0]?.id ?? null, 0)
            }
        } else if (trimmedQuery && prevCategoryRef.current === null) {
            prevCategoryRef.current = trimmedCategory
        }
    }, [trimmedQuery, trimmedCategory, searchHits.length, genres, animateTo, setDepthImmediate, setDiveAnchor])

    const stepGenrePage = useCallback((delta: number) => {
        setGenrePage(prev => {
            const next = clampNum(prev + delta, 0, Math.max(0, l2TotalPagesRef.current - 1))
            if (next !== prev) triggerHaptic('selection')
            return next
        })
    }, [])

    const handleDepthTransition = useCallback((nextDepth: number, targetGenreId: string | null, hitArticleId: string | null) => {
        const prevDepth = targetDepthRef.current
        const clamped = clampNum(nextDepth, 0, 1)
        const activeGenreId = targetGenreId || focusIdRef.current
        if (activeGenreId === SEARCH_GENRE_ID) {
            if (clamped >= 0.85 && prevDepth < 0.85 && hitArticleId) {
                setDiveAnchor(hitArticleId, false)
            } else if (clamped < DIVE_DEPTH_THRESHOLD && diveArticleIdRef.current !== null) {
                setDiveAnchor(null)
            }
            return clamped
        }
        if (prevDepth < DIVE_DEPTH_THRESHOLD && clamped >= DIVE_DEPTH_THRESHOLD) {
            if (hitArticleId) {
                setDiveAnchor(hitArticleId, false)
            } else if (!diveArticleIdRef.current) {
                const g = genres.find(x => x.id === activeGenreId) || genres[0]
                if (g?.articles[0]) setDiveAnchor(g.articles[0].article.id, false)
            }
        } else if (clamped < DIVE_DEPTH_THRESHOLD && diveArticleIdRef.current !== null) {
            setDiveAnchor(null)
        }
        return clamped
    }, [genres, setDiveAnchor])

    // Escape キーで中央モーダルを閉じる
    useEffect(() => {
        if (!modalArticleId) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setModalArticleId(null)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [modalArticleId])

    const switchGenreByVector = useCallback((dx: number, dy: number): boolean => {
        const dirX = -dx
        const dirY = -dy
        const list = rectsRef.current
        const cur = list.find(r => r.genre.id === focusIdRef.current)
        if (!cur) return false

        const cx = cur.rx + cur.rw / 2
        const cy = cur.ry + cur.rh / 2
        const len = Math.hypot(dirX, dirY) || 1
        const ux = dirX / len
        const uy = dirY / len
        let bestId: string | null = null
        let bestScore = -Infinity

        for (const r of list) {
            if (r.genre.id === cur.genre.id) continue
            const vx = (r.rx + r.rw / 2) - cx
            const vy = (r.ry + r.rh / 2) - cy
            const dist = Math.hypot(vx, vy) || 1
            const cos = (vx * ux + vy * uy) / dist
            if (cos > 0.35) {
                const score = cos * 1000 - dist
                if (score > bestScore) {
                    bestScore = score
                    bestId = r.genre.id
                }
            }
        }
        if (bestId) {
            setDiveAnchor(null)
            triggerHaptic('selection')
            animateTo(bestId, Math.max(0.45, Math.min(0.56, depthRef.current)))
            return true
        }
        return false
    }, [animateTo, setDiveAnchor])

    useEffect(() => {
        handlersRef.current = {
            animateTo,
            setDepthImmediate,
            handleDepthTransition,
            stepGenrePage,
            switchGenreByVector,
            exitDiveToGenre,
            setDiveAnchor,
        }
    })

    // 非パッシブの wheel / touch / gesture リスナー（WebView / iPad Safari のピンチ横取り・ポインタ漏れ対策）
    useEffect(() => {
        const el = vpRef.current
        if (!el) return

        const initTwoFinger = (x0: number, y0: number, x1: number, y1: number) => {
            const dist = Math.hypot(x1 - x0, y1 - y0)
            const midX = (x0 + x1) / 2
            const midY = (y0 + y1) / 2
            const hitEl = document.elementFromPoint(midX, midY)
            twoFingerRef.current = {
                dist0: dist,
                lastDist: dist,
                mid0: { x: midX, y: midY },
                mode: 'undecided',
                genreId: hitEl?.closest('[data-genre]')?.getAttribute('data-genre') || focusIdRef.current,
                articleId: hitEl?.closest('[data-article-id]')?.getAttribute('data-article-id') || null,
                panApplied: false,
            }
        }

        const applyTwoFingerMove = (x0: number, y0: number, x1: number, y1: number) => {
            const h = handlersRef.current
            if (!h) return
            if (!twoFingerRef.current) {
                initTwoFinger(x0, y0, x1, y1)
                return
            }
            const dist = Math.hypot(x1 - x0, y1 - y0)
            const midX = (x0 + x1) / 2
            const midY = (y0 + y1) / 2
            const tf = twoFingerRef.current
            const distDelta = Math.abs(dist - tf.dist0)
            const midDelta = Math.hypot(midX - tf.mid0.x, midY - tf.mid0.y)

            if (tf.mode === 'undecided') {
                if (distDelta >= 6 && distDelta >= midDelta * 0.55) {
                    tf.mode = 'pinch'
                } else if (midDelta >= 22 && distDelta < 10) {
                    tf.mode = 'pan'
                }
            } else if (tf.mode === 'pan' && !tf.panApplied && distDelta >= 18 && distDelta >= midDelta * 0.8) {
                tf.mode = 'pinch'
            }

            if (tf.mode === 'pinch') {
                const diff = dist - tf.lastDist
                if (Math.abs(diff) >= 1) {
                    tf.lastDist = dist
                    const scaleDenom = Math.max(
                        180,
                        Math.min(360, Math.hypot(vpSizeRef.current.w || 600, vpSizeRef.current.h || 600) * 0.32)
                    )
                    const delta = diff / scaleDenom
                    const targetGenre = tf.genreId || focusIdRef.current
                    if (delta > 0 && targetGenre && targetGenre !== focusIdRef.current) {
                        h.setDiveAnchor(null)
                        h.setDepthImmediate(targetGenre, Math.max(0.18, targetDepthRef.current + delta))
                    } else {
                        const nextDepth = h.handleDepthTransition(targetDepthRef.current + delta, targetGenre, tf.articleId)
                        h.setDepthImmediate(focusIdRef.current, nextDepth)
                    }
                }
            } else if (tf.mode === 'pan' && !tf.panApplied && midDelta >= 56) {
                tf.panApplied = true
                const dx = midX - tf.mid0.x
                const dy = midY - tf.mid0.y
                const inL2 = depthRef.current > 0.04 && depthRef.current < DIVE_DEPTH_THRESHOLD
                if (inL2 && Math.abs(dy) >= Math.abs(dx) && l2TotalPagesRef.current > 1) {
                    h.stepGenrePage(dy < 0 ? 1 : -1)
                } else {
                    const switched = h.switchGenreByVector(dx, dy)
                    if (!switched && depthRef.current >= DIVE_DEPTH_THRESHOLD && dy > 0 && Math.abs(dy) >= Math.abs(dx)) {
                        h.exitDiveToGenre()
                    }
                }
            }
        }

        const onWheel = (e: WheelEvent) => {
            const h = handlersRef.current
            if (!h) return
            e.preventDefault()
            const target = e.target as HTMLElement | null
            const hitGenre = target?.closest('[data-genre]')?.getAttribute('data-genre') || focusIdRef.current
            const hitArticleId = target?.closest('[data-article-id]')?.getAttribute('data-article-id') || null
            const mult = e.ctrlKey ? 0.012 : 0.0018
            const delta = -e.deltaY * mult
            if (delta > 0 && hitGenre && hitGenre !== focusIdRef.current) {
                h.setDiveAnchor(null)
                h.animateTo(hitGenre, Math.max(0.42, targetDepthRef.current + delta))
            } else {
                const nextDepth = h.handleDepthTransition(targetDepthRef.current + delta, hitGenre, hitArticleId)
                h.setDepthImmediate(focusIdRef.current, nextDepth)
            }
        }

        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length >= 2) {
                touchMultiActiveRef.current = true
                hadMultiTouchRef.current = true
                dragStartRef.current = null
                suppressClickUntilRef.current = performance.now() + 450
                const t0 = e.touches[0]
                const t1 = e.touches[1]
                initTwoFinger(t0.clientX, t0.clientY, t1.clientX, t1.clientY)
            }
        }

        const onTouchMove = (e: TouchEvent) => {
            if (e.touches.length >= 2) {
                e.preventDefault()
                touchMultiActiveRef.current = true
                hadMultiTouchRef.current = true
                dragStartRef.current = null
                suppressClickUntilRef.current = performance.now() + 450
                const t0 = e.touches[0]
                const t1 = e.touches[1]
                applyTwoFingerMove(t0.clientX, t0.clientY, t1.clientX, t1.clientY)
            }
        }

        const onTouchEnd = (e: TouchEvent) => {
            if (e.touches.length < 2) {
                twoFingerRef.current = null
                if (touchMultiActiveRef.current) {
                    suppressClickUntilRef.current = performance.now() + 400
                }
            }
            if (e.touches.length === 0) {
                touchMultiActiveRef.current = false
                hadMultiTouchRef.current = false
                pointersRef.current.clear()
            }
        }

        const preventGesture = (e: Event) => {
            e.preventDefault()
        }

        const onWindowPointerEnd = (e: PointerEvent) => {
            pointersRef.current.delete(e.pointerId)
            if (pointersRef.current.size < 2 && !touchMultiActiveRef.current) {
                twoFingerRef.current = null
            }
            if (pointersRef.current.size === 0 && !touchMultiActiveRef.current) {
                hadMultiTouchRef.current = false
            }
        }

        const onWindowBlur = () => {
            pointersRef.current.clear()
            twoFingerRef.current = null
            touchMultiActiveRef.current = false
            hadMultiTouchRef.current = false
            dragStartRef.current = null
        }

        el.addEventListener('wheel', onWheel, { passive: false })
        el.addEventListener('touchstart', onTouchStart, { passive: false })
        el.addEventListener('touchmove', onTouchMove, { passive: false })
        el.addEventListener('touchend', onTouchEnd, { passive: true })
        el.addEventListener('touchcancel', onTouchEnd, { passive: true })
        el.addEventListener('gesturestart', preventGesture, { passive: false })
        el.addEventListener('gesturechange', preventGesture, { passive: false })
        el.addEventListener('gestureend', preventGesture, { passive: false })
        window.addEventListener('pointerup', onWindowPointerEnd)
        window.addEventListener('pointercancel', onWindowPointerEnd)
        window.addEventListener('blur', onWindowBlur)
        return () => {
            el.removeEventListener('wheel', onWheel)
            el.removeEventListener('touchstart', onTouchStart)
            el.removeEventListener('touchmove', onTouchMove)
            el.removeEventListener('touchend', onTouchEnd)
            el.removeEventListener('touchcancel', onTouchEnd)
            el.removeEventListener('gesturestart', preventGesture)
            el.removeEventListener('gesturechange', preventGesture)
            el.removeEventListener('gestureend', preventGesture)
            window.removeEventListener('pointerup', onWindowPointerEnd)
            window.removeEventListener('pointercancel', onWindowPointerEnd)
            window.removeEventListener('blur', onWindowBlur)
        }
    }, [hasGenres])

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'touch') {
            if (touchMultiActiveRef.current || hadMultiTouchRef.current) {
                dragStartRef.current = null
                return
            }
            dragStartRef.current = { x: e.clientX, y: e.clientY }
            dragMovedRef.current = 0
            return
        }
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointersRef.current.size >= 2) {
            hadMultiTouchRef.current = true
            suppressClickUntilRef.current = performance.now() + 450
            const pts = [...pointersRef.current.values()]
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            const midX = (pts[0].x + pts[1].x) / 2
            const midY = (pts[0].y + pts[1].y) / 2
            const hitEl = document.elementFromPoint(midX, midY)
            twoFingerRef.current = {
                dist0: dist,
                lastDist: dist,
                mid0: { x: midX, y: midY },
                mode: 'undecided',
                genreId: hitEl?.closest('[data-genre]')?.getAttribute('data-genre') || focusIdRef.current,
                articleId: hitEl?.closest('[data-article-id]')?.getAttribute('data-article-id') || null,
                panApplied: false,
            }
            dragStartRef.current = null
            return
        }
        hadMultiTouchRef.current = false
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        dragMovedRef.current = 0
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'touch') {
            if (touchMultiActiveRef.current || hadMultiTouchRef.current) return
            if (dragStartRef.current) {
                const moved = Math.hypot(
                    e.clientX - dragStartRef.current.x,
                    e.clientY - dragStartRef.current.y
                )
                if (moved > dragMovedRef.current) dragMovedRef.current = moved
                if (dragMovedRef.current > 8) suppressClickUntilRef.current = performance.now() + 400
            }
            return
        }

        if (!pointersRef.current.has(e.pointerId)) return
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

        if (pointersRef.current.size >= 2 && twoFingerRef.current) {
            hadMultiTouchRef.current = true
            suppressClickUntilRef.current = performance.now() + 450
            const pts = [...pointersRef.current.values()]
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            const midX = (pts[0].x + pts[1].x) / 2
            const midY = (pts[0].y + pts[1].y) / 2
            const tf = twoFingerRef.current
            const distDelta = Math.abs(dist - tf.dist0)
            const midDelta = Math.hypot(midX - tf.mid0.x, midY - tf.mid0.y)

            if (tf.mode === 'undecided') {
                if (distDelta >= 6 && distDelta >= midDelta * 0.55) {
                    tf.mode = 'pinch'
                } else if (midDelta >= 22 && distDelta < 10) {
                    tf.mode = 'pan'
                }
            } else if (tf.mode === 'pan' && !tf.panApplied && distDelta >= 18 && distDelta >= midDelta * 0.8) {
                tf.mode = 'pinch'
            }

            if (tf.mode === 'pinch') {
                const diff = dist - tf.lastDist
                if (Math.abs(diff) >= 1) {
                    tf.lastDist = dist
                    const scaleDenom = Math.max(
                        180,
                        Math.min(360, Math.hypot(vpSizeRef.current.w || 600, vpSizeRef.current.h || 600) * 0.32)
                    )
                    const delta = diff / scaleDenom
                    const targetGenre = tf.genreId || focusIdRef.current
                    if (delta > 0 && targetGenre && targetGenre !== focusIdRef.current) {
                        setDiveAnchor(null)
                        setDepthImmediate(targetGenre, Math.max(0.18, targetDepthRef.current + delta))
                    } else {
                        const nextDepth = handleDepthTransition(targetDepthRef.current + delta, targetGenre, tf.articleId)
                        setDepthImmediate(focusIdRef.current, nextDepth)
                    }
                }
            } else if (tf.mode === 'pan' && !tf.panApplied && midDelta >= 56) {
                tf.panApplied = true
                const dx = midX - tf.mid0.x
                const dy = midY - tf.mid0.y
                const inL2 = depthRef.current > 0.04 && depthRef.current < DIVE_DEPTH_THRESHOLD
                if (inL2 && Math.abs(dy) >= Math.abs(dx) && l2TotalPagesRef.current > 1) {
                    stepGenrePage(dy < 0 ? 1 : -1)
                } else {
                    const switched = switchGenreByVector(dx, dy)
                    if (!switched && depthRef.current >= DIVE_DEPTH_THRESHOLD && dy > 0 && Math.abs(dy) >= Math.abs(dx)) {
                        exitDiveToGenre()
                    }
                }
            }
            return
        }

        if (dragStartRef.current) {
            const moved = Math.hypot(
                e.clientX - dragStartRef.current.x,
                e.clientY - dragStartRef.current.y
            )
            if (moved > dragMovedRef.current) dragMovedRef.current = moved
            if (dragMovedRef.current > 8) suppressClickUntilRef.current = performance.now() + 400
        }
    }

    const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== 'touch') {
            pointersRef.current.delete(e.pointerId)
            if (pointersRef.current.size < 2 && !touchMultiActiveRef.current) twoFingerRef.current = null
            if (pointersRef.current.size === 0 && !touchMultiActiveRef.current) hadMultiTouchRef.current = false
        }
        dragStartRef.current = null
        suppressClickUntilRef.current = performance.now() + 400
    }

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== 'touch') {
            pointersRef.current.delete(e.pointerId)
            if (pointersRef.current.size < 2 && !touchMultiActiveRef.current) {
                twoFingerRef.current = null
            }
        }
        if (touchMultiActiveRef.current || hadMultiTouchRef.current) {
            suppressClickUntilRef.current = performance.now() + 400
            dragStartRef.current = null
            if (e.pointerType !== 'touch' && pointersRef.current.size === 0) hadMultiTouchRef.current = false
            return
        }
        if (dragMovedRef.current > 8) {
            suppressClickUntilRef.current = performance.now() + 400
        }
        const start = dragStartRef.current
        dragStartRef.current = null
        if (!start || pointersRef.current.size > 0) return

        const dx = e.clientX - start.x
        const dy = e.clientY - start.y
        if (Math.hypot(dx, dy) < 42) return

        switchGenreByVector(dx, dy)
    }

    const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
        if (dragMovedRef.current > 8 || hadMultiTouchRef.current || performance.now() < suppressClickUntilRef.current) {
            e.stopPropagation()
            e.preventDefault()
        }
    }

    const handleContextTileTap = (genreId: string) => {
        if (dragMovedRef.current > 8 || hadMultiTouchRef.current || performance.now() < suppressClickUntilRef.current) return
        setDiveAnchor(null)
        triggerHaptic('selection')
        animateTo(genreId, 0.45)
    }

    const handleArticleTap = (articleId: string) => {
        if (dragMovedRef.current > 8 || hadMultiTouchRef.current || performance.now() < suppressClickUntilRef.current) return
        triggerHaptic('selection')
        noteOpenSurface(articleId, 'news_map')
        setModalArticleId(articleId)
    }

    const isZoomed = depth > 0.04
    const isDive = depth >= DIVE_DEPTH_THRESHOLD
    const isSearchFocus = isZoomed && focusId === SEARCH_GENRE_ID && diveArticleId === null
    const isArticleDive = isDive && (focusId !== SEARCH_GENRE_ID || diveArticleId !== null)
    const focusedGenre = genres.find(g => g.id === focusId) || genres[0] || null
    const hasFilterBar = !!(trimmedQuery || trimmedCategory || dateLabel)
    const categoryHasNoUnread = !!(trimmedCategory && !genres.some(g => g.id === trimmedCategory))

    // 表示中カード ID とサムネイル表示集合を算出し、新規出現カードとハプティクス発火を検知
    const layoutInfo = useMemo(() => {
        const gap = 5
        let focusArticleCount = 1
        let searchHitCount = 0
        let searchRelCount = 0
        let diveCrossCount = 0
        let l2TotalPages = 1
        let l2Page = 0
        const nextIds = new Set<string>()
        const nextThumbIds = new Set<string>()
        const thumbByArticle = new Map<string, ThumbBox>()
        const innerByGenre = new Map<string, ReturnType<typeof computeInnerTreemap<MapArticleItem>>>()

        const checkThumb = (id: string, imageUrl: string | undefined, w: number, h: number, isHeroOrLead: boolean) => {
            if (!mapThumbs || !imageUrl || failedImgIds.has(id)) return
            const box = computeThumbBox(w, h, isHeroOrLead, thumbShownRef.current.has(id))
            if (box) {
                nextThumbIds.add(id)
                thumbByArticle.set(id, box)
            }
        }

        for (const r of rects) {
            const x = r.rx + gap / 2
            const y = r.ry + gap / 2
            const w = Math.max(36, r.rw - gap)
            const h = Math.max(24, r.rh - gap)
            const isFocused = isZoomed && r.genre.id === focusId
            if (isFocused) {
                const iPad = 6
                const { topOff } = computeFocusHeaderMetrics(w, h, fontScale, minFontSize)
                const ix = x + iPad
                const iy = y + topOff
                const iw = Math.max(48, w - iPad * 2)
                const ih = Math.max(48, h - topOff - iPad)

                let items: MapArticleItem[]
                if (r.genre.id === SEARCH_GENRE_ID && !isArticleDive) {
                    const pageSize = computeFocusCardCount(w, h, Math.max(depth, 0.52), Math.max(searchHits.length + 4, 8), fontScale)
                    const res = buildSearchFocusItems(searchHits, searchPool, userVector, dismissedIds, pageSize, genrePage, depth)
                    items = res.items
                    searchHitCount = res.hitCount
                    searchRelCount = res.items.length - res.hitCount
                    diveCrossCount = res.crossCount
                    l2TotalPages = res.totalPages
                    l2Page = res.safePage
                } else if (isArticleDive) {
                    const anchorArticle = (diveArticleId ? searchPool.find(a => a.id === diveArticleId) : null) ?? r.genre.articles[0]?.article ?? null
                    const count = computeDiveCardCount(w, h, depth, 8, fontScale)
                    items = anchorArticle
                        ? buildTopicDiveItems(anchorArticle, searchPool, userVector, seenIds, dismissedIds, count, depth)
                        : []
                    diveCrossCount = items.filter(it => it.isCrossGenre).length
                } else {
                    const pageSize = computeFocusCardCount(w, h, depth, r.genre.articles.length, fontScale)
                    const totalPages = Math.max(1, Math.ceil(r.genre.articles.length / Math.max(1, pageSize)))
                    const safePage = Math.min(genrePage, totalPages - 1)
                    l2TotalPages = totalPages
                    l2Page = safePage
                    items = r.genre.articles.slice(safePage * pageSize, (safePage + 1) * pageSize)
                }

                focusArticleCount = items.length
                const cardRects = computeInnerTreemap(items, ix, iy, iw, ih)
                innerByGenre.set(r.genre.id, cardRects)
                for (const c of cardRects) {
                    nextIds.add(c.article.id)
                    const cw = Math.max(44, c.rw - 5)
                    const ch = Math.max(44, c.rh - 5)
                    checkThumb(c.article.id, c.article.image_url, cw, ch, c.tier === 'lead')
                }
            } else if (r.genre.articles[0]) {
                const hero = r.genre.articles[0].article
                nextIds.add(hero.id)
                if (h >= 74 && !(w < 104 && (isZoomed || w < 80))) {
                    checkThumb(hero.id, hero.image_url, w, h, !isZoomed)
                }
            }
        }
        return { focusArticleCount, searchHitCount, searchRelCount, diveCrossCount, l2TotalPages, l2Page, nextIds, nextThumbIds, thumbByArticle, innerByGenre }
    }, [rects, isZoomed, isArticleDive, focusId, depth, mapThumbs, failedImgIds, fontScale, minFontSize, diveArticleId, searchHits, searchPool, userVector, seenIds, dismissedIds, genrePage])

    useEffect(() => {
        l2TotalPagesRef.current = layoutInfo.l2TotalPages
    }, [layoutInfo.l2TotalPages])

    useEffect(() => {
        const prev = prevVisibleIdsRef.current
        if (prev.size > 0) {
            const added = new Set<string>()
            for (const id of layoutInfo.nextIds) {
                if (!prev.has(id)) added.add(id)
            }
            if (added.size > 0) setNewIds(added)
        }
        prevVisibleIdsRef.current = layoutInfo.nextIds
        thumbShownRef.current = layoutInfo.nextThumbIds

        if (isZoomed && layoutInfo.focusArticleCount !== lastFocusCountRef.current) {
            triggerHaptic('selection')
        }
        lastFocusCountRef.current = layoutInfo.focusArticleCount
    }, [layoutInfo.nextIds, layoutInfo.nextThumbIds, layoutInfo.focusArticleCount, isZoomed])

    const zDisplay = `${(1 + depth * 2.0).toFixed(1)}x`
    let bestPreset = 0
    let bestDist = Infinity
    PRESETS.forEach((p, idx) => {
        const d = Math.abs(depth - p.depth)
        if (d < bestDist) {
            bestDist = d
            bestPreset = idx
        }
    })

    const sliderLen = Math.max(100, Math.min(260, (vpSize.h || 420) - 140))

    const renderFilterBar = () => {
        if (!hasFilterBar) return null
        return (
            <div className="shrink-0 bg-card/95 border-b border-border px-2.5 py-1.5 flex items-center gap-2 flex-wrap z-15">
                {trimmedQuery && (
                    <>
                        <span className="text-[10.5px] text-muted-foreground shrink-0">検索:</span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-accent-foreground bg-accent border border-primary/25 rounded-full pl-2.5 pr-1 py-0.5 whitespace-nowrap">
                            {trimmedQuery}
                            {onClearSearch && (
                                <button
                                    type="button"
                                    onClick={onClearSearch}
                                    aria-label="検索を解除"
                                    className="h-4 w-4 rounded-full inline-flex items-center justify-center hover:bg-black/10 cursor-pointer"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </span>
                        <span className="text-[11px] text-muted-foreground tnum shrink-0">{searchHits.length}件</span>
                        <WatchTagChip tag={trimmedQuery} action />
                        {searchHits.length > 0 && (focusId !== SEARCH_GENRE_ID || !isZoomed) && (
                            <button
                                type="button"
                                onClick={() => {
                                    setDiveAnchor(null)
                                    setGenrePage(0)
                                    triggerHaptic('selection')
                                    animateTo(SEARCH_GENRE_ID, 0.68)
                                }}
                                className="h-6 px-2 rounded-full border border-primary/35 bg-primary/10 text-primary text-[10.5px] font-bold hover:bg-primary/15 cursor-pointer whitespace-nowrap"
                            >
                                🔎 「{trimmedQuery}」へ戻る
                            </button>
                        )}
                    </>
                )}
                {trimmedCategory && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-foreground bg-secondary border border-border rounded-full pl-2.5 pr-1 py-0.5 whitespace-nowrap">
                        ジャンル: {trimmedCategory}
                        {categoryHasNoUnread && (
                            <span className="text-[10px] font-normal text-muted-foreground">（未読0件）</span>
                        )}
                        {onClearCategory && (
                            <button
                                type="button"
                                onClick={onClearCategory}
                                aria-label="ジャンル絞り込みを解除"
                                className="h-4 w-4 rounded-full inline-flex items-center justify-center hover:bg-black/10 cursor-pointer"
                            >
                                <X className="h-3 w-3" />
                            </button>
                        )}
                    </span>
                )}
                {dateLabel && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-foreground bg-secondary border border-border rounded-full pl-2.5 pr-1 py-0.5 whitespace-nowrap">
                        期間: {dateLabel}
                        {onClearDate && (
                            <button
                                type="button"
                                onClick={onClearDate}
                                aria-label="期間絞り込みを解除"
                                className="h-4 w-4 rounded-full inline-flex items-center justify-center hover:bg-black/10 cursor-pointer"
                            >
                                <X className="h-3 w-3" />
                            </button>
                        )}
                    </span>
                )}
            </div>
        )
    }

    if (genres.length === 0) {
        return (
            <div className="h-full w-full flex flex-col bg-background">
                <div className="h-11 shrink-0 bg-card border-b border-border px-3 flex items-center gap-2">
                    {headerLeft}
                    <span className="text-[12px] text-muted-foreground">表示できる未読記事がありません</span>
                </div>
                {renderFilterBar()}
                <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-sm text-muted-foreground text-center">
                    {trimmedQuery && searchHits.length === 0 ? (
                        <>
                            <p>「{trimmedQuery}」に一致する記事は見つかりませんでした。</p>
                            <p className="text-[11px]">ウォッチタグに追加すると新着時に表示されます。</p>
                        </>
                    ) : (
                        <p>すべて既読か、絞り込み条件に一致する記事がありません。</p>
                    )}
                </div>
            </div>
        )
    }

    return (
        <ImpressionProbe surface="news_map">
            <div className="h-full w-full flex flex-col overflow-hidden bg-[#E7E9E3] text-[#1A1C1A] select-none">
                {/* コンパクト上部ツールバー */}
                <header className="h-11 shrink-0 bg-card text-card-foreground border-b border-border px-2.5 flex items-center justify-between gap-2 z-20">
                    <div className="flex items-center gap-2 min-w-0">
                        {headerLeft}
                        <span
                            style={isZoomed && focusedGenre ? { backgroundColor: focusedGenre.color } : undefined}
                            className={`hidden sm:inline-flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap truncate ${
                                !isZoomed || !focusedGenre
                                    ? 'bg-secondary text-secondary-foreground'
                                    : 'text-white'
                            }`}
                        >
                            {!isZoomed || !focusedGenre
                                ? '全体俯瞰 · ジャンルを選んでズーム'
                                : isSearchFocus
                                    ? `「${trimmedQuery}」検索地図（ヒット${layoutInfo.searchHitCount}件${layoutInfo.searchRelCount > 0 ? ` + 関連${layoutInfo.searchRelCount}件` : ''}）`
                                    : isArticleDive
                                        ? `${focusedGenre.name} バブル深掘り（核1＋関連${Math.max(0, layoutInfo.focusArticleCount - 1)}件）`
                                        : `${focusedGenre.name} ジャンル展開（${layoutInfo.focusArticleCount}/${focusedGenre.articles.length}件）`}
                        </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => setMapThumbs(!mapThumbs)}
                            aria-pressed={mapThumbs}
                            title={mapThumbs ? 'サムネイル表示をオフにする' : 'サムネイル表示をオンにする'}
                            className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                                mapThumbs
                                    ? 'bg-accent text-accent-foreground border-primary/35'
                                    : 'bg-background text-muted-foreground border-border hover:text-foreground'
                            }`}
                        >
                            {mapThumbs ? <ImageIcon className="w-3.5 h-3.5" /> : <ImageOff className="w-3.5 h-3.5" />}
                            <span className="hidden sm:inline">写真</span>
                        </button>
                        <div className="hidden md:inline-flex p-0.5 rounded-md bg-secondary border border-border gap-0.5" role="group" aria-label="ズーム深度">
                            {PRESETS.map((p, idx) => (
                                <button
                                    key={p.label}
                                    type="button"
                                    onClick={() => {
                                        if (p.depth === 0) {
                                            setDiveAnchor(null)
                                            animateTo(focusIdRef.current, 0)
                                        } else if (focusIdRef.current === SEARCH_GENRE_ID) {
                                            if (p.depth >= 0.9) {
                                                if (!diveArticleIdRef.current && searchHits[0]) {
                                                    setDiveAnchor(searchHits[0].id, false)
                                                }
                                            } else {
                                                setDiveAnchor(null)
                                            }
                                            animateTo(SEARCH_GENRE_ID, p.depth)
                                        } else {
                                            if (p.depth < DIVE_DEPTH_THRESHOLD) {
                                                setDiveAnchor(null)
                                            } else if (!diveArticleIdRef.current && focusedGenre?.articles[0]) {
                                                setDiveAnchor(focusedGenre.articles[0].article.id, false)
                                            }
                                            animateTo(focusIdRef.current, p.depth)
                                        }
                                    }}
                                    className={`px-2 py-1 text-[10px] font-bold rounded transition-colors cursor-pointer whitespace-nowrap ${
                                        idx === bestPreset
                                            ? 'bg-primary text-primary-foreground'
                                            : 'text-muted-foreground hover:text-foreground'
                                    }`}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>
                        {isZoomed && (
                            <button
                                type="button"
                                onClick={() => {
                                    setDiveAnchor(null)
                                    animateTo(focusIdRef.current, 0)
                                }}
                                className="h-7 px-2.5 rounded-md border border-border bg-background hover:bg-accent hover:text-accent-foreground hover:border-primary/40 text-[10px] font-bold cursor-pointer whitespace-nowrap transition-colors"
                            >
                                全体俯瞰へ
                            </button>
                        )}
                    </div>
                </header>

                {renderFilterBar()}

                {trimmedQuery && searchHits.length === 0 && (
                    <div className="shrink-0 bg-amber-50 border-b border-amber-200 px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-900 z-15">
                        <span className="min-w-0 truncate">
                            「{trimmedQuery}」に一致する記事は見つかりませんでした。ウォッチタグに追加すると新着時に表示されます
                        </span>
                        {onClearSearch && (
                            <button
                                type="button"
                                onClick={onClearSearch}
                                className="shrink-0 px-2 py-0.5 rounded bg-white border border-amber-300 text-[10.5px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            >
                                検索を解除
                            </button>
                        )}
                    </div>
                )}

                {/* メイン領域: 全面フィッシュアイキャンバス + 右端 Z軸スライダー */}
                <div className="flex-1 min-h-0 flex flex-row relative overflow-hidden">
                    <div
                        ref={vpRef}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancel}
                        onClickCapture={handleClickCapture}
                        className="flex-1 min-w-0 min-h-0 relative overflow-hidden touch-none bg-[#E6E8E2]"
                    >
                        {rects.map(r => {
                            const g: MapGenreNode = r.genre
                            const gap = 5
                            const x = r.rx + gap / 2
                            const y = r.ry + gap / 2
                            const w = Math.max(36, r.rw - gap)
                            const h = Math.max(24, r.rh - gap)
                            const isFocused = isZoomed && g.id === focusId

                            if (isFocused) {
                                const cardRects = layoutInfo.innerByGenre.get(g.id) ?? []
                                const count = cardRects.length
                                const isSearchNode = g.id === SEARCH_GENRE_ID
                                const isSearchListMode = isSearchNode && !isArticleDive
                                const { titleFs: focusTitleFs, badgeFs: focusBadgeFs, barH: focusBarH } = computeFocusHeaderMetrics(w, h, fontScale, minFontSize)
                                const diveRelCount = Math.max(0, count - 1)
                                return (
                                    <div key={`focus-group-${g.id}`}>
                                        <div
                                            data-genre={g.id}
                                            style={{ left: x, top: y, width: w, height: h, borderColor: g.color, backgroundColor: `${g.color}12` }}
                                            className="absolute rounded-[13px] border-2 overflow-hidden shadow-[0_8px_26px_rgba(14,24,20,0.14)] z-[6] pointer-events-none"
                                        >
                                            <div
                                                style={{ backgroundColor: g.color, height: focusBarH }}
                                                className="px-2.5 sm:px-3.5 flex items-center justify-between gap-2 pointer-events-auto text-white"
                                            >
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                    {isArticleDive && (
                                                        <button
                                                            type="button"
                                                            onClick={exitDiveToGenre}
                                                            style={{ fontSize: Math.max(10, focusBadgeFs) }}
                                                            className="font-extrabold text-white bg-white/20 hover:bg-white/30 px-2 py-0.5 rounded-md border border-white/25 cursor-pointer shrink-0 whitespace-nowrap transition-colors"
                                                        >
                                                            {isSearchNode ? '← 検索結果' : '← ジャンル'}
                                                        </button>
                                                    )}
                                                    {isArticleDive && diveHistory.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                const prevId = diveHistory[diveHistory.length - 1]
                                                                setDiveHistory(prev => prev.slice(0, -1))
                                                                diveArticleIdRef.current = prevId
                                                                setDiveArticleId(prevId)
                                                                triggerHaptic('selection')
                                                            }}
                                                            style={{ fontSize: Math.max(10, focusBadgeFs) }}
                                                            className="hidden sm:inline-flex font-extrabold text-white bg-white/20 hover:bg-white/30 px-2 py-0.5 rounded-md border border-white/25 cursor-pointer shrink-0 whitespace-nowrap transition-colors"
                                                        >
                                                            ← 前の記事
                                                        </button>
                                                    )}
                                                    <span style={{ fontSize: focusTitleFs }} className="font-black truncate tracking-[0.01em]">
                                                        {isSearchListMode
                                                            ? `「${trimmedQuery}」の検索地図`
                                                            : isArticleDive
                                                                ? `${g.name} · ${depth >= 0.88 ? 'バブル核' : 'バブル深掘り'}`
                                                                : `${g.name}（ジャンル展開）`}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    {!isArticleDive && layoutInfo.l2TotalPages > 1 && (
                                                        <div className="inline-flex items-center bg-white/15 rounded-full border border-white/25 overflow-hidden">
                                                            <button
                                                                type="button"
                                                                onClick={() => stepGenrePage(-1)}
                                                                disabled={layoutInfo.l2Page <= 0}
                                                                aria-label="前のページ"
                                                                style={{ fontSize: focusBadgeFs }}
                                                                className="px-2 py-0.5 font-black hover:bg-white/20 disabled:opacity-40 cursor-pointer"
                                                            >
                                                                ‹
                                                            </button>
                                                            <span style={{ fontSize: focusBadgeFs }} className="px-1 font-extrabold tnum">
                                                                {layoutInfo.l2Page + 1}/{layoutInfo.l2TotalPages}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => stepGenrePage(1)}
                                                                disabled={layoutInfo.l2Page >= layoutInfo.l2TotalPages - 1}
                                                                aria-label="次のページ"
                                                                style={{ fontSize: focusBadgeFs }}
                                                                className="px-2 py-0.5 font-black hover:bg-white/20 disabled:opacity-40 cursor-pointer"
                                                            >
                                                                ›
                                                            </button>
                                                        </div>
                                                    )}
                                                    <span
                                                        style={{ fontSize: focusBadgeFs }}
                                                        className="font-extrabold text-white bg-white/20 px-2.5 py-0.5 rounded-full border border-white/25 tnum shrink-0 whitespace-nowrap"
                                                    >
                                                        {isSearchListMode
                                                            ? (layoutInfo.l2TotalPages > 1
                                                                ? `${layoutInfo.searchHitCount}/${searchHits.length}件`
                                                                : `ヒット${layoutInfo.searchHitCount}件${layoutInfo.searchRelCount > 0 ? ` + 関連${layoutInfo.searchRelCount}件` : ''}`)
                                                            : isArticleDive
                                                                ? `核1 + 関連${diveRelCount}件${layoutInfo.diveCrossCount > 0 ? ` · 他ジャンル${layoutInfo.diveCrossCount}` : ''}`
                                                                : `${count}/${g.articles.length}件`}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        {cardRects.map(c => {
                                            const cGap = 5
                                            const cx = c.rx + cGap / 2
                                            const cy = c.ry + cGap / 2
                                            const cw = Math.max(44, c.rw - cGap)
                                            const ch = Math.max(44, c.rh - cGap)
                                            const cArea = cw * ch
                                            const isLead = c.tier === 'lead'
                                            const isRel = c.tier === 'rel'
                                            const isSearchRel = isSearchListMode && !c.isSearchHit
                                            const isNew = newIds.has(c.article.id)
                                            const thumb = layoutInfo.thumbByArticle.get(c.article.id) ?? null

                                            const cs = Math.sqrt(cArea)
                                            const cBig = cArea > 50000
                                            const titleFs = isLead
                                                ? scaleFont(cs * 0.062, 12, 22, fontScale, minFontSize)
                                                : (cw < 94 ? scaleFont(9.5, 9.5, 11.5, fontScale, minFontSize) : scaleFont(cs * 0.054, 10.5, 18.5, fontScale, minFontSize))
                                            const sumFs = cw < 105 ? scaleFont(8.5, 8.5, 10.5, fontScale, minFontSize) : scaleFont(cs * 0.042, 9.5, 13.5, fontScale, minFontSize)
                                            const metaFs = scaleFont(cs * 0.036, 8.5, 11.5, fontScale, minFontSize)
                                            const summary = stripHtml(c.article.summary).slice(0, 120)
                                            const showSum = ch >= Math.round(110 * Math.max(1, fontScale * 0.92)) && cw >= 95 && !!summary
                                            const nut = sumNutrients(c.article)
                                            const hasNutri = nut.fact > 0 || nut.context > 0 || nut.perspective > 0
                                            const showNutriFooter = hasNutri && cw >= Math.round(175 * Math.max(1, fontScale))
                                            const srcLabel = cleanSourceName(c.article)
                                            const timeLabel = cw > 110 ? formatTimeShort(c.article.published || c.article.collected_at) : ''
                                            const clampSmallTitle = ch < 105 && !thumb

                                            const cardBorder = isLead
                                                ? g.kind === 'seren'
                                                    ? 'border border-[#DADCD5] bg-[#FCFAFF]'
                                                    : 'border border-[#DADCD5] bg-white'
                                                : (isRel || isSearchRel)
                                                    ? 'border border-[#C8DDFC] bg-[#F8FBFF]'
                                                    : 'border border-[#DADCD5] bg-white'
                                            const fadeFromCls = isLead && g.kind === 'seren'
                                                ? 'from-[#FCFAFF]'
                                                : (isRel || isSearchRel)
                                                    ? 'from-[#F8FBFF]'
                                                    : 'from-white'
                                            const isCross = (isArticleDive || isSearchListMode) && !!c.isCrossGenre && !!c.sourceColor
                                            const cardAccentStyle: React.CSSProperties = isLead
                                                ? { borderTopColor: g.color, borderTopWidth: 3 }
                                                : isSearchRel && c.sourceColor
                                                    ? { borderLeftColor: c.sourceColor, borderLeftWidth: 3.5 }
                                                    : isSearchListMode && c.sourceColor
                                                        ? { borderLeftColor: c.sourceColor, borderLeftWidth: 3 }
                                                        : isCross
                                                            ? { borderLeftColor: c.sourceColor, borderLeftWidth: 3.5 }
                                                            : !isRel
                                                                ? { borderLeftColor: g.color, borderLeftWidth: 3 }
                                                                : {}
                                            const diveKeywords = isArticleDive && isLead ? (c.article.category_minor || []).slice(0, cw >= 290 ? 3 : 2) : []
                                            const canHopDive = isArticleDive
                                                ? (!isLead && cw >= 155)
                                                : cw >= 145
                                            const nextDiveGenre = isSearchListMode
                                                ? SEARCH_GENRE_ID
                                                : (c.sourceGenre && genres.some(x => x.id === c.sourceGenre) ? c.sourceGenre : g.id)

                                            return (
                                                <article
                                                    key={c.article.id}
                                                    data-genre={g.id}
                                                    data-article-id={c.article.id}
                                                    onClick={() => handleArticleTap(c.article.id)}
                                                    style={{ left: cx, top: cy, width: cw, height: ch, zIndex: isLead ? 9 : 8, ...cardAccentStyle }}
                                                    className={`absolute rounded-[9px] ${cBig ? 'px-3 py-2.5' : 'px-2 py-1.5'} flex flex-col overflow-hidden cursor-pointer shadow-[0_1.5px_5px_rgba(0,0,0,0.045)] hover:border-[#0E9F6E] hover:shadow-[0_6px_16px_rgba(14,159,110,0.2)] hover:!z-20 transition-[border-color,box-shadow] ${cardBorder} ${isNew ? 'animate-in fade-in zoom-in-95 duration-200' : ''}`}
                                                >
                                                    <div className="flex items-center gap-1 mb-1 flex-wrap shrink-0">
                                                        {isSearchListMode && c.isSearchHit && isLead ? (
                                                            <>
                                                                <span
                                                                    style={{ fontSize: metaFs, backgroundColor: g.color, color: '#ffffff' }}
                                                                    className="font-extrabold px-1.5 py-0.5 leading-tight rounded-[3.5px]"
                                                                >
                                                                    検索トップ
                                                                </span>
                                                                {c.sourceGenre && c.sourceColor && (
                                                                    <span
                                                                        style={{ fontSize: metaFs, backgroundColor: c.sourceColor, color: '#ffffff' }}
                                                                        className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                    >
                                                                        {displayGenreName(c.sourceGenre, true)}
                                                                    </span>
                                                                )}
                                                                {cw > 135 && c.papers > 1 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isSearchListMode && c.isSearchHit && !isLead ? (
                                                            <>
                                                                <span
                                                                    style={{ fontSize: metaFs }}
                                                                    className="font-extrabold px-1.5 py-0.5 leading-tight rounded-[3px] bg-emerald-50 text-emerald-800 border border-emerald-200"
                                                                >
                                                                    ヒット
                                                                </span>
                                                                {c.sourceGenre && c.sourceColor && (
                                                                    <span
                                                                        style={{ fontSize: metaFs, backgroundColor: c.sourceColor, color: '#ffffff' }}
                                                                        className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                    >
                                                                        {displayGenreName(c.sourceGenre, true)}
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isSearchListMode && !c.isSearchHit ? (
                                                            <>
                                                                {c.tag && (
                                                                    <span style={{ fontSize: metaFs }} className={`font-extrabold px-1.5 py-0.5 leading-tight rounded-[3px] ${REL_TAG_STYLE[c.tag]}`}>
                                                                        {c.tag}
                                                                    </span>
                                                                )}
                                                                {c.sourceGenre && c.sourceColor && (
                                                                    <span
                                                                        style={{ fontSize: metaFs, backgroundColor: c.sourceColor, color: '#ffffff' }}
                                                                        className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                    >
                                                                        {displayGenreName(c.sourceGenre, true)}
                                                                    </span>
                                                                )}
                                                                {(c.affinityPct ?? 0) >= 20 && cw >= 165 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        関連{c.affinityPct}%
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isArticleDive && isLead ? (
                                                            <>
                                                                <span
                                                                    style={{ fontSize: metaFs, backgroundColor: g.color, color: '#ffffff' }}
                                                                    className="font-extrabold px-1.5 py-0.5 leading-tight rounded-[3.5px]"
                                                                >
                                                                    バブル核
                                                                </span>
                                                                {cw > 135 && c.papers > 1 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                                {cw >= 200 && diveKeywords.map(kw => (
                                                                    <span
                                                                        key={kw}
                                                                        style={{ fontSize: Math.max(9.5, metaFs - 0.5) }}
                                                                        className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-secondary text-secondary-foreground truncate max-w-[96px]"
                                                                    >
                                                                        #{kw}
                                                                    </span>
                                                                ))}
                                                            </>
                                                        ) : isArticleDive && isCross ? (
                                                            <>
                                                                <span style={{ fontSize: metaFs }} className={`font-extrabold px-1.5 py-0.5 leading-tight rounded-[3px] ${REL_TAG_STYLE['波及']}`}>
                                                                    波及
                                                                </span>
                                                                <span
                                                                    style={{ fontSize: metaFs, backgroundColor: c.sourceColor, color: '#ffffff' }}
                                                                    className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                >
                                                                    {displayGenreName(c.sourceGenre || '', true)}
                                                                </span>
                                                                {(c.affinityPct ?? 0) >= 20 && cw >= 165 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        関連{c.affinityPct}%
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isArticleDive && !isLead ? (
                                                            <>
                                                                {c.tag && (
                                                                    <span style={{ fontSize: metaFs }} className={`font-extrabold px-1.5 py-0.5 leading-tight rounded-[3px] ${REL_TAG_STYLE[c.tag]}`}>
                                                                        {c.tag}
                                                                    </span>
                                                                )}
                                                                {(c.affinityPct ?? 0) >= 20 && cw >= 150 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        関連{c.affinityPct}%
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isLead ? (
                                                            <>
                                                                <span
                                                                    style={{ fontSize: metaFs, backgroundColor: g.color, color: '#ffffff' }}
                                                                    className="font-extrabold px-1.5 py-0.5 leading-tight rounded-[3.5px]"
                                                                >
                                                                    {g.kind === 'in'
                                                                        ? (userVector ? `★ ${c.matchPct}%` : '注目')
                                                                        : g.kind === 'seren' ? '偏食予防' : 'バブル外'}
                                                                </span>
                                                                {cw > 135 && c.papers > 1 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isRel && c.tag ? (
                                                            <>
                                                                <span style={{ fontSize: metaFs }} className={`font-extrabold px-1.5 py-0.5 leading-tight rounded-[3px] ${REL_TAG_STYLE[c.tag]}`}>
                                                                    {c.tag}
                                                                </span>
                                                                {cw > 140 && (
                                                                    <span
                                                                        style={{ fontSize: metaFs, backgroundColor: `${g.color}18`, color: g.color }}
                                                                        className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                    >
                                                                        {displayGenreName(g.name, true)}
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : (
                                                            <>
                                                                <span
                                                                    style={{ fontSize: metaFs, backgroundColor: g.color, color: '#ffffff' }}
                                                                    className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px]"
                                                                >
                                                                    {displayGenreName(g.name, true)}
                                                                </span>
                                                                {c.papers > 1 && cw > 135 && (
                                                                    <span style={{ fontSize: metaFs }} className="font-bold px-1.5 py-0.5 leading-tight rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                            </>
                                                        )}
                                                    </div>

                                                    <div className="flex-1 min-h-0 overflow-hidden relative">
                                                        {thumb && c.article.image_url && renderThumb(c.article.id, c.article.image_url, thumb.tw, thumb.th, 'float-right ml-2.5 mb-1')}
                                                        <h4
                                                            className={`m-0 text-[#141715] leading-[1.33] ${isLead ? 'font-extrabold' : 'font-bold'}`}
                                                            style={clampSmallTitle ? {
                                                                fontSize: titleFs,
                                                                display: '-webkit-box',
                                                                WebkitLineClamp: 2,
                                                                WebkitBoxOrient: 'vertical',
                                                                overflow: 'hidden',
                                                            } : { fontSize: titleFs }}
                                                        >
                                                            {c.article.title}
                                                        </h4>
                                                        {showSum && (
                                                            <p
                                                                className="m-0 mt-1 text-[#525A55] leading-[1.48]"
                                                                style={{ fontSize: sumFs }}
                                                            >
                                                                {summary}
                                                            </p>
                                                        )}
                                                        <div className={`pointer-events-none absolute inset-x-0 bottom-0 h-3.5 bg-gradient-to-t ${fadeFromCls} to-transparent`} />
                                                    </div>

                                                    <div style={{ fontSize: metaFs }} className="mt-auto pt-1.5 border-t border-black/[0.06] text-[#66706B] flex items-center justify-between gap-1.5 tnum shrink-0">
                                                        <div className="flex items-center gap-1.5 min-w-0 truncate">
                                                            {showNutriFooter ? (
                                                                <>
                                                                    <span className="inline-flex items-center gap-0.5 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />事実 {nut.fact}</span>
                                                                    <span className="inline-flex items-center gap-0.5 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block" />背景 {nut.context}</span>
                                                                    <span className="inline-flex items-center gap-0.5 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-violet-500 inline-block" />視点 {nut.perspective}</span>
                                                                </>
                                                            ) : srcLabel ? (
                                                                <span className="truncate">{srcLabel}</span>
                                                            ) : null}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 shrink-0 text-[#707874]">
                                                            {showNutriFooter && srcLabel && cw > Math.round(215 * Math.max(1, fontScale)) && (
                                                                <span className="truncate max-w-[96px]">{srcLabel}</span>
                                                            )}
                                                            {timeLabel && <span>{timeLabel}</span>}
                                                            {canHopDive && (
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation()
                                                                        enterDive(c.article.id, nextDiveGenre, isArticleDive)
                                                                    }}
                                                                    style={{ fontSize: metaFs }}
                                                                    className="font-extrabold text-[#1D4ED8] bg-[#EFF6FF] border border-[#DBEAFE] px-1.5 py-0.5 rounded hover:bg-[#DBEAFE] cursor-pointer whitespace-nowrap"
                                                                >
                                                                    深掘り
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </article>
                                            )
                                        })}
                                    </div>
                                )
                            }

                            // 非フォーカス（周辺コンテキスト）または Z0 全体俯瞰の1枚タイル
                            const hero = g.articles[0]
                            if (!hero) return null
                            const area = w * h
                            const dimmedCls = isZoomed ? 'bg-[#F6F7F4] hover:bg-white' : g.kind === 'seren' ? 'bg-[#FBF9FF] hover:bg-white' : 'bg-white hover:bg-[#FAFCFB]'

                            // パターン1: 完全に畳まれた横長・コンパクトタブ（大きく視認しやすい白抜き見出し）
                            if (h < 74) {
                                const label = displayGenreName(g.name, w < 140)
                                const charCount = Math.max(2, label.length)
                                const estLabelW = charCount * 15
                                const showCountPill = w >= Math.max(170, estLabelW + 76) && h >= 32
                                const availW = Math.max(24, w - (showCountPill ? 76 : 16))
                                const maxByH = h * 0.48
                                const maxByW = availW / (charCount * 1.05)
                                const tabFloor = Math.min(Math.max(11.5, minFontSize), Math.max(11, Math.floor(h * 0.54)))
                                const tabCeil = Math.max(tabFloor, Math.min(Math.round(18 * Math.max(1, fontScale) * 2) / 2, Math.max(12, Math.floor(h * 0.56))))
                                const tabFs = clampNum(Math.round(Math.min(maxByH, maxByW) * 2) / 2, tabFloor, tabCeil)
                                const pillFloor = Math.min(Math.max(10, minFontSize), Math.max(10, Math.floor(h * 0.44)))
                                const pillCeil = Math.max(pillFloor, Math.round(12.5 * Math.max(1, fontScale) * 2) / 2)
                                const pillFs = clampNum(Math.round((tabFs - 3) * 2) / 2, pillFloor, pillCeil)
                                return (
                                    <article
                                        key={g.id}
                                        data-genre={g.id}
                                        onClick={() => handleContextTileTap(g.id)}
                                        style={{ left: x, top: y, width: w, height: h, backgroundColor: g.color, borderColor: g.color }}
                                        title={`${g.name}へフォーカス移動`}
                                        className="absolute rounded-[9px] border px-2.5 py-1 flex items-center justify-center gap-2 text-center overflow-hidden cursor-pointer hover:brightness-110 hover:shadow-[0_5px_15px_rgba(0,0,0,0.18)] hover:z-10 transition-[filter,box-shadow]"
                                    >
                                        <span
                                            className="font-black text-white whitespace-nowrap truncate tracking-[0.02em]"
                                            style={{ fontSize: tabFs }}
                                        >
                                            {label}
                                        </span>
                                        {showCountPill && (
                                            <span
                                                style={{ fontSize: pillFs }}
                                                className="font-extrabold text-white bg-white/20 px-2 py-0.5 rounded-full border border-white/25 tnum shrink-0 leading-tight"
                                            >
                                                {g.articles.length}件
                                            </span>
                                        )}
                                    </article>
                                )
                            }

                            // パターン2: ズーム時に圧縮された細長い縦帯タブ（短語は横書き、長語は縦書きで大きく表示）
                            if (w < 104 && (isZoomed || w < 80)) {
                                const label = displayGenreName(g.name, true)
                                const isShortLabel = label.length <= 2
                                const showVertCount = h >= 150 && w >= 54
                                const tabFloor = Math.min(minFontSize, Math.max(11.5, Math.floor(w * 0.42)))
                                const tabCeil = Math.max(tabFloor, Math.round(18 * Math.max(1, fontScale) * 2) / 2)
                                const tabFs = isShortLabel
                                    ? clampNum(Math.round(Math.min((w - 14) / (label.length * 1.05), tabCeil) * 2) / 2, Math.max(13, tabFloor), tabCeil)
                                    : clampNum(Math.round(Math.min(w * 0.34, (h - (showVertCount ? 56 : 24)) / (label.length * 1.05), tabCeil) * 2) / 2, Math.max(12.5, tabFloor), tabCeil)
                                const vertCountFs = clampNum(Math.round(minFontSize * 0.95), 10, 12.5)
                                return (
                                    <article
                                        key={g.id}
                                        data-genre={g.id}
                                        onClick={() => handleContextTileTap(g.id)}
                                        style={{ left: x, top: y, width: w, height: h, backgroundColor: g.color, borderColor: g.color }}
                                        title={`${g.name}へフォーカス移動`}
                                        className="absolute rounded-[9px] border px-1.5 py-2 flex flex-col items-center justify-center gap-2 text-center overflow-hidden cursor-pointer hover:brightness-110 hover:shadow-[0_5px_15px_rgba(0,0,0,0.18)] hover:z-10 transition-[filter,box-shadow]"
                                    >
                                        <span
                                            className="font-black text-white tracking-[0.04em] leading-none"
                                            style={isShortLabel ? { fontSize: tabFs } : { fontSize: tabFs, writingMode: 'vertical-rl' }}
                                        >
                                            {label}
                                        </span>
                                        {showVertCount && (
                                            <span
                                                style={{ fontSize: vertCountFs }}
                                                className="font-extrabold text-white bg-white/20 px-1.5 py-0.5 rounded-full border border-white/25 tnum shrink-0 leading-tight whitespace-nowrap"
                                            >
                                                {g.articles.length}件
                                            </span>
                                        )}
                                    </article>
                                )
                            }

                            // パターン3: 標準〜大サイズ / 縦長1枚タイル（連続スケール・段差解消・最大3記事フル＋無制限サブ見出し充填）
                            const isNarrow = w < 90
                            const s = Math.sqrt(area)
                            const isXL = area > 115000 && w >= 340
                            const isBig = area > 68000
                            const titleFs = isNarrow
                                ? scaleFont(s * 0.068, 9, 11.5, fontScale, minFontSize)
                                : scaleFont(s * 0.044, 10, 22, fontScale, minFontSize)
                            const genreFs = isNarrow
                                ? scaleFont(11, 11, 12, fontScale, minFontSize)
                                : scaleFont(Math.max(s * 0.036, w >= 260 ? 12.5 : 11.5), 11.5, 15.5, fontScale, minFontSize)
                            const sumFs = isNarrow
                                ? scaleFont(8.2, 8.2, 9.5, fontScale, minFontSize)
                                : scaleFont(s * 0.027, 9.2, 13.5, fontScale, minFontSize)
                            const subFs = scaleFont(s * 0.026, 9, 13, fontScale, minFontSize)
                            const metaFs = scaleFont(s * 0.023, 8, 11.5, fontScale, minFontSize)
                            const barPadCls = isXL ? 'px-3.5 py-1.5' : isBig ? 'px-3 py-1' : isNarrow ? 'px-1.5 py-1' : 'px-2.5 py-1'
                            const bodyPadCls = isXL ? 'px-3.5 py-2.5' : isBig ? 'px-3 py-2' : isNarrow ? 'p-1.5' : 'px-2.5 py-1.5'
                            const padX = isXL ? 28 : isBig ? 24 : isNarrow ? 12 : 20
                            const barH = genreFs * 1.35 + (isXL ? 12 : 8)
                            const bodyPadY = isXL ? 20 : isBig ? 16 : isNarrow ? 10 : 14
                            const showPill = w >= 136 && (!isZoomed || w >= 150)
                            const maxTitleLines = h < 94 ? 2 : isNarrow ? (h > 140 ? 4 : 3) : 3
                            const thumb = layoutInfo.thumbByArticle.get(hero.article.id) ?? null
                            const leadGap = thumb ? 12 : 0
                            const leadTextW = w - padX - (thumb ? thumb.tw + leadGap : 0)
                            const charsPerLine = Math.max(4, Math.floor(leadTextW / (titleFs * 1.02)))
                            const estLines = Math.min(maxTitleLines, Math.max(1, Math.ceil(visualTextLen(hero.article.title) / charsPerLine)))
                            const showFoot = h >= 92
                            const footH = showFoot ? metaFs * 1.7 + 6 : 0
                            const titleBlockH = estLines * (titleFs * 1.32)
                            const sumLineH = sumFs * 1.46
                            const maxSumCap = isXL ? 5 : h >= 210 ? 4 : 3
                            const summary = stripHtml(hero.article.summary).slice(0, 120)
                            const availForLeadSum = h - (barH + bodyPadY + footH + titleBlockH + 8)
                            const fitSumLines = leadTextW >= 56 && summary ? Math.min(maxSumCap, Math.max(0, Math.floor(availForLeadSum / sumLineH))) : 0
                            const sumCharsPerLine = Math.max(8, Math.floor(leadTextW / (sumFs * 1.02)))
                            const actualSumLines = summary ? Math.max(1, Math.ceil(visualTextLen(summary) / sumCharsPerLine)) : 0
                            const renderedSumLines = Math.min(fitSumLines, actualSumLines)
                            const showSummary = renderedSumLines >= 1
                            const leadTextH = titleBlockH + (showSummary ? 4 + renderedSumLines * sumLineH : 0)
                            const leadBlockH = Math.max(leadTextH, thumb ? thumb.th : 0)
                            const afterLead = h - (barH + bodyPadY + footH + leadBlockH + 6)
                            const nut = sumNutrients(hero.article)
                            const hasNutri = nut.fact > 0 || nut.context > 0 || nut.perspective > 0
                            const showNutriFooter = !isZoomed && hasNutri && w >= Math.round(196 * Math.max(1, fontScale))
                            const heroSrcLabel = cleanSourceName(hero.article)
                            let remainingH = afterLead

                            // 余白に応じて 2 記事目・3 記事目もフル表示（見出し＋概要を左列にまとめ段差ゼロ）
                            interface ExtraArticleBlock {
                                item: MapArticleItem
                                exThumb: ThumbBox | null
                                exTitleFs: number
                                exSumFs: number
                                exSummary: string
                                exFitSumLines: number
                            }
                            const extraArticles: ExtraArticleBlock[] = []
                            if (!isZoomed && w >= 260) {
                                const exTitleFloor = Math.max(11.5, minFontSize)
                                const exTitleCeil = Math.max(exTitleFloor, Math.round(16 * Math.max(1, fontScale) * 2) / 2)
                                const exTitleFs = clampNum(Math.round(titleFs * 0.76 * 2) / 2, exTitleFloor, exTitleCeil)
                                const exSumFloor = Math.max(9.8, minFontSize)
                                const exSumCeil = Math.max(exSumFloor, Math.round(12.2 * Math.max(1, fontScale) * 2) / 2)
                                const exSumFs = clampNum(Math.round(sumFs * 0.9 * 2) / 2, exSumFloor, exSumCeil)
                                const exSumLineH = exSumFs * 1.44
                                for (let idx = 1; idx <= 2 && idx < g.articles.length; idx++) {
                                    const item = g.articles[idx]
                                    const exThumb = mapThumbs && item.article.image_url && !failedImgIds.has(item.article.id) && w >= 280
                                        ? (() => {
                                            const tw = Math.min(96, Math.max(60, Math.round(w * 0.21)))
                                            const th = Math.min(64, Math.max(42, Math.round(tw * 0.67)))
                                            return { tw, th }
                                        })()
                                        : null
                                    const exTextW = w - padX - (exThumb ? exThumb.tw + 10 : 0)
                                    const exTitleLines = Math.min(2, Math.max(1, Math.ceil(visualTextLen(item.article.title) / Math.max(6, Math.floor(exTextW / (exTitleFs * 1.02))))))
                                    const exTitleH = exTitleLines * (exTitleFs * 1.33)
                                    const exMinH = Math.max(exTitleH, exThumb ? exThumb.th : 0)
                                    if (remainingH < 16 + exMinH + 14) break

                                    const exSummary = stripHtml(item.article.summary).slice(0, 120)
                                    const exSumChars = Math.max(8, Math.floor(exTextW / (exSumFs * 1.02)))
                                    const exActualSumLines = exSummary ? Math.max(1, Math.ceil(visualTextLen(exSummary) / exSumChars)) : 0
                                    const exFitSumLines = exSummary
                                        ? Math.min(2, exActualSumLines, Math.max(0, Math.floor((remainingH - 16 - exTitleH - 6) / exSumLineH)))
                                        : 0
                                    const exTextH = exTitleH + (exFitSumLines >= 1 ? 4 + exFitSumLines * exSumLineH : 0)
                                    const exBlockH = Math.max(exTextH, exThumb ? exThumb.th : 0)
                                    extraArticles.push({ item, exThumb, exTitleFs, exSumFs, exSummary, exFitSumLines })
                                    remainingH -= (16 + exBlockH)
                                }
                            }

                            // 残りの空き高さに 1 行サブ見出しを上限なしで詰める
                            const subStartIdx = 1 + extraArticles.length
                            const subRowH = subFs * 1.45 + 4
                            const subDotSize = clampNum(Math.round(subFs * 0.50 * 2) / 2, 5.5, 8)
                            const fitSubCount = w >= 80 && g.articles.length > subStartIdx
                                ? Math.min(g.articles.length - subStartIdx, Math.max(0, Math.floor((remainingH - 12) / subRowH)))
                                : 0
                            const showZoomChip = w >= 140 && h >= 98

                            return (
                                <article
                                    key={g.id}
                                    data-genre={g.id}
                                    onClick={() => handleContextTileTap(g.id)}
                                    style={{ left: x, top: y, width: w, height: h, borderColor: g.kind === 'seren' ? g.color : `${g.color}55` }}
                                    className={`absolute rounded-[9px] ${g.kind === 'seren' ? 'border-[1.5px] border-dashed' : 'border'} flex flex-col overflow-hidden cursor-pointer hover:shadow-[0_6px_18px_rgba(0,0,0,0.14)] hover:z-10 transition-[box-shadow,background-color] ${dimmedCls}`}
                                >
                                    <div style={{ backgroundColor: g.color }} className={`shrink-0 flex items-center justify-between gap-1.5 ${barPadCls}`}>
                                        <span className="font-black text-white truncate tracking-[0.01em]" style={{ fontSize: genreFs }}>
                                            {displayGenreName(g.name, isNarrow)}
                                        </span>
                                        {showPill && (
                                            <span
                                                style={{ fontSize: Math.max(9.5, minFontSize, metaFs) }}
                                                className="font-extrabold px-1.5 py-0.5 rounded-full shrink-0 whitespace-nowrap leading-tight bg-white/20 text-white border border-white/25"
                                            >
                                                {g.shareLabel}
                                            </span>
                                        )}
                                    </div>

                                    <div className={`flex-1 min-h-0 flex flex-col overflow-hidden ${bodyPadCls}`}>
                                        <div className={`flex items-start shrink-0 ${thumb ? 'gap-3' : ''}`}>
                                            <div className="flex-1 min-w-0">
                                                <h3
                                                    className="m-0 font-extrabold text-[#141715] leading-[1.32] overflow-hidden"
                                                    style={{
                                                        fontSize: titleFs,
                                                        display: '-webkit-box',
                                                        WebkitLineClamp: maxTitleLines,
                                                        WebkitBoxOrient: 'vertical',
                                                    }}
                                                >
                                                    {hero.article.title}
                                                </h3>
                                                {showSummary && (
                                                    <p
                                                        className="m-0 mt-1 text-[#555D58] leading-[1.46] overflow-hidden"
                                                        style={{
                                                            fontSize: sumFs,
                                                            display: '-webkit-box',
                                                            WebkitLineClamp: renderedSumLines,
                                                            WebkitBoxOrient: 'vertical',
                                                        }}
                                                    >
                                                        {summary}
                                                    </p>
                                                )}
                                            </div>
                                            {thumb && hero.article.image_url && renderThumb(hero.article.id, hero.article.image_url, thumb.tw, thumb.th)}
                                        </div>

                                        {extraArticles.map(ex => (
                                            <div key={ex.item.article.id} className="mt-2 pt-2 border-t border-[#E6EAE4] shrink-0">
                                                <div className={`flex items-start ${ex.exThumb ? 'gap-2.5' : ''}`}>
                                                    <div className="flex-1 min-w-0">
                                                        <h4
                                                            className="m-0 font-bold text-[#1B201D] leading-[1.33] overflow-hidden"
                                                            style={{
                                                                fontSize: ex.exTitleFs,
                                                                display: '-webkit-box',
                                                                WebkitLineClamp: 2,
                                                                WebkitBoxOrient: 'vertical',
                                                            }}
                                                        >
                                                            {ex.item.article.title}
                                                        </h4>
                                                        {ex.exFitSumLines >= 1 && (
                                                            <p
                                                                className="m-0 mt-1 text-[#5C6560] leading-[1.44] overflow-hidden"
                                                                style={{
                                                                    fontSize: ex.exSumFs,
                                                                    display: '-webkit-box',
                                                                    WebkitLineClamp: ex.exFitSumLines,
                                                                    WebkitBoxOrient: 'vertical',
                                                                }}
                                                            >
                                                                {ex.exSummary}
                                                            </p>
                                                        )}
                                                    </div>
                                                    {ex.exThumb && ex.item.article.image_url && renderThumb(ex.item.article.id, ex.item.article.image_url, ex.exThumb.tw, ex.exThumb.th)}
                                                </div>
                                            </div>
                                        ))}

                                        {fitSubCount >= 1 && (
                                            <div className="mt-2 pt-2 border-t border-[#E9ECE7] flex flex-col gap-1 overflow-hidden">
                                                {g.articles.slice(subStartIdx, subStartIdx + fitSubCount).map(s => (
                                                    <div
                                                        key={s.article.id}
                                                        style={{ fontSize: subFs }}
                                                        className="flex items-center gap-1.5 min-w-0 font-bold text-[#333D38] leading-[1.45]"
                                                    >
                                                        <span
                                                            aria-hidden="true"
                                                            style={{ width: subDotSize, height: subDotSize }}
                                                            className="rounded-full bg-[#262E2A] shrink-0"
                                                        />
                                                        <span className="truncate">{s.article.title}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {showFoot && (
                                            <div style={{ fontSize: metaFs }} className="mt-auto pt-1.5 border-t border-black/[0.06] flex items-center justify-between gap-1.5 text-[#66706B] tnum shrink-0">
                                                <div className="flex items-center gap-1.5 min-w-0 truncate">
                                                    {showNutriFooter ? (
                                                        <>
                                                            <span className="inline-flex items-center gap-1 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />事実 {nut.fact}</span>
                                                            <span className="inline-flex items-center gap-1 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block" />背景 {nut.context}</span>
                                                            <span className="inline-flex items-center gap-1 shrink-0"><i className="w-1.5 h-1.5 rounded-full bg-violet-500 inline-block" />視点 {nut.perspective}</span>
                                                        </>
                                                    ) : heroSrcLabel ? (
                                                        <span className="truncate">{heroSrcLabel}</span>
                                                    ) : null}
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0 text-[#707874]">
                                                    {showNutriFooter && heroSrcLabel && w > 280 && (
                                                        <span className="truncate max-w-[110px]">{heroSrcLabel}</span>
                                                    )}
                                                    {w > 175 && hero.papers > 1 && <span>{hero.papers}紙</span>}
                                                    {showZoomChip && (
                                                        <span
                                                            style={{ fontSize: metaFs }}
                                                            className="font-extrabold text-[#1D4ED8] bg-[#EFF6FF] border border-[#DBEAFE] px-2 py-0.5 rounded shrink-0 whitespace-nowrap leading-tight"
                                                        >
                                                            {isZoomed ? 'ここへ切替' : `🔎 +${Math.max(0, g.articles.length - 1)}件`}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </article>
                            )
                        })}
                    </div>

                    {/* 右端 Z軸 クラウンスライダー */}
                    <aside className="w-11 shrink-0 bg-card border-l border-border flex flex-col items-center py-2 gap-1 z-15" aria-label="Z軸ズーム操作">
                        <span className="text-[7.4px] font-extrabold text-center leading-tight text-blue-700 whitespace-nowrap">
                            注目を<br />膨張+
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                const next = handleDepthTransition(targetDepthRef.current + 0.22, focusIdRef.current, null)
                                animateTo(focusIdRef.current, next)
                            }}
                            className="w-6 h-5.5 rounded-md border border-border bg-secondary text-foreground text-xs font-extrabold flex items-center justify-center hover:bg-accent hover:border-primary/40 hover:text-accent-foreground cursor-pointer"
                            title="Zoom In"
                        >
                            +
                        </button>
                        <div className="flex-1 w-full flex items-center justify-center relative min-h-[100px] overflow-hidden">
                            <input
                                type="range"
                                min={0}
                                max={100}
                                value={Math.round(depth * 100)}
                                onChange={(e) => {
                                    const next = handleDepthTransition(Number(e.target.value) / 100, focusIdRef.current, null)
                                    setDepthImmediate(focusIdRef.current, next)
                                }}
                                aria-label="注目ジャンルの拡大深度"
                                className="filter-slider -rotate-90 appearance-none h-1.5 rounded-full cursor-pointer"
                                style={{
                                    width: sliderLen,
                                    background: 'linear-gradient(to right, #D97706 0%, #0E9F6E 48%, #2563EB 100%)',
                                }}
                            />
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                const next = handleDepthTransition(targetDepthRef.current - 0.22, focusIdRef.current, null)
                                animateTo(focusIdRef.current, next)
                            }}
                            className="w-6 h-5.5 rounded-md border border-border bg-secondary text-foreground text-xs font-extrabold flex items-center justify-center hover:bg-accent hover:border-primary/40 hover:text-accent-foreground cursor-pointer"
                            title="Zoom Out"
                        >
                            −
                        </button>
                        <span className="text-[7.4px] font-extrabold text-center leading-tight text-amber-700 whitespace-nowrap">
                            全体<br />俯瞰
                        </span>
                        <span className="text-[8.5px] font-extrabold text-foreground bg-secondary px-1 py-0.5 rounded tnum">
                            {zDisplay}
                        </span>
                    </aside>
                </div>

                {/* 中央フロートポップアップモーダル */}
                {modalArticleId && (
                    <div
                        className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[4px] flex items-center justify-center p-3 md:p-6"
                        onClick={(e) => {
                            if (e.target === e.currentTarget) setModalArticleId(null)
                        }}
                    >
                        <div
                            role="dialog"
                            aria-modal="true"
                            aria-label="記事詳細"
                            className="w-full max-w-[540px] h-[85vh] max-h-[760px] bg-background border border-border rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
                        >
                            <ArticleDetail
                                id={modalArticleId}
                                layout="modal"
                                onSelectArticle={setModalArticleId}
                                onClose={() => setModalArticleId(null)}
                                externalSide="modal"
                            />
                        </div>
                    </div>
                )}
            </div>
        </ImpressionProbe>
    )
}
