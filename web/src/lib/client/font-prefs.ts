'use client'

// 文字サイズ設定（デフォルト基準サイズ / 最低サイズ）。
// localStorage に保存し、CSS変数（--fs-min / --fs-body / --fs-title / --fs-title-lg / --fs-meta）を
// document.documentElement へ即時反映する。SSRハイドレーション不一致を避けるため、
// useFontPrefs() の初期値は既定値（14px / 11px）に固定し、mount 後に復元する。

import { useState, useEffect, useCallback } from 'react'

export interface FontPrefs {
    baseSize: number
    minSize: number
}

export const FONT_BASE_KEY = 'ownnews_font_base'
export const FONT_MIN_KEY = 'ownnews_font_min'
export const LEGACY_TEXTSIZE_KEY = 'ownnews_textsize'
export const FONT_PREF_EVENT = 'ownnews:font-pref'

export const DEFAULT_BASE_FONT_SIZE = 14
export const DEFAULT_MIN_FONT_SIZE = 11
export const BASE_FONT_MIN = 12
export const BASE_FONT_MAX = 22
export const MIN_FONT_MIN = 9
export const MIN_FONT_MAX = 18

export const FONT_PRESETS = [
    { id: 'compact', label: 'コンパクト', baseSize: 12, minSize: 10 },
    { id: 'normal', label: '標準', baseSize: 14, minSize: 11 },
    { id: 'large', label: '大きめ', baseSize: 16, minSize: 13 },
    { id: 'xlarge', label: '特大', baseSize: 19, minSize: 15 },
] as const

function clampInt(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, Math.round(v)))
}

export function normalizeFontPrefs(baseSize: number, minSize: number): FontPrefs {
    const safeBase = Number.isFinite(baseSize)
        ? clampInt(baseSize, BASE_FONT_MIN, BASE_FONT_MAX)
        : DEFAULT_BASE_FONT_SIZE
    const safeMin = Number.isFinite(minSize)
        ? clampInt(minSize, MIN_FONT_MIN, Math.min(MIN_FONT_MAX, safeBase))
        : Math.min(DEFAULT_MIN_FONT_SIZE, safeBase)
    return { baseSize: safeBase, minSize: safeMin }
}

export function computeFontCssVars(prefs: FontPrefs): Record<string, string> {
    const { baseSize, minSize } = normalizeFontPrefs(prefs.baseSize, prefs.minSize)
    return {
        '--fs-min': `${minSize}px`,
        '--fs-body': `${Math.max(minSize, baseSize)}px`,
        '--fs-title': `${Math.max(minSize, Math.round(baseSize * 1.12))}px`,
        '--fs-title-lg': `${Math.max(minSize, Math.round(baseSize * 1.32))}px`,
        '--fs-meta': `${Math.max(minSize, Math.round(baseSize * 0.85))}px`,
    }
}

export function legacyTextSizeLabel(baseSize: number): 'normal' | 'large' | 'xlarge' {
    if (baseSize >= 20) return 'xlarge'
    if (baseSize >= 16) return 'large'
    return 'normal'
}

export function applyFontPrefsToDocument(prefs: FontPrefs): void {
    if (typeof document === 'undefined') return
    const normalized = normalizeFontPrefs(prefs.baseSize, prefs.minSize)
    const vars = computeFontCssVars(normalized)
    const root = document.documentElement
    for (const [k, v] of Object.entries(vars)) {
        root.style.setProperty(k, v)
    }
    root.dataset.textsize = legacyTextSizeLabel(normalized.baseSize)
}

function legacyPresetFor(raw: string | null): FontPrefs {
    if (raw === 'xlarge') return { baseSize: 21, minSize: 15 }
    if (raw === 'large') return { baseSize: 17, minSize: 13 }
    return { baseSize: DEFAULT_BASE_FONT_SIZE, minSize: DEFAULT_MIN_FONT_SIZE }
}

export function loadFontPrefs(): FontPrefs {
    if (typeof window === 'undefined') {
        return { baseSize: DEFAULT_BASE_FONT_SIZE, minSize: DEFAULT_MIN_FONT_SIZE }
    }
    try {
        const rawBase = localStorage.getItem(FONT_BASE_KEY)
        const rawMin = localStorage.getItem(FONT_MIN_KEY)
        if (rawBase === null && rawMin === null) {
            return legacyPresetFor(localStorage.getItem(LEGACY_TEXTSIZE_KEY))
        }
        const parsedBase = rawBase !== null ? Number(rawBase) : DEFAULT_BASE_FONT_SIZE
        const parsedMin = rawMin !== null ? Number(rawMin) : DEFAULT_MIN_FONT_SIZE
        return normalizeFontPrefs(parsedBase, parsedMin)
    } catch {
        return { baseSize: DEFAULT_BASE_FONT_SIZE, minSize: DEFAULT_MIN_FONT_SIZE }
    }
}

export function saveFontPrefs(prefs: FontPrefs): FontPrefs {
    const normalized = normalizeFontPrefs(prefs.baseSize, prefs.minSize)
    if (typeof window !== 'undefined') {
        try {
            localStorage.setItem(FONT_BASE_KEY, String(normalized.baseSize))
            localStorage.setItem(FONT_MIN_KEY, String(normalized.minSize))
            localStorage.setItem(LEGACY_TEXTSIZE_KEY, legacyTextSizeLabel(normalized.baseSize))
        } catch { /* noop */ }
        applyFontPrefsToDocument(normalized)
        window.dispatchEvent(new CustomEvent(FONT_PREF_EVENT))
    }
    return normalized
}

export function useFontPrefs() {
    const [prefs, setPrefsState] = useState<FontPrefs>({
        baseSize: DEFAULT_BASE_FONT_SIZE,
        minSize: DEFAULT_MIN_FONT_SIZE,
    })
    const [hydrated, setHydrated] = useState(false)

    useEffect(() => {
        const sync = () => {
            const loaded = loadFontPrefs()
            setPrefsState(loaded)
            applyFontPrefsToDocument(loaded)
        }
        sync()
        setHydrated(true)

        const onCustom = () => sync()
        const onStorage = (e: StorageEvent) => {
            if (
                e.key === FONT_BASE_KEY ||
                e.key === FONT_MIN_KEY ||
                e.key === LEGACY_TEXTSIZE_KEY ||
                e.key === null
            ) {
                sync()
            }
        }
        window.addEventListener(FONT_PREF_EVENT, onCustom)
        window.addEventListener('storage', onStorage)
        return () => {
            window.removeEventListener(FONT_PREF_EVENT, onCustom)
            window.removeEventListener('storage', onStorage)
        }
    }, [])

    const setFontPrefs = useCallback((next: FontPrefs) => {
        const saved = saveFontPrefs(next)
        setPrefsState(saved)
    }, [])

    const setBaseSize = useCallback((nextBase: number) => {
        const cur = loadFontPrefs()
        const clampedBase = clampInt(nextBase, BASE_FONT_MIN, BASE_FONT_MAX)
        const nextMin = Math.min(cur.minSize, clampedBase)
        const saved = saveFontPrefs({ baseSize: clampedBase, minSize: nextMin })
        setPrefsState(saved)
    }, [])

    const setMinSize = useCallback((nextMin: number) => {
        const cur = loadFontPrefs()
        const clampedMin = clampInt(nextMin, MIN_FONT_MIN, MIN_FONT_MAX)
        const nextBase = Math.max(cur.baseSize, clampedMin)
        const saved = saveFontPrefs({ baseSize: nextBase, minSize: clampedMin })
        setPrefsState(saved)
    }, [])

    const resetFontPrefs = useCallback(() => {
        const saved = saveFontPrefs({
            baseSize: DEFAULT_BASE_FONT_SIZE,
            minSize: DEFAULT_MIN_FONT_SIZE,
        })
        setPrefsState(saved)
    }, [])

    return {
        baseSize: prefs.baseSize,
        minSize: prefs.minSize,
        fontScale: prefs.baseSize / 12.5,
        setBaseSize,
        setMinSize,
        setFontPrefs,
        resetFontPrefs,
        hydrated,
    }
}
