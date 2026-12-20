'use client'

// フィッシュアイ 3D ニュース地図（Focus + Context Treemap）。
// 画面幅・縦横比に合わせて上下左右の余白ゼロで全面充填し、
// 注目した1ジャンルだけを固定BSPツリー上で膨張させて記事を1枚ずつ段階増殖させる。
// 周辺ジャンルは最小枠を保証した1枚タイル/リボンとして周囲に残り続ける。

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { Image as ImageIcon, ImageOff } from 'lucide-react'
import { PackArticle } from '@/lib/client/types'
import { useLayoutPrefs } from '@/lib/client/layout-prefs'
import {
    MapGenreNode,
    MapArticleItem,
    MapRelTag,
    BspNode,
    buildNewsMapGenres,
    buildSquarifyTree,
    calcTargetWeights,
    computeAdaptiveMaxShare,
    evalTreeRects,
    computeInnerTreemap,
    computeFocusCardCount,
} from '@/lib/client/news-map'
import { ArticleDetail } from '@/components/article-detail'
import { ImpressionProbe } from '@/components/impression-probe'
import { noteOpenSurface } from '@/lib/client/events'
import { triggerHaptic } from '@/lib/client/native-bridge'
import { extractSourceName, stripHtml } from '@/lib/news'

export interface FisheyeNewsMapProps {
    articles: PackArticle[]
    userVector: number[] | null
    filterStrength: number
    onFilterStrengthChange: (v: number) => void
    seenIds: Set<string>
    dismissedIds: Set<string>
    headerLeft?: React.ReactNode
}

const PRESETS = [
    { label: '1.0x 全体', depth: 0 },
    { label: '1.7x 拡大', depth: 0.35 },
    { label: '2.4x 深掘り', depth: 0.72 },
    { label: '3.0x 最大', depth: 1.0 },
] as const

const REL_TAG_STYLE: Record<MapRelTag, string> = {
    '続報': 'bg-blue-100 text-blue-800',
    '背景': 'bg-amber-100 text-amber-800',
    '別視点': 'bg-violet-100 text-violet-800',
    '他紙': 'bg-emerald-100 text-emerald-800',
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

function computeFocusHeaderMetrics(zoneW: number, zoneH: number) {
    const s = Math.sqrt(Math.max(1, zoneW * zoneH))
    const titleFs = clampNum(Math.round(s * 0.020 * 2) / 2, 13.5, 16.5)
    const badgeFs = clampNum(Math.round((titleFs - 3.5) * 2) / 2, 10.5, 12.5)
    const barH = Math.round(titleFs * 1.45 + 14) // 34..38px
    const topOff = barH + 5 // 39..43px
    return { titleFs, badgeFs, barH, topOff }
}

export function FisheyeNewsMap({
    articles,
    userVector,
    filterStrength,
    seenIds,
    dismissedIds,
    headerLeft,
}: FisheyeNewsMapProps) {
    const { mapThumbs, setMapThumbs } = useLayoutPrefs()
    const vpRef = useRef<HTMLDivElement>(null)
    const [vpSize, setVpSize] = useState({ w: 0, h: 0 })
    const [focusId, setFocusId] = useState<string | null>(null)
    const [depth, setDepth] = useState(0)
    const [curWeights, setCurWeights] = useState<Record<string, number>>({})
    const [modalArticleId, setModalArticleId] = useState<string | null>(null)
    const [newIds, setNewIds] = useState<Set<string>>(() => new Set())
    const [failedImgIds, setFailedImgIds] = useState<Set<string>>(() => new Set())

    const animRef = useRef<number | null>(null)
    const targetDepthRef = useRef(0)
    const depthRef = useRef(0)
    const focusIdRef = useRef<string | null>(null)
    const weightsRef = useRef<Record<string, number>>({})
    const prevVisibleIdsRef = useRef<Set<string>>(new Set())
    const thumbShownRef = useRef<Set<string>>(new Set())
    const lastFocusCountRef = useRef(1)
    const vpSizeRef = useRef(vpSize)
    useEffect(() => { vpSizeRef.current = vpSize }, [vpSize])
    const prevGenreKeyRef = useRef<string | null>(null)
    const prevGenresRef = useRef<MapGenreNode[] | null>(null)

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
    const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
    const pinchRef = useRef<{ dist: number; genreId: string | null } | null>(null)

    const genres = useMemo(
        () => buildNewsMapGenres(articles, userVector, filterStrength, seenIds, dismissedIds, 10),
        [articles, userVector, filterStrength, seenIds, dismissedIds]
    )

    const genreKey = useMemo(() => genres.map(g => g.id).join('|'), [genres])

    const targetMaxShareFor = useCallback((focusGenreId: string | null) => {
        const fg = genres.find(g => g.id === focusGenreId) || genres[0]
        return computeAdaptiveMaxShare(fg?.articles.length ?? 20, vpSizeRef.current.w, vpSizeRef.current.h)
    }, [genres])

    // ジャンル集合またはビューポートサイズが変化したとき、フォーカスと重みを安全に初期化・更新
    useEffect(() => {
        if (genres.length === 0) {
            prevGenreKeyRef.current = genreKey
            prevGenresRef.current = genres
            focusIdRef.current = null
            setFocusId(null)
            return
        }
        const isResizeOnly = prevGenreKeyRef.current === genreKey && prevGenresRef.current === genres
        prevGenreKeyRef.current = genreKey
        prevGenresRef.current = genres
        if (isResizeOnly && animRef.current !== null) return

        const exists = focusIdRef.current && genres.some(g => g.id === focusIdRef.current)
        const nextFocus = exists ? focusIdRef.current! : genres[0].id
        focusIdRef.current = nextFocus
        setFocusId(nextFocus)
        const fg = genres.find(g => g.id === nextFocus) || genres[0]
        const maxShare = computeAdaptiveMaxShare(fg.articles.length, vpSize.w, vpSize.h)
        const nextW = calcTargetWeights(genres, nextFocus, depthRef.current, maxShare)
        weightsRef.current = nextW
        setCurWeights(nextW)
    }, [genreKey, genres, vpSize.w, vpSize.h])

    // ResizeObserver でビューポート実測サイズを追従（上下左右余白ゼロ）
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
        return () => ro.disconnect()
    }, [])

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
                targetMaxShareFor(focusIdRef.current)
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
            targetMaxShareFor(focusIdRef.current)
        )
        weightsRef.current = nextW
        setDepth(clamped)
        setCurWeights(nextW)
    }, [genres, stopAnim, targetMaxShareFor])

    // Escape キーで中央モーダルを閉じる
    useEffect(() => {
        if (!modalArticleId) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setModalArticleId(null)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [modalArticleId])

    // ホイールズーム（カーソル直下のジャンルをそのまま膨張・収縮）
    useEffect(() => {
        const el = vpRef.current
        if (!el) return
        const onWheel = (e: WheelEvent) => {
            e.preventDefault()
            const targetEl = (e.target as HTMLElement | null)?.closest('[data-genre]')
            const hitGenre = targetEl?.getAttribute('data-genre') || focusIdRef.current
            const delta = -e.deltaY * 0.0018
            if (delta > 0 && hitGenre && hitGenre !== focusIdRef.current) {
                animateTo(hitGenre, Math.max(0.36, targetDepthRef.current + delta))
            } else {
                setDepthImmediate(focusIdRef.current, targetDepthRef.current + delta)
            }
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
    }, [animateTo, setDepthImmediate])

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointersRef.current.size === 2) {
            const pts = [...pointersRef.current.values()]
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            const midX = (pts[0].x + pts[1].x) / 2
            const midY = (pts[0].y + pts[1].y) / 2
            const el = document.elementFromPoint(midX, midY)?.closest('[data-genre]')
            pinchRef.current = { dist, genreId: el?.getAttribute('data-genre') || focusIdRef.current }
            dragStartRef.current = null
            return
        }
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        dragMovedRef.current = 0
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!pointersRef.current.has(e.pointerId)) return
        pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

        if (pointersRef.current.size === 2 && pinchRef.current) {
            const pts = [...pointersRef.current.values()]
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
            const diff = dist - pinchRef.current.dist
            if (Math.abs(diff) > 2) {
                pinchRef.current.dist = dist
                const delta = diff * 0.004
                const targetGenre = pinchRef.current.genreId || focusIdRef.current
                if (delta > 0 && targetGenre && targetGenre !== focusIdRef.current) {
                    setDepthImmediate(targetGenre, Math.max(0.28, targetDepthRef.current + delta))
                } else {
                    setDepthImmediate(focusIdRef.current, targetDepthRef.current + delta)
                }
            }
            return
        }

        if (dragStartRef.current) {
            dragMovedRef.current = Math.hypot(
                e.clientX - dragStartRef.current.x,
                e.clientY - dragStartRef.current.y
            )
        }
    }

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        pointersRef.current.delete(e.pointerId)
        if (pointersRef.current.size < 2) {
            pinchRef.current = null
        }
        const start = dragStartRef.current
        dragStartRef.current = null
        if (!start || pointersRef.current.size > 0) return

        const dx = e.clientX - start.x
        const dy = e.clientY - start.y
        if (Math.hypot(dx, dy) < 42) return

        // 2D スワイプで隣接ジャンルへフォーカス移動
        const dirX = -dx
        const dirY = -dy
        const list = rectsRef.current
        const cur = list.find(r => r.genre.id === focusIdRef.current)
        if (!cur) return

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
            triggerHaptic('selection')
            animateTo(bestId, Math.max(0.56, depthRef.current))
        }
    }

    const handleContextTileTap = (genreId: string) => {
        if (dragMovedRef.current > 10) return
        triggerHaptic('selection')
        if (depthRef.current <= 0.04) animateTo(genreId, 0.56)
        else animateTo(genreId, Math.max(0.56, depthRef.current))
    }

    const handleArticleTap = (articleId: string) => {
        if (dragMovedRef.current > 10) return
        triggerHaptic('selection')
        noteOpenSurface(articleId, 'news_map')
        setModalArticleId(articleId)
    }

    const isZoomed = depth > 0.04
    const focusedGenre = genres.find(g => g.id === focusId) || genres[0] || null

    // 表示中カード ID とサムネイル表示集合を算出し、新規出現カードとハプティクス発火を検知
    const layoutInfo = useMemo(() => {
        const gap = 5
        let focusArticleCount = 1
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
                const count = computeFocusCardCount(w, h, depth, r.genre.articles.length)
                focusArticleCount = count
                const iPad = 6
                const { topOff } = computeFocusHeaderMetrics(w, h)
                const ix = x + iPad
                const iy = y + topOff
                const iw = Math.max(48, w - iPad * 2)
                const ih = Math.max(48, h - topOff - iPad)
                const items = r.genre.articles.slice(0, count)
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
        return { focusArticleCount, nextIds, nextThumbIds, thumbByArticle, innerByGenre }
    }, [rects, isZoomed, focusId, depth, mapThumbs, failedImgIds])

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

    if (genres.length === 0) {
        return (
            <div className="h-full w-full flex flex-col bg-background">
                <div className="h-11 shrink-0 bg-card border-b border-border px-3 flex items-center gap-2">
                    {headerLeft}
                    <span className="text-[12px] text-muted-foreground">表示できる未読記事がありません</span>
                </div>
                <div className="flex-1 flex items-center justify-center p-6 text-sm text-muted-foreground">
                    すべて既読か、ジャンルが非表示になっています。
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
                                : `${focusedGenre.name} 拡大中（${layoutInfo.focusArticleCount}/${focusedGenre.articles.length}件）`}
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
                                    onClick={() => animateTo(focusIdRef.current, p.depth)}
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
                                onClick={() => animateTo(focusIdRef.current, 0)}
                                className="h-7 px-2.5 rounded-md border border-border bg-background hover:bg-accent hover:text-accent-foreground hover:border-primary/40 text-[10px] font-bold cursor-pointer whitespace-nowrap transition-colors"
                            >
                                全体俯瞰へ
                            </button>
                        )}
                    </div>
                </header>

                {/* メイン領域: 全面フィッシュアイキャンバス + 右端 Z軸スライダー */}
                <div className="flex-1 min-h-0 flex flex-row relative overflow-hidden">
                    <div
                        ref={vpRef}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerUp}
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
                                const remaining = Math.max(0, g.articles.length - count)
                                const { titleFs: focusTitleFs, badgeFs: focusBadgeFs, barH: focusBarH } = computeFocusHeaderMetrics(w, h)
                                return (
                                    <div key={`focus-group-${g.id}`}>
                                        <div
                                            data-genre={g.id}
                                            style={{ left: x, top: y, width: w, height: h, borderColor: g.color, backgroundColor: `${g.color}12` }}
                                            className="absolute rounded-[13px] border-2 overflow-hidden shadow-[0_8px_26px_rgba(14,24,20,0.14)] z-[6] pointer-events-none"
                                        >
                                            <div
                                                style={{ backgroundColor: g.color, height: focusBarH }}
                                                className="px-3.5 flex items-center justify-between gap-2 pointer-events-auto text-white"
                                            >
                                                <span style={{ fontSize: focusTitleFs }} className="font-black truncate tracking-[0.01em]">
                                                    {g.name}（フォーカス拡大中）
                                                </span>
                                                <span
                                                    style={{ fontSize: focusBadgeFs }}
                                                    className="font-extrabold text-white bg-white/20 px-2.5 py-0.5 rounded-full border border-white/25 tnum shrink-0"
                                                >
                                                    {count}/{g.articles.length}件{remaining > 0 ? ` · ズームで+${remaining}` : ' · 全展開'}
                                                </span>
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
                                            const isNew = newIds.has(c.article.id)
                                            const thumb = layoutInfo.thumbByArticle.get(c.article.id) ?? null

                                            const cs = Math.sqrt(cArea)
                                            const cBig = cArea > 50000
                                            const titleFs = isLead
                                                ? clampNum(Math.round(cs * 0.062 * 2) / 2, 12, 22)
                                                : (cw < 94 ? 9.5 : clampNum(Math.round(cs * 0.054 * 2) / 2, 10.5, 18.5))
                                            const sumFs = cw < 105 ? 8.5 : clampNum(Math.round(cs * 0.042 * 2) / 2, 9.5, 13.5)
                                            const metaFs = clampNum(Math.round(cs * 0.036 * 2) / 2, 8.5, 11.5)
                                            const summary = stripHtml(c.article.summary).slice(0, 120)
                                            const showSum = ch >= 110 && cw >= 95 && !!summary
                                            const nut = sumNutrients(c.article)
                                            const hasNutri = nut.fact > 0 || nut.context > 0 || nut.perspective > 0
                                            const showNutriFooter = hasNutri && cw >= 130
                                            const srcLabel = cleanSourceName(c.article)
                                            const timeLabel = cw > 110 ? formatTimeShort(c.article.published || c.article.collected_at) : ''
                                            const clampSmallTitle = ch < 105 && !thumb

                                            const cardBorder = isLead
                                                ? g.kind === 'seren'
                                                    ? 'border border-[#DADCD5] bg-[#FCFAFF]'
                                                    : 'border border-[#DADCD5] bg-white'
                                                : isRel
                                                    ? 'border border-[#C8DDFC] bg-[#F8FBFF]'
                                                    : 'border border-[#DADCD5] bg-white'
                                            const fadeFromCls = isLead && g.kind === 'seren'
                                                ? 'from-[#FCFAFF]'
                                                : isRel
                                                    ? 'from-[#F8FBFF]'
                                                    : 'from-white'
                                            const cardAccentStyle: React.CSSProperties = isLead
                                                ? { borderTopColor: g.color, borderTopWidth: 3 }
                                                : !isRel
                                                    ? { borderLeftColor: g.color, borderLeftWidth: 3 }
                                                    : {}

                                            return (
                                                <article
                                                    key={c.article.id}
                                                    data-genre={g.id}
                                                    onClick={() => handleArticleTap(c.article.id)}
                                                    style={{ left: cx, top: cy, width: cw, height: ch, zIndex: isLead ? 9 : 8, ...cardAccentStyle }}
                                                    className={`absolute rounded-[9px] ${cBig ? 'px-3 py-2.5' : 'px-2 py-1.5'} flex flex-col overflow-hidden cursor-pointer shadow-[0_1.5px_5px_rgba(0,0,0,0.045)] hover:border-[#0E9F6E] hover:shadow-[0_6px_16px_rgba(14,159,110,0.2)] hover:!z-20 transition-[border-color,box-shadow] ${cardBorder} ${isNew ? 'animate-in fade-in zoom-in-95 duration-200' : ''}`}
                                                >
                                                    <div className="flex items-center gap-1 mb-1 flex-wrap shrink-0">
                                                        {isLead ? (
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
                                                            {showNutriFooter && srcLabel && cw > 210 && (
                                                                <span className="truncate max-w-[96px]">{srcLabel}</span>
                                                            )}
                                                            {timeLabel && <span>{timeLabel}</span>}
                                                            {isLead && remaining > 0 && cw > 155 && (
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation()
                                                                        animateTo(g.id, Math.min(1, targetDepthRef.current + 0.24))
                                                                    }}
                                                                    style={{ fontSize: metaFs }}
                                                                    className="font-extrabold text-[#1D4ED8] bg-[#EFF6FF] border border-[#DBEAFE] px-1.5 py-0.5 rounded hover:bg-[#DBEAFE] cursor-pointer whitespace-nowrap"
                                                                >
                                                                    +{remaining}件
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
                                const maxByH = h * 0.44
                                const maxByW = availW / (charCount * 1.05)
                                const tabFs = clampNum(Math.round(Math.min(maxByH, maxByW) * 2) / 2, 11.5, 18)
                                const pillFs = clampNum(Math.round((tabFs - 3.5) * 2) / 2, 10, 12.5)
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
                                const tabFs = isShortLabel
                                    ? clampNum(Math.round(Math.min((w - 14) / (label.length * 1.05), 17.5) * 2) / 2, 13, 17.5)
                                    : clampNum(Math.round(Math.min(w * 0.34, (h - (showVertCount ? 56 : 24)) / (label.length * 1.05)) * 2) / 2, 12.5, 17)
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
                                                style={{ fontSize: 10 }}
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
                            const titleFs = isNarrow ? clampNum(s * 0.068, 9, 11.5) : clampNum(Math.round(s * 0.044 * 2) / 2, 10, 22)
                            const genreFs = isNarrow
                                ? 11
                                : clampNum(Math.round(Math.max(s * 0.036, w >= 260 ? 12.5 : 11.5) * 2) / 2, 11.5, 15.5)
                            const sumFs = isNarrow ? 8.2 : clampNum(Math.round(s * 0.027 * 2) / 2, 9.2, 13.5)
                            const subFs = clampNum(Math.round(s * 0.026 * 2) / 2, 9, 13)
                            const metaFs = clampNum(Math.round(s * 0.023 * 2) / 2, 8, 11.5)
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
                            const showNutriFooter = !isZoomed && hasNutri && w >= 196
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
                                const exTitleFs = clampNum(Math.round(titleFs * 0.76 * 2) / 2, 11.5, 16)
                                const exSumFs = clampNum(Math.round(sumFs * 0.9 * 2) / 2, 9.8, 12.2)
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
                            const subDotSize = clampNum(Math.round(subFs * 0.52 * 2) / 2, 5.5, 7)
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
                                                style={{ fontSize: Math.max(9.5, metaFs) }}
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
                            onClick={() => animateTo(focusIdRef.current, targetDepthRef.current + 0.2)}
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
                                onChange={(e) => setDepthImmediate(focusIdRef.current, Number(e.target.value) / 100)}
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
                            onClick={() => animateTo(focusIdRef.current, targetDepthRef.current - 0.2)}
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
