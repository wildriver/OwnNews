'use client'

// 設定画面 — 設定可能な項目をここに集約する
//  1. アカウント・クラウド同期（Googleログイン状態。推薦データは運営Supabaseに保存）
//  2. フィードの調整（視野の広さ・ジャンルのON/OFF）※運営Supabaseへ同期
//  3. 関心プロファイル（学習状態・エクスポート/インポート/リセット）
//  4. 記事データの同期（記事キャッシュ状態・手動同期）

import { useState, useEffect, useRef } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
    Download, Upload, ShieldCheck, SlidersHorizontal, Brain, RefreshCw, Cloud, LogOut, Bell, LayoutPanelLeft, Type, RotateCcw, Mail,
} from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
    getAllInteractions, getAllArticles, getKV, setKV, putInteraction,
} from '@/lib/client/store'
import { LocalInteraction } from '@/lib/client/types'
import { getUserEmail, pushSettings, pushVector, deleteRemoteVector, SYNCED_EVENT } from '@/lib/client/sync'
import { getSubscriptionState, subscribePush, unsubscribePush } from '@/lib/client/push'
import { detectNativePlatform, NativePlatform } from '@/lib/client/native-bridge'
import { useLayoutPrefs, LayoutMode, PrimarySide } from '@/lib/client/layout-prefs'
import {
    useFontPrefs,
    FONT_PRESETS,
    BASE_FONT_MIN,
    BASE_FONT_MAX,
    MIN_FONT_MIN,
    MIN_FONT_MAX,
    DEFAULT_BASE_FONT_SIZE,
    DEFAULT_MIN_FONT_SIZE,
} from '@/lib/client/font-prefs'
import { LocalFilterSlider } from '@/components/local-filter-slider'
import { makeFilterChangeLogger } from '@/lib/client/events'
import { RSS_CATEGORIES, loadExcluded, saveExcluded } from '@/components/category-filter-bar'

export default function SettingsPage() {
    const [email, setEmail] = useState<string>('')
    const [interactionCount, setInteractionCount] = useState(0)
    const [hasVector, setHasVector] = useState(false)
    const [strength, setStrength] = useState(0.5)
    const logFilterChange = useRef(makeFilterChangeLogger('settings')).current
    const [excluded, setExcluded] = useState<Set<string>>(new Set())
    const [articleCount, setArticleCount] = useState(0)
    const [lastSync, setLastSync] = useState<string>('')
    const [syncing, setSyncing] = useState(false)
    const [pushState, setPushState] = useState<'unsupported' | 'denied' | 'subscribed' | 'unsubscribed'>('unsupported')
    const [pushBusy, setPushBusy] = useState(false)
    // ネイティブアプリラッパー内かどうか（Web Pushの代わりにネイティブのローカル通知が使われる）
    const [nativePlatform, setNativePlatform] = useState<NativePlatform>('web')
    const isNativeApp = nativePlatform !== 'web'
    const { layoutMode, setLayoutMode, primarySide, setPrimarySide } = useLayoutPrefs()
    const {
        baseSize,
        minSize,
        setBaseSize,
        setMinSize,
        setFontPrefs,
        resetFontPrefs,
    } = useFontPrefs()

    const reload = async () => {
        const [ints, arts, vec, str, syncMs] = await Promise.all([
            getAllInteractions(),
            getAllArticles(),
            getKV<number[]>('user_vector'),
            getKV<number>('filter_strength'),
            getKV<number>('pack_last_fetched_ms'),
        ])
        setInteractionCount(ints.length)
        setArticleCount(arts.length)
        setHasVector(!!vec)
        setStrength(str ?? 0.5)
        setLastSync(syncMs ? new Date(syncMs).toLocaleString('ja-JP') : '未同期')
        setExcluded(loadExcluded())
    }

    useEffect(() => {
        getUserEmail().then(e => setEmail(e ?? ''))
        reload()
        setNativePlatform(detectNativePlatform())
        getSubscriptionState().then(setPushState)
        window.addEventListener(SYNCED_EVENT, reload)
        return () => window.removeEventListener(SYNCED_EVENT, reload)
    }, [])

    // ---- 通知 ----
    const handlePushToggle = async () => {
        setPushBusy(true)
        try {
            if (pushState === 'subscribed') {
                const r = await unsubscribePush()
                if (r.ok) toast.info(r.message); else toast.error(r.message)
            } else {
                const r = await subscribePush()
                if (r.ok) toast.success(r.message); else toast.error(r.message)
            }
            setPushState(await getSubscriptionState())
        } finally {
            setPushBusy(false)
        }
    }

    // ---- フィード調整（運営Supabaseへ同期） ----
    const handleStrengthChange = async (v: number) => {
        logFilterChange(strength, v)   // 変動の記録（設定画面からの操作も同じ扱い）
        setStrength(v)
        await setKV('filter_strength', v)
        pushSettings({ filterStrength: v }).then(ok => {
            if (!ok) toast.error('サーバーへの保存に失敗しました（この端末には保存済み）')
        })
    }

    const toggleCategory = (cat: string) => {
        const next = new Set(excluded)
        if (next.has(cat)) next.delete(cat); else next.add(cat)
        setExcluded(next)
        saveExcluded(next)
        pushSettings({ excludedCategories: Array.from(next) }).then(ok => {
            if (!ok) toast.error('サーバーへの保存に失敗しました（この端末には保存済み）')
        })
    }

    // ---- 関心プロファイル ----
    const handleVectorReset = async () => {
        if (!confirm('関心プロファイル（学習済みベクトル）をリセットします。\n次にフィードを開いたとき、ジャンル選択からやり直せます。\n閲覧履歴は削除されません。よろしいですか？')) return
        await setKV('user_vector', null)
        await setKV('vector_updated_at', new Date().toISOString())
        // サーバー側の保管庫からも削除（残すと次の同期で古いベクトルが復活してしまう）
        const ok = await deleteRemoteVector()
        setHasVector(false)
        if (ok) toast.success('関心プロファイルをリセットしました（全端末に反映されます）')
        else toast.warning('この端末ではリセットしましたが、サーバーへの反映に失敗しました。通信環境の良いところで再度お試しください')
    }

    // ---- 記事データの同期 ----
    const handleManualSync = async () => {
        setSyncing(true)
        try {
            await setKV('pack_last_fetched_ms', 0)
            const { loadArticles } = await import('@/lib/client/pack')
            await loadArticles()
            await reload()
            toast.success('記事データを同期しました')
        } catch {
            toast.error('同期に失敗しました（通信環境をご確認ください）')
        } finally {
            setSyncing(false)
        }
    }

    // ---- エクスポート/インポート ----
    const handleExport = async () => {
        const [interactions, vector, str] = await Promise.all([
            getAllInteractions(),
            getKV<number[]>('user_vector'),
            getKV<number>('filter_strength'),
        ])
        const data = {
            version: 2,
            exported_at: new Date().toISOString(),
            vector: vector || null,
            filter_strength: str ?? 0.5,
            excluded_categories: Array.from(loadExcluded()),
            interactions,
        }
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `ownnews-profile-${new Date().toISOString().split('T')[0]}.json`
        a.click()
        URL.revokeObjectURL(a.href)
        toast.success('プロファイルを書き出しました')
    }

    const handleImport = () => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'application/json'
        input.onchange = async () => {
            const file = input.files?.[0]
            if (!file) return
            try {
                const data = JSON.parse(await file.text())
                const parts = [
                    data.vector ? '関心ベクトル' : null,
                    typeof data.filter_strength === 'number' ? '視野の広さ' : null,
                    Array.isArray(data.excluded_categories) ? 'ジャンル設定' : null,
                    Array.isArray(data.interactions) ? `閲覧履歴 ${data.interactions.length}件` : null,
                ].filter(Boolean).join('・')
                if (!parts) { toast.error('このファイルにはプロファイルデータが含まれていません'); return }
                if (!confirm(`ファイルの内容（${parts}）で現在のプロファイルを上書きします。よろしいですか？`)) return
                if (data.vector) {
                    await setKV('user_vector', data.vector)
                    await setKV('vector_updated_at', new Date().toISOString())
                    pushVector(data.vector, new Date().toISOString())
                }
                if (typeof data.filter_strength === 'number') {
                    await setKV('filter_strength', data.filter_strength)
                    pushSettings({ filterStrength: data.filter_strength })
                }
                if (Array.isArray(data.excluded_categories)) {
                    const next = new Set<string>(data.excluded_categories)
                    saveExcluded(next)
                    pushSettings({ excludedCategories: data.excluded_categories })
                }
                if (Array.isArray(data.interactions)) {
                    for (const i of data.interactions as LocalInteraction[]) {
                        await putInteraction({ ...i, synced: false })
                    }
                }
                toast.success('プロファイルを読み込みました')
                await reload()
            } catch {
                toast.error('ファイルの読み込みに失敗しました')
            }
        }
        input.click()
    }

    return (
        <div className="min-h-full bg-background text-foreground p-4 md:p-8 pb-12">
            <div className="max-w-3xl mx-auto space-y-5">
                <header>
                    <h1 className="text-xl font-bold tracking-tight">設定</h1>
                    <p className="text-[12px] text-muted-foreground">フィードの調整とデータの管理</p>
                </header>

                {/* 1. アカウント・クラウド同期 */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <Cloud className="w-4 h-4 text-primary" />
                            アカウント・クラウド同期
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            推薦データ（関心プロファイル・フィルタ強度・ジャンル設定・閲覧履歴）は、
                            このGoogleアカウントに紐づけて安全に保存され、パソコンとスマホで自動同期されます。
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between gap-3 flex-wrap">
                        <div className="flex items-center gap-2.5">
                            <div className="w-9 h-9 rounded-full bg-primary/15 text-primary flex items-center justify-center text-sm font-bold">
                                {(email || '?').charAt(0).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                                <div className="text-[13px] font-medium">{email ? email.split('@')[0] : '未ログイン'}</div>
                                <div className="text-[11px] text-muted-foreground truncate">{email}</div>
                            </div>
                        </div>
                        <form action="/auth/signout" method="post">
                            <Button type="submit" variant="outline" size="sm" className="border-border text-muted-foreground hover:text-foreground">
                                <LogOut className="w-3.5 h-3.5 mr-1.5" />ログアウト
                            </Button>
                        </form>
                    </CardContent>
                </Card>

                {/* プライバシー説明 */}
                <div className="p-3.5 rounded-xl bg-accent border border-primary/20 flex gap-2.5 text-sm">
                    <ShieldCheck className="w-5 h-5 text-primary shrink-0 mt-0.5" />
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                        ニュースの推薦計算はすべてこの端末の中で行われます。運営サーバーはあなたの推薦データを保存しますが、
                        推薦アルゴリズムをサーバー側で実行することはありません。データは他のユーザーからは見えません。
                    </p>
                </div>

                {/* 通知 */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <Bell className="w-4 h-4 text-primary" />
                            毎日のニュース通知
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            {isNativeApp
                                ? 'ニュースを読むきっかけとして、毎日決まった時刻にお知らせします。'
                                : '新しいニュースが届いたら、毎朝1回プッシュ通知でお知らせします。'}
                        </CardDescription>
                    </CardHeader>
                    {isNativeApp ? (
                        <CardContent className="space-y-2">
                            <p className="text-[13px]">
                                毎日 <span className="font-medium text-foreground">8時・12時・15時・18時・22時</span> に通知が届きます。
                            </p>
                            <p className="text-[11px] text-muted-foreground/70 leading-relaxed">
                                {nativePlatform === 'android'
                                    ? '通知のオン/オフは Android の「設定 > アプリ > OwnNews > 通知」から変更できます。'
                                    : '通知のオン/オフは iPhone / iPad の「設定 > アプリ > OwnNews > 通知」から変更できます。'}
                            </p>
                        </CardContent>
                    ) : (
                    <CardContent className="space-y-2">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div className="text-[13px]">
                                状態: {
                                    pushState === 'subscribed' ? <span className="text-primary font-medium">オン</span>
                                        : pushState === 'denied' ? <span className="text-rose-600">ブラウザでブロック中</span>
                                            : pushState === 'unsupported' ? <span className="text-muted-foreground">この端末では非対応</span>
                                                : <span className="text-muted-foreground">オフ</span>
                                }
                            </div>
                            <Button
                                size="sm"
                                onClick={handlePushToggle}
                                disabled={pushBusy || pushState === 'unsupported' || pushState === 'denied'}
                                className={pushState === 'subscribed'
                                    ? 'bg-secondary text-foreground hover:bg-secondary/80 border border-border'
                                    : 'bg-primary hover:bg-primary/90 text-primary-foreground'}
                            >
                                {pushBusy ? <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Bell className="w-3.5 h-3.5 mr-1.5" />}
                                {pushState === 'subscribed' ? '通知をオフにする' : '通知をオンにする'}
                            </Button>
                        </div>
                        {pushState === 'denied' && (
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                                ブラウザの設定でこのサイトの通知がブロックされています。サイト設定から許可に変更してください。
                            </p>
                        )}
                        <p className="text-[11px] text-muted-foreground/70 leading-relaxed">
                            ※ iPhoneのSafariでは、先に「ホーム画面に追加」してから開くと通知を受け取れます。
                        </p>
                    </CardContent>
                    )}
                </Card>

                {/* 2. フィードの調整 */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <SlidersHorizontal className="w-4 h-4 text-primary" />
                            フィードの調整
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            視野の広さ（バブル外記事の割合）とジャンルの表示/非表示。フィード画面の操作と連動し、端末間で同期されます。
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <LocalFilterSlider value={strength} onChange={handleStrengthChange} />
                        <div>
                            <div className="text-[11px] text-muted-foreground mb-1.5">表示するジャンル（タップでON/OFF）</div>
                            <div className="flex flex-wrap gap-1.5">
                                {RSS_CATEGORIES.map(cat => {
                                    const isOff = excluded.has(cat)
                                    return (
                                        <button
                                            key={cat}
                                            onClick={() => toggleCategory(cat)}
                                            className={`h-7 px-2.5 text-[11px] font-medium rounded-full border transition-colors ${isOff
                                                ? 'text-muted-foreground/60 bg-transparent border-border line-through'
                                                : 'text-accent-foreground bg-accent border-transparent hover:opacity-80'
                                                }`}
                                        >
                                            {cat}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    </CardContent>
                </Card>

                {/* 2.5 表示レイアウト・2画面設定 */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <LayoutPanelLeft className="w-4 h-4 text-primary" />
                            表示レイアウト・2画面設定
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            折りたたみ端末・タブレット・PCなど広い画面での読み方を選べます（この端末に保存）。
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div>
                            <div className="text-[11px] text-muted-foreground mb-1.5">表示モード</div>
                            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/60 p-1">
                                {([
                                    { id: 'single', label: '通常' },
                                    { id: 'split', label: '2画面分割' },
                                    { id: 'map', label: '3Dニュース地図' },
                                ] as { id: LayoutMode; label: string }[]).map(opt => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => setLayoutMode(opt.id)}
                                        aria-pressed={layoutMode === opt.id}
                                        className={`h-8 px-3 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${layoutMode === opt.id
                                            ? 'bg-primary text-primary-foreground shadow-sm'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-card'}`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div>
                            <div className="text-[11px] text-muted-foreground mb-1.5">2画面分割のメイン側（記事一覧の位置）</div>
                            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/60 p-1">
                                {([
                                    { id: 'right', label: '右側（右手操作向け）' },
                                    { id: 'left', label: '左側（定番）' },
                                ] as { id: PrimarySide; label: string }[]).map(opt => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => setPrimarySide(opt.id)}
                                        aria-pressed={primarySide === opt.id}
                                        className={`h-8 px-3 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${primarySide === opt.id
                                            ? 'bg-primary text-primary-foreground shadow-sm'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-card'}`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-muted-foreground/80 mt-1.5">
                                2画面分割中は、画面上部の ⇄ ボタンでいつでも左右を入れ替えられます。
                            </p>
                        </div>
                    </CardContent>
                </Card>

                {/* 2.6 文字サイズ設定 */}
                <Card id="font-size" className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <Type className="w-4 h-4 text-primary" />
                            文字サイズ設定
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            通常フィード・2画面分割・3Dニュース地図・記事詳細の文字サイズをまとめて調整できます（この端末に保存）。
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        <div>
                            <div className="text-[11px] text-muted-foreground mb-1.5">プリセット</div>
                            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/60 p-1">
                                {FONT_PRESETS.map(p => {
                                    const active = baseSize === p.baseSize && minSize === p.minSize
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => setFontPrefs({ baseSize: p.baseSize, minSize: p.minSize })}
                                            aria-pressed={active}
                                            className={`h-8 px-3 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${active
                                                ? 'bg-primary text-primary-foreground shadow-sm'
                                                : 'text-muted-foreground hover:text-foreground hover:bg-card'}`}
                                        >
                                            {p.label}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>

                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                    <label htmlFor="font-base-slider" className="text-[12px] font-medium text-foreground">
                                        デフォルト文字サイズ（基準）
                                    </label>
                                    <span className="text-[13px] font-bold text-primary tnum">{baseSize}px</span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        className="h-7 w-7 shrink-0 border-border"
                                        onClick={() => setBaseSize(baseSize - 1)}
                                        disabled={baseSize <= BASE_FONT_MIN}
                                        aria-label="デフォルト文字サイズを小さくする"
                                    >
                                        -
                                    </Button>
                                    <input
                                        id="font-base-slider"
                                        type="range"
                                        min={BASE_FONT_MIN}
                                        max={BASE_FONT_MAX}
                                        step={1}
                                        value={baseSize}
                                        onChange={e => setBaseSize(Number(e.target.value))}
                                        className="filter-slider flex-1 min-w-0 h-1.5 rounded-full bg-secondary appearance-none cursor-pointer"
                                    />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        className="h-7 w-7 shrink-0 border-border"
                                        onClick={() => setBaseSize(baseSize + 1)}
                                        disabled={baseSize >= BASE_FONT_MAX}
                                        aria-label="デフォルト文字サイズを大きくする"
                                    >
                                        +
                                    </Button>
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                    本文・見出し・3D地図全体の基準サイズです。大きくすると3D地図のカード面積も自動でゆとりのある設計になります。
                                </p>
                            </div>

                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                    <label htmlFor="font-min-slider" className="text-[12px] font-medium text-foreground">
                                        最低文字サイズ（下限）
                                    </label>
                                    <span className="text-[13px] font-bold text-primary tnum">{minSize}px</span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        className="h-7 w-7 shrink-0 border-border"
                                        onClick={() => setMinSize(minSize - 1)}
                                        disabled={minSize <= MIN_FONT_MIN}
                                        aria-label="最低文字サイズを小さくする"
                                    >
                                        -
                                    </Button>
                                    <input
                                        id="font-min-slider"
                                        type="range"
                                        min={MIN_FONT_MIN}
                                        max={MIN_FONT_MAX}
                                        step={1}
                                        value={minSize}
                                        onChange={e => setMinSize(Number(e.target.value))}
                                        className="filter-slider flex-1 min-w-0 h-1.5 rounded-full bg-secondary appearance-none cursor-pointer"
                                    />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        className="h-7 w-7 shrink-0 border-border"
                                        onClick={() => setMinSize(minSize + 1)}
                                        disabled={minSize >= MIN_FONT_MAX}
                                        aria-label="最低文字サイズを大きくする"
                                    >
                                        +
                                    </Button>
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                    フィードのメタ情報や3Dニュース地図の狭いタイルでも、このサイズより小さく表示しません。
                                </p>
                            </div>
                        </div>

                        {/* ライブプレビュー */}
                        <div className="rounded-lg border border-border overflow-hidden bg-white">
                            <div className="bg-[#0284C7] text-white px-3 py-1.5 flex items-center justify-between gap-2">
                                <span
                                    className="font-black leading-tight"
                                    style={{ fontSize: Math.max(minSize, Math.round(baseSize * 1.0)) }}
                                >
                                    IT
                                </span>
                                <span
                                    className="font-extrabold bg-white/20 border border-white/25 rounded-full px-2 py-0.5 leading-tight"
                                    style={{ fontSize: Math.max(minSize, Math.round(baseSize * 0.85)) }}
                                >
                                    プレビュー
                                </span>
                            </div>
                            <div className="p-3 space-y-2">
                                <div
                                    className="font-bold text-[#141715] leading-snug"
                                    style={{ fontSize: Math.max(minSize, Math.round(baseSize * 1.12)) }}
                                >
                                    サンプル見出し：読みやすい文字サイズをその場で確認
                                </div>
                                <p
                                    className="text-[#525A55] leading-relaxed"
                                    style={{ fontSize: Math.max(minSize, baseSize) }}
                                >
                                    記事の要約や本文スニペットはこの大きさで表示されます。変更は即座にすべての画面に反映されます。
                                </p>
                                <div
                                    className="flex items-center gap-1.5 font-bold text-[#333D38] leading-snug"
                                    style={{ fontSize: Math.max(minSize, Math.round(baseSize * 0.94)) }}
                                >
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#262E2A] shrink-0" aria-hidden="true" />
                                    <span className="truncate">箇条書きのサブ見出しサンプル</span>
                                </div>
                                <div
                                    className="pt-1.5 border-t border-black/[0.06] text-[#66706B] tnum"
                                    style={{ fontSize: Math.max(minSize, Math.round(baseSize * 0.85)) }}
                                >
                                    事実 80 · 背景 60 · 視点 40 · 12:00
                                </div>
                            </div>
                        </div>

                        <div className="flex justify-end">
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={resetFontPrefs}
                                disabled={baseSize === DEFAULT_BASE_FONT_SIZE && minSize === DEFAULT_MIN_FONT_SIZE}
                                className="border-border"
                            >
                                <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                                標準に戻す（{DEFAULT_BASE_FONT_SIZE}px / {DEFAULT_MIN_FONT_SIZE}px）
                            </Button>
                        </div>
                    </CardContent>
                </Card>

                {/* 3. 関心プロファイル（持ち出し・復元・作り直し） */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <Brain className="w-4 h-4 text-primary" />
                            関心プロファイル
                        </CardTitle>
                        <CardDescription className="text-[12px]">
                            読んだ記事から学習した、あなたの関心ベクトル。推薦（バブル内）の基準になります。
                            あなたに帰属するデータなので、ファイルとして持ち出し・復元・作り直しができます。
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="text-[13px]">
                            状態: {hasVector
                                ? <span className="text-primary font-medium">学習済み</span>
                                : <span className="text-muted-foreground">未生成（フィードでジャンルを選ぶと作成されます）</span>}
                            <span className="text-muted-foreground text-[11px] ml-2 tnum">閲覧履歴 {interactionCount}件</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="outline" size="sm" onClick={handleExport} className="border-border">
                                <Download className="w-3.5 h-3.5 mr-1.5" />エクスポート
                            </Button>
                            <Button variant="outline" size="sm" onClick={handleImport} className="border-border">
                                <Upload className="w-3.5 h-3.5 mr-1.5" />インポート
                            </Button>
                            <Button variant="outline" size="sm" onClick={handleVectorReset} disabled={!hasVector}
                                className="border-border text-muted-foreground hover:text-foreground">
                                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />学習をやり直す
                            </Button>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                            エクスポート＝関心ベクトル・視野の広さ・ジャンル設定・閲覧履歴をJSONファイルに保存。
                            インポート＝そのファイルから復元（上書き前に確認します）。
                        </p>
                    </CardContent>
                </Card>

                {/* 4. 記事データの同期 */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <RefreshCw className="w-4 h-4 text-primary" />
                            記事データの同期
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between gap-3 flex-wrap">
                        <div className="text-[12px] text-muted-foreground">
                            <span className="tnum">記事キャッシュ {articleCount}件</span>
                            <span className="mx-2">·</span>
                            最終同期 <span className="tnum">{lastSync}</span>
                        </div>
                        <Button variant="outline" size="sm" onClick={handleManualSync} disabled={syncing}
                            className="border-border">
                            {syncing ? <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 mr-1.5" />}
                            今すぐ同期
                        </Button>
                    </CardContent>
                </Card>

                {/* 5. お問い合わせ・運営者情報（Google Play ニュース&雑誌ポリシー: アプリ内に連絡先を明示） */}
                <Card className="border-border bg-card">
                    <CardHeader className="pb-3">
                        <CardTitle className="text-[15px] flex items-center gap-2">
                            <Mail className="w-4 h-4 text-primary" />
                            お問い合わせ（連絡先）
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-[13px]">
                        <div>
                            メール:{' '}
                            <a href="mailto:yutaka@arakawa-lab.com?subject=OwnNews%20%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B" className="text-primary hover:underline">
                                yutaka@arakawa-lab.com
                            </a>
                        </div>
                        <div className="text-muted-foreground text-[12px]">
                            運営: HumanoPhilic Systems Lab.（荒川研究室・大学の研究プロジェクト）
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
                            <Link href="/contact" className="text-primary hover:underline">お問い合わせページ</Link>
                            <Link href="/about" className="text-primary hover:underline">このサービスについて</Link>
                            <Link href="/privacy" className="text-primary hover:underline">プライバシーポリシー</Link>
                            <Link href="/algorithm" className="text-primary hover:underline">アルゴリズムの開示</Link>
                        </div>
                    </CardContent>
                </Card>

            </div>
        </div>
    )
}
