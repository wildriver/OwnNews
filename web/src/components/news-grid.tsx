import { ArticleCard } from "@/components/article-card"
import { GroupedArticle } from "@/lib/types"

interface NewsGridProps {
    articles: GroupedArticle[]
    outsideBubble?: boolean
    onCategoryClick?: (category: string) => void
    /** セクション先頭を大型カードにするか（既定: true） */
    withFeatured?: boolean
    /** 2画面Splitモード等でページ遷移せず記事を開く */
    onArticleSelect?: (articleId: string) => void
    selectedArticleId?: string | null
    /** Splitモード Primary ペイン向けのコンパクト列数 */
    compactCols?: boolean
}

// 高密度レイアウト:
//  - モバイル: 白いパネル内のリスト行（ヘアライン区切り）。先頭のみ画像大カード
//  - デスクトップ: 2〜3カラムのタイトなカードグリッド（compactCols時は1〜2カラム）
export function NewsGrid({
    articles,
    outsideBubble,
    onCategoryClick,
    withFeatured = true,
    onArticleSelect,
    selectedArticleId,
    compactCols = false,
}: NewsGridProps) {
    if (!articles.length) {
        return (
            <div className="text-center py-14 text-sm text-muted-foreground bg-card border border-border rounded-xl">
                記事が見つかりませんでした
            </div>
        )
    }

    // 先頭の「画像を持つ」記事をフィーチャード枠に（先頭3件から探す）
    let featuredIdx = -1
    if (withFeatured) {
        featuredIdx = articles.slice(0, 3).findIndex(a => a.image_url)
        if (featuredIdx === -1) featuredIdx = 0
    }
    const featured = featuredIdx >= 0 ? articles[featuredIdx] : null
    const rest = featuredIdx >= 0 ? articles.filter((_, i) => i !== featuredIdx) : articles

    return (
        <div className={compactCols
            ? 'grid grid-cols-1 xl:grid-cols-2 gap-2'
            : 'md:grid md:grid-cols-2 xl:grid-cols-3 md:gap-2 bg-card md:bg-transparent border border-border md:border-0 rounded-xl md:rounded-none overflow-hidden divide-y divide-border md:divide-y-0'}>
            {featured && (
                // key に featured.id を付けて、記事が差し替わったら確実に再マウントする
                // （付けないとインスタンス再利用で内部状態が残り、空カード化する）
                <div key={featured.id} className={compactCols
                    ? 'xl:col-span-2 bg-card border border-border rounded-lg overflow-hidden'
                    : 'md:col-span-2 xl:col-span-1 xl:row-span-2 md:bg-card md:border md:border-border md:rounded-lg md:overflow-hidden'}>
                    <ArticleCard
                        article={featured}
                        variant="featured"
                        outsideBubble={outsideBubble || featured.inBubble === false}
                        onCategoryClick={onCategoryClick}
                        onArticleSelect={onArticleSelect}
                        selectedArticleId={selectedArticleId}
                    />
                </div>
            )}
            {rest.map((article) => (
                <div key={article.id} className={compactCols
                    ? 'bg-card border border-border rounded-lg overflow-hidden'
                    : 'md:bg-card md:border md:border-border md:rounded-lg'}>
                    <ArticleCard
                        article={article}
                        outsideBubble={outsideBubble || article.inBubble === false}
                        onCategoryClick={onCategoryClick}
                        onArticleSelect={onArticleSelect}
                        selectedArticleId={selectedArticleId}
                    />
                </div>
            ))}
        </div>
    )
}
