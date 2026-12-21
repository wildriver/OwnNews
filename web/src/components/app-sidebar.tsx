'use client'

import { useState, useEffect, Suspense } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Separator } from '@/components/ui/separator'
import { LayoutDashboard, Newspaper, Settings, Activity, History, LogOut, ShieldCheck, PanelLeftOpen, PanelLeftClose } from 'lucide-react'
import { HealthStats } from '@/lib/types'
import { DateFilterClient } from '@/components/date-filter-client'
import { SidebarSearch } from '@/components/sidebar-search'
import { getAllInteractions } from '@/lib/client/store'
import { computeHealthStats } from '@/lib/client/health-local'
import { INTERACTION_EVENT } from '@/lib/client/interactions'
import { SYNCED_EVENT } from '@/lib/client/sync'
import { checkIsAdmin } from '@/lib/client/admin'
import { useLayoutPrefs } from '@/lib/client/layout-prefs'

const NAV_ITEMS = [
    { href: '/', label: 'ニュース', icon: Newspaper },
    { href: '/dashboard', label: 'ダッシュボード', icon: LayoutDashboard },
    { href: '/history', label: '履歴', icon: History },
    { href: '/settings', label: '設定', icon: Settings },
]

export function AppSidebar({ userEmail }: { userEmail: string }) {
    const pathname = usePathname()
    const { layoutMode } = useLayoutPrefs()
    const [manualExpand, setManualExpand] = useState(false)
    const [healthStats, setHealthStats] = useState<HealthStats | null>(null)
    const [isAdmin, setIsAdmin] = useState(false)

    const isDualModeOnHome = pathname === '/' && (layoutMode === 'split' || layoutMode === 'map')
    const isRail = isDualModeOnHome && !manualExpand

    useEffect(() => {
        if (!isDualModeOnHome) setManualExpand(false)
    }, [isDualModeOnHome])

    // 運営（管理者）だけに「運営」リンクを出す。判定はDB側RPCで行う。
    useEffect(() => {
        let cancelled = false
        checkIsAdmin().then(ok => { if (!cancelled) setIsAdmin(ok) }).catch(() => {})
        return () => { cancelled = true }
    }, [])

    useEffect(() => {
        let cancelled = false
        const load = async () => {
            try {
                const interactions = await getAllInteractions()
                if (!cancelled) setHealthStats(computeHealthStats(interactions, '30d'))
            } catch { /* IndexedDB未対応環境では統計非表示 */ }
        }
        load()
        window.addEventListener(INTERACTION_EVENT, load)
        // ログイン直後はクラウド同期の完了前にmountするため、同期完了でも再計算する
        // （これが無いと初回ログイン時に多様性スコアが0のまま表示される）
        window.addEventListener(SYNCED_EVENT, load)
        return () => {
            cancelled = true
            window.removeEventListener(INTERACTION_EVENT, load)
            window.removeEventListener(SYNCED_EVENT, load)
        }
    }, [])

    const getScoreColor = (score: number) => {
        if (score >= 70) return 'text-primary'
        if (score >= 40) return 'text-amber-600'
        return 'text-rose-600'
    }

    const navItems = [...NAV_ITEMS, ...(isAdmin ? [{ href: '/admin', label: '運営', icon: ShieldCheck }] : [])]

    if (isRail) {
        return (
            <aside className="w-[60px] border-r border-border bg-sidebar hidden md:flex flex-col items-center py-3 h-full min-h-0 overflow-y-auto overscroll-y-contain shrink-0 gap-2">
                <Link
                    href="/"
                    title="OwnNews"
                    className="w-9 h-9 rounded-xl overflow-hidden border border-border/80 shadow-xs hover:opacity-90 transition-opacity shrink-0"
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/icon-192.png?v=2" alt="OwnNews" className="w-full h-full object-cover" />
                </Link>
                <button
                    type="button"
                    onClick={() => setManualExpand(true)}
                    title="サイドバーを展開"
                    aria-label="サイドバーを展開"
                    className="w-9 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors cursor-pointer"
                >
                    <PanelLeftOpen className="w-4 h-4" />
                </button>

                <Separator className="w-7 bg-border my-1" />

                <nav className="flex flex-col items-center gap-1.5 flex-1">
                    {navItems.map(({ href, label, icon: Icon }) => {
                        const active = href === '/' ? pathname === '/' : pathname.startsWith(href)
                        return (
                            <Link
                                key={href}
                                href={href}
                                title={label}
                                aria-label={label}
                                className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${active
                                    ? 'bg-accent text-accent-foreground'
                                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                                    }`}
                            >
                                <Icon className="h-[18px] w-[18px]" />
                            </Link>
                        )
                    })}
                </nav>

                {healthStats && (
                    <Link
                        href="/dashboard"
                        title={`多様性スコア: ${healthStats.diversity_score}/100`}
                        className="mt-auto w-10 py-1.5 rounded-lg bg-card border border-border flex flex-col items-center hover:border-primary/40 transition-colors"
                    >
                        <Activity className="w-3 h-3 text-muted-foreground mb-0.5" />
                        <span className={`text-[11px] font-bold leading-none tnum ${getScoreColor(healthStats.diversity_score)}`}>
                            {healthStats.diversity_score}
                        </span>
                    </Link>
                )}
            </aside>
        )
    }

    return (
        <aside className="w-60 border-r border-border bg-sidebar hidden md:flex flex-col h-full min-h-0 overflow-hidden shrink-0">
            <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src="/icon-192.png?v=2"
                        alt="OwnNews"
                        className="w-8 h-8 rounded-lg object-cover border border-border/80 shrink-0"
                    />
                    <div className="min-w-0">
                        <h1 className="text-xl font-bold tracking-tight text-primary leading-tight">OwnNews</h1>
                        <p className="text-[10px] text-muted-foreground mt-0.5 truncate">情報的健康を保つニュース</p>
                    </div>
                </div>
                {isDualModeOnHome && (
                    <button
                        type="button"
                        onClick={() => setManualExpand(false)}
                        title="レール表示に折りたたむ"
                        aria-label="レール表示に折りたたむ"
                        className="mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors cursor-pointer shrink-0"
                    >
                        <PanelLeftClose className="w-4 h-4" />
                    </button>
                )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-3 py-1">
                <div className="space-y-4">
                    <nav className="space-y-0.5">
                        {navItems.map(({ href, label, icon: Icon }) => {
                            const active = href === '/' ? pathname === '/' : pathname.startsWith(href)
                            return (
                                <Link
                                    key={href}
                                    href={href}
                                    className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors ${active
                                        ? 'bg-accent text-accent-foreground'
                                        : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                                        }`}
                                >
                                    <Icon className="h-4 w-4" />
                                    {label}
                                </Link>
                            )
                        })}
                    </nav>

                    <Separator className="bg-border" />

                    {/* useSearchParams（現在の?qへの追従）を使うためSuspenseで包む */}
                    <Suspense fallback={null}>
                        <SidebarSearch />
                    </Suspense>

                    <Separator className="bg-border" />

                    <DateFilterClient />

                    <Separator className="bg-border" />

                    {healthStats && (
                        <div className="px-1">
                            <h3 className="text-[10px] font-semibold text-muted-foreground mb-2 uppercase tracking-wider flex items-center gap-1.5">
                                <Activity className="w-3 h-3" />
                                情報的健康
                            </h3>

                            <div className="bg-card rounded-lg p-3 space-y-3 border border-border">
                                <div>
                                    <div className="text-[10px] text-muted-foreground mb-0.5">多様性スコア</div>
                                    <div className={`text-xl font-bold tnum ${getScoreColor(healthStats.diversity_score)}`}>
                                        {healthStats.diversity_score}
                                        <span className="text-[11px] font-normal text-muted-foreground">/100</span>
                                    </div>
                                </div>

                                <div>
                                    <div className="text-[10px] text-muted-foreground mb-0.5">摂取バランス</div>
                                    <div className="text-[13px] font-medium">{healthStats.bias_level}</div>
                                    {healthStats.dominant_category && (
                                        <div className="text-[10px] text-muted-foreground mt-0.5">
                                            最多: {healthStats.dominant_category}（{Math.round(healthStats.dominant_ratio * 100)}%）
                                        </div>
                                    )}
                                </div>

                                {healthStats.missing_categories.length > 0 && (
                                    <div className="pt-2 border-t border-border">
                                        <div className="text-[10px] text-muted-foreground mb-1.5">足りない栄養</div>
                                        <div className="flex flex-wrap gap-1">
                                            {healthStats.missing_categories.slice(0, 3).map(c => (
                                                <Link
                                                    key={c}
                                                    href={`/?category=${encodeURIComponent(c)}`}
                                                    className="text-[10px] px-1.5 py-0.5 bg-secondary text-secondary-foreground rounded border border-border hover:text-primary hover:border-primary/40 transition-colors"
                                                >
                                                    {c}
                                                </Link>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-border shrink-0">
                <div className="flex items-center gap-2.5 px-1 mb-2">
                    <div className="w-8 h-8 rounded-full bg-primary/15 text-primary flex items-center justify-center text-xs font-bold shrink-0">
                        {(userEmail || '?').charAt(0).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="text-[12px] font-medium text-foreground truncate">
                            {userEmail ? userEmail.split('@')[0] : 'ゲスト'}
                        </div>
                        <div className="text-[10px] text-muted-foreground truncate">{userEmail}</div>
                    </div>
                </div>
                <Link
                    href="/contact"
                    className="block px-3 pb-0.5 text-[10px] text-muted-foreground/70 hover:text-foreground transition-colors"
                >
                    お問い合わせ（連絡先）
                </Link>
                <Link
                    href="/about"
                    className="block px-3 pb-0.5 text-[10px] text-muted-foreground/70 hover:text-foreground transition-colors"
                >
                    このサービスについて（運営者情報）
                </Link>
                <Link
                    href="/algorithm"
                    className="block px-3 pb-1 text-[10px] text-muted-foreground/70 hover:text-foreground transition-colors"
                >
                    アルゴリズムの開示
                </Link>
                <form action="/auth/signout" method="post">
                    <button
                        type="submit"
                        className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-[12px] text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                    >
                        <LogOut className="h-3.5 w-3.5" />
                        ログアウト
                    </button>
                </form>
            </div>
        </aside>
    )
}
