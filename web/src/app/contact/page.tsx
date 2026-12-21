import Link from 'next/link'
import { ArrowLeft, Mail, Building2, Newspaper } from 'lucide-react'

export const runtime = 'edge'

export const metadata = {
    title: 'お問い合わせ | OwnNews',
    description: 'OwnNewsの連絡先（お問い合わせ窓口）・運営者情報',
}

const EMAIL = 'yutaka@arakawa-lab.com'

// 連絡先ページ（公開）。Google Play「ニュース&雑誌」ポリシーが求める
// 「連絡先情報であることを明示したページ」。アプリ内（設定画面）からもリンクする。
export default function ContactPage() {
    return (
        <div className="min-h-screen bg-background text-foreground">
            <header className="border-b border-border">
                <div className="max-w-3xl mx-auto px-5 h-14 flex items-center justify-between">
                    <span className="text-lg font-bold tracking-tight text-primary">OwnNews</span>
                    <Link href="/" className="text-[13px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                        <ArrowLeft className="w-4 h-4" />トップへ
                    </Link>
                </div>
            </header>

            <main className="max-w-3xl mx-auto px-5 py-10 space-y-8">
                <h1 className="text-2xl font-bold tracking-tight">お問い合わせ（連絡先）</h1>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Mail className="w-5 h-5 text-primary" />連絡先
                    </h2>
                    <div className="bg-card border border-border rounded-xl p-5 text-[15.5px] leading-relaxed space-y-1">
                        <p>
                            メール:{' '}
                            <a href={`mailto:${EMAIL}?subject=OwnNews%20%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B`} className="text-primary hover:underline">
                                {EMAIL}
                            </a>
                        </p>
                        <p className="text-muted-foreground text-[14px]">
                            アプリの使い方・不具合のご報告・ご意見・データの削除依頼など、すべてこちらで受け付けています。
                            件名に「OwnNews」と入れてお送りください。
                        </p>
                    </div>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Building2 className="w-5 h-5 text-primary" />運営者
                    </h2>
                    <div className="bg-card border border-border rounded-xl p-5 text-[15.5px] leading-relaxed space-y-1 text-muted-foreground">
                        <p>HumanoPhilic Systems Lab.（荒川研究室）</p>
                        <p>大学の研究プロジェクトとして運営しています（非営利・広告なし）。</p>
                        <p>
                            ウェブサイト:{' '}
                            <a href="https://ownnews-web.pages.dev/" className="text-primary hover:underline">https://ownnews-web.pages.dev/</a>
                        </p>
                    </div>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Newspaper className="w-5 h-5 text-primary" />記事の出典について
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        掲載している記事には、すべて配信元（報道機関名）を表示し、本文は配信元のサイトでお読みいただく形にしています。
                        記事は直近7日以内のものだけを掲載しています。報道機関・権利者の方からの掲載停止・削除のご依頼も、上記の連絡先で受け付けます。
                    </p>
                </section>

                <p className="text-[13px] text-muted-foreground">
                    関連ページ:{' '}
                    <Link href="/about" className="text-primary hover:underline">このサービスについて</Link>
                    {' · '}
                    <Link href="/privacy" className="text-primary hover:underline">プライバシーポリシー</Link>
                    {' · '}
                    <Link href="/algorithm" className="text-primary hover:underline">アルゴリズムの開示</Link>
                </p>
            </main>

            <footer className="border-t border-border">
                <div className="max-w-3xl mx-auto px-5 py-6 text-[11px] text-muted-foreground">
                    OwnNews — 情報的健康を保つニュースリーダー（研究プロジェクト）
                </div>
            </footer>
        </div>
    )
}
