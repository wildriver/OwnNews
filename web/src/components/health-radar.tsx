'use client'

import { PolarAngleAxis, PolarGrid, Radar, RadarChart, ResponsiveContainer } from 'recharts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ONBOARDING_CATEGORIES } from '@/lib/types'

interface HealthRadarInfoProps {
    distribution: Record<string, number>
    label?: string
}

// 軸は多様性スコアの分母（ONBOARDING_CATEGORIES=12ジャンル）と同一にする。
// 以前は8軸に固定しており、政治・経済・国際・社会がレーダーに出ていなかった。
// これらは多様性スコアの分母には入っているため、「読んでいないと減点されるのに
// 鏡には映らない」状態になっていた。情報的健康の文脈では最も見えるべき4ジャンルであり、
// スコアと可視化は同じ空間を指していなければならない。
// 定数を共有することで、以降ジャンルを増減しても両者がずれない。
const RADAR_SHORT_LABELS: Record<string, string> = {
    'エンターテイメント': 'エンタメ',
    '地方・地域': '地域',
    '中国・韓国': '中韓',
}

export function HealthRadarInfo({ distribution, label }: HealthRadarInfoProps) {
    const maxVal = Math.max(...ONBOARDING_CATEGORIES.map(c => distribution[c] || 0), 1)

    const data = ONBOARDING_CATEGORIES.map(subject => ({
        subject,
        label: RADAR_SHORT_LABELS[subject] || subject,
        A: distribution[subject] || 0,
        fullMark: maxVal,
    }))

    return (
        <Card className="border-border bg-card">
            <CardHeader className="pb-2">
                <CardTitle className="text-base sm:text-lg font-bold text-foreground whitespace-nowrap">ジャンルバランス</CardTitle>
                <CardDescription>{label || 'カテゴリー摂取バランス'}</CardDescription>
            </CardHeader>
            <CardContent className="px-2 pb-4">
                <div className="w-full aspect-square max-h-[300px] mx-auto">
                    <ResponsiveContainer width="100%" height="100%">
                        <RadarChart cx="50%" cy="50%" outerRadius="64%" margin={{ top: 12, right: 24, bottom: 12, left: 24 }} data={data}>
                            <PolarGrid stroke="#E5E7E3" />
                            <PolarAngleAxis dataKey="label" tick={{ fill: '#6E7672', fontSize: 10.5 }} />
                            <Radar
                                name="My Feed"
                                dataKey="A"
                                stroke="#0E9F6E"
                                strokeWidth={2}
                                fill="#0E9F6E"
                                fillOpacity={0.3}
                            />
                        </RadarChart>
                    </ResponsiveContainer>
                </div>
            </CardContent>
        </Card>
    )
}
