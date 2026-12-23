'use client'

import { useState, useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { toast } from 'sonner'
import { AppleLogo } from '@/components/apple-logo'
import { GooglePlayLogo } from '@/components/google-play-logo'
import { APP_STORE_URL, PLAY_STORE_URL } from '@/lib/types'
import {
    isNativeWrapper,
    hasNativeAppleSignIn,
    hasNativeGoogleSignIn,
    hasNativeOAuthSession,
    openNativeOAuthUrl,
    requestNativeAppleSignIn,
    requestNativeGoogleSignIn,
} from '@/lib/client/native-bridge'

export default function LoginPage() {
    // ネイティブアプリラッパー内かどうか。Apple/Google各プロバイダで
    // ネイティブブリッジが提供されている場合は signInWithIdToken 経路を使う。
    const [isNativeApp, setIsNativeApp] = useState(false)
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        setIsNativeApp(isNativeWrapper())
    }, [])

    const handleLogin = async () => {
        if (hasNativeGoogleSignIn()) {
            setBusy(true)
            try {
                const { token, nonce } = await requestNativeGoogleSignIn()
                const supabase = createClient()
                const { error } = await supabase.auth.signInWithIdToken({
                    provider: 'google',
                    token,
                    ...(nonce ? { nonce } : {}),
                })
                setBusy(false)
                if (error) {
                    toast.error('ログインに失敗しました', { description: error.message })
                } else {
                    window.location.href = '/'
                }
            } catch {
                setBusy(false)
                toast.error('Googleでのログインに失敗しました')
            }
            return
        }

        if (hasNativeOAuthSession()) {
            setBusy(true)
            const supabase = createClient()
            const { data, error } = await supabase.auth.signInWithOAuth({
                provider: 'google',
                options: {
                    redirectTo: 'ownnews://auth/callback',
                    skipBrowserRedirect: true,
                },
            })
            if (error || !data?.url) {
                setBusy(false)
                toast.error('ログインに失敗しました', { description: error?.message })
                return
            }
            const opened = openNativeOAuthUrl(data.url, () => setBusy(false))
            if (!opened) {
                setBusy(false)
                toast.error('認証画面を開けませんでした')
            }
            return
        }

        const supabase = createClient()
        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
                redirectTo: `${window.location.origin}/auth/callback`,
            },
        })

        if (error) {
            toast.error('ログインに失敗しました', {
                description: error.message,
            })
        }
    }

    const handleAppleLogin = async () => {
        // 通常のブラウザ・Android（ネイティブSIWA非対応）: SupabaseのOAuthフロー
        if (!hasNativeAppleSignIn()) {
            if (hasNativeOAuthSession()) {
                setBusy(true)
                const supabase = createClient()
                const { data, error } = await supabase.auth.signInWithOAuth({
                    provider: 'apple',
                    options: {
                        redirectTo: 'ownnews://auth/callback',
                        skipBrowserRedirect: true,
                    },
                })
                if (error || !data?.url) {
                    setBusy(false)
                    toast.error('ログインに失敗しました', { description: error?.message })
                    return
                }
                const opened = openNativeOAuthUrl(data.url, () => setBusy(false))
                if (!opened) {
                    setBusy(false)
                    toast.error('認証画面を開けませんでした')
                }
                return
            }
            setBusy(true)
            const supabase = createClient()
            supabase.auth.signInWithOAuth({
                provider: 'apple',
                options: { redirectTo: `${window.location.origin}/auth/callback` },
            }).then(({ error }) => {
                if (error) {
                    setBusy(false)
                    toast.error('ログインに失敗しました', { description: error.message })
                }
                // 成功時はAppleへリダイレクトするので、busyは解除しない
            })
            return
        }

        // iOSアプリ内: ネイティブのSign in with Apple（統一ブリッジ経由）
        setBusy(true)
        try {
            const { token, nonce } = await requestNativeAppleSignIn()
            const supabase = createClient()
            const { error } = await supabase.auth.signInWithIdToken({
                provider: 'apple',
                token,
                nonce,
            })
            setBusy(false)
            if (error) {
                toast.error('ログインに失敗しました', { description: error.message })
            } else {
                window.location.href = '/'
            }
        } catch {
            setBusy(false)
            toast.error('Appleでのログインに失敗しました')
        }
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-background p-4">
            <Card className="w-full max-w-md border-border bg-card relative z-10 shadow-sm">
                <CardHeader className="text-center">
                    <CardTitle className="text-2xl font-bold text-primary">
                        OwnNews
                    </CardTitle>
                    <CardDescription className="text-muted-foreground">
                        情報的健康を保つニュースリーダー
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <p className="text-[13px] text-center text-zinc-700 leading-relaxed">
                        アカウントでログインすると、あなたの関心に合わせた
                        ニュースがパソコン・スマホで同期されます。
                    </p>

                    {/* Appleでサインインはアプリ・ブラウザの両方で表示する。
                        経路は異なる（アプリ=ネイティブ / ブラウザ=OAuth）が、
                        Apple側では同一ユーザーになるため端末間で履歴が同期される。 */}
                    <Button
                        className="w-full h-12 bg-black text-white hover:bg-black/85 transition-all duration-300"
                        onClick={handleAppleLogin}
                        disabled={busy}
                    >
                        <AppleLogo className="w-5 h-5 mr-3" />
                        Appleでサインイン
                    </Button>

                    <Button
                        variant="outline"
                        className="w-full h-12 border-border hover:bg-secondary hover:text-foreground transition-all duration-300 group"
                        onClick={handleLogin}
                    >
                        <svg className="w-5 h-5 mr-3 group-hover:scale-110 transition-transform" viewBox="0 0 24 24">
                            <path
                                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                                fill="#4285F4"
                            />
                            <path
                                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                                fill="#34A853"
                            />
                            <path
                                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                                fill="#FBBC05"
                            />
                            <path
                                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                                fill="#EA4335"
                            />
                        </svg>
                        Googleでログイン
                    </Button>

                    {/* アプリ内では不要（既にアプリを使っている）ので出さない */}
                    {!isNativeApp && (
                        <div className="flex flex-col items-center gap-1.5 text-[12px] text-muted-foreground border-t border-border pt-4">
                            <span>スマートフォン向けのアプリ版もあります</span>
                            <div className="flex items-center gap-4">
                                <a
                                    href={APP_STORE_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1.5 hover:text-foreground transition-colors"
                                >
                                    <AppleLogo className="w-3 h-3" />iPhone
                                </a>
                                <a
                                    href={PLAY_STORE_URL}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center gap-1.5 hover:text-foreground transition-colors"
                                >
                                    <GooglePlayLogo className="w-3 h-3" />Android
                                </a>
                            </div>
                        </div>
                    )}

                    <p className="text-center">
                        <a href="/welcome" className="text-[12px] text-muted-foreground hover:text-primary transition-colors">
                            OwnNewsとは？ — サービス紹介を見る
                        </a>
                    </p>
                </CardContent>
            </Card>
        </div>
    )
}
