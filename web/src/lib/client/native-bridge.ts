'use client'

// ネイティブシェル（iOS/iPadOS WKWebView・Android WebView）との統一JSブリッジ。
// 将来の window.OwnNewsNative 契約を優先しつつ、既存iOSアプリのレガシーハンドラ
// (window.webkit.messageHandlers.appleSignIn / __onAppleSignIn) と
// Android @JavascriptInterface (window.OwnNewsAndroid) にも互換対応する。

export type NativePlatform = 'web' | 'ios' | 'android'
export type NativeFormFactor = 'phone' | 'foldable' | 'tablet' | 'desktop'
export type ExternalOpenSide = 'left' | 'right' | 'modal'

export interface HingeRect {
    x: number
    y: number
    width: number
    height: number
}

export interface NativePosture {
    formFactor: NativeFormFactor
    dualCapable: boolean
    hingeRect?: HingeRect | null
}

export interface ExternalArticlePayload {
    url: string
    articleId?: string
    side?: ExternalOpenSide
}

interface UnifiedNativeBridge {
    platform?: 'ios' | 'android'
    formFactor?: NativeFormFactor
    dualCapable?: boolean
    hingeRect?: HingeRect | null
    signInWithApple?: () => void
    signInWithGoogle?: () => void
    openOAuthUrl?: (url: string) => boolean | void
    openExternalArticle?: (payload: ExternalArticlePayload) => boolean | void
    closeExternalArticle?: () => void
    haptic?: (style: 'selection' | 'light') => void
}

interface AndroidJsInterface {
    signInWithGoogle?: () => void
    signInWithApple?: () => void
    openOAuthUrl?: (url: string) => boolean | void
    openExternalArticle?: (payloadJson: string) => boolean | void
    closeExternalArticle?: () => void
    haptic?: (style: string) => void
    getPosture?: () => string
}

interface WebKitMessageHandler {
    postMessage: (msg: unknown) => void
}

declare global {
    interface Window {
        OwnNewsNative?: UnifiedNativeBridge
        OwnNewsAndroid?: AndroidJsInterface
        webkit?: {
            messageHandlers?: {
                appleSignIn?: WebKitMessageHandler
                googleSignIn?: WebKitMessageHandler
                openOAuthUrl?: WebKitMessageHandler
                openExternalArticle?: WebKitMessageHandler
                closeExternalArticle?: WebKitMessageHandler
                haptic?: WebKitMessageHandler
            }
        }
        __onAppleSignIn?: (payload: { token: string; nonce: string }) => void
        __onAppleSignInError?: () => void
        __onGoogleSignIn?: (payload: { token: string; nonce?: string }) => void
        __onGoogleSignInError?: () => void
        __onNativeOAuthCancel?: () => void
        __onNativeExternalDwell?: (articleId: string, dwellSec: number) => void
    }
}

export const NATIVE_DWELL_EVENT = 'ownnews:native-dwell'

const SIGN_IN_TIMEOUT_MS = 30000

function getUA(): string {
    return typeof navigator === 'undefined' ? '' : navigator.userAgent
}

export function detectNativePlatform(): NativePlatform {
    if (typeof window === 'undefined') return 'web'
    const unified = window.OwnNewsNative?.platform
    if (unified === 'ios' || unified === 'android') return unified
    if (window.OwnNewsAndroid) return 'android'
    const ua = getUA()
    if (ua.includes('OwnNewsAndroid')) return 'android'
    if (ua.includes('OwnNewsApp') || window.webkit?.messageHandlers?.appleSignIn) return 'ios'
    return 'web'
}

export function isNativeWrapper(): boolean {
    return detectNativePlatform() !== 'web'
}

export function hasNativeAppleSignIn(): boolean {
    if (typeof window === 'undefined') return false
    return !!(
        window.OwnNewsNative?.signInWithApple
        || window.webkit?.messageHandlers?.appleSignIn
        || window.OwnNewsAndroid?.signInWithApple
    )
}

export function hasNativeGoogleSignIn(): boolean {
    if (typeof window === 'undefined') return false
    return !!(
        window.OwnNewsNative?.signInWithGoogle
        || window.webkit?.messageHandlers?.googleSignIn
        || window.OwnNewsAndroid?.signInWithGoogle
    )
}

export function hasNativeOAuthSession(): boolean {
    if (typeof window === 'undefined') return false
    return !!(
        window.OwnNewsNative?.openOAuthUrl
        || window.webkit?.messageHandlers?.openOAuthUrl
        || window.OwnNewsAndroid?.openOAuthUrl
    )
}

/**
 * 外部システム認証ブラウザ（iOS ASWebAuthenticationSession / Android Custom Tabs）で
 * Supabase OAuth URL を開く（案G1: PKCE code_verifier を Primary WebView 内に保持）。
 */
export function openNativeOAuthUrl(url: string, onCancel?: () => void): boolean {
    if (typeof window === 'undefined' || !url || !hasNativeOAuthSession()) return false
    if (onCancel) {
        const prev = window.__onNativeOAuthCancel
        const wrapper = () => {
            if (window.__onNativeOAuthCancel === wrapper) {
                if (prev) window.__onNativeOAuthCancel = prev
                else delete window.__onNativeOAuthCancel
            }
            onCancel()
        }
        window.__onNativeOAuthCancel = wrapper
    }
    try {
        if (window.OwnNewsNative?.openOAuthUrl) {
            const res = window.OwnNewsNative.openOAuthUrl(url)
            return res !== false
        }
        if (window.webkit?.messageHandlers?.openOAuthUrl) {
            window.webkit.messageHandlers.openOAuthUrl.postMessage({ url })
            return true
        }
        if (window.OwnNewsAndroid?.openOAuthUrl) {
            const res = window.OwnNewsAndroid.openOAuthUrl(url)
            return res !== false
        }
    } catch {
        return false
    }
    return false
}

export function requestNativeAppleSignIn(): Promise<{ token: string; nonce: string }> {
    return new Promise((resolve, reject) => {
        if (typeof window === 'undefined' || !hasNativeAppleSignIn()) {
            reject(new Error('Native Apple Sign-In is unavailable'))
            return
        }
        let settled = false
        const cleanup = () => {
            clearTimeout(timer)
            if (window.__onAppleSignIn === onSuccess) delete window.__onAppleSignIn
            if (window.__onAppleSignInError === onError) delete window.__onAppleSignInError
        }
        const onSuccess = (payload: { token: string; nonce: string }) => {
            if (settled) return
            settled = true
            cleanup()
            resolve(payload)
        }
        const onError = () => {
            if (settled) return
            settled = true
            cleanup()
            reject(new Error('Apple Sign-In failed'))
        }
        const timer = setTimeout(() => {
            if (settled) return
            settled = true
            cleanup()
            reject(new Error('Apple Sign-In timed out'))
        }, SIGN_IN_TIMEOUT_MS)

        window.__onAppleSignIn = onSuccess
        window.__onAppleSignInError = onError

        try {
            if (window.OwnNewsNative?.signInWithApple) {
                window.OwnNewsNative.signInWithApple()
            } else if (window.webkit?.messageHandlers?.appleSignIn) {
                window.webkit.messageHandlers.appleSignIn.postMessage({})
            } else if (window.OwnNewsAndroid?.signInWithApple) {
                window.OwnNewsAndroid.signInWithApple()
            } else {
                onError()
            }
        } catch (err) {
            if (!settled) {
                settled = true
                cleanup()
                reject(err instanceof Error ? err : new Error('Apple Sign-In error'))
            }
        }
    })
}

export function requestNativeGoogleSignIn(): Promise<{ token: string; nonce?: string }> {
    return new Promise((resolve, reject) => {
        if (typeof window === 'undefined' || !hasNativeGoogleSignIn()) {
            reject(new Error('Native Google Sign-In is unavailable'))
            return
        }
        let settled = false
        const cleanup = () => {
            clearTimeout(timer)
            if (window.__onGoogleSignIn === onSuccess) delete window.__onGoogleSignIn
            if (window.__onGoogleSignInError === onError) delete window.__onGoogleSignInError
        }
        const onSuccess = (payload: { token: string; nonce?: string }) => {
            if (settled) return
            settled = true
            cleanup()
            resolve(payload)
        }
        const onError = () => {
            if (settled) return
            settled = true
            cleanup()
            reject(new Error('Google Sign-In failed'))
        }
        const timer = setTimeout(() => {
            if (settled) return
            settled = true
            cleanup()
            reject(new Error('Google Sign-In timed out'))
        }, SIGN_IN_TIMEOUT_MS)

        window.__onGoogleSignIn = onSuccess
        window.__onGoogleSignInError = onError

        try {
            if (window.OwnNewsNative?.signInWithGoogle) {
                window.OwnNewsNative.signInWithGoogle()
            } else if (window.webkit?.messageHandlers?.googleSignIn) {
                window.webkit.messageHandlers.googleSignIn.postMessage({})
            } else if (window.OwnNewsAndroid?.signInWithGoogle) {
                window.OwnNewsAndroid.signInWithGoogle()
            } else {
                onError()
            }
        } catch (err) {
            if (!settled) {
                settled = true
                cleanup()
                reject(err instanceof Error ? err : new Error('Google Sign-In error'))
            }
        }
    })
}

/** 外部元記事をネイティブ2枚目WebViewで開く。未対応環境では false を返し通常リンク遷移させる。 */
export function openExternalArticle(
    url: string,
    opts?: { articleId?: string; side?: ExternalOpenSide }
): boolean {
    if (typeof window === 'undefined' || !url) return false
    const payload: ExternalArticlePayload = {
        url,
        articleId: opts?.articleId,
        side: opts?.side ?? 'modal',
    }
    try {
        if (window.OwnNewsNative?.openExternalArticle) {
            const res = window.OwnNewsNative.openExternalArticle(payload)
            return res !== false
        }
        if (window.webkit?.messageHandlers?.openExternalArticle) {
            window.webkit.messageHandlers.openExternalArticle.postMessage(payload)
            return true
        }
        if (window.OwnNewsAndroid?.openExternalArticle) {
            const res = window.OwnNewsAndroid.openExternalArticle(JSON.stringify(payload))
            return res !== false
        }
    } catch {
        return false
    }
    return false
}

export function closeExternalArticle(): void {
    if (typeof window === 'undefined') return
    try {
        if (window.OwnNewsNative?.closeExternalArticle) {
            window.OwnNewsNative.closeExternalArticle()
        } else if (window.webkit?.messageHandlers?.closeExternalArticle) {
            window.webkit.messageHandlers.closeExternalArticle.postMessage({})
        } else if (window.OwnNewsAndroid?.closeExternalArticle) {
            window.OwnNewsAndroid.closeExternalArticle()
        }
    } catch { /* noop */ }
}

export function triggerHaptic(style: 'selection' | 'light' = 'selection'): void {
    if (typeof window === 'undefined') return
    try {
        if (window.OwnNewsNative?.haptic) {
            window.OwnNewsNative.haptic(style)
            return
        }
        if (window.webkit?.messageHandlers?.haptic) {
            window.webkit.messageHandlers.haptic.postMessage({ style })
            return
        }
        if (window.OwnNewsAndroid?.haptic) {
            window.OwnNewsAndroid.haptic(style)
            return
        }
        navigator.vibrate?.(style === 'selection' ? 6 : 10)
    } catch { /* noop */ }
}

/** ネイティブ2枚目WebViewで計測された外部記事滞在時間を受け取るリスナーを登録。 */
export function installNativeDwellListener(
    onDwell: (articleId: string, dwellSec: number) => void
): () => void {
    if (typeof window === 'undefined') return () => { /* noop */ }
    const prevCallback = window.__onNativeExternalDwell
    const handle = (articleId: string, dwellSec: number) => {
        if (typeof articleId === 'string' && articleId && typeof dwellSec === 'number' && Number.isFinite(dwellSec) && dwellSec > 0) {
            onDwell(articleId, Math.round(dwellSec))
        }
    }
    const callbackWrapper = (articleId: string, dwellSec: number) => {
        handle(articleId, dwellSec)
        if (prevCallback && prevCallback !== callbackWrapper) {
            prevCallback(articleId, dwellSec)
        }
    }
    window.__onNativeExternalDwell = callbackWrapper

    const onCustomEvent = (e: Event) => {
        const detail = (e as CustomEvent<{ articleId?: string; dwellSec?: number }>).detail
        if (detail?.articleId && typeof detail.dwellSec === 'number') {
            handle(detail.articleId, detail.dwellSec)
        }
    }
    window.addEventListener(NATIVE_DWELL_EVENT, onCustomEvent)

    return () => {
        if (window.__onNativeExternalDwell === callbackWrapper) {
            if (prevCallback) window.__onNativeExternalDwell = prevCallback
            else delete window.__onNativeExternalDwell
        }
        window.removeEventListener(NATIVE_DWELL_EVENT, onCustomEvent)
    }
}

export function getNativePosture(): NativePosture {
    if (typeof window === 'undefined') {
        return { formFactor: 'desktop', dualCapable: false, hingeRect: null }
    }
    if (window.OwnNewsNative?.formFactor) {
        return {
            formFactor: window.OwnNewsNative.formFactor,
            dualCapable: !!window.OwnNewsNative.dualCapable,
            hingeRect: window.OwnNewsNative.hingeRect ?? null,
        }
    }
    if (window.OwnNewsAndroid?.getPosture) {
        try {
            const parsed = JSON.parse(window.OwnNewsAndroid.getPosture()) as Partial<NativePosture>
            if (parsed.formFactor) {
                return {
                    formFactor: parsed.formFactor,
                    dualCapable: !!parsed.dualCapable,
                    hingeRect: parsed.hingeRect ?? null,
                }
            }
        } catch { /* fallback below */ }
    }
    const w = window.innerWidth
    if (w < 640) return { formFactor: 'phone', dualCapable: false, hingeRect: null }
    if (w < 1024) return { formFactor: 'tablet', dualCapable: true, hingeRect: null }
    return { formFactor: 'desktop', dualCapable: true, hingeRect: null }
}
