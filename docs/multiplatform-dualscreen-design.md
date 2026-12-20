# OwnNews マルチプラットフォーム & 2画面UI 設計書

更新日: 2026-12-20  
対象: Web コア (`web/`)・iOS/iPadOS ユニバーサルアプリ (`ios/`)・Android アプリ（新規 `android/`）

---

## 1. 全体アーキテクチャ

OwnNews は **1つの Web コア（Next.js 15 / Cloudflare Pages）** を維持しつつ、OS ごとに **1本の薄いユニバーサルネイティブシェル（iOS/iPadOS 1本・Android 1本）** を載せる構成をとる。画面幅・折りたたみ開閉・マルチウィンドウ状態に応じて **1画面 ↔ 2画面** が自動適応する。

```mermaid
flowchart TB
    subgraph Shared["共通 Web コア (Next.js 15 / Cloudflare Pages)"]
        UI["React UI<br/>通常フィード / 2画面 Split / フィッシュアイ 3D 地図"]
        Engine["ローカル推薦エンジン (engine.ts / news-map.ts)<br/>1024次元 BGE-M3 + IndexedDB + embCache"]
        Bridge["統一 JS ブリッジ (native-bridge.ts)<br/>window.OwnNewsNative / レガシー互換"]
        UI --> Engine
        UI --> Bridge
    end

    subgraph Shells["薄いユニバーサルネイティブシェル (OSごと1本)"]
        IOS["iOS / iPadOS (SwiftUI)<br/>単一 WKWebView (OwnNews本体)<br/>+ 2枚目 WKWebView (外部元記事専用)<br/>SIWA / ASWebAuthSession / UNUserNotificationCenter"]
        AND["Android (Kotlin + Jetpack Compose)<br/>単一 WebView (OwnNews本体)<br/>+ 2枚目 WebView (外部元記事専用)<br/>WindowManager / Credential Manager / Custom Tabs / WorkManager"]
    end

    subgraph Backend["既存バックエンド (変更なし)"]
        R2["Cloudflare R2<br/>静的 Article Pack (/api/pack)"]
        SB["Supabase (RLS / 本人のみ)<br/>user_profile / user_vectors / user_interactions / ux_events"]
    end

    Shared <--> IOS
    Shared <--> AND
    Engine --> R2
    Engine <--> SB
```

### 設計原則
- **ローカルファースト推薦の維持**: 推薦計算・バブル分類・クラスタリング・フィッシュアイ配置はすべて端末内（WebView内）で完結させる。
- **バックエンド・DBスキーマ変更ゼロ**: 既存の `PackArticle`（1024次元 int8 量子化 `emb`、`category`、5軸栄養素、`views`、`reactions`）と `ux_events` をそのまま利用する。
- **TWA（Trusted Web Activity）は不採用**: Android 版でネイティブ2枚目 WebView（外部元記事）、`FoldingFeature` ヒンジ検知、定時ローカル通知を扱うため、Kotlin + Jetpack Compose + WebView シェルを採用する。

---

## 2. 技術的制約と設計判断

### 2.1 OwnNews 本体は必ず単一 WebView で動作させる
- `web/src/lib/supabase/client.ts` の通り、同一オリジンで Supabase GoTrue クライアントを2つの WebView に同時起動すると `refresh token already used` による強制ログアウトが発生する。
- さらに IndexedDB、1024次元埋め込みキャッシュ（`embCache`）、既読集合（`seenIds`）が二重化して状態不整合を招く。
- したがって **OwnNews 内の 2ペイン（一覧＋記事詳細）およびフィッシュアイ 3D ニュース地図は、すべて1つの WebView 内の React レイアウトとして実装する**。

### 2.2 2枚目ネイティブ WebView は「外部配信元記事ページ専用」
- 多くのニュース媒体は `X-Frame-Options` / `CSP frame-ancestors` により `<iframe>` 埋め込みを禁止している。
- 著作権法47条の5の軽微利用（120字以内のスニペット、出典明記、`object-contain` 小型サムネイル、全文は一次媒体で閲覧）を守りつつ、2画面時の閲覧体験を最大化するため、**外部記事リンクのみネイティブ側の2枚目 WebView（Secondary 側）で開く**。
- 1画面端末では従来どおり iOS `SFSafariViewController` / Android Chrome Custom Tabs で開く。
- 2枚目 WebView で外部記事を開いている間の滞在時間をネイティブ側で計測し、`__onNativeExternalDwell` ブリッジ経由で `recordDwell(articleId, dwellSec, 1)` へ還元する（`document.hidden` による計測停止を補完）。
- ネイティブシェル側の2枚目 WebView・認証・通知・ハプティクス統合は App Store Guideline 4.2 対応の強化にも寄与する。

### 2.3 認証戦略（WebView 内 Google OAuth 制限への対応）
Google は埋め込み WebView での OAuth（`403 disallowed_useragent`）をブロックするため、プラットフォームごとにネイティブ経路へ逃がす。

| プラットフォーム | Apple でサインイン | Google でログイン | 備考 |
| --- | --- | --- | --- |
| Web ブラウザ | Supabase OAuth (`apple`) | Supabase OAuth (`google`) | 既存フロー維持 |
| iOS / iPadOS | ネイティブ SIWA (`ASAuthorizationAppleIDProvider`) → `signInWithIdToken` | `ASWebAuthenticationSession`（または Google Sign-In SDK）→ `signInWithIdToken` | 既存レガシーハンドラ `appleSignIn` も互換維持 |
| Android | Chrome Custom Tabs + App Links → `/auth/callback` | Credential Manager (`GetGoogleIdOption` + nonce) → `signInWithIdToken` | パスワード・WebView内OAuth禁止を回避 |

### 2.4 定時ローカル通知（1日5回）
- 既存 iOS 仕様に合わせて **毎日 8時・12時・15時・18時・22時** の静かな定時通知を提供する。
- iOS: `UNUserNotificationCenter`（既存実装を iPad ユニバーサル化でも維持）。
- Android: `WorkManager`（または `AlarmManager` との併用）で同時間帯にローカル通知を発行。
- Web 設定画面（`web/src/app/(main)/settings/page.tsx`）は `detectNativePlatform()` に応じて iPhone/iPad または Android の OS 設定パスを表示する。

---

## 3. 2画面 UI モード設計（ユーザ選択式）

ユーザはフィード上部または設定画面から表示モードを切り替えられる（端末の `localStorage` に保存）。

### 3.1 モードA: Split モード（2ペイン・メイン／サブ）
- **Primary（メイン）**: 既存のニュースフィード（おまかせ／トピック別／検索／カテゴリフィルタ）。狭い半画面でも見やすいよう `compactCols`（`1〜2列`、フィーチャード `row-span-2` 無効）で表示する。
- **Secondary（サブ）**:
  - 記事選択時: 組み込み版 `ArticleDetail`（`layout="pane"`）を単一カラム・内部スクロール（`scrollerRef`）で表示。外部記事リンクはネイティブ2枚目 WebView があれば Secondary 側へ展開する。
  - 未選択時（Idle）: **ミニ情報的健康ボード**（多様性スコア・摂取バランス・足りない栄養カテゴリチップ・見落としているかも上位記事）を表示し、2画面の片側が空にならないようにする。
- **利き手・配置入替（`primarySide`）**:
  - `right`（既定・右手操作向け）: 右に一覧、左に記事詳細／健康ボード。
  - `left`（定番配置）: 左に一覧、右に記事詳細／健康ボード。
  - モード切替バーの `⇄` ボタンで1タップ入替可能。
- **レスポンシブ Navigation Rail**:
  - 2画面モード（`split` / `map`）かつ `md` 以上では、通常 `w-60` の左サイドバーを自動的にスリムな **`w-[60px]` Navigation Rail** に折りたたみ、必要に応じて展開ボタンで `w-60` へ戻せるようにする。

### 3.2 モードB: フィッシュアイ 3D ニュース地図モード（Focus + Context Treemap）
物理的な折り目は気にせず **全面1枚の連続キャンバス（上下左右の余白ゼロ）** として描画する。

```mermaid
flowchart LR
    Z0["Z0: 全体俯瞰 (1.0x)<br/>全10ジャンルが面積=関心×注目で<br/>画面いっぱいに非対称配置"]
    Z1["Z1: 注目ジャンル膨張 (1.1x〜2.2x)<br/>固定BSPツリーの重みだけ変更<br/>ワープせずその場で拡大"]
    Z2["Z2: 深掘り増殖 (2.2x〜3.0x)<br/>注目枠の中だけ実効面積に応じて<br/>1枚ずつ再帰Treemap分割"]
    Modal["記事タップ<br/>中央ポップアップモーダル<br/>(背景地図ぼかし維持・座標保持)"]
    Z0 -->|"タップ / ホイール / スライダー / ピンチ"| Z1
    Z1 -->|"さらにズーム"| Z2
    Z1 --> Modal
    Z2 --> Modal
    Z2 -->|"周辺タイルタップ / 2Dスワイプ"| Z1
```

1. **画面比率ゼロ余白充填（`ResizeObserver`）**
   - 折りたたみ（ほぼ正方形）、iPad 横長、縦持ち、マルチウィンドウのどの比率でも `viewport.clientWidth × viewport.clientHeight` を基準に Squarified Treemap で全面を埋める。
2. **トポロジー保持の固定 BSP ツリー＋重み再配分**
   - 通常の Squarified Treemap を重み変更ごとに再計算すると、拡大したジャンルが左上へワープしてしまう。
   - リサイズ時（またはジャンル集合変更時）に1度だけ分割構造（`BspNode`）を固定し、ズーム時は注目1ジャンルの重みのみ増減させることで **元の相対位置を保ったままその場で膨張・収縮** する。
3. **最小枠保証（OwnNews 思想との整合）**
   - 各葉ノードに最小幅・最小高さ（例: `minW = 60px, minH = 34px`）を下限として配分する。
   - 注目ジャンルを最大（`3.0x`）まで膨らませても周辺9ジャンルが 0px に潰れず、1枚タイル／横長リボン／コンパクトチップとして周囲に残り続ける（「深掘りしながら世間を見失わない」）。
4. **面積連動の連続増殖（余白膨張の解消）**
   - Z0→Z1→Z2 の固定件数ジャンプではなく、注目ジャンルの実効描画領域を理想カード面積（目安 `17,500 px²`）で割って **1枚ずつ段階的に記事を追加分割** する。
   - 再帰 Squarified Treemap（`computeInnerTreemap`）内で先頭の代表記事に大きめの重み（`1.85`）を与え、左上アンカーを安定させる。
   - 各カードは高さ・幅から見出し行数を差し引いた残余高さで要約行数を計算し、余白膨張や途中切れを防ぐ。
5. **操作体系**
   - **Z軸（深掘り／俯瞰）**: ピンチズーム、カーソル位置ホイール、右端縦スライダー（`1.0x〜3.0x`）。段階的なカード増加タイミングで軽いハプティクスを発火する。
   - **X/Y軸（ジャンル移動）**: 周辺ジャンルタイルのタップ、2D 方向スワイプ（引き寄せ方向 `(-dx, -dy)` の最も近い隣接ジャンルへフォーカス移動）。
   - **記事閲覧**: 記事カードタップで **中央フロートポップアップモーダル**（`ArticleDetail` `layout="modal"`）を開き、閉じれば元のフォーカス状態にそのまま戻る。
6. **文字が滲まない 1:1 ピクセル描画**
   - CSS `scale(z)` による光学拡大ではなく、算出された `(rx, ry, rw, rh)` に 1:1 ピクセルで配置するため、WebKit / Android WebView で文字や 1px 罫線が常にシャープに保たれる。

### 3.3 既存 `PackArticle` からのデータ算出（サーバ変更ゼロ）
- ジャンルグルーピング: `engine.ts` と同じ `primaryCat`（`"その他"` 以外の先頭カテゴリ）。
- 記事の関心度: `userVector` と `decodeEmb(article.emb)` のコサイン類似度。
- 注目度（ソーシャルスコア）: `(views ?? 0) + sum(reactions) * 3`。
- ジャンル重み: `filterStrength` が低いほど関心シェア重視、高いほど世間注目・記事量重視でブレンドし、`[5.5, 26]` にクランプして非対称の紙面感を作る。
- 記事順序と関連タグ: 代表記事（`lead`）は関心＋注目＋鮮度の複合スコア最大。以降の記事は `lead` との類似度順（埋め込み無ければ注目＋鮮度順）に最大20件並べ、`他紙`（`sim >= 0.88`）、`背景`（`context_score >= 70`）、`別視点`（`perspective_score >= 70`）、`続報`（`immediacy_score >= 75`）、`関連` のラベルを付与する。
- セレンディピティ枠（`🎲 偏食予防`）: 選ばれた主要ジャンルの代表記事を除いた深い層（未読・非除外）から1ノードを追加し、固定人気順への偏りを防ぐ。

---

## 4. 統一 JS ブリッジ仕様（`web/src/lib/client/native-bridge.ts`）

Web 側は `window.OwnNewsNative` を優先的に参照しつつ、既存 iOS の `window.webkit.messageHandlers.appleSignIn` と Android `@JavascriptInterface`（`window.OwnNewsAndroid`）にもフォールバック互換する。

| メソッド / イベント | 方向 | 引数 / ペイロード | 役割 |
| --- | --- | --- | --- |
| `platform` / `formFactor` / `dualCapable` | Native → Web | `'ios' \| 'android'`, `'phone' \| 'foldable' \| 'tablet'`, `boolean` | 端末種別・2画面対応可否の判定 |
| `hingeRect` | Native → Web | `{ x, y, width, height } \| null` | Android `FoldingFeature` / iPad 分割情報の通知（任意利用） |
| `signInWithApple()` | Web → Native | — | ネイティブ SIWA 開始。結果は `__onAppleSignIn({ token, nonce })` / `__onAppleSignInError()` |
| `signInWithGoogle()` | Web → Native | — | ネイティブ Google 認証開始。結果は `__onGoogleSignIn({ token, nonce? })` / `__onGoogleSignInError()` |
| `openExternalArticle(payload)` | Web → Native | `{ url, articleId?, side: 'left' \| 'right' \| 'modal' }` | 外部配信元記事を2枚目 WebView（またはモーダルブラウザ）で開く |
| `closeExternalArticle()` | Web → Native | — | 2枚目 WebView を閉じる |
| `haptic(style)` | Web → Native | `'selection' \| 'light'` | Z軸段差・選択時の触覚フィードバック（非対応時は `navigator.vibrate`） |
| `__onNativeExternalDwell(articleId, dwellSec)` | Native → Web | `(string, number)` | 2枚目 WebView の外部記事滞在時間を `recordDwell()` へ還元 |

---

## 5. 研究計測（`ux_events`）方針

- 既存 DB スキーマ・制約（`docs/schema-snapshot.md`）は一切変更しない。
- `web/src/lib/client/events.ts` の `Surface` 型へ `'news_map'` および `'dual_split'` を追加し、`ux_events`（本人のみ RLS、FKなし）へインプレッションとクリック出自を記録する。
- 記事詳細モーダル／ペインからの外部遷移・滞在時間も既存の `recordInteraction` / `recordDwell` 経路を通すため、従来指標と連続性を保てる。
- 将来ネイティブシェル接続時には `meta` jsonb に `platform` / `form_factor` / `primary_side` / `z_level` 等を格納可能（スキーマ変更不要）。

---

## 6. フェーズ別ロードマップ

| フェーズ | 対象 | 内容 | 状態 |
| --- | --- | --- | --- |
| Phase 1 | `web/` | 統一 JS ブリッジ (`native-bridge.ts`)、レイアウト設定 (`layout-prefs.ts`)、`login` / `settings` / `install-prompt` / `cloud-sync` 対応、`ArticleDetail` 組み込み対応（`scrollerRef`・`page/pane/modal`） | 本作業で実装 |
| Phase 2 | `web/` | スリム Navigation Rail、Split モード（`DualSplitShell` + 右左入替 + アイドル健康ボード）、フィッシュアイ 3D ニュース地図（`news-map.ts` + `FisheyeNewsMap` + 中央ポップアップ） | 本作業で実装 |
| Phase 3 | `ios/` | ユニバーサル化（`project.yml`: `TARGETED_DEVICE_FAMILY: "1,2"`、4方向回転、`UIRequiresFullScreen: false`）、単一 OwnNews `WKWebView` + Secondary 外部記事用2枚目 `WKWebView`（滞在時間還元）、Google `ASWebAuthenticationSession`、`twitter://` スキーム処理、Haptics ブリッジ | 次フェーズ |
| Phase 4 | `android/` (新規) | Kotlin + Jetpack Compose + 単一 OwnNews `WebView` + Secondary 外部記事用2枚目 `WebView`、Jetpack WindowManager（`FoldingFeature`）、Credential Manager Google 認証、Chrome Custom Tabs（Apple 認証・1画面外部記事）、WorkManager 1日5回ローカル通知、`FileChooser`/SAF 対応、`android:configChanges` で開閉時の再ロード防止 | 次フェーズ |
