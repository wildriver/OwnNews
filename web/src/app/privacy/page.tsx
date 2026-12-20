import Link from 'next/link'
import { ArrowLeft, ShieldCheck, Database, Smartphone, Bell, Trash2, Mail } from 'lucide-react'

export const runtime = 'edge'

export const metadata = {
    title: 'プライバシーポリシー | OwnNews',
    description: 'OwnNewsの個人情報・データの取り扱いについて',
}

// プライバシーポリシー（公開ページ）。App Store申請のPrivacy Policy URLとしても使用する。
// ローカルファースト設計（嗜好データは端末内・推薦計算はクライアント側）を正確に記述する。
export default function PrivacyPage() {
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
                <h1 className="text-2xl font-bold tracking-tight">プライバシーポリシー</h1>
                <p className="text-[13px] text-muted-foreground">最終更新日: 2026年12月21日</p>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <ShieldCheck className="w-5 h-5 text-primary" />基本方針
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        OwnNews（以下「本サービス」）は、大学研究室が研究目的で運営するニュースリーダーです。
                        本サービスは<strong className="text-foreground">「ニュース配信元に嗜好情報を渡さない」ユーザー側推薦</strong>の設計を
                        採用しています。ニュースの推薦計算はお使いの端末内で行われ、記事の配信元（CEEK.JP などのニュースソース）が
                        あなたの関心を把握して推薦を行うことはありません。
                        端末間の同期には、配信元とは独立した「ユーザー側の中間サーバ」（Supabase）を使います。
                        この中間サーバは本来ユーザー自身が用意できるもので、現在は研究室が代わりに運用しています。
                    </p>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Smartphone className="w-5 h-5 text-primary" />端末内に保存されるデータ
                    </h2>
                    <ul className="text-[15.5px] leading-relaxed text-muted-foreground list-disc pl-5 space-y-1">
                        <li>関心ベクトル（あなたの興味を表す数値表現）</li>
                        <li>記事パックのキャッシュ</li>
                        <li>フィード表示に関する設定</li>
                    </ul>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        これらは端末のブラウザストレージ（IndexedDB）に保存されます。ログインしていない場合は、端末の外には送信されません。
                    </p>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Database className="w-5 h-5 text-primary" />ログイン時に中間サーバへ保存されるデータ
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        GoogleアカウントまたはAppleアカウントでログインした場合、複数端末間での同期と研究のために、以下のデータを
                        中間サーバ（Supabase、現在は研究室が運用）に保存します。これらは行レベルセキュリティにより本人のみが
                        アクセスでき、他のユーザーからは見えません。ニュース配信元や第三者の広告・解析サービスには提供しません。
                    </p>
                    <ul className="text-[15.5px] leading-relaxed text-muted-foreground list-disc pl-5 space-y-1">
                        <li>メールアドレス（アカウント識別のため）</li>
                        <li>関心ベクトル（端末間で推薦結果をそろえるため）</li>
                        <li>閲覧・リアクション履歴（記事ID・操作種別・時刻・滞在時間など）</li>
                        <li>フィード設定（視野の広さ・ジャンルの表示/非表示・ウォッチ中のタグ）</li>
                        <li>操作ログ（スライダー操作や画面の表示など、操作したという事実。記事の内容や関心ベクトルは含みません）</li>
                    </ul>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        関心ベクトル・設定・閲覧履歴は、「設定」画面のエクスポート機能でいつでもファイルとして手元に書き出し、持ち運ぶことができます。
                        閲覧・リアクション履歴と操作ログは、情報摂取の多様性に関する研究のために、個人を特定しない形で統計的に分析することがあります。
                        閲覧数・リアクション数は個人を特定できない集計値として全ユーザー共通の
                        「世間の窓」機能（みんなが読んでいる記事の表示）にも利用されます。
                    </p>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Bell className="w-5 h-5 text-primary" />通知
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        iOS・Androidアプリの通知は端末内で予約されるローカル通知です（毎日決まった時刻）。
                        通知のために端末情報が外部に送信されることはありません。
                        Webブラウザ版のプッシュ通知を有効にした場合は、配信先を示す購読情報
                        （エンドポイントURL・公開鍵）をサーバに保存します。
                    </p>
                </section>

                <section id="delete-account" className="space-y-3 scroll-mt-6">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Trash2 className="w-5 h-5 text-primary" />データの削除・アカウント削除
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        OwnNews（対象アプリ名: <strong className="text-foreground">OwnNews</strong>）の
                        データ削除方法は以下の通りです。
                    </p>
                    <ul className="text-[15.5px] leading-relaxed text-muted-foreground list-disc pl-5 space-y-1.5">
                        <li>
                            <strong className="text-foreground">端末内データの削除:</strong>{' '}
                            アプリ内の「設定」画面から、関心ベクトル・記事キャッシュ・表示設定などの
                            ローカルデータをいつでも即座に全消去できます。
                        </li>
                        <li>
                            <strong className="text-foreground">アカウント・サーバ上データの削除申請:</strong>{' '}
                            アカウント情報（メールアドレス・関心ベクトル・閲覧／リアクション履歴・同期設定・操作ログ）の削除を
                            ご希望の場合は、登録メールアドレスから{' '}
                            <a href="mailto:yutaka@arakawa-lab.com?subject=OwnNews%20%E3%82%A2%E3%82%AB%E3%82%A6%E3%83%B3%E3%83%88%E5%89%8A%E9%99%A4%E5%B8%8C%E6%9C%9B" className="text-primary hover:underline">
                                yutaka@arakawa-lab.com
                            </a>{' '}
                            宛に件名「OwnNews アカウント削除希望」でご連絡ください。
                            本人確認のうえ、原則として30日以内にアカウントおよび紐付く個人データを完全に削除します。
                        </li>
                        <li>
                            <strong className="text-foreground">保持される情報:</strong>{' '}
                            削除後も、個人を特定できない形に匿名化済みの全体集計値（記事ごとの閲覧総数・リアクション総数）のみ
                            統計データとして保持されます。
                        </li>
                    </ul>
                </section>

                <section className="space-y-3">
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <Mail className="w-5 h-5 text-primary" />お問い合わせ
                    </h2>
                    <p className="text-[15.5px] leading-relaxed text-muted-foreground">
                        データの取り扱いに関するお問い合わせ:{' '}
                        <a href="mailto:yutaka@arakawa-lab.com" className="text-primary hover:underline">
                            yutaka@arakawa-lab.com
                        </a>
                    </p>
                </section>
            </main>
        </div>
    )
}
