'use client'

// 記事詳細（ローカルファースト）
// 記事本体は端末内の記事パック（IndexedDB）から即表示。関連記事の類似度計算も
// 端末内の埋め込みで行うため、サーバー往復ゼロ＝高速。
// キャッシュに無い記事（直リンク等）だけ /api/article/[id] で軽量フォールバック取得する。

import { useState, useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import { ArrowLeft, ExternalLink, Calendar, Tag, Loader2, X, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { SafeImage } from '@/components/safe-image'
import { ClientNutrientRadar } from '@/components/client-nutrient-radar'
import { KnowMorePanel } from '@/components/know-more-panel'
import { ReactionBar } from '@/components/reaction-bar'
import { BookmarkButton } from '@/components/bookmark-button'
import { WatchTagChip } from '@/components/watch-tag-chip'
import { getAllArticles } from '@/lib/client/store'
import { PackArticle } from '@/lib/client/types'
import { decodeEmb, cosine, GROUPING_THRESHOLD } from '@/lib/client/engine'
import { recordInteraction, recordDwell } from '@/lib/client/interactions'
import { openExternalArticle, ExternalOpenSide } from '@/lib/client/native-bridge'
import { extractSourceName, stripHtml } from '@/lib/news'

interface RelatedItem {
    id: string
    title: string
    link: string
    source?: string
    similarity: number
}

function sourceOf(a: { source?: string; link: string }): string {
    return a.source || extractSourceName(a.link)
}

export interface ArticleDetailProps {
    id: string
    layout?: 'page' | 'pane' | 'modal'
    onSelectArticle?: (articleId: string) => void
    onClose?: () => void
    externalSide?: ExternalOpenSide
}

export function ArticleDetail({
    id,
    layout = 'page',
    onSelectArticle,
    onClose,
    externalSide,
}: ArticleDetailProps) {
    const isEmbedded = layout !== 'page'
    const scrollerRef = useRef<HTMLDivElement>(null)
    const [article, setArticle] = useState<PackArticle | null>(null)
    const [pack, setPack] = useState<PackArticle[]>([])
    const [status, setStatus] = useState<'loading' | 'ready' | 'notfound'>('loading')

    // 記事を開いた時点で「閲覧」を記録（既読反映・履歴）。
    // ベクトルへの反映は開いた瞬間ではなく、離脱時の閲覧時間(dwell)で重み付けする。
    useEffect(() => {
        recordInteraction(id, 'view')
    }, [id])

    // 閲覧時間・スクロール到達度の計測 → 離脱時に recordDwell（興味の強さ推定）
    useEffect(() => {
        if (status !== 'ready') return
        const scroller = isEmbedded ? scrollerRef.current : document.querySelector('main')
        let activeMs = 0
        let start = document.visibilityState === 'visible' ? performance.now() : 0
        let maxScroll = 0
        let done = false

        const onScroll = () => {
            if (!scroller) return
            const denom = Math.max(1, scroller.scrollHeight - scroller.clientHeight)
            const d = denom <= 1 ? 1 : scroller.scrollTop / denom  // 短い記事は全部見えている=1
            if (d > maxScroll) maxScroll = Math.min(1, d)
        }
        onScroll()
        scroller?.addEventListener('scroll', onScroll, { passive: true })

        const pause = () => { if (start) { activeMs += performance.now() - start; start = 0 } }
        const resume = () => { if (!start) start = performance.now() }
        const onVis = () => { if (document.hidden) pause(); else resume() }
        const finalize = () => {
            if (done) return
            done = true
            pause()
            const sec = Math.round(activeMs / 1000)
            if (sec >= 2) recordDwell(id, sec, maxScroll)  // 2秒未満は誤操作として無視
        }

        document.addEventListener('visibilitychange', onVis)
        window.addEventListener('pagehide', finalize)
        return () => {
            document.removeEventListener('visibilitychange', onVis)
            window.removeEventListener('pagehide', finalize)
            scroller?.removeEventListener('scroll', onScroll)
            finalize()  // ページ遷移（アンマウント）で確定
        }
    }, [id, status, isEmbedded])

    useEffect(() => {
        let cancelled = false
        setStatus('loading')
        scrollerRef.current?.scrollTo({ top: 0 })
        const load = async () => {
            const all = await getAllArticles()
            if (cancelled) return
            setPack(all)
            const found = all.find(a => a.id === id)
            if (found) {
                setArticle(found)
                setStatus('ready')
                return
            }
            // キャッシュ未ヒット: 軽量APIで単体取得
            try {
                const res = await fetch(`/api/article/${id}`)
                if (!res.ok) throw new Error('not found')
                const data = await res.json()
                if (cancelled) return
                setArticle({ ...data, emb: null })
                setStatus('ready')
            } catch {
                if (!cancelled) setStatus('notfound')
            }
        }
        load()
        return () => { cancelled = true }
    }, [id])

    // ---- 関連記事を端末内の埋め込みで計算 ----
    const { sameGroup, similar, categoryArticles } = useMemo(() => {
        const empty = { sameGroup: [] as RelatedItem[], similar: [] as RelatedItem[], categoryArticles: [] as PackArticle[] }
        if (!article) return empty

        const others = pack.filter(a => a.id !== article.id)
        const matchedIds = new Set<string>()

        let sameGroup: RelatedItem[] = []
        let similar: RelatedItem[] = []

        if (article.emb) {
            const base = decodeEmb(article.emb)
            const scored = others
                .filter(a => a.emb)
                .map(a => ({ a, sim: cosine(base, decodeEmb(a.emb!)) }))
                .sort((x, y) => y.sim - x.sim)

            sameGroup = scored
                .filter(s => s.sim >= GROUPING_THRESHOLD)
                .slice(0, 3)
                .map(s => ({ id: s.a.id, title: s.a.title, link: s.a.link, source: s.a.source, similarity: s.sim }))
            sameGroup.forEach(s => matchedIds.add(s.id))

            similar = scored
                .filter(s => s.sim >= GROUPING_THRESHOLD - 0.15 && s.sim < GROUPING_THRESHOLD)
                .slice(0, 3)
                .map(s => ({ id: s.a.id, title: s.a.title, link: s.a.link, source: s.a.source, similarity: s.sim }))
            similar.forEach(s => matchedIds.add(s.id))
        }

        // カテゴリ別の関連（RSSカテゴリで最新順）
        const cats = (article.category || '').split(',').map(c => c.trim()).filter(Boolean)
        const primary = cats.find(c => c !== 'その他') || cats[0]
        let categoryArticles: PackArticle[] = []
        if (primary && primary !== 'その他') {
            categoryArticles = others
                .filter(a => (a.category || '').includes(primary) && !matchedIds.has(a.id))
                .sort((a, b) => (b.collected_at || '').localeCompare(a.collected_at || ''))
                .slice(0, 3)
        }

        return { sameGroup, similar, categoryArticles }
    }, [article, pack])

    if (status === 'loading') {
        return (
            <div className={`${isEmbedded ? 'h-full' : 'min-h-screen'} flex items-center justify-center text-muted-foreground`}>
                <Loader2 className="h-6 w-6 animate-spin" />
            </div>
        )
    }

    if (status === 'notfound' || !article) {
        return (
            <div className={`${isEmbedded ? 'h-full p-6' : 'min-h-screen'} flex flex-col items-center justify-center gap-3 text-muted-foreground`}>
                <p className="text-sm">記事が見つかりませんでした</p>
                {isEmbedded && onClose ? (
                    <Button variant="outline" size="sm" onClick={onClose} className="border-border">
                        <X className="w-4 h-4 mr-2" />閉じる
                    </Button>
                ) : (
                    <Button variant="outline" size="sm" asChild className="border-border">
                        <Link href="/"><ArrowLeft className="w-4 h-4 mr-2" />一覧に戻る</Link>
                    </Button>
                )}
            </div>
        )
    }

    const handleRelatedClick = (targetId: string) => (e: React.MouseEvent) => {
        if (!onSelectArticle) return
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        onSelectArticle(targetId)
    }

    const handleExternalClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        const handled = openExternalArticle(article.link, {
            articleId: article.id,
            side: externalSide ?? 'modal',
        })
        if (handled) e.preventDefault()
    }

    const categories = (article.category || '').split(',').map(c => c.trim()).filter(Boolean)
    const keywords: string[] = article.category_minor || []
    const primary = categories.find(c => c !== 'その他') || categories[0]

    const f = article.fact_score ?? 0
    const c = article.context_score ?? 0
    const p = article.perspective_score ?? 0
    const e = article.emotion_score ?? 0
    const i = article.immediacy_score ?? 0
    const hasNutrients = f > 0 || c > 0 || p > 0 || e > 0 || i > 0

    return (
        <div
            ref={scrollerRef}
            className={isEmbedded
                ? 'h-full overflow-y-auto bg-background text-foreground'
                : 'min-h-screen bg-background text-foreground py-8 px-4'}
        >
            <div className={isEmbedded ? 'px-4 py-3 md:px-5 md:py-4' : 'max-w-3xl xl:max-w-6xl mx-auto'}>
                {isEmbedded ? (
                    <header className="sticky top-0 z-10 -mx-4 -mt-3 mb-4 md:-mx-5 md:-mt-4 px-4 py-2.5 md:px-5 bg-background/95 backdrop-blur border-b border-border flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-muted-foreground truncate">
                            {layout === 'modal' ? '記事詳細' : '詳細ビュー'} · {sourceOf(article)}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                            <BookmarkButton articleId={article.id} />
                            <Button variant="ghost" size="icon" asChild className="h-8 w-8 text-muted-foreground hover:text-foreground" title="全画面で開く">
                                <Link href={`/article/${article.id}`} aria-label="全画面で開く">
                                    <Maximize2 className="w-3.5 h-3.5" />
                                </Link>
                            </Button>
                            {onClose && (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={onClose}
                                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                    aria-label="閉じる"
                                >
                                    <X className="w-4 h-4" />
                                </Button>
                            )}
                        </div>
                    </header>
                ) : (
                    <header className="mb-6 flex items-center justify-between gap-3">
                        <Button variant="ghost" size="sm" asChild className="text-muted-foreground hover:text-foreground pl-0">
                            <Link href="/">
                                <ArrowLeft className="w-4 h-4 mr-2" />
                                一覧に戻る
                            </Link>
                        </Button>
                        <BookmarkButton articleId={article.id} />
                    </header>
                )}

                <article className={isEmbedded ? 'space-y-5' : 'space-y-8'}>
                    {/* 横長ページでは2カラム、組み込み（ペイン/モーダル）では1カラム */}
                    <div className={isEmbedded
                        ? 'space-y-5'
                        : 'space-y-8 xl:space-y-0 xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:gap-6 xl:items-start'}>
                        <div className={isEmbedded ? 'space-y-5 min-w-0' : 'space-y-8 min-w-0'}>

                    <div className="space-y-4">
                        <div className="flex flex-wrap gap-2">
                            {categories.map((cat) => (
                                <Badge key={cat} variant="secondary" className="bg-accent text-primary border-primary/25">
                                    {cat}
                                </Badge>
                            ))}
                            {article.category_medium && article.category_medium !== 'その他' && (
                                <Badge variant="secondary" className="bg-emerald-50 text-emerald-600 border-emerald-200">
                                    {article.category_medium}
                                </Badge>
                            )}
                        </div>

                        <h1
                            className={isEmbedded ? 'font-bold leading-snug text-foreground' : 'font-bold leading-tight text-foreground'}
                            style={{ fontSize: isEmbedded ? 'calc(var(--fs-title-lg) + 2px)' : 'max(24px, calc(var(--fs-title-lg) + 6px))' }}
                        >
                            {article.title}
                        </h1>

                        <div className="flex items-center gap-4 text-sm text-muted-foreground">
                            <span className="flex items-center gap-1">
                                <Calendar className="w-4 h-4" />
                                {article.published ? new Date(article.published).toLocaleDateString('ja-JP') : '日付不明'}
                            </span>
                        </div>

                        {keywords.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 items-center">
                                <Tag className="w-3.5 h-3.5 text-muted-foreground" />
                                {keywords.map((kw) => (
                                    <WatchTagChip key={kw} tag={kw} />
                                ))}
                                <span className="text-[10px] text-muted-foreground/70">タップでウォッチ（トップに常時表示）</span>
                            </div>
                        )}
                    </div>

                    {/* 画像は「確認できる程度」の小さめサムネイルに留める（軽微利用）。
                        クロップせず(object-contain)、出典を明記する。 */}
                    {article.image_url && (
                        <figure className="w-full max-w-sm">
                            <div className="relative h-40 sm:h-44 overflow-hidden rounded-xl border border-border bg-secondary/40">
                                <SafeImage src={article.image_url} alt={article.title} className="w-full h-full object-contain" />
                            </div>
                            <figcaption className="mt-1 text-[10px] text-muted-foreground">
                                画像: 配信元（{sourceOf(article)}）
                            </figcaption>
                        </figure>
                    )}

                    {/* 概要はごく短い抜粋（スニペット）に留め、本文は配信元へ誘導する */}
                    <div className={`bg-card border border-border rounded-xl ${isEmbedded ? 'p-4' : 'p-6 md:p-8'}`}>
                        <h2 className={`${isEmbedded ? 'text-base mb-2' : 'text-xl mb-4'} font-bold text-foreground`}>概要</h2>
                        <p
                            className="text-zinc-700 leading-relaxed whitespace-pre-wrap"
                            style={{ fontSize: isEmbedded ? 'calc(var(--fs-body) + 1px)' : 'calc(var(--fs-body) + 3px)' }}
                        >
                            {stripHtml(article.summary).slice(0, 120)}…
                        </p>
                        <p className="mt-2.5 text-muted-foreground" style={{ fontSize: 'var(--fs-meta)' }}>
                            続きは配信元（{sourceOf(article)}）の元記事でお読みください。
                        </p>
                    </div>

                    {/* この記事への反応（1タップの主観表明）— 栄養素より先に */}
                    <ReactionBar articleId={article.id} />

                    <div className={`flex justify-center ${isEmbedded ? 'pt-1' : 'pt-4'}`}>
                        <Button variant="outline" size="lg" asChild className="bg-accent border-primary/25 text-primary hover:bg-accent hover:text-accent-foreground gap-2 w-full max-w-sm">
                            <a href={article.link} target="_blank" rel="noopener noreferrer" onClick={handleExternalClick}>
                                <ExternalLink className="w-5 h-5" />
                                元の記事を読む（{sourceOf(article)}）
                            </a>
                        </Button>
                    </div>

                        </div>

                        <aside className={isEmbedded ? 'space-y-4 min-w-0' : 'space-y-6 min-w-0'}>
                    {/* 栄養素 */}
                    <div className={`bg-card border border-border rounded-xl ${isEmbedded ? 'p-4' : 'p-6'}`}>
                        <h2 className={`${isEmbedded ? 'text-base mb-2' : 'text-xl mb-4'} font-bold text-foreground flex items-center gap-2`}>
                            <span className="text-primary">⚡</span> ニュースの栄養素
                        </h2>
                        {hasNutrients ? (
                            <>
                                <p className={`${isEmbedded ? 'mb-3' : 'mb-6'} text-muted-foreground`} style={{ fontSize: 'var(--fs-meta)' }}>
                                    この記事に含まれる要素を5つの観点で分析しました。
                                </p>
                                <div className={`${isEmbedded ? 'h-[240px]' : 'h-[300px]'} w-full`}>
                                    <ClientNutrientRadar fact={f} context={c} perspective={p} emotion={e} immediacy={i} />
                                </div>
                                <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mt-4 text-xs text-muted-foreground text-center">
                                    <div>事実: <span className="text-zinc-700">{f}</span></div>
                                    <div>背景: <span className="text-zinc-700">{c}</span></div>
                                    <div>視点: <span className="text-zinc-700">{p}</span></div>
                                    <div>感情: <span className="text-zinc-700">{e}</span></div>
                                    <div>速報: <span className="text-zinc-700">{i}</span></div>
                                </div>
                            </>
                        ) : (
                            <p className="text-sm text-muted-foreground italic">
                                この記事はまだ栄養素が分析されていません（順次反映されます）。
                            </p>
                        )}
                    </div>

                    {/* もっと知る（AIに聞く＋人の反応。旧: AIで深掘り/みんなの反応を統合） */}
                    <KnowMorePanel articleId={article.id} title={article.title} link={article.link} />
                        </aside>
                    </div>

                    {/* 別の視点で読む（同一トピック） */}
                    {sameGroup.length > 0 && (
                        <div className="space-y-4 pt-6">
                            <h3 className="text-lg font-bold text-foreground border-l-4 border-primary pl-3">
                                別の視点で読む（{sameGroup.length}）
                            </h3>
                            <div className="grid gap-3">
                                {sameGroup.map((src) => (
                                    <Link key={src.id} href={`/article/${src.id}`} onClick={handleRelatedClick(src.id)}
                                        className="p-3 rounded-lg bg-card border border-border flex items-center justify-between hover:bg-secondary transition-colors">
                                        <div className="flex flex-col">
                                            <div className="flex items-center gap-2 mb-1">
                                                <span className="text-zinc-700 line-clamp-1" style={{ fontSize: 'var(--fs-title)' }}>{src.title}</span>
                                                <Badge variant="outline" className="text-[9px] h-4 px-1 bg-accent text-primary border-primary/25">
                                                    {Math.round(src.similarity * 100)}% Match
                                                </Badge>
                                            </div>
                                            <span className="text-muted-foreground uppercase" style={{ fontSize: 'var(--fs-meta)' }}>{sourceOf(src)}</span>
                                        </div>
                                        <ArrowLeft className="w-4 h-4 text-muted-foreground rotate-180" />
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* こちらもおすすめ（広めの類似） */}
                    {similar.length > 0 && (
                        <div className="space-y-4 pt-6">
                            <h3 className="text-lg font-bold text-muted-foreground border-l-4 border-border pl-3">
                                こちらの記事もおすすめ
                            </h3>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {similar.map((src) => (
                                    <Link key={src.id} href={`/article/${src.id}`} onClick={handleRelatedClick(src.id)}
                                        className="group p-4 rounded-xl bg-card border border-border hover:border-primary/30 transition-all">
                                        <span className="text-muted-foreground uppercase mb-2 block" style={{ fontSize: 'var(--fs-meta)' }}>{sourceOf(src)}</span>
                                        <h4 className="font-medium text-zinc-700 line-clamp-2 group-hover:text-primary transition-colors" style={{ fontSize: 'var(--fs-title)' }}>
                                            {src.title}
                                        </h4>
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* カテゴリ別 */}
                    {categoryArticles.length > 0 && (
                        <div className="space-y-4 pt-6">
                            <h3 className="text-lg font-bold text-emerald-600 border-l-4 border-emerald-500 pl-3">
                                「{primary}」の他の記事
                            </h3>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {categoryArticles.map((src) => (
                                    <Link key={src.id} href={`/article/${src.id}`} onClick={handleRelatedClick(src.id)}
                                        className="group p-4 rounded-xl bg-emerald-50/60 border border-emerald-200/60 hover:border-emerald-200 transition-all">
                                        <span className="text-muted-foreground uppercase mb-2 block" style={{ fontSize: 'var(--fs-meta)' }}>{sourceOf(src)}</span>
                                        <h4 className="font-medium text-zinc-700 line-clamp-2 group-hover:text-emerald-600 transition-colors" style={{ fontSize: 'var(--fs-title)' }}>
                                            {src.title}
                                        </h4>
                                    </Link>
                                ))}
                            </div>
                        </div>
                    )}

</article>
            </div>
        </div>
    )
}
