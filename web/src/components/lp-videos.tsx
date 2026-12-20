'use client'

import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { Pause, Play, Smartphone, Monitor, Volume2, VolumeX } from 'lucide-react'

type VideoVariant = 'landscape' | 'vertical'

const VIDEO_META: Record<
    VideoVariant,
    { src: string; poster: string; width: number; height: number; label: string }
> = {
    landscape: {
        src: '/lp/new-ui-landscape.mp4',
        poster: '/lp/new-ui-landscape-poster.jpg',
        width: 1280,
        height: 720,
        label: '横長版（PC向け）',
    },
    vertical: {
        src: '/lp/new-ui-vertical.mp4',
        poster: '/lp/new-ui-vertical-poster.jpg',
        width: 720,
        height: 1280,
        label: '縦長版（スマホ向け）',
    },
}

const MOBILE_QUERY = '(max-width: 767px), (orientation: portrait) and (max-width: 900px)'

/**
 * ヒーロー用: PC は横長 (16:9)、スマホは縦長 (9:16) の 1 本だけを読み込んで再生する。
 * SSR / 初回ハイドレーション時は <video> をマウントせず二重ダウンロードを回避する。
 */
export function NewUiShowcaseVideo() {
    const [autoVariant, setAutoVariant] = useState<VideoVariant | null>(null)
    const [manualVariant, setManualVariant] = useState<VideoVariant | null>(null)
    const [reducedMotion, setReducedMotion] = useState(false)
    const [muted, setMuted] = useState(true)
    const [playing, setPlaying] = useState(false)
    const [progress, setProgress] = useState(0)
    const videoRef = useRef<HTMLVideoElement>(null)

    useEffect(() => {
        const mq = window.matchMedia(MOBILE_QUERY)
        const rmq = window.matchMedia('(prefers-reduced-motion: reduce)')

        const syncVariant = () => {
            setAutoVariant(mq.matches ? 'vertical' : 'landscape')
        }
        const syncMotion = () => {
            setReducedMotion(rmq.matches)
        }

        syncVariant()
        syncMotion()

        mq.addEventListener('change', syncVariant)
        rmq.addEventListener('change', syncMotion)
        return () => {
            mq.removeEventListener('change', syncVariant)
            rmq.removeEventListener('change', syncMotion)
        }
    }, [])

    const activeVariant = manualVariant ?? autoVariant
    const meta = activeVariant ? VIDEO_META[activeVariant] : null

    useEffect(() => {
        const el = videoRef.current
        if (!el) return
        el.defaultMuted = true
        el.muted = muted
    }, [muted, activeVariant])

    const handleTogglePlay = () => {
        const el = videoRef.current
        if (!el) return
        if (el.paused) {
            void el.play().catch(() => { /* ユーザー環境により再生が拒否された場合は無視 */ })
        } else {
            el.pause()
        }
    }

    const handleToggleMute = () => {
        const nextMuted = !muted
        setMuted(nextMuted)
        const el = videoRef.current
        if (el) {
            el.muted = nextMuted
            if (!nextMuted && el.paused) {
                void el.play().catch(() => { /* ignore */ })
            }
        }
    }

    const handleSwitchVariant = () => {
        if (!activeVariant) return
        setProgress(0)
        setManualVariant(activeVariant === 'vertical' ? 'landscape' : 'vertical')
    }

    const frameClass = activeVariant
        ? activeVariant === 'vertical'
            ? 'w-full max-w-[340px] sm:max-w-[360px] mx-auto aspect-[9/16]'
            : 'w-full aspect-video'
        : 'w-full max-w-[340px] sm:max-w-[360px] mx-auto aspect-[9/16] md:max-w-none md:aspect-video'

    return (
        <div>
            <div className={`relative rounded-2xl border border-border shadow-lg overflow-hidden bg-muted ${frameClass}`}>
                {meta ? (
                    <>
                        <video
                            key={activeVariant}
                            ref={videoRef}
                            src={meta.src}
                            poster={meta.poster}
                            autoPlay={!reducedMotion}
                            muted={muted}
                            loop
                            playsInline
                            preload="metadata"
                            onPlay={() => setPlaying(true)}
                            onPause={() => setPlaying(false)}
                            onTimeUpdate={(e) => {
                                const v = e.currentTarget
                                if (v.duration > 0) setProgress((v.currentTime / v.duration) * 100)
                            }}
                            onClick={handleTogglePlay}
                            aria-label="OwnNews 新UI「3Dニュース地図」と「2画面Split」の紹介動画"
                            className="w-full h-full object-cover cursor-pointer block"
                        />

                        {/* 再生ボタン（視差軽減などで停止中かつ未再生のとき中央に表示） */}
                        {!playing && (
                            <button
                                type="button"
                                onClick={handleTogglePlay}
                                aria-label="動画を再生"
                                className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/30 transition-colors cursor-pointer"
                            >
                                <span className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary text-primary-foreground shadow-xl">
                                    <Play className="w-7 h-7 fill-current ml-0.5" />
                                </span>
                            </button>
                        )}

                        {/* 右下オーバーレイ操作 */}
                        <div className="absolute right-3 bottom-4 flex items-center gap-2 z-10">
                            <button
                                type="button"
                                onClick={handleToggleMute}
                                aria-label={muted ? '音声をオンにする' : '音声をオフにする'}
                                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-black/70 text-white text-[12px] font-semibold backdrop-blur-sm hover:bg-black/85 transition-colors cursor-pointer border border-white/15"
                            >
                                {muted ? (
                                    <>
                                        <VolumeX className="w-3.5 h-3.5" />
                                        音声ON
                                    </>
                                ) : (
                                    <>
                                        <Volume2 className="w-3.5 h-3.5" />
                                        音声中
                                    </>
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={handleTogglePlay}
                                aria-label={playing ? '一時停止' : '再生'}
                                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/70 text-white backdrop-blur-sm hover:bg-black/85 transition-colors cursor-pointer border border-white/15"
                            >
                                {playing ? (
                                    <Pause className="w-3.5 h-3.5 fill-current" />
                                ) : (
                                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                )}
                            </button>
                        </div>

                        {/* 下端プログレスバー */}
                        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/20 pointer-events-none">
                            <div
                                className="h-full bg-primary transition-[width] duration-150"
                                style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
                            />
                        </div>
                    </>
                ) : (
                    <>
                        <Image
                            src="/lp/new-ui-landscape-poster.jpg"
                            alt="OwnNews 新UI「3Dニュース地図」と「2画面Split」の紹介動画"
                            width={1280}
                            height={720}
                            priority
                            className="hidden md:block w-full h-full object-cover"
                        />
                        <Image
                            src="/lp/new-ui-vertical-poster.jpg"
                            alt="OwnNews 新UI「3Dニュース地図」と「2画面Split」の紹介動画"
                            width={720}
                            height={1280}
                            priority
                            className="block md:hidden w-full h-full object-cover"
                        />
                    </>
                )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[12px] text-muted-foreground">
                <span>
                    新UI「3Dニュース地図」&amp;「2画面Split」— ズームで深掘り、上下左右で別ジャンルへシームレス移動
                </span>
                {activeVariant && (
                    <button
                        type="button"
                        onClick={handleSwitchVariant}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-secondary transition-colors cursor-pointer"
                    >
                        {activeVariant === 'vertical' ? (
                            <>
                                <Monitor className="w-3 h-3 text-primary" />
                                横長版に切替
                            </>
                        ) : (
                            <>
                                <Smartphone className="w-3 h-3 text-primary" />
                                縦長版に切替
                            </>
                        )}
                    </button>
                )}
            </div>
        </div>
    )
}

/**
 * コンセプト解説用: クリックするまで動画データを読み込まない縦長ストーリー動画。
 */
export function StoryPromoVideo() {
    const [started, setStarted] = useState(false)

    return (
        <div className="flex flex-col items-center">
            <div className="relative w-full max-w-[300px] sm:max-w-[320px] aspect-[9/16] rounded-[26px] border border-border shadow-lg overflow-hidden bg-slate-950">
                {started ? (
                    <video
                        src="/lp/story-ownnews.mp4"
                        poster="/lp/story-ownnews-poster.jpg"
                        controls
                        autoPlay
                        playsInline
                        preload="auto"
                        aria-label="OwnNews ストーリー紹介動画（音声あり・約1分30秒）"
                        className="w-full h-full object-contain bg-black block"
                    />
                ) : (
                    <button
                        type="button"
                        onClick={() => setStarted(true)}
                        aria-label="ストーリー動画を音声ありで再生（約1分30秒）"
                        className="group relative w-full h-full block cursor-pointer"
                    >
                        <Image
                            src="/lp/story-ownnews-poster.jpg"
                            alt="OwnNews ストーリー紹介動画の表紙"
                            width={720}
                            height={1280}
                            className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent group-hover:from-black/75 transition-colors flex flex-col items-center justify-center p-4">
                            <span className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary text-primary-foreground shadow-xl group-hover:scale-105 transition-transform">
                                <Play className="w-7 h-7 fill-current ml-0.5" />
                            </span>
                            <span className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-black/75 text-white text-[12px] font-semibold px-3.5 py-1.5 border border-white/20 backdrop-blur-sm">
                                <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                                音声ありで再生（約1分30秒）
                            </span>
                        </div>
                    </button>
                )}
            </div>
            <p className="mt-3 text-[12px] text-muted-foreground text-center max-w-[300px]">
                OwnNews が目指す「情報的健康」とは（約1分30秒・音声あり）
            </p>
        </div>
    )
}
