import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { AppSidebar } from '@/components/app-sidebar'
import { MobileNav } from '@/components/mobile-nav'
import { VersionBadge } from '@/components/version-badge'
import { CloudSync } from '@/components/cloud-sync'
import { InstallPrompt } from '@/components/install-prompt'

export const runtime = 'edge'

// 複数人が使うサイト。Googleログインでユーザーを識別し、推薦データを
// 運営Supabaseにユーザー単位で保存する（推薦計算は各端末で実行）。
export default async function MainLayout({
    children,
}: {
    children: React.ReactNode
}) {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
        // 未ログインはランディングページへ（サービス紹介＋ログイン導線）
        redirect('/welcome')
    }

    return (
        <div className="fixed inset-0 flex overflow-hidden bg-background text-foreground">
            <CloudSync />
            <AppSidebar userEmail={user.email ?? ''} />
            <main className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-[env(safe-area-inset-bottom)]">
                {children}
            </main>
            <MobileNav />
            <InstallPrompt />
            <VersionBadge />
        </div>
    )
}
