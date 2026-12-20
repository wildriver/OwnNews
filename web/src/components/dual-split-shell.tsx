'use client'

// 2画面 Split モードの外殻。
// OwnNews本体を単一WebView（React）内で2ペイン分割し、Supabaseリフレッシュトークン競合や
// IndexedDB/embCacheの二重化を回避する。
// 右手操作向け（primarySide='right'）と定番（primarySide='left'）を1タップで入替可能。

import { useState, useEffect, useMemo } from 'react'
import { Activity, Telescope, Eye, ArrowLeftRight, Compass } from 'lucide-react'
import { PackArticle, LocalInteraction } from '@/lib/client/types'
import { HealthStats } from '@/lib/types'
import { PrimarySide } from '@/lib/client/layout-prefs'
import { getAllInteractions } from '@/lib/client/store'
import { computeHealthStats } from '@/lib/client/health-local'
import { INTERACTION_EVENT } from '@/lib/client/interactions'
import { SYNCED_EVENT } from '@/lib/client/sync'
import { noteOpenSurface } from '@/lib/client/events'
import { closeExternalArticle } from '@/lib/client/native-bridge'
import { REACTION_EMOJI } from '@/lib/client/reactions'
import { extractSourceName } from '@/lib/news'
import { ArticleDetail } from '@/components/article-detail'
import { ImpressionProbe } from '@/components/impression-probe'

export interface DualSplitShellProps {
    primarySide: PrimarySide
    onTogglePrimarySide: () => void
    selectedArticleId: string | null
    onSelectArticle: (id: string | null) => void
    articles: PackArticle[]
    onCategoryFilter: (cat: string) => void
    primaryContent: React.ReactNode
}

function socialScore(a: PackArticle): number {
    const reacts = a.reactions ? Object.values(a.reactions).reduce((s, n) => s + n, 0) : 0
    return (a.views ?? 0) + reacts * 3
}

function scoreColorClass(score: number): string {
    if (score >= 70) return 'text-primary'
    if (score >= 40) return 'text-amber-600'
    return 'text-rose-600'
}

export function DualSplitShell({
    primarySide,
    onTogglePrimarySide,
    selectedArticleId,
    onSelectArticle,
    articles,
    onCategoryFilter,
    primaryContent,
}: DualSplitShellProps) {
    const [interactions, setInteractions] = useState<LocalInteraction[]>([])
    const [healthStats, setHealthStats] = useState<HealthStats | null>(null)

    useEffect(() => {
        closeExternalArticle()
    }, [selectedArticleId, primarySide])

    useEffect(() => {
        let cancelled = false
        const load = async () => {
            try {
                const ints = await getAllInteractions()
                if (!cancelled) {
                    setInteractions(ints)
                    setHealthStats(computeHealthStats(ints, '30d'))
                }
            } catch { /* IndexedDB 未対応環境では非表示 */ }
        }
        load()
        window.addEventListener(INTERACTION_EVENT, load)
        window.addEventListener(SYNCED_EVENT, load)
        return () => {
            cancelled = true
            window.removeEventListener(INTERACTION_EVENT, load)
            window.removeEventListener(SYNCED_EVENT, load)
        }
    }, [])

    const missed = useMemo(() => {
        const seen = new Set(interactions.map(i => i.article_id))
        return articles
            .filter(a => !seen.has(a.id) && socialScore(a) > 0)
            .sort((x, y) => socialScore(y) - socialScore(x))
            .slice(0, 6)
    }, [articles, interactions])

    const dividerBorder = primarySide === 'right' ? 'border-l border-border' : 'border-r border-border'
    const externalSide = primarySide === 'right' ? 'left' : 'right'

    return (
        <ImpressionProbe surface="dual_split">
            <div className={`h-full w-full flex overflow-hidden ${primarySide === 'right' ? 'flex-row-reverse' : 'flex-row'}`}>
                {/* Primary ペイン: 既存フィード */}
                <section className={`w-[48%] lg:w-[46%] xl:w-[44%] min-w-[340px] h-full overflow-y-auto p-4 md:p-5 bg-background ${dividerBorder}`}>
                    {primaryContent}
                </section>

                {/* Secondary ペイン: 記事詳細 or アイドル情報的健康ボード */}
                <section className="flex-1 min-w-0 h-full overflow-hidden bg-background">
                    {selectedArticleId ? (
                        <ArticleDetail
                            id={selectedArticleId}
                            layout="pane"
                            onSelectArticle={(id) => onSelectArticle(id)}
                            onClose={() => onSelectArticle(null)}
                            externalSide={externalSide}
                        />
                    ) : (
                        <div className="h-full overflow-y-auto p-5 md:p-6 space-y-5">
                            {/* 配置ヒント */}
                            <div className="rounded-xl border border-primary/20 bg-accent/50 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <Compass className="w-4 h-4 text-primary shrink-0" />
                                    <p className="text-[12px] text-accent-foreground leading-relaxed">
                                        記事を選ぶとここに詳細を表示します。現在 <b>{primarySide === 'right' ? '右側がメイン（右手操作向け）' : '左側がメイン（定番）'}</b> です。
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={onTogglePrimarySide}
                                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-primary/25 bg-card text-[11px] font-semibold text-foreground hover:bg-secondary transition-colors cursor-pointer shrink-0"
                                >
                                    <ArrowLeftRight className="w-3.5 h-3.5 text-primary" />
                                    左右を入替
                                </button>
                            </div>

                            {/* ミニ情報的健康ボード */}
                            {healthStats && (
                                <div className="rounded-xl border border-border bg-card p-5 space-y-4">
                                    <div className="flex items-center justify-between gap-2">
                                        <h2 className="text-[14px] font-bold flex items-center gap-2">
                                            <Activity className="w-4 h-4 text-primary" />
                                            情報的健康サマリー（直近30日）
                                        </h2>
                                        <span className="text-[11px] text-muted-foreground tnum">
                                            閲覧 {healthStats.total_viewed}件
                                        </span>
                                    </div>

                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="rounded-lg bg-secondary/50 border border-border p-3">
                                            <div className="text-[10px] text-muted-foreground mb-0.5">多様性スコア</div>
                                            <div className={`text-2xl font-bold tnum ${scoreColorClass(healthStats.diversity_score)}`}>
                                                {healthStats.diversity_score}
                                                <span className="text-[12px] font-normal text-muted-foreground">/100</span>
                                            </div>
                                        </div>
                                        <div className="rounded-lg bg-secondary/50 border border-border p-3">
                                            <div className="text-[10px] text-muted-foreground mb-0.5">摂取バランス</div>
                                            <div className="text-[15px] font-bold mt-1">{healthStats.bias_level}</div>
                                            {healthStats.dominant_category && (
                                                <div className="text-[10px] text-muted-foreground mt-0.5 tnum">
                                                    最多: {healthStats.dominant_category}（{Math.round(healthStats.dominant_ratio * 100)}%）
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {healthStats.missing_categories.length > 0 && (
                                        <div className="pt-3 border-t border-border">
                                            <div className="text-[11px] text-muted-foreground mb-2">
                                                足りない栄養（タップで絞り込み）
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {healthStats.missing_categories.slice(0, 6).map(cat => (
                                                    <button
                                                        key={cat}
                                                        type="button"
                                                        onClick={() => onCategoryFilter(cat)}
                                                        className="text-[11px] px-2.5 py-1 rounded-full bg-secondary text-secondary-foreground border border-border hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                                                    >
                                                        {cat}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* 見落としているかも（タップでこのペインに即表示） */}
                            {missed.length > 0 && (
                                <div className="rounded-xl border border-border bg-card p-5 space-y-3">
                                    <div>
                                        <h3 className="text-[14px] font-bold flex items-center gap-2">
                                            <Telescope className="w-4 h-4 text-amber-500" />
                                            見落としているかも
                                        </h3>
                                        <p className="text-[11px] text-muted-foreground mt-0.5">
                                            多くの人が読んでいる未読記事（匿名集計・タップで詳細を表示）
                                        </p>
                                    </div>
                                    <div className="divide-y divide-border">
                                        {missed.map(a => {
                                            const topReacts = a.reactions
                                                ? Object.entries(a.reactions).sort((x, y) => y[1] - x[1]).slice(0, 2)
                                                : []
                                            return (
                                                <button
                                                    key={a.id}
                                                    type="button"
                                                    onClick={() => {
                                                        noteOpenSurface(a.id, 'missed_news')
                                                        onSelectArticle(a.id)
                                                    }}
                                                    className="w-full text-left group flex items-center gap-3 py-2.5 px-2 -mx-2 rounded-lg hover:bg-secondary/60 transition-colors cursor-pointer"
                                                >
                                                    <div className="flex-1 min-w-0">
                                                        <div className="text-[13px] font-medium leading-snug line-clamp-2 group-hover:text-primary transition-colors">
                                                            {a.title}
                                                        </div>
                                                        <div className="text-[10px] text-muted-foreground mt-0.5">
                                                            {(a.category || '').split(',')[0]} · {a.source || extractSourceName(a.link)}
                                                        </div>
                                                    </div>
                                                    <div className="shrink-0 flex items-center gap-2 text-[11px] text-muted-foreground tnum">
                                                        {topReacts.map(([k, n]) => (
                                                            <span key={k}>{REACTION_EMOJI[k] ?? ''}{n}</span>
                                                        ))}
                                                        <span className="inline-flex items-center gap-0.5">
                                                            <Eye className="w-3 h-3" />{a.views ?? 0}
                                                        </span>
                                                    </div>
                                                </button>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </section>
            </div>
        </ImpressionProbe>
    )
}
