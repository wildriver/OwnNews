import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ClientNutrientRadar } from '@/components/client-nutrient-radar'

interface NutrientRadarInfoProps {
    averages: {
        fact: number
        context: number
        perspective: number
        emotion: number
        immediacy: number
    }
}

export function NutrientRadarInfo({ averages }: NutrientRadarInfoProps) {
    return (
        <Card className="border-border bg-card">
            <CardHeader className="pb-2">
                <CardTitle className="text-base sm:text-lg font-bold text-foreground whitespace-nowrap">栄養バランス</CardTitle>
                <CardDescription>読んだ記事の栄養素平均</CardDescription>
            </CardHeader>
            <CardContent className="px-2 pb-4">
                <div className="w-full aspect-square max-h-[300px] mx-auto">
                    <ClientNutrientRadar
                        fact={averages.fact}
                        context={averages.context}
                        perspective={averages.perspective}
                        emotion={averages.emotion}
                        immediacy={averages.immediacy}
                        className="w-full h-full"
                    />
                </div>
            </CardContent>
        </Card>
    )
}
