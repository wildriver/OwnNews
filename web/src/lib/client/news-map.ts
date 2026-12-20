// フィッシュアイ 3D ニュース地図（Focus + Context Treemap）用純粋ロジック。
// DOM 非依存・Edge/ブラウザ両対応。既存 PackArticle の 1024次元埋め込み・
// 閲覧数・リアクション・栄養素スコアのみを使い、バックエンド変更ゼロで動作する。

import { PackArticle } from './types'
import { BUBBLE_THRESHOLD, GROUPING_THRESHOLD, decodeEmb, cosine } from './engine'

export type MapGenreKind = 'in' | 'out' | 'seren'
export type MapArticleTier = 'lead' | 'sub' | 'rel'
export type MapRelTag = '他紙' | '背景' | '別視点' | '続報' | '波及' | '関連'

export interface MapArticleItem {
    article: PackArticle
    tier: MapArticleTier
    matchPct: number
    papers: number
    tag?: MapRelTag
    simToLead: number
    social: number
    weight: number
    sourceGenre?: string
    sourceColor?: string
    isCrossGenre?: boolean
    affinityPct?: number
    isSearchHit?: boolean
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

export const DIVE_DEPTH_THRESHOLD = 0.62
export const MAX_L2_CARDS = 12
const MAX_ARTICLES_PER_GENRE = 48
const MAX_SUB_TOPICS = 11
const MIN_GENRE_WEIGHT = 5.5
const MAX_GENRE_WEIGHT = 26
const SERENDIPITY_ID = '__serendipity__'
export const SEARCH_GENRE_ID = '__search__'
export const SEARCH_GENRE_COLOR = '#0F766E'
const COMFORT_MAX_CARD_AREA = 48000

export function primaryCat(a: PackArticle): string {
    const cats = (a.category || '').split(',').map(c => c.trim()).filter(Boolean)
    return cats.find(c => c !== 'その他') || cats[0] || 'その他'
}

function stripTrailingSource(title: string): string {
    return (title || '').replace(/\s*[（(][^）()]{1,28}[）)]\s*$/, '').trim()
}

function normalizeTitleKey(title: string): string {
    return stripTrailingSource(title)
        .replace(/[\s\p{P}\p{S}]+/gu, '')
        .toLowerCase()
        .slice(0, 24)
}

function extractBigrams(text: string): Set<string> {
    const cleaned = (text || '').replace(/[^\p{sc=Han}\p{sc=Katakana}A-Za-z0-9]/gu, ' ')
    const set = new Set<string>()
    for (const tok of cleaned.split(/\s+/)) {
        if (tok.length < 2) continue
        const low = tok.toLowerCase()
        if (low.length <= 4) set.add(low)
        for (let i = 0; i < low.length - 1; i++) {
            set.add(low.slice(i, i + 2))
        }
    }
    return set
}

function jaccardSet(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0
    let inter = 0
    for (const x of a) if (b.has(x)) inter++
    return inter / (a.size + b.size - inter)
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

export function genreColorForCategory(category: string, kind: MapGenreKind = 'out'): string {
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
    maxGenres = 10,
    pinGenreId?: string | null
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

        // サブ主要トピック（代表記事・既出サブと別話題の上位 MAX_SUB_TOPICS 件を貪欲抽出）
        const distinctPool = restScored
            .filter(x => x.simToLead < GROUPING_THRESHOLD)
            .sort((x, y) => {
                const sx = (userVector ? x.userSim * 1.1 : 0) + Math.log1p(x.soc) * 0.14 + x.rec * 0.25
                const sy = (userVector ? y.userSim * 1.1 : 0) + Math.log1p(y.soc) * 0.14 + y.rec * 0.25
                return sy - sx
            })
        const subs: typeof restScored = []
        const usedSubTitles = new Set<string>([normalizeTitleKey(d.lead.title)])
        for (const cand of distinctPool) {
            if (subs.length >= MAX_SUB_TOPICS) break
            const tKey = normalizeTitleKey(cand.a.title)
            if (tKey && usedSubTitles.has(tKey)) continue
            const ce = getEmb(cand.a)
            if (ce && subs.some(prev => {
                const pe = getEmb(prev.a)
                return pe ? cosine(ce, pe) >= GROUPING_THRESHOLD : false
            })) continue
            subs.push(cand)
            if (tKey) usedSubTitles.add(tKey)
        }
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
    if (pinGenreId && !picked.some(g => g.id === pinGenreId)) {
        const pinned = scoredGenres.find(g => g.id === pinGenreId)
        if (pinned && picked.length > 0) {
            picked[picked.length - 1] = pinned
        }
    }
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
    viewportH: number,
    fontScale = 1
): number {
    if (viewportW <= 0 || viewportH <= 0) return 0.78
    const vpArea = viewportW * viewportH
    const areaScale = clamp(Math.pow(Math.max(0.85, fontScale), 1.35), 0.85, 2.0)
    const desiredZoneArea = Math.max(1, articleCount) * (COMFORT_MAX_CARD_AREA * areaScale) + 36 * Math.sqrt(vpArea)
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
 * 2階層目（ジャンル紙面）では読みやすさを保つため MAX_L2_CARDS 枚を上限とする。
 */
export function computeFocusCardCount(
    zoneW: number,
    zoneH: number,
    depth: number,
    maxCount: number,
    fontScale = 1
): number {
    const cappedMax = Math.min(MAX_L2_CARDS, maxCount)
    if (cappedMax <= 1 || depth <= 0.04) return Math.min(1, cappedMax)
    const areaScale = clamp(Math.pow(Math.max(0.85, fontScale), 1.35), 0.85, 2.0)
    const headerReserve = Math.round(42 * Math.max(1, fontScale))
    const iw = Math.max(48, zoneW - 12)
    const ih = Math.max(48, zoneH - headerReserve)
    const innerArea = iw * ih
    const d = clamp((depth - 0.04) / 0.96, 0, 1)
    const sizeTarget = clamp((24000 + (innerArea / 1200000) * 14000) * areaScale, 24000 * areaScale, 38000 * areaScale)
    const targetArea = sizeTarget + (1 - d) * (8000 * areaScale)
    const areaFit = Math.max(1, Math.round(innerArea / targetArea))
    return Math.max(1, Math.min(cappedMax, areaFit))
}

/**
 * 3階層目（バブル深掘り）の表示カード数を決定する。
 * ズームを深めるほど枚数を絞り（8→6）、1枚あたりを大きく読みやすくする。
 */
export function computeDiveCardCount(
    zoneW: number,
    zoneH: number,
    depth: number,
    maxCount: number,
    fontScale = 1
): number {
    if (maxCount <= 1) return Math.max(1, maxCount)
    const diveProgress = clamp((depth - DIVE_DEPTH_THRESHOLD) / (1 - DIVE_DEPTH_THRESHOLD), 0, 1)
    const areaScale = clamp(Math.pow(Math.max(0.85, fontScale), 1.35), 0.85, 2.0)
    const headerReserve = Math.round(44 * Math.max(1, fontScale))
    const iw = Math.max(48, zoneW - 12)
    const ih = Math.max(48, zoneH - headerReserve)
    const innerArea = iw * ih
    const targetArea = (54000 + diveProgress * 28000) * areaScale
    const maxCap = Math.min(maxCount, diveProgress >= 0.65 ? 6 : 8)
    const minCards = Math.min(maxCap, innerArea >= 140000 ? 4 : 3)
    const rawCount = Math.round(innerArea / targetArea)
    return Math.max(minCards, Math.min(maxCap, rawCount))
}

/**
 * 3階層目（バブルに飛び込む）用：選択したアンカー記事を中心に、
 * ジャンル横断（オプションA）で関連・波及・背景・別視点の記事を選出する。
 */
export function buildTopicDiveItems(
    anchor: PackArticle,
    allArticles: PackArticle[],
    userVector: number[] | null,
    seenIds: Set<string>,
    dismissedIds: Set<string>,
    maxItems: number,
    depth: number
): MapArticleItem[] {
    const anchorCat = primaryCat(anchor)
    const anchorColor = genreColorForCategory(anchorCat, 'out')
    const anchorEmb = anchor.emb ? decodeEmb(anchor.emb) : null
    const anchorKw = new Set((anchor.category_minor || []).map(k => k.toLowerCase()))
    const anchorBg = extractBigrams(`${stripTrailingSource(anchor.title)} ${(anchor.category_minor || []).join(' ')}`)
    const anchorTitleKey = normalizeTitleKey(anchor.title)

    const unreadPool = allArticles.filter(b => b.id !== anchor.id && !dismissedIds.has(b.id) && !seenIds.has(b.id))
    const needed = Math.max(0, maxItems - 1)
    const pool = unreadPool.length >= needed
        ? unreadPool
        : allArticles.filter(b => b.id !== anchor.id && !dismissedIds.has(b.id))

    interface ScoredCand {
        a: PackArticle
        cat: string
        isCrossGenre: boolean
        hasEmb: boolean
        embSim: number
        affinity: number
        titleKey: string
        userSim: number
        soc: number
    }

    const scored: ScoredCand[] = pool.map(b => {
        const cat = primaryCat(b)
        const isCrossGenre = cat !== anchorCat
        const candEmb = b.emb ? decodeEmb(b.emb) : null
        const hasEmb = !!(anchorEmb && candEmb)
        const embSim = hasEmb ? Math.max(0, cosine(anchorEmb!, candEmb!)) : 0
        const candKw = new Set((b.category_minor || []).map(k => k.toLowerCase()))
        const kwSim = jaccardSet(anchorKw, candKw)
        const candBg = extractBigrams(`${stripTrailingSource(b.title)} ${(b.category_minor || []).join(' ')}`)
        const bgSim = jaccardSet(anchorBg, candBg)
        const sameMed = anchor.category_medium && anchor.category_medium !== 'その他' && anchor.category_medium === b.category_medium ? 1 : 0
        const affinity = hasEmb
            ? embSim * 0.78 + kwSim * 0.14 + bgSim * 0.08
            : kwSim * 0.50 + bgSim * 0.42 + sameMed * 0.08
        const userSim = userVector && candEmb ? Math.max(0, cosine(userVector, candEmb)) : 0
        return {
            a: b,
            cat,
            isCrossGenre,
            hasEmb,
            embSim,
            affinity,
            titleKey: normalizeTitleKey(b.title),
            userSim,
            soc: socialScore(b),
        }
    })

    scored.sort((x, y) => y.affinity - x.affinity)

    const picked: { cand: ScoredCand; tag: MapRelTag }[] = []
    const usedIds = new Set<string>([anchor.id])
    const usedTitleKeys = new Set<string>(anchorTitleKey ? [anchorTitleKey] : [])
    const tryPick = (cand: ScoredCand, tag: MapRelTag): boolean => {
        if (picked.length >= needed) return false
        if (usedIds.has(cand.a.id)) return false
        if (cand.titleKey && usedTitleKeys.has(cand.titleKey)) return false
        usedIds.add(cand.a.id)
        if (cand.titleKey) usedTitleKeys.add(cand.titleKey)
        picked.push({ cand, tag })
        return true
    }

    const sameTopicCount = scored.filter(c => c.hasEmb && c.embSim >= GROUPING_THRESHOLD).length
    const crossThreshold = (c: ScoredCand) => (c.hasEmb ? c.embSim >= 0.52 : c.affinity >= 0.14)

    // 1. 最も関連度の高い記事を最大2件
    let topAdded = 0
    for (const c of scored) {
        if (topAdded >= 2 || picked.length >= needed) break
        const tag: MapRelTag = c.isCrossGenre && crossThreshold(c)
            ? '波及'
            : classifyRelTag(c.a, c.embSim)
        if (tryPick(c, tag)) topAdded++
    }

    // 2. 他ジャンルからの波及記事を最大2件
    let crossAdded = 0
    for (const c of scored) {
        if (crossAdded >= 2 || picked.length >= needed) break
        if (!c.isCrossGenre || !crossThreshold(c)) continue
        if (tryPick(c, '波及')) crossAdded++
    }

    // 3. 上位25件の関連候補から「背景」「別視点」を各最大1件
    const top25 = scored.slice(0, 25)
    const ctxCand = top25.find(c => (c.a.context_score ?? 0) >= 65 && !usedIds.has(c.a.id) && (!c.titleKey || !usedTitleKeys.has(c.titleKey)))
    if (ctxCand) tryPick(ctxCand, '背景')
    const perspCand = top25.find(c => (c.a.perspective_score ?? 0) >= 65 && !usedIds.has(c.a.id) && (!c.titleKey || !usedTitleKeys.has(c.titleKey)))
    if (perspCand) tryPick(perspCand, '別視点')

    // 4. 残枠を関連度降順で埋める（関連度が極端に低い場合は同ジャンルを少し優先）
    const fillCandidates = scored
        .slice()
        .sort((x, y) => {
            const sx = x.affinity + (!x.isCrossGenre && x.affinity < 0.08 ? 0.03 : 0)
            const sy = y.affinity + (!y.isCrossGenre && y.affinity < 0.08 ? 0.03 : 0)
            return sy - sx
        })
    for (const c of fillCandidates) {
        if (picked.length >= needed) break
        const tag: MapRelTag = c.isCrossGenre && crossThreshold(c)
            ? '波及'
            : classifyRelTag(c.a, c.embSim)
        tryPick(c, tag)
    }

    const anchorItem: MapArticleItem = {
        article: anchor,
        tier: 'lead',
        matchPct: userVector && anchorEmb ? Math.round(clamp(cosine(userVector, anchorEmb), 0, 1) * 100) : Math.min(99, Math.round(50 + Math.log1p(socialScore(anchor)) * 12)),
        papers: 1 + sameTopicCount,
        simToLead: 1,
        social: socialScore(anchor),
        weight: depth >= 0.88 ? 2.8 : 2.35,
        sourceGenre: anchorCat,
        sourceColor: anchorColor,
        isCrossGenre: false,
        affinityPct: 100,
    }

    const relItems: MapArticleItem[] = picked.map(({ cand, tag }, idx) => ({
        article: cand.a,
        tier: 'rel',
        matchPct: Math.round(clamp(cand.userSim, 0, 1) * 100),
        papers: 1,
        tag,
        simToLead: cand.hasEmb ? cand.embSim : clamp(cand.affinity * 1.45, 0, 0.95),
        social: cand.soc,
        weight: idx < 2 ? 1.2 : 1.0,
        sourceGenre: cand.cat,
        sourceColor: genreColorForCategory(cand.cat, 'out'),
        isCrossGenre: cand.isCrossGenre,
        affinityPct: Math.round(clamp(cand.hasEmb ? cand.embSim : Math.min(0.95, cand.affinity * 1.45), 0, 1) * 100),
    }))

    return [anchorItem, ...relItems]
}

/**
 * キーワード検索に一致する記事一覧を返す（3D地図の検索フォーカス用）。
 * タイトル・概要・キーワードの部分一致。既読も含め、dismissed のみ除外。
 * タイトル・タグ一致を概要のみ一致より優先し、同点時は収集日時降順。
 */
export function matchSearchPackArticles(
    articles: PackArticle[],
    q: string,
    dismissedIds: Set<string>
): PackArticle[] {
    const query = q.trim().toLowerCase()
    if (!query) return []

    const scored: { a: PackArticle; rank: number; time: string }[] = []
    for (const a of articles) {
        if (dismissedIds.has(a.id)) continue
        const titleLow = (a.title || '').toLowerCase()
        const tags = (a.category_minor || []).map(k => k.toLowerCase())
        const summaryLow = (a.summary || '').toLowerCase()

        const hitTitle = titleLow.includes(query)
        const hitExactTag = tags.some(t => t === query)
        const hitTag = hitExactTag || tags.some(t => t.includes(query))
        const hitSummary = summaryLow.includes(query)
        if (!hitTitle && !hitTag && !hitSummary) continue

        const rank = (hitTitle ? 4 : 0) + (hitExactTag ? 3 : hitTag ? 2 : 0) + (hitSummary ? 1 : 0)
        scored.push({ a, rank, time: a.collected_at || a.published || '' })
    }

    scored.sort((x, y) => {
        if (y.rank !== x.rank) return y.rank - x.rank
        return y.time.localeCompare(x.time)
    })
    return scored.map(x => x.a)
}

/**
 * キーワード検索のヒット記事群を、3D地図上でフォーカス可能な合成ジャンルノードに変換する。
 */
export function buildSearchGenreNode(
    query: string,
    hits: PackArticle[],
    userVector: number[] | null
): MapGenreNode | null {
    const trimmed = query.trim()
    if (!trimmed || hits.length === 0) return null

    const items: MapArticleItem[] = hits.map((a, idx) => {
        const cat = primaryCat(a)
        const emb = a.emb ? decodeEmb(a.emb) : null
        const soc = socialScore(a)
        const matchPct = userVector && emb
            ? Math.round(clamp(cosine(userVector, emb), 0, 1) * 100)
            : Math.min(99, Math.round(50 + Math.log1p(soc) * 12))
        return {
            article: a,
            tier: idx === 0 ? 'lead' : 'sub',
            matchPct,
            papers: 1,
            simToLead: idx === 0 ? 1 : 0,
            social: soc,
            weight: idx === 0 ? 1.85 : 1.25,
            sourceGenre: cat,
            sourceColor: genreColorForCategory(cat, 'out'),
            isCrossGenre: false,
            isSearchHit: true,
        }
    })

    return {
        id: SEARCH_GENRE_ID,
        name: `🔎 「${trimmed}」`,
        kind: 'in',
        color: SEARCH_GENRE_COLOR,
        weight: MAX_GENRE_WEIGHT,
        shareLabel: `検索 ${hits.length}件`,
        totalUnread: hits.length,
        articles: items,
    }
}

export interface SearchFocusResult {
    items: MapArticleItem[]
    hitCount: number
    crossCount: number
    totalPages: number
    safePage: number
}

/**
 * 検索フォーカス領域内のカード一覧を構築する。
 * - ヒット記事をページングして表示し、1ページ目（pageSize）に余り枠がある場合は
 *   重心ベクトル／キーワード・バイグラム類似度で関連・他ジャンル波及記事を最大4件補完する。
 */
export function buildSearchFocusItems(
    hits: PackArticle[],
    allArticles: PackArticle[],
    userVector: number[] | null,
    dismissedIds: Set<string>,
    pageSize: number,
    page: number,
    depth: number
): SearchFocusResult {
    const safePageSize = Math.max(1, pageSize)
    const totalPages = Math.max(1, Math.ceil(hits.length / safePageSize))
    const safePage = Math.min(Math.max(0, page), totalPages - 1)
    const pageHits = hits.slice(safePage * safePageSize, (safePage + 1) * safePageSize)

    const hitItems: MapArticleItem[] = pageHits.map((a, idx) => {
        const cat = primaryCat(a)
        const emb = a.emb ? decodeEmb(a.emb) : null
        const soc = socialScore(a)
        const isLead = safePage === 0 && idx === 0
        const matchPct = userVector && emb
            ? Math.round(clamp(cosine(userVector, emb), 0, 1) * 100)
            : Math.min(99, Math.round(50 + Math.log1p(soc) * 12))
        return {
            article: a,
            tier: isLead ? 'lead' : 'sub',
            matchPct,
            papers: 1,
            simToLead: isLead ? 1 : 0,
            social: soc,
            weight: isLead ? (hits.length <= 3 ? 2.1 : 1.85) : 1.25,
            sourceGenre: cat,
            sourceColor: genreColorForCategory(cat, 'out'),
            isCrossGenre: false,
            isSearchHit: true,
        }
    })

    const relItems: MapArticleItem[] = []
    let crossCount = 0
    const relBudget = safePage === 0 && hits.length < safePageSize
        ? Math.min(4, safePageSize - hits.length)
        : 0

    if (relBudget > 0 && hits.length > 0) {
        void depth
        const hitIdSet = new Set(hits.map(h => h.id))
        const hitGenreSet = new Set(hits.map(primaryCat))
        const usedTitleKeys = new Set(hits.map(h => normalizeTitleKey(h.title)).filter(Boolean))

        // 重心埋め込み（emb がある場合）
        let centroid: Float32Array | null = null
        let embCount = 0
        for (const h of hits) {
            if (!h.emb) continue
            const v = decodeEmb(h.emb)
            if (!centroid) centroid = new Float32Array(v.length)
            for (let i = 0; i < v.length && i < centroid.length; i++) {
                centroid[i] += v[i]
            }
            embCount++
        }
        if (centroid && embCount > 0) {
            let normSq = 0
            for (let i = 0; i < centroid.length; i++) normSq += centroid[i] * centroid[i]
            const norm = Math.sqrt(normSq) || 1
            for (let i = 0; i < centroid.length; i++) centroid[i] /= norm
        }

        const unionKw = new Set<string>()
        const bgParts: string[] = []
        for (const h of hits) {
            for (const k of h.category_minor || []) unionKw.add(k.toLowerCase())
            bgParts.push(stripTrailingSource(h.title))
            bgParts.push((h.category_minor || []).join(' '))
        }
        const unionBg = extractBigrams(bgParts.join(' '))

        interface SearchRelCand {
            a: PackArticle
            cat: string
            isCrossGenre: boolean
            hasEmb: boolean
            embSim: number
            affinity: number
            titleKey: string
            userSim: number
            soc: number
        }

        const cands: SearchRelCand[] = []
        for (const b of allArticles) {
            if (hitIdSet.has(b.id) || dismissedIds.has(b.id)) continue
            const titleKey = normalizeTitleKey(b.title)
            if (titleKey && usedTitleKeys.has(titleKey)) continue

            const candEmb = b.emb ? decodeEmb(b.emb) : null
            const hasEmb = !!(centroid && candEmb)
            const embSim = hasEmb ? Math.max(0, cosine(centroid!, candEmb!)) : 0
            const candKw = new Set((b.category_minor || []).map(k => k.toLowerCase()))
            const kwSim = jaccardSet(unionKw, candKw)
            const candBg = extractBigrams(`${stripTrailingSource(b.title)} ${(b.category_minor || []).join(' ')}`)
            const bgSim = jaccardSet(unionBg, candBg)
            const affinity = hasEmb
                ? embSim * 0.78 + kwSim * 0.14 + bgSim * 0.08
                : kwSim * 0.50 + bgSim * 0.50
            if (hasEmb ? embSim < 0.42 : affinity < 0.10) continue

            const cat = primaryCat(b)
            const userSim = userVector && candEmb ? Math.max(0, cosine(userVector, candEmb)) : 0
            cands.push({
                a: b,
                cat,
                isCrossGenre: !hitGenreSet.has(cat),
                hasEmb,
                embSim,
                affinity,
                titleKey,
                userSim,
                soc: socialScore(b),
            })
        }

        cands.sort((x, y) => y.affinity - x.affinity)

        const picked: { cand: SearchRelCand; tag: MapRelTag }[] = []
        const usedIds = new Set<string>(hitIdSet)
        const tryPick = (cand: SearchRelCand, tag: MapRelTag): boolean => {
            if (picked.length >= relBudget) return false
            if (usedIds.has(cand.a.id)) return false
            if (cand.titleKey && usedTitleKeys.has(cand.titleKey)) return false
            usedIds.add(cand.a.id)
            if (cand.titleKey) usedTitleKeys.add(cand.titleKey)
            picked.push({ cand, tag })
            return true
        }

        const crossThreshold = (c: SearchRelCand) => (c.hasEmb ? c.embSim >= 0.50 : c.affinity >= 0.14)

        // 1. 他ジャンルからの波及記事を最大2件
        let crossAdded = 0
        for (const c of cands) {
            if (crossAdded >= 2 || picked.length >= relBudget) break
            if (!c.isCrossGenre || !crossThreshold(c)) continue
            if (tryPick(c, '波及')) crossAdded++
        }

        // 2. 背景・別視点を各最大1件
        const ctxCand = cands.find(c => (c.a.context_score ?? 0) >= 65 && !usedIds.has(c.a.id) && (!c.titleKey || !usedTitleKeys.has(c.titleKey)))
        if (ctxCand) tryPick(ctxCand, '背景')
        const perspCand = cands.find(c => (c.a.perspective_score ?? 0) >= 65 && !usedIds.has(c.a.id) && (!c.titleKey || !usedTitleKeys.has(c.titleKey)))
        if (perspCand) tryPick(perspCand, '別視点')

        // 3. 残枠を関連度降順で埋める
        for (const c of cands) {
            if (picked.length >= relBudget) break
            const tag: MapRelTag = c.isCrossGenre && crossThreshold(c)
                ? '波及'
                : classifyRelTag(c.a, c.embSim)
            tryPick(c, tag)
        }

        picked.forEach(({ cand, tag }, idx) => {
            if (cand.isCrossGenre) crossCount++
            relItems.push({
                article: cand.a,
                tier: 'rel',
                matchPct: Math.round(clamp(cand.userSim, 0, 1) * 100),
                papers: 1,
                tag,
                simToLead: cand.hasEmb ? cand.embSim : clamp(cand.affinity * 1.45, 0, 0.95),
                social: cand.soc,
                weight: idx < 2 ? 1.15 : 0.95,
                sourceGenre: cand.cat,
                sourceColor: genreColorForCategory(cand.cat, 'out'),
                isCrossGenre: cand.isCrossGenre,
                affinityPct: Math.round(clamp(cand.hasEmb ? cand.embSim : Math.min(0.95, cand.affinity * 1.45), 0, 1) * 100),
                isSearchHit: false,
            })
        })
    }

    return {
        items: [...hitItems, ...relItems],
        hitCount: hitItems.length,
        crossCount,
        totalPages,
        safePage,
    }
}
