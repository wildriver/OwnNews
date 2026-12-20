// フィッシュアイ 3D ニュース地図（Focus + Context Treemap）用純粋ロジック。
// DOM 非依存・Edge/ブラウザ両対応。既存 PackArticle の 1024次元埋め込み・
// 閲覧数・リアクション・栄養素スコアのみを使い、バックエンド変更ゼロで動作する。

import { PackArticle } from './types'
import { BUBBLE_THRESHOLD, GROUPING_THRESHOLD, decodeEmb, cosine } from './engine'

export type MapGenreKind = 'in' | 'out' | 'seren'
export type MapArticleTier = 'lead' | 'sub' | 'rel'
export type MapRelTag = '他紙' | '背景' | '別視点' | '続報' | '関連'

export interface MapArticleItem {
    article: PackArticle
    tier: MapArticleTier
    matchPct: number
    papers: number
    tag?: MapRelTag
    simToLead: number
    social: number
    weight: number
}

export interface MapGenreNode {
    id: string
    name: string
    kind: MapGenreKind
    color: string
    weight: number
    shareLabel: string
    totalUnread: number
    articles: MapArticleItem[]
}

export type BspNode =
    | { type: 'leaf'; genre: MapGenreNode }
    | { type: 'strip'; dir: 'row' | 'col'; children: { type: 'leaf'; genre: MapGenreNode }[] }
    | { type: 'split'; dir: 'row' | 'col'; a: BspNode; b: BspNode }

export interface GenreRect {
    genre: MapGenreNode
    rx: number
    ry: number
    rw: number
    rh: number
}

export type InnerCardRect<T> = T & {
    rx: number
    ry: number
    rw: number
    rh: number
}

const MAX_ARTICLES_PER_GENRE = 48
const MAX_SUB_TOPICS = 3
const MIN_GENRE_WEIGHT = 5.5
const MAX_GENRE_WEIGHT = 26
const SERENDIPITY_ID = '__serendipity__'
const COMFORT_MAX_CARD_AREA = 48000

function primaryCat(a: PackArticle): string {
    const cats = (a.category || '').split(',').map(c => c.trim()).filter(Boolean)
    return cats.find(c => c !== 'その他') || cats[0] || 'その他'
}

function socialScore(a: PackArticle): number {
    const reacts = a.reactions ? Object.values(a.reactions).reduce((s, n) => s + n, 0) : 0
    return (a.views ?? 0) + reacts * 3
}

function recencyBonus(a: PackArticle, newestMs: number): number {
    const t = Date.parse(a.collected_at || a.published || '')
    if (!Number.isFinite(t) || newestMs <= 0) return 0
    const ageHours = Math.max(0, (newestMs - t) / 3600000)
    return Math.max(0, 1 - ageHours / 72)
}

function classifyRelTag(a: PackArticle, simToLead: number): MapRelTag {
    if (simToLead >= GROUPING_THRESHOLD) return '他紙'
    if ((a.context_score ?? 0) >= 70) return '背景'
    if ((a.perspective_score ?? 0) >= 70) return '別視点'
    if ((a.immediacy_score ?? 0) >= 75) return '続報'
    return '関連'
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v))
}

export const GENRE_COLOR_MAP: Record<string, string> = {
    'IT': '#0E9F6E',
    '政治': '#DC2626',
    '経済': '#D97706',
    '国際': '#2563EB',
    '社会': '#EA580C',
    'スポーツ': '#0D9488',
    'エンターテイメント': '#9333EA',
    'サイエンス': '#0891B2',
    '地方・地域': '#558B2F',
    '中国・韓国': '#DB2777',
    '訃報・人事': '#475569',
    'その他': '#64748B',
}

const SERENDIPITY_COLOR = '#4F46E5'
const FALLBACK_PALETTE = ['#0E9F6E', '#2563EB', '#D97706', '#9333EA', '#0891B2', '#DC2626', '#558B2F', '#DB2777']

function genreColorForCategory(category: string, kind: MapGenreKind): string {
    if (kind === 'seren') return SERENDIPITY_COLOR
    const mapped = GENRE_COLOR_MAP[category]
    if (mapped) return mapped
    let hash = 0
    for (let i = 0; i < category.length; i++) {
        hash = (hash * 31 + category.charCodeAt(i)) >>> 0
    }
    return FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length]
}

/**
 * 未読・非除外の PackArticle 群から、フィッシュアイ 3D ニュース地図のノード列を生成する。
 * - 重みは filterStrength（視野の広さ）に応じて「関心スコア」と「世間注目×記事量」をブレンド。
 * - 常に末尾に 🎲 偏食予防（セレンディピティ）枠を1つ追加し、固定人気順への偏りを防ぐ。
 */
export function buildNewsMapGenres(
    articles: PackArticle[],
    userVector: number[] | null,
    filterStrength: number,
    seenIds: Set<string>,
    dismissedIds: Set<string>,
    maxGenres = 10
): MapGenreNode[] {
    const candidates = articles.filter(a => !seenIds.has(a.id) && !dismissedIds.has(a.id))
    if (candidates.length === 0) return []

    let newestMs = 0
    for (const a of candidates) {
        const t = Date.parse(a.collected_at || a.published || '')
        if (Number.isFinite(t) && t > newestMs) newestMs = t
    }

    const embMap = new Map<string, Float32Array>()
    const getEmb = (a: PackArticle): Float32Array | null => {
        if (!a.emb) return null
        let vec = embMap.get(a.id)
        if (!vec) {
            vec = decodeEmb(a.emb)
            embMap.set(a.id, vec)
        }
        return vec
    }

    const buckets = new Map<string, PackArticle[]>()
    for (const a of candidates) {
        const cat = primaryCat(a)
        const arr = buckets.get(cat)
        if (arr) arr.push(a)
        else buckets.set(cat, [a])
    }

    interface DraftGenre {
        id: string
        name: string
        items: PackArticle[]
        interestRaw: number
        socialRaw: number
        topSim: number
        meanSim: number
        lead: PackArticle
        leadSim: number
    }

    const drafts: DraftGenre[] = []
    let maxSocialTotal = 1
    let maxVolume = 1
    let totalInterestSum = 0

    for (const [cat, items] of buckets) {
        if (items.length === 0) continue

        let bestLead = items[0]
        let bestLeadScore = -Infinity
        let bestLeadSim = 0
        let topSim = 0
        let simSum = 0
        let simCount = 0
        let socialTotal = 0

        for (const a of items) {
            const soc = socialScore(a)
            socialTotal += soc
            let sim = 0
            if (userVector) {
                const e = getEmb(a)
                if (e) {
                    sim = Math.max(0, cosine(userVector, e))
                    simSum += sim
                    simCount++
                    if (sim > topSim) topSim = sim
                }
            }
            const rec = recencyBonus(a, newestMs)
            const socNorm = Math.log1p(soc) * 0.12
            const score = userVector ? sim * 1.35 + socNorm + rec * 0.25 : socNorm + rec
            if (score > bestLeadScore) {
                bestLeadScore = score
                bestLead = a
                bestLeadSim = sim
            }
        }

        const meanSim = simCount > 0 ? simSum / simCount : 0
        const interestRaw = simCount > 0 ? topSim * 0.6 + meanSim * 0.4 : 0
        totalInterestSum += interestRaw
        if (cat !== 'その他') {
            if (socialTotal + items.length > maxSocialTotal) maxSocialTotal = socialTotal + items.length
            if (items.length > maxVolume) maxVolume = items.length
        }

        drafts.push({
            id: cat,
            name: cat,
            items,
            interestRaw,
            socialRaw: socialTotal + items.length,
            topSim,
            meanSim,
            lead: bestLead,
            leadSim: bestLeadSim,
        })
    }

    const nonOtherDrafts = drafts.filter(d => d.name !== 'その他')
    if (nonOtherDrafts.length === 0) {
        for (const d of drafts) {
            if (d.socialRaw > maxSocialTotal) maxSocialTotal = d.socialRaw
            if (d.items.length > maxVolume) maxVolume = d.items.length
        }
    }

    const s = clamp(filterStrength, 0, 1)
    const interestFactor = userVector && totalInterestSum > 0 ? 1 - s * 0.65 : 0
    const socialFactor = 1 - interestFactor * 0.72

    const scoredGenres = drafts.map(d => {
        const isOther = d.name === 'その他'
        const interestNorm = totalInterestSum > 0 ? d.interestRaw / (totalInterestSum / drafts.length) : 1
        const socialNorm = clamp((d.socialRaw / maxSocialTotal) * 0.65 + (d.items.length / maxVolume) * 0.35, 0, 1)
        const baseWeight =
            MIN_GENRE_WEIGHT +
            (MAX_GENRE_WEIGHT - MIN_GENRE_WEIGHT) *
            clamp((interestFactor * clamp(interestNorm * 0.52, 0, 1.15) + socialFactor * socialNorm) / (interestFactor + socialFactor || 1), 0, 1)
        const rawWeight = isOther
            ? Math.min(MIN_GENRE_WEIGHT + 3.5, Math.max(MIN_GENRE_WEIGHT, baseWeight * 0.42))
            : baseWeight

        const isIn = !!userVector && (d.topSim >= BUBBLE_THRESHOLD || d.meanSim >= BUBBLE_THRESHOLD - 0.08)
        const kind: MapGenreKind = isIn ? 'in' : 'out'
        const interestSharePct = totalInterestSum > 0 ? Math.round((d.interestRaw / totalInterestSum) * 100) : 0

        let shareLabel = '新着'
        if (isOther && kind !== 'in') {
            shareLabel = `${d.items.length}件`
        } else if (kind === 'in') {
            shareLabel = interestSharePct >= 18 ? `関心核 ${interestSharePct}%` : `関心高 ${Math.max(interestSharePct, 1)}%`
        } else if (userVector) {
            shareLabel = d.socialRaw >= maxSocialTotal * 0.65 ? '世間トップ' : interestSharePct > 0 ? `見落とし ${interestSharePct}%` : '未踏'
        } else {
            shareLabel = d.socialRaw >= maxSocialTotal * 0.65 ? '注目トップ' : `${d.items.length}件`
        }

        // 代表記事に対する類似度計算 & クラスタ報道紙数
        const leadEmb = getEmb(d.lead)
        const restScored = d.items
            .filter(a => a.id !== d.lead.id)
            .map(a => {
                const e = getEmb(a)
                const simToLead = leadEmb && e ? Math.max(0, cosine(leadEmb, e)) : 0
                const soc = socialScore(a)
                const userSim = userVector && e ? Math.max(0, cosine(userVector, e)) : 0
                const rec = recencyBonus(a, newestMs)
                return { a, simToLead, soc, userSim, rec }
            })

        const sameTopicCount = restScored.filter(x => x.simToLead >= GROUPING_THRESHOLD).length
        const papers = 1 + sameTopicCount

        // サブ主要トピック（代表記事と別話題の上位3件）
        const distinctPool = restScored
            .filter(x => x.simToLead < GROUPING_THRESHOLD)
            .sort((x, y) => {
                const sx = (userVector ? x.userSim * 1.1 : 0) + Math.log1p(x.soc) * 0.14 + x.rec * 0.25
                const sy = (userVector ? y.userSim * 1.1 : 0) + Math.log1p(y.soc) * 0.14 + y.rec * 0.25
                return sy - sx
            })
        const subs = distinctPool.slice(0, MAX_SUB_TOPICS)
        const subIdSet = new Set(subs.map(x => x.a.id))

        // 残りは lead との類似度順（埋め込み無ければ注目＋新着順）
        const relPool = restScored
            .filter(x => !subIdSet.has(x.a.id))
            .sort((x, y) => {
                if (leadEmb) {
                    const diff = y.simToLead - x.simToLead
                    if (Math.abs(diff) > 0.01) return diff
                }
                const socDiff = y.soc - x.soc
                if (socDiff !== 0) return socDiff
                return y.rec - x.rec
            })
            .slice(0, MAX_ARTICLES_PER_GENRE - 1 - subs.length)

        const leadItem: MapArticleItem = {
            article: d.lead,
            tier: 'lead',
            matchPct: userVector ? Math.round(clamp(d.leadSim, 0, 1) * 100) : Math.min(99, Math.round(50 + Math.log1p(socialScore(d.lead)) * 12)),
            papers,
            simToLead: 1,
            social: socialScore(d.lead),
            weight: 1.85,
        }

        const subItems: MapArticleItem[] = subs.map(x => ({
            article: x.a,
            tier: 'sub',
            matchPct: userVector ? Math.round(clamp(x.userSim, 0, 1) * 100) : 0,
            papers: 1 + restScored.filter(o => o.a.id !== x.a.id && getEmb(x.a) && getEmb(o.a) && cosine(getEmb(x.a)!, getEmb(o.a)!) >= GROUPING_THRESHOLD).length,
            simToLead: x.simToLead,
            social: x.soc,
            weight: 1.25,
        }))

        const relItems: MapArticleItem[] = relPool.map(x => ({
            article: x.a,
            tier: 'rel',
            matchPct: userVector ? Math.round(clamp(x.userSim, 0, 1) * 100) : 0,
            papers: 1,
            tag: classifyRelTag(x.a, x.simToLead),
            simToLead: x.simToLead,
            social: x.soc,
            weight: 1.0,
        }))

        return {
            id: d.id,
            name: d.name,
            kind,
            color: genreColorForCategory(d.name, kind),
            weight: rawWeight,
            shareLabel,
            totalUnread: d.items.length,
            articles: [leadItem, ...subItems, ...relItems],
        } as MapGenreNode
    })

    scoredGenres.sort((a, b) => b.weight - a.weight)

    const reserveSeren = scoredGenres.length >= 2
    const primarySlots = reserveSeren ? Math.max(1, maxGenres - 1) : maxGenres
    const picked = scoredGenres.slice(0, primarySlots)
    const usedLeadIds = new Set(picked.map(g => g.articles[0]?.article.id).filter(Boolean))

    // 偏食予防（セレンディピティ枠）: 選ばれていないカテゴリ＋深い層の未読から抽出
    if (reserveSeren) {
        const overflow = scoredGenres
            .slice(primarySlots)
            .flatMap(g => g.articles.map(it => it.article))
        const deepFromPicked = picked.flatMap(g => g.articles.slice(Math.min(4, g.articles.length)).map(it => it.article))
        const poolMap = new Map<string, PackArticle>()
        for (const a of [...overflow, ...deepFromPicked, ...candidates]) {
            if (!usedLeadIds.has(a.id) && !poolMap.has(a.id)) {
                poolMap.set(a.id, a)
            }
        }
        const serenPool = [...poolMap.values()]
        if (serenPool.length > 0) {
            // 注目度低め・別視点高めの記事を先頭に持ってきやすいよう決定論的シャッフル＋ソート
            const serenOrdered = serenPool.sort((a, b) => {
                const pa = (a.perspective_score ?? 50) + (a.context_score ?? 50) * 0.6 - Math.log1p(socialScore(a)) * 8
                const pb = (b.perspective_score ?? 50) + (b.context_score ?? 50) * 0.6 - Math.log1p(socialScore(b)) * 8
                return pb - pa
            }).slice(0, 24)

            const serenArticles: MapArticleItem[] = serenOrdered.map((a, idx) => ({
                article: a,
                tier: idx === 0 ? 'lead' : 'rel',
                matchPct: userVector && getEmb(a) ? Math.round(clamp(cosine(userVector, getEmb(a)!), 0, 1) * 100) : 0,
                papers: 1,
                tag: idx === 0 ? undefined : classifyRelTag(a, 0),
                simToLead: 0,
                social: socialScore(a),
                weight: idx === 0 ? 1.85 : 1.0,
            }))

            picked.push({
                id: SERENDIPITY_ID,
                name: '🎲 偏食予防',
                kind: 'seren',
                color: genreColorForCategory('🎲 偏食予防', 'seren'),
                weight: MIN_GENRE_WEIGHT,
                shareLabel: '発見',
                totalUnread: serenPool.length,
                articles: serenArticles,
            })
        }
    }

    // Squarified Treemap が最良のアスペクト比になるよう重み降順で返す
    picked.sort((a, b) => b.weight - a.weight)
    return picked
}

/** 基準レイアウトから位置がワープしない固定 BSP ツリーを構築する。 */
export function buildSquarifyTree(genres: MapGenreNode[], w: number, h: number): BspNode | null {
    if (genres.length === 0) return null
    if (genres.length === 1) return { type: 'leaf', genre: genres[0] }

    const safeW = Math.max(10, w)
    const safeH = Math.max(10, h)
    const total = genres.reduce((s, g) => s + Math.max(0.1, g.weight), 0)
    const scale = (safeW * safeH) / total
    const scaled = genres.map(g => ({ genre: g, area: Math.max(0.1, g.weight) * scale }))

    const worst = (row: { area: number }[], sideLen: number): number => {
        if (row.length === 0 || sideLen <= 0) return Infinity
        const sum = row.reduce((s, r) => s + r.area, 0)
        let maxA = 0
        let minA = Infinity
        for (const r of row) {
            if (r.area > maxA) maxA = r.area
            if (r.area < minA) minA = r.area
        }
        const s2 = sideLen * sideLen
        return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA))
    }

    const horizontal = safeW >= safeH
    const shortSide = Math.min(safeW, safeH)
    const rest = scaled.slice()
    const row = [rest.shift()!]
    while (rest.length > 0) {
        if (worst([...row, rest[0]], shortSide) <= worst(row, shortSide)) {
            row.push(rest.shift()!)
        } else {
            break
        }
    }

    const rowNode: BspNode = row.length === 1
        ? { type: 'leaf', genre: row[0].genre }
        : {
            type: 'strip',
            dir: horizontal ? 'col' : 'row',
            children: row.map(r => ({ type: 'leaf', genre: r.genre })),
        }

    if (rest.length === 0) return rowNode

    const rowArea = row.reduce((s, r) => s + r.area, 0)
    const remW = horizontal ? Math.max(10, safeW - rowArea / safeH) : safeW
    const remH = horizontal ? safeH : Math.max(10, safeH - rowArea / safeW)

    const bNode = buildSquarifyTree(rest.map(r => r.genre), remW, remH)
    if (!bNode) return rowNode

    return {
        type: 'split',
        dir: horizontal ? 'row' : 'col',
        a: rowNode,
        b: bNode,
    }
}

export function computeAdaptiveMaxShare(
    articleCount: number,
    viewportW: number,
    viewportH: number
): number {
    if (viewportW <= 0 || viewportH <= 0) return 0.78
    const vpArea = viewportW * viewportH
    const desiredZoneArea = Math.max(1, articleCount) * COMFORT_MAX_CARD_AREA + 36 * Math.sqrt(vpArea)
    return clamp(desiredZoneArea / vpArea, 0.36, 0.80)
}

export function calcTargetWeights(
    genres: MapGenreNode[],
    focusId: string | null,
    depth: number,
    maxShare = 0.78
): Record<string, number> {
    const out: Record<string, number> = {}
    if (genres.length === 0) return out

    const clampedDepth = clamp(depth, 0, 1)
    if (clampedDepth <= 0.005 || !focusId || genres.length === 1) {
        for (const g of genres) out[g.id] = g.weight
        return out
    }

    const fg = genres.find(g => g.id === focusId) || genres[0]
    const totalBase = genres.reduce((s, g) => s + g.weight, 0)
    const baseShare = fg.weight / (totalBase || 1)
    const effectiveMax = Math.max(baseShare, clamp(maxShare, 0.25, 0.9))
    const targetShare = baseShare + (effectiveMax - baseShare) * Math.pow(clampedDepth, 0.85)
    const otherBase = Math.max(0.1, totalBase - fg.weight)
    const focusWeight = otherBase * (targetShare / Math.max(0.01, 1 - targetShare))

    for (const g of genres) {
        out[g.id] = g.id === fg.id ? focusWeight : g.weight
    }
    return out
}

function subtreeWeight(node: BspNode, weights: Record<string, number>): number {
    if (node.type === 'leaf') return weights[node.genre.id] ?? node.genre.weight
    if (node.type === 'strip') return node.children.reduce((s, c) => s + subtreeWeight(c, weights), 0)
    return subtreeWeight(node.a, weights) + subtreeWeight(node.b, weights)
}

function subtreeMinSize(node: BspNode, minW: number, minH: number): { w: number; h: number } {
    if (node.type === 'leaf') return { w: minW, h: minH }
    if (node.type === 'strip') {
        const ms = node.children.map(c => subtreeMinSize(c, minW, minH))
        return node.dir === 'row'
            ? { w: ms.reduce((s, m) => s + m.w, 0), h: Math.max(...ms.map(m => m.h)) }
            : { w: Math.max(...ms.map(m => m.w)), h: ms.reduce((s, m) => s + m.h, 0) }
    }
    const ma = subtreeMinSize(node.a, minW, minH)
    const mb = subtreeMinSize(node.b, minW, minH)
    return node.dir === 'row'
        ? { w: ma.w + mb.w, h: Math.max(ma.h, mb.h) }
        : { w: Math.max(ma.w, mb.w), h: ma.h + mb.h }
}

function distributeSizes(totalLen: number, childWeights: number[], childMins: number[]): number[] {
    const sumMin = childMins.reduce((s, m) => s + m, 0)
    const sumW = childWeights.reduce((s, w) => s + w, 0) || 1
    if (sumMin >= totalLen) {
        const k = totalLen / (sumMin || 1)
        return childMins.map(m => m * k)
    }
    const extra = totalLen - sumMin
    return childWeights.map((w, i) => childMins[i] + extra * (w / sumW))
}

function evalNode(
    node: BspNode,
    x: number,
    y: number,
    w: number,
    h: number,
    weights: Record<string, number>,
    minW: number,
    minH: number,
    out: GenreRect[]
): void {
    if (node.type === 'leaf') {
        out.push({ genre: node.genre, rx: x, ry: y, rw: w, rh: h })
        return
    }
    const children: BspNode[] = node.type === 'strip' ? node.children : [node.a, node.b]
    const cw = children.map(c => subtreeWeight(c, weights))
    const cm = children.map(c => {
        const m = subtreeMinSize(c, minW, minH)
        return node.dir === 'row' ? m.w : m.h
    })
    const sizes = distributeSizes(node.dir === 'row' ? w : h, cw, cm)
    let pos = node.dir === 'row' ? x : y
    for (let i = 0; i < children.length; i++) {
        if (node.dir === 'row') {
            evalNode(children[i], pos, y, sizes[i], h, weights, minW, minH, out)
        } else {
            evalNode(children[i], x, pos, w, sizes[i], weights, minW, minH, out)
        }
        pos += sizes[i]
    }
}

export function evalTreeRects(
    tree: BspNode,
    x: number,
    y: number,
    w: number,
    h: number,
    weights: Record<string, number>,
    minW = 60,
    minH = 34
): GenreRect[] {
    const out: GenreRect[] = []
    evalNode(tree, x, y, w, h, weights, minW, minH, out)
    return out
}

/** フォーカスジャンル内部のカードを面積比に応じて配置する再帰 Squarified Treemap。 */
export function computeInnerTreemap<T extends { weight: number }>(
    items: T[],
    x: number,
    y: number,
    w: number,
    h: number
): InnerCardRect<T>[] {
    if (items.length === 0 || w <= 1 || h <= 1) return []
    const total = items.reduce((s, it) => s + Math.max(0.1, it.weight), 0)
    const scale = (w * h) / total
    const scaled = items.map(it => ({ item: it, area: Math.max(0.1, it.weight) * scale }))
    const result: InnerCardRect<T>[] = []

    const worst = (row: { area: number }[], sideLen: number): number => {
        if (row.length === 0 || sideLen <= 0) return Infinity
        const sum = row.reduce((s, r) => s + r.area, 0)
        let maxA = 0
        let minA = Infinity
        for (const r of row) {
            if (r.area > maxA) maxA = r.area
            if (r.area < minA) minA = r.area
        }
        const s2 = sideLen * sideLen
        return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA))
    }

    let rx = x
    let ry = y
    let rw = w
    let rh = h
    const rest = scaled.slice()

    while (rest.length > 0) {
        const shortSide = Math.min(rw, rh)
        const horizontal = rw >= rh
        const row = [rest.shift()!]
        while (rest.length > 0) {
            if (worst([...row, rest[0]], shortSide) <= worst(row, shortSide)) {
                row.push(rest.shift()!)
            } else {
                break
            }
        }
        const rowArea = row.reduce((s, r) => s + r.area, 0)
        if (horizontal) {
            const stripW = rh > 0 ? rowArea / rh : rw
            let cy = ry
            for (const r of row) {
                const ch = stripW > 0 ? r.area / stripW : 0
                result.push({ ...r.item, rx, ry: cy, rw: stripW, rh: ch })
                cy += ch
            }
            rx += stripW
            rw = Math.max(0, rw - stripW)
        } else {
            const stripH = rw > 0 ? rowArea / rw : rh
            let cx = rx
            for (const r of row) {
                const cw = stripH > 0 ? r.area / stripH : 0
                result.push({ ...r.item, rx: cx, ry, rw: cw, rh: stripH })
                cx += cw
            }
            ry += stripH
            rh = Math.max(0, rh - stripH)
        }
    }

    return result
}

/**
 * フォーカスジャンルの実効描画領域に応じて表示カード数を 1 枚ずつ段階的に決定する。
 * 閾値ジャンプではなく、面積が広がるにつれて自然に増殖する。
 */
export function computeFocusCardCount(
    zoneW: number,
    zoneH: number,
    depth: number,
    maxCount: number
): number {
    if (maxCount <= 1 || depth <= 0.04) return Math.min(1, maxCount)
    const iw = Math.max(48, zoneW - 12)
    const ih = Math.max(48, zoneH - 42)
    const innerArea = iw * ih
    const d = clamp((depth - 0.04) / 0.96, 0, 1)
    const sizeTarget = clamp(24000 + (innerArea / 1200000) * 14000, 24000, 38000)
    const targetArea = sizeTarget + (1 - d) * 8000
    const areaFit = Math.max(1, Math.round(innerArea / targetArea))
    return Math.max(1, Math.min(maxCount, areaFit))
}
