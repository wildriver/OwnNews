import { Suspense } from 'react'
import { LocalFeed } from '@/components/local-feed'

export const runtime = 'edge'

// フィード生成はすべてクライアント側（LocalFeed）で行う。
// サーバはこのシェルと /api/pack（CDNキャッシュされる記事パック）を返すだけ。
export default function Home() {
  return (
    <div className="h-full w-full">
      <Suspense fallback={null}>
        <LocalFeed />
      </Suspense>
    </div>
  )
}
