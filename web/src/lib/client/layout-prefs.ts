'use client'

// 表示レイアウト設定（通常 / 2画面分割 / フィッシュアイ3D地図、および2画面のメイン側）。
// SSRハイドレーション不一致を避けるため、useLayoutPrefs() の初期値は 'single' / 'right'
// に固定し、mount 後の useEffect で localStorage から復元する。

import { useState, useEffect, useCallback } from 'react'

export type LayoutMode = 'single' | 'split' | 'map'
export type PrimarySide = 'right' | 'left'

const MODE_KEY = 'ownnews_layout_mode'
const SIDE_KEY = 'ownnews_primary_side'
const MAP_THUMBS_KEY = 'ownnews_map_thumbs'
export const LAYOUT_PREF_EVENT = 'ownnews:layout-pref'

function isLayoutMode(v: string | null): v is LayoutMode {
    return v === 'single' || v === 'split' || v === 'map'
}

function isPrimarySide(v: string | null): v is PrimarySide {
    return v === 'right' || v === 'left'
}

export function loadLayoutMode(): LayoutMode {
    if (typeof window === 'undefined') return 'single'
    try {
        const raw = localStorage.getItem(MODE_KEY)
        return isLayoutMode(raw) ? raw : 'single'
    } catch {
        return 'single'
    }
}

export function saveLayoutMode(mode: LayoutMode): void {
    if (typeof window === 'undefined') return
    try {
        localStorage.setItem(MODE_KEY, mode)
    } catch { /* noop */ }
    window.dispatchEvent(new CustomEvent(LAYOUT_PREF_EVENT))
}

export function loadPrimarySide(): PrimarySide {
    if (typeof window === 'undefined') return 'right'
    try {
        const raw = localStorage.getItem(SIDE_KEY)
        return isPrimarySide(raw) ? raw : 'right'
    } catch {
        return 'right'
    }
}

export function savePrimarySide(side: PrimarySide): void {
    if (typeof window === 'undefined') return
    try {
        localStorage.setItem(SIDE_KEY, side)
    } catch { /* noop */ }
    window.dispatchEvent(new CustomEvent(LAYOUT_PREF_EVENT))
}

export function loadMapThumbs(): boolean {
    if (typeof window === 'undefined') return true
    try {
        return localStorage.getItem(MAP_THUMBS_KEY) !== '0'
    } catch {
        return true
    }
}

export function saveMapThumbs(enabled: boolean): void {
    if (typeof window === 'undefined') return
    try {
        localStorage.setItem(MAP_THUMBS_KEY, enabled ? '1' : '0')
    } catch { /* noop */ }
    window.dispatchEvent(new CustomEvent(LAYOUT_PREF_EVENT))
}

export function useLayoutPrefs() {
    const [layoutMode, setModeState] = useState<LayoutMode>('single')
    const [primarySide, setSideState] = useState<PrimarySide>('right')
    const [mapThumbs, setMapThumbsState] = useState<boolean>(true)
    const [hydrated, setHydrated] = useState(false)

    useEffect(() => {
        const sync = () => {
            setModeState(loadLayoutMode())
            setSideState(loadPrimarySide())
            setMapThumbsState(loadMapThumbs())
        }
        sync()
        setHydrated(true)

        const onCustom = () => sync()
        const onStorage = (e: StorageEvent) => {
            if (e.key === MODE_KEY || e.key === SIDE_KEY || e.key === MAP_THUMBS_KEY || e.key === null) sync()
        }
        window.addEventListener(LAYOUT_PREF_EVENT, onCustom)
        window.addEventListener('storage', onStorage)
        return () => {
            window.removeEventListener(LAYOUT_PREF_EVENT, onCustom)
            window.removeEventListener('storage', onStorage)
        }
    }, [])

    const setLayoutMode = useCallback((mode: LayoutMode) => {
        setModeState(mode)
        saveLayoutMode(mode)
    }, [])

    const setPrimarySide = useCallback((side: PrimarySide) => {
        setSideState(side)
        savePrimarySide(side)
    }, [])

    const setMapThumbs = useCallback((enabled: boolean) => {
        setMapThumbsState(enabled)
        saveMapThumbs(enabled)
    }, [])

    return { layoutMode, setLayoutMode, primarySide, setPrimarySide, mapThumbs, setMapThumbs, hydrated }
}
