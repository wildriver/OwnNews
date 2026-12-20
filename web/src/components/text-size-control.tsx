'use client'

// 表示サイズ（読みテキスト）のクイック切替コントロール。
// 内部状態は useFontPrefs()（設定画面のデフォルト／最低文字サイズ）と共有する。

import {
    useFontPrefs,
    saveFontPrefs,
    legacyTextSizeLabel,
} from '@/lib/client/font-prefs'

export type TextSize = 'normal' | 'large' | 'xlarge'

const SIZES: { id: TextSize; label: string; a: string; baseSize: number; minSize: number }[] = [
    { id: 'normal', label: '標準', a: 'text-[12px]', baseSize: 14, minSize: 11 },
    { id: 'large', label: '大', a: 'text-[16px]', baseSize: 17, minSize: 13 },
    { id: 'xlarge', label: '特大', a: 'text-[21px]', baseSize: 21, minSize: 15 },
]

export function applyTextSize(size: TextSize) {
    const preset = SIZES.find(s => s.id === size) || SIZES[0]
    saveFontPrefs({ baseSize: preset.baseSize, minSize: preset.minSize })
}

export function TextSizeControl({ className = '' }: { className?: string }) {
    const { baseSize, setFontPrefs } = useFontPrefs()
    const active: TextSize = legacyTextSizeLabel(baseSize)

    return (
        <div
            // display（inline-flex/hidden 等）は呼び出し側で指定する。
            // ここでハードコードすると hidden 指定と競合するため付けない。
            className={`items-center rounded-lg border border-border bg-card p-0.5 ${className}`}
            role="group"
            aria-label="文字サイズ"
        >
            {SIZES.map(({ id, label, a, baseSize: nextBase, minSize: nextMin }) => (
                <button
                    key={id}
                    onClick={() => setFontPrefs({ baseSize: nextBase, minSize: nextMin })}
                    aria-pressed={active === id}
                    title={`文字サイズ: ${label}（${nextBase}px / 最低${nextMin}px）`}
                    className={`flex items-center justify-center h-7 min-w-8 px-1.5 rounded-md font-bold leading-none transition-colors ${a} ${active === id
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                        }`}
                >
                    A
                </button>
            ))}
        </div>
    )
}
