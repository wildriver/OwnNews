'use client'

// フィッシュアイ 3D ニュース地図（Focus + Context Treemap）。
// 画面幅・縦横比に合わせて上下左右の余白ゼロで全面充填し、
// 注目した1ジャンルだけを固定BSPツリー上で膨張させて記事を1枚ずつ段階増殖させる。
// 周辺ジャンルは最小枠を保証した1枚タイル/リボンとして周囲に残り続ける。

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { PackArticle } from '@/lib/client/types'
import {
    MapGenreNode,
    MapArticleItem,
    MapRelTag,
    BspNode,
    buildNewsMapGenres,
    buildSquarifyTree,
    calcTargetWeights,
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

export function FisheyeNewsMap({
    articles,
    userVector,
    filterStrength,
    seenIds,
    dismissedIds,
    headerLeft,
}: FisheyeNewsMapProps) {
    const vpRef = useRef<HTMLDivElement>(null)
    const [vpSize, setVpSize] = useState({ w: 0, h: 0 })
    const [focusId, setFocusId] = useState<string | null>(null)
    const [depth, setDepth] = useState(0)
    const [curWeights, setCurWeights] = useState<Record<string, number>>({})
    const [modalArticleId, setModalArticleId] = useState<string | null>(null)
    const [newIds, setNewIds] = useState<Set<string>>(() => new Set())

    const animRef = useRef<number | null>(null)
    const targetDepthRef = useRef(0)
    const depthRef = useRef(0)
    const focusIdRef = useRef<string | null>(null)
    const weightsRef = useRef<Record<string, number>>({})
    const prevVisibleIdsRef = useRef<Set<string>>(new Set())
    const lastFocusCountRef = useRef(1)
    const dragStartRef = useRef<{ x: number; y: number } | null>(null)
    const dragMovedRef = useRef(0)
    const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
    const pinchRef = useRef<{ dist: number; genreId: string | null } | null>(null)

    const genres = useMemo(
        () => buildNewsMapGenres(articles, userVector, filterStrength, seenIds, dismissedIds, 10),
        [articles, userVector, filterStrength, seenIds, dismissedIds]
    )

    const genreKey = useMemo(() => genres.map(g => g.id).join('|'), [genres])

    // ジャンル集合が変化したとき、フォーカスと重みを安全に初期化
    useEffect(() => {
        if (genres.length === 0) {
            focusIdRef.current = null
            setFocusId(null)
            return
        }
        const exists = focusIdRef.current && genres.some(g => g.id === focusIdRef.current)
        const nextFocus = exists ? focusIdRef.current! : genres[0].id
        focusIdRef.current = nextFocus
        setFocusId(nextFocus)
        const nextW = calcTargetWeights(genres, nextFocus, depthRef.current)
        weightsRef.current = nextW
        setCurWeights(nextW)
    }, [genreKey, genres])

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
            const targetW = calcTargetWeights(genres, focusIdRef.current, targetDepthRef.current)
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
    }, [genres, stopAnim])

    const setDepthImmediate = useCallback((nextFocusId: string | null, nextDepth: number) => {
        stopAnim()
        const clamped = Math.max(0, Math.min(1, nextDepth))
        if (nextFocusId) {
            focusIdRef.current = nextFocusId
            setFocusId(nextFocusId)
        }
        depthRef.current = clamped
        targetDepthRef.current = clamped
        const nextW = calcTargetWeights(genres, focusIdRef.current, clamped)
        weightsRef.current = nextW
        setDepth(clamped)
        setCurWeights(nextW)
    }, [genres, stopAnim])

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

    // 表示中カード ID を算出し、新規出現カードとハプティクス発火を検知
    const layoutInfo = useMemo(() => {
        const gap = 5
        let focusArticleCount = 1
        const nextIds = new Set<string>()
        const innerByGenre = new Map<string, ReturnType<typeof computeInnerTreemap<MapArticleItem>>>()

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
                const topOff = 27
                const ix = x + iPad
                const iy = y + topOff
                const iw = Math.max(48, w - iPad * 2)
                const ih = Math.max(48, h - topOff - iPad)
                const items = r.genre.articles.slice(0, count)
                const cardRects = computeInnerTreemap(items, ix, iy, iw, ih)
                innerByGenre.set(r.genre.id, cardRects)
                for (const c of cardRects) nextIds.add(c.article.id)
            } else if (r.genre.articles[0]) {
                nextIds.add(r.genre.articles[0].article.id)
            }
        }
        return { focusArticleCount, nextIds, innerByGenre }
    }, [rects, isZoomed, focusId, depth])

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

        if (isZoomed && layoutInfo.focusArticleCount !== lastFocusCountRef.current) {
            triggerHaptic('selection')
        }
        lastFocusCountRef.current = layoutInfo.focusArticleCount
    }, [layoutInfo.nextIds, layoutInfo.focusArticleCount, isZoomed])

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
                            className={`hidden sm:inline-flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap truncate ${
                                !isZoomed
                                    ? 'bg-secondary text-secondary-foreground'
                                    : focusedGenre?.kind === 'in'
                                        ? 'bg-[#E6F5EE] text-[#0B7A55]'
                                        : focusedGenre?.kind === 'seren'
                                            ? 'bg-[#EDE9FE] text-[#6D28D9]'
                                            : 'bg-[#FEF3C7] text-[#B45309]'
                            }`}
                        >
                            {isZoomed && focusedGenre && (
                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: focusedGenre.color }} />
                            )}
                            {!isZoomed || !focusedGenre
                                ? '全体俯瞰 · ジャンルを選んでズーム'
                                : `${focusedGenre.name} 拡大中（${layoutInfo.focusArticleCount}/${focusedGenre.articles.length}件）`}
                        </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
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
                                const zoneBorder =
                                    g.kind === 'in'
                                        ? 'border-2 border-[#0E9F6E] bg-[#0E9F6E]/[0.07]'
                                        : g.kind === 'seren'
                                            ? 'border-2 border-[#7C3AED] bg-[#7C3AED]/[0.07]'
                                            : 'border-2 border-[#D97706] bg-[#D97706]/[0.07]'

                                return (
                                    <div key={`focus-group-${g.id}`}>
                                        <div
                                            data-genre={g.id}
                                            style={{ left: x, top: y, width: w, height: h }}
                                            className={`absolute rounded-[13px] shadow-[0_8px_26px_rgba(14,24,20,0.14)] z-[6] pointer-events-none ${zoneBorder}`}
                                        >
                                            <div className="absolute top-1 left-2.5 right-2.5 h-5 flex items-center justify-between gap-2 pointer-events-auto">
                                                <span className="text-[10.5px] font-black text-[#141715] inline-flex items-center gap-1.5 truncate">
                                                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                                                    {g.name}（フォーカス拡大中）
                                                </span>
                                                <span className="text-[8.5px] font-extrabold text-[#36413C] bg-white/90 px-1.5 py-0.5 rounded-full border border-black/5 tnum shrink-0">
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

                                            const titleFs = isLead ? (cArea > 26000 ? 12 : 10.6) : (cw < 92 ? 9 : cArea > 22000 ? 10.4 : 9.6)
                                            const maxTitleLines = ch < 86 ? 2 : (cw < 105 && ch >= 135 ? 4 : 3)
                                            const charsPerLine = Math.max(5, Math.floor((cw - 16) / (titleFs * 1.02)))
                                            const estTitleLines = Math.min(maxTitleLines, Math.max(1, Math.ceil(c.article.title.length / charsPerLine)))
                                            const usedH = 12 + 18 + 16 + estTitleLines * (titleFs * 1.34) + 5
                                            const remH = ch - usedH
                                            const sumFs = cw < 105 ? 8.2 : 8.7
                                            const sumLineH = sumFs * 1.44
                                            const summary = stripHtml(c.article.summary).slice(0, 120)
                                            const fitSumLines = cw >= 58 && summary ? Math.min(4, Math.floor((remH - 4) / sumLineH)) : 0
                                            const showSum = fitSumLines >= 1
                                            const afterSumH = remH - (showSum ? fitSumLines * sumLineH + 4 : 0)
                                            const nut = sumNutrients(c.article)
                                            const showNutri = afterSumH >= 18 && cw >= 148 && (nut.fact > 0 || nut.context > 0 || nut.perspective > 0)

                                            const cardBorder = isLead
                                                ? g.kind === 'in'
                                                    ? 'border border-[#DADCD5] border-t-[3px] border-t-[#0E9F6E] bg-white'
                                                    : g.kind === 'seren'
                                                        ? 'border border-[#DADCD5] border-t-[3px] border-t-[#7C3AED] bg-[#FCFAFF]'
                                                        : 'border border-[#DADCD5] border-t-[3px] border-t-[#D97706] bg-white'
                                                : isRel
                                                    ? 'border border-[#C8DDFC] bg-[#F8FBFF]'
                                                    : g.kind === 'in'
                                                        ? 'border border-[#DADCD5] border-l-[2.5px] border-l-[#0E9F6E] bg-white'
                                                        : g.kind === 'seren'
                                                            ? 'border border-[#DADCD5] border-l-[2.5px] border-l-[#7C3AED] bg-white'
                                                            : 'border border-[#DADCD5] border-l-[2.5px] border-l-[#D97706] bg-white'

                                            return (
                                                <article
                                                    key={c.article.id}
                                                    data-genre={g.id}
                                                    onClick={() => handleArticleTap(c.article.id)}
                                                    style={{ left: cx, top: cy, width: cw, height: ch, zIndex: isLead ? 9 : 8 }}
                                                    className={`absolute rounded-[9px] px-2 py-1.5 flex flex-col overflow-hidden cursor-pointer shadow-[0_1.5px_5px_rgba(0,0,0,0.045)] hover:border-[#0E9F6E] hover:shadow-[0_6px_16px_rgba(14,159,110,0.2)] hover:!z-20 transition-[border-color,box-shadow] ${cardBorder} ${isNew ? 'animate-in fade-in zoom-in-95 duration-200' : ''}`}
                                                >
                                                    <div className="flex items-center gap-1 mb-0.5 flex-wrap shrink-0">
                                                        {isLead ? (
                                                            <>
                                                                <span className={`text-[7.6px] font-extrabold px-1.5 leading-[13.5px] rounded-[3.5px] ${
                                                                    g.kind === 'in'
                                                                        ? 'bg-[#0E9F6E] text-white'
                                                                        : g.kind === 'seren'
                                                                            ? 'bg-[#EDE9FE] text-[#6D28D9]'
                                                                            : 'bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309]'
                                                                }`}>
                                                                    {g.kind === 'in'
                                                                        ? (userVector ? `★ ${c.matchPct}%` : '注目')
                                                                        : g.kind === 'seren' ? '偏食予防' : 'バブル外'}
                                                                </span>
                                                                {cw > 135 && c.papers > 1 && (
                                                                    <span className="text-[7.4px] font-bold px-1 leading-[13px] rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : isRel && c.tag ? (
                                                            <>
                                                                <span className={`text-[7.4px] font-extrabold px-1 leading-[13px] rounded-[3px] ${REL_TAG_STYLE[c.tag]}`}>
                                                                    {c.tag}
                                                                </span>
                                                                {cw > 140 && (
                                                                    <span className="text-[7.4px] font-bold px-1 leading-[13px] rounded-[3px] bg-[#EDF3F0] text-[#365044]">
                                                                        {displayGenreName(g.name, true)}
                                                                    </span>
                                                                )}
                                                            </>
                                                        ) : (
                                                            <>
                                                                <span className="text-[7.4px] font-bold px-1 leading-[13px] rounded-[3px] bg-[#EDF3F0] text-[#365044]">
                                                                    {displayGenreName(g.name, true)}
                                                                </span>
                                                                {c.papers > 1 && cw > 135 && (
                                                                    <span className="text-[7.4px] font-bold px-1 leading-[13px] rounded-[3px] bg-[#EDF3F0] text-[#365044] tnum">
                                                                        {c.papers}紙
                                                                    </span>
                                                                )}
                                                            </>
                                                        )}
                                                    </div>

                                                    <h4
                                                        className={`m-0 text-[#141715] leading-[1.33] shrink-0 overflow-hidden ${isLead ? 'font-extrabold' : 'font-bold'}`}
                                                        style={{
                                                            fontSize: titleFs,
                                                            marginBottom: showSum ? 3 : 1,
                                                            display: '-webkit-box',
                                                            WebkitLineClamp: maxTitleLines,
                                                            WebkitBoxOrient: 'vertical',
                                                        }}
                                                    >
                                                        {c.article.title}
                                                    </h4>

                                                    {showSum && (
                                                        <p
                                                            className="m-0 text-[#525A55] leading-[1.43] min-h-0 overflow-hidden"
                                                            style={{
                                                                fontSize: sumFs,
                                                                display: '-webkit-box',
                                                                WebkitLineClamp: fitSumLines,
                                                                WebkitBoxOrient: 'vertical',
                                                            }}
                                                        >
                                                            {summary}
                                                        </p>
                                                    )}

                                                    {showNutri && (
                                                        <div className="flex gap-1.5 mt-1 text-[7.8px] text-[#66706B] tnum shrink-0 flex-wrap">
                                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />事実 {nut.fact}</span>
                                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block" />背景 {nut.context}</span>
                                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-violet-500 inline-block" />視点 {nut.perspective}</span>
                                                        </div>
                                                    )}

                                                    <div className="mt-auto pt-0.5 text-[7.8px] text-[#6E7672] flex items-center justify-between gap-1 tnum shrink-0">
                                                        <span className="truncate">
                                                            {sourceNameOf(c.article)}{cw > 125 ? ` ${formatTimeShort(c.article.published || c.article.collected_at)}` : ''}
                                                        </span>
                                                        {isLead && remaining > 0 && cw > 155 && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    animateTo(g.id, Math.min(1, targetDepthRef.current + 0.24))
                                                                }}
                                                                className="text-[7.8px] font-extrabold text-[#1D4ED8] bg-[#EFF6FF] border border-[#DBEAFE] px-1 py-px rounded hover:bg-[#DBEAFE] cursor-pointer whitespace-nowrap"
                                                            >
                                                                +{remaining}件
                                                            </button>
                                                        )}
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
                            const dimmedCls = isZoomed ? 'bg-[#F6F7F4] border-[#D2D6CE] hover:bg-white' : 'bg-white border-[#D7DBD3] hover:bg-[#FAFDFA]'
                            const kindEdge =
                                g.kind === 'in'
                                    ? 'border-t-[3px] border-t-[#0E9F6E]'
                                    : g.kind === 'seren'
                                        ? 'border-[1.5px] border-dashed border-[#A78BFA] bg-[#FBF9FF]'
                                        : 'border-t-[3px] border-t-[#D97706]'

                            // パターン1: 横長リボン
                            if (h < 56 && w >= 125) {
                                const ribbonEdge =
                                    g.kind === 'in'
                                        ? 'border-l-[3px] border-l-[#0E9F6E]'
                                        : g.kind === 'seren'
                                            ? 'border-l-[3px] border-l-[#7C3AED] border-dashed'
                                            : 'border-l-[3px] border-l-[#D97706]'
                                return (
                                    <article
                                        key={g.id}
                                        data-genre={g.id}
                                        onClick={() => handleContextTileTap(g.id)}
                                        style={{ left: x, top: y, width: w, height: h }}
                                        title={`${g.name}へフォーカス移動`}
                                        className={`absolute rounded-[9px] border px-2 flex items-center gap-1.5 overflow-hidden cursor-pointer hover:border-[#0E9F6E] hover:shadow-[0_5px_15px_rgba(14,159,110,0.16)] hover:z-10 transition-[border-color,box-shadow,background-color] ${dimmedCls} ${ribbonEdge}`}
                                    >
                                        <span className="inline-flex items-center gap-1 text-[9.2px] font-black text-[#141715] shrink-0 whitespace-nowrap">
                                            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: g.color }} />
                                            {g.name}
                                        </span>
                                        <span className="text-[8.8px] font-bold text-[#47524C] truncate flex-1">{hero.article.title}</span>
                                        <span className={`text-[7.5px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0 ${
                                            g.kind === 'in' ? 'bg-[#E6F5EE] text-[#0B7A55]' : g.kind === 'seren' ? 'bg-[#EDE9FE] text-[#6D28D9]' : 'bg-[#FEF3C7] text-[#B45309]'
                                        }`}>
                                            切替
                                        </span>
                                    </article>
                                )
                            }

                            // パターン2: 極小コンパクトチップ
                            if (h < 74) {
                                return (
                                    <article
                                        key={g.id}
                                        data-genre={g.id}
                                        onClick={() => handleContextTileTap(g.id)}
                                        style={{ left: x, top: y, width: w, height: h }}
                                        title={`${g.name}へフォーカス移動`}
                                        className={`absolute rounded-[9px] border px-1 py-0.5 flex flex-col items-center justify-center text-center overflow-hidden cursor-pointer hover:border-[#0E9F6E] hover:z-10 transition-[border-color,box-shadow,background-color] ${dimmedCls} ${kindEdge}`}
                                    >
                                        <span className="inline-flex items-center gap-1 font-black text-[#141715] whitespace-nowrap truncate max-w-full" style={{ fontSize: w < 74 ? 8.2 : 9 }}>
                                            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                                            {displayGenreName(g.name, true)}
                                        </span>
                                    </article>
                                )
                            }

                            // パターン3: 標準〜大サイズ / 縦長1枚タイル
                            const isNarrow = w < 90
                            const isBig = area > 42000
                            const isMed = area > 22000
                            const titleFs = isBig ? 13.4 : isMed ? 11.4 : isNarrow ? 8.8 : area > 12000 ? 10 : 9.2
                            const genreFs = isBig ? 11.2 : isMed ? 10.2 : isNarrow ? 8.5 : 9.1
                            const showPill = w >= 122 && (!isZoomed || w >= 132)
                            const maxTitleLines = h < 94 ? 2 : isNarrow ? (h > 140 ? 4 : 3) : 3
                            const padX = isNarrow ? 12 : 16
                            const charsPerLine = Math.max(4, Math.floor((w - padX) / (titleFs * 1.02)))
                            const estLines = Math.min(maxTitleLines, Math.max(1, Math.ceil(hero.article.title.length / charsPerLine)))
                            const showFoot = h >= 88
                            const usedH = 14 + 17 + (showFoot ? 17 : 0) + estLines * (titleFs * 1.33) + 4
                            const remH = h - usedH
                            const sumFs = isNarrow ? 7.9 : w < 120 ? 8.4 : 9.1
                            const maxSumCap = h >= 210 ? 5 : 3
                            const summary = stripHtml(hero.article.summary).slice(0, 120)
                            const fitSumLines = w >= 56 && summary ? Math.min(maxSumCap, Math.floor((remH - 4) / (sumFs * 1.44))) : 0
                            const showSummary = fitSumLines >= 1
                            const afterSum = remH - (showSummary ? fitSumLines * (sumFs * 1.44) + 4 : 0)
                            const showSubs = afterSum >= 46 && w >= 94 && g.articles.length > 1
                            const nut = sumNutrients(hero.article)
                            const showNutri = !isZoomed && afterSum >= 96 && w >= 196 && (nut.fact > 0 || nut.context > 0 || nut.perspective > 0)
                            const showZoomChip = w >= 140 && h >= 98

                            return (
                                <article
                                    key={g.id}
                                    data-genre={g.id}
                                    onClick={() => handleContextTileTap(g.id)}
                                    style={{ left: x, top: y, width: w, height: h }}
                                    className={`absolute rounded-[9px] border ${isNarrow ? 'p-1.5' : 'px-2.5 py-2'} flex flex-col overflow-hidden cursor-pointer hover:border-[#0E9F6E] hover:shadow-[0_5px_15px_rgba(14,159,110,0.16)] hover:z-10 transition-[border-color,box-shadow,background-color] ${dimmedCls} ${kindEdge}`}
                                >
                                    <div className="flex items-center justify-between gap-1 mb-1 shrink-0">
                                        <span className="inline-flex items-center gap-1 font-black text-[#141715] truncate" style={{ fontSize: genreFs }}>
                                            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                                            {displayGenreName(g.name, isNarrow)}
                                        </span>
                                        {showPill && (
                                            <span className={`text-[7.5px] font-extrabold px-1.5 py-0.5 rounded-full shrink-0 whitespace-nowrap ${
                                                g.kind === 'in' ? 'bg-[#E6F5EE] text-[#0B7A55]' : g.kind === 'seren' ? 'bg-[#EDE9FE] text-[#6D28D9]' : 'bg-[#FEF3C7] text-[#B45309]'
                                            }`}>
                                                {g.shareLabel}
                                            </span>
                                        )}
                                    </div>

                                    <h3
                                        className="m-0 font-extrabold text-[#141715] leading-[1.32] shrink-0 overflow-hidden"
                                        style={{
                                            fontSize: titleFs,
                                            marginBottom: showSummary ? 3 : 1,
                                            display: '-webkit-box',
                                            WebkitLineClamp: maxTitleLines,
                                            WebkitBoxOrient: 'vertical',
                                        }}
                                    >
                                        {hero.article.title}
                                    </h3>

                                    {showSummary && (
                                        <p
                                            className="m-0 text-[#555D58] leading-[1.43] min-h-0 overflow-hidden"
                                            style={{
                                                fontSize: sumFs,
                                                display: '-webkit-box',
                                                WebkitLineClamp: fitSumLines,
                                                WebkitBoxOrient: 'vertical',
                                            }}
                                        >
                                            {summary}
                                        </p>
                                    )}

                                    {showSubs && (
                                        <div className="mt-1.5 pt-1.5 border-t border-[#E9ECE7] flex flex-col gap-1 overflow-hidden">
                                            {g.articles.slice(1, afterSum > 78 ? 4 : 3).map(s => (
                                                <div key={s.article.id} className="text-[8.8px] font-bold text-[#4A544F] truncate">
                                                    · {s.article.title}
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    {showNutri && (
                                        <div className="flex gap-1.5 mt-1.5 text-[7.8px] text-[#66706B] tnum shrink-0 flex-wrap">
                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />事実 {nut.fact}</span>
                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block" />背景 {nut.context}</span>
                                            <span className="inline-flex items-center gap-0.5"><i className="w-1.5 h-1.5 rounded-full bg-violet-500 inline-block" />視点 {nut.perspective}</span>
                                        </div>
                                    )}

                                    {showFoot && (
                                        <div className="mt-auto pt-1 flex items-center justify-between gap-1 text-[7.8px] text-[#707874] tnum shrink-0">
                                            <span className="truncate">
                                                {sourceNameOf(hero.article)}{w > 175 && hero.papers > 1 ? ` · ${hero.papers}紙` : ''}
                                            </span>
                                            {showZoomChip && (
                                                <span className="text-[7.8px] font-extrabold text-[#1D4ED8] bg-[#EFF6FF] border border-[#DBEAFE] px-1.5 py-px rounded shrink-0 whitespace-nowrap">
                                                    {isZoomed ? 'ここへ切替' : `🔎 +${Math.max(0, g.articles.length - 1)}件`}
                                                </span>
                                            )}
                                        </div>
                                    )}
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
