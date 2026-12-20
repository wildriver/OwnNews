# OwnNews ネイティブ実装設計書（Phase 3: iOS/iPadOS 2画面版 / Phase 4: Android 版）

作成日: 2026-12-20  
親設計書: [multiplatform-dualscreen-design.md](multiplatform-dualscreen-design.md)  
Webブリッジ契約: [native-bridge.ts](../web/src/lib/client/native-bridge.ts)

---

## 0. 開発環境の確認結果（ローカル）

| 項目 | 検出状況 |
| --- | --- |
| iOS | `Xcode 27.2` (Build `27B52`), `xcodebuild`, `xcodegen` 利用可能 |
| Android | JDK 17 (`openjdk@17`), `gradle`, `adb`, Android SDK (`platforms: android-34..37.0`, `build-tools: 34.0.0..37.0.0`) 利用可能 |
| 既存ソース | `ios/`（iPhone 向け単一 `WKWebView` + SIWA + 定時ローカル通知）、`android/`（未作成） |
| 共通アイコン原版 | `ios/OwnNews/Assets.xcassets/AppIcon.appiconset/icon-1024.png`（1024×1024 RGB） |

---

## 1. 共通設計原則・ブリッジ契約・セキュリティ

### 1.1 単一 Primary WebView ＋ 外部記事専用 Secondary WebView
- **Primary WebView（OwnNews 本体）**: 常に **1インスタンスのみ** 生成し、折りたたみ開閉・回転・1画面↔2画面遷移で絶対に再生成・リロードしない。
  - 理由: `web/src/lib/supabase/client.ts` の通り、同一オリジンで Supabase GoTrue クライアントが二重起動すると `refresh token already used` で強制ログアウトが起き、IndexedDB や埋め込みキャッシュ（`embCache`）も二重化するため。
- **Secondary WebView（外部配信元記事専用）**: `http` / `https` の外部ニュース URL（一次媒体ページ）のみを表示する。
  - 多くの報道各社は `X-Frame-Options` / `CSP frame-ancestors` で `<iframe>` 埋め込みを禁止しているが、ネイティブの2枚目 WebView なら2画面の片側へそのまま並置できる。
  - 1画面端末（iPhone / 折りたたみ閉時 / 狭幅 Android）や `side === 'modal'` では、iOS `SFSafariViewController` / Android Chrome Custom Tabs（またはモーダル WebView）で開く。
- **Cookie ストア共有**:
  - Primary / Secondary とも既定の永続 Cookie ストアを共有する（OwnNews 本体 `ownnews-web.pages.dev` と配信元ドメインは別オリジンのため Supabase セッションと干渉せず、配信元側のログイン状態や有料会員セッションを維持できる）。

### 1.2 セキュリティ（オリジン制限・URL検証・エスケープ）
- **ブリッジ呼び出し元オリジン検証**: `appleSignIn`, `googleSignIn`, `openExternalArticle`, `closeExternalArticle`, `haptic` の各ハンドラ実行前に、呼び出し元フレーム / `primaryWebView.url` の host が `ownnews-web.pages.dev` であることを必ず検証し、それ以外は無視する。
- **URL スキーム検証**: `openExternalArticle` で受け付けるスキームは `http` / `https` のみ。`javascript:` / `file:` / `data:` 等の不正スキームは拒否する。非 HTTP スキーム（`mailto:`, `tel:`, `x://`, `twitter://` 等）はリンクタップ時に OS 側へ渡す（`UIApplication.shared.open` / `Intent.ACTION_VIEW`）。
- **Native → Web コールバックの JSON 安全化**: 文字列埋め込みによる JS インジェクションを防ぐため、iOS は `JSONSerialization.data(withJSONObject:)`、Android は `JSONObject.quote()` を必須とする。

### 1.3 統一 JS ブリッジ契約（`window.OwnNewsNative`）
[native-bridge.ts](../web/src/lib/client/native-bridge.ts) の型定義に完全準拠し、**ドキュメント読み込み前**（iOS: `WKUserScript(.atDocumentStart)`、Android: `WebViewCompat.addDocumentStartJavaScript` ＋ `onPageStarted` フォールバック）に注入する。

| プロパティ / メソッド | 方向 | シグネチャ / ペイロード | 備考 |
| --- | --- | --- | --- |
| `platform` | Native → Web | `'ios' \| 'android'` | プラットフォーム識別（UA も `OwnNewsApp/1.0` / `OwnNewsAndroid/1.0` 付与） |
| `formFactor` | Native → Web | `'phone' \| 'foldable' \| 'tablet'` | 画面幅・`FoldingFeature` に応じて更新 |
| `dualCapable` | Native → Web | `boolean` | 2枚目 WebView の並置が可能か |
| `hingeRect` | Native → Web | `{ x, y, width, height } \| null` | CSS px (dp) 換算のヒンジ領域（iPad は `null`） |
| `ownnews:posture-change` | Native → Web | `CustomEvent<NativePosture>` | 開閉・回転・マルチウィンドウリサイズ時に `window` へ dispatch |
| `signInWithApple()` | Web → Native | `() => void` | 成功: `__onAppleSignIn({ token, nonce })`、失敗: `__onAppleSignInError()` |
| `signInWithGoogle()` | Web → Native | `() => void` | 成功: `__onGoogleSignIn({ token, nonce? })`、失敗: `__onGoogleSignInError()` |
| `openExternalArticle(payload)` | Web → Native | `{ url, articleId?, side: 'left' \| 'right' \| 'modal' }` | `true` を返すと通常遷移を抑止してネイティブで表示 |
| `closeExternalArticle()` | Web → Native | `() => void` | Secondary WebView / モーダルを閉じる |
| `haptic(style)` | Web → Native | `'selection' \| 'light'` | Z軸段差・選択操作の触覚フィードバック |
| `__onNativeExternalDwell` | Native → Web | `(articleId: string, dwellSec: number) => void` | 外部記事滞在時間を `cloud-sync.tsx` 経由で `recordDwell(id, sec, 1)` へ還元 |

### 1.4 外部記事のアクティブ滞在時間計測（`DwellTracker`）
1. `openExternalArticle({ url, articleId })` で開始（`articleId` を保持、既存記事が開いていれば先に flush して切替）。
2. アプリがバックグラウンド／非アクティブ（iOS `scenePhase != .active`、Android `onPause`）になったら計測を一時停止、`active` / `onResume` で再開。
3. 記事切替・閉じるボタン（`closeExternalArticle`）・`SFSafariViewController` dismiss・Custom Tabs からの復帰時に累積秒数を算出。
4. `dwellSec >= 2` の場合のみ `window.__onNativeExternalDwell(<jsonId>, <sec>)` を Primary WebView へ送信してリセットする。

---

## 2. Phase 3: iOS / iPadOS ユニバーサル 2画面版 設計（`ios/`）

### 2.1 プロジェクト設定変更（`ios/project.yml` → `xcodegen generate`）
現状の [project.yml](../ios/project.yml)（iPhone 専用 `TARGETED_DEVICE_FAMILY: "1"`・縦固定）を以下のように更新する。

- `TARGETED_DEVICE_FAMILY: "1,2"`（iPhone + iPad ユニバーサル）
- `IPHONEOS_DEPLOYMENT_TARGET` / `deploymentTarget.iOS`: `"16.4"`（Swift 5.9 維持）
- `PRODUCT_BUNDLE_IDENTIFIER`: `com.arakawa-lab.ownnews`（既存維持）
- `Info.plist` 追加・変更項目:
  - `UIRequiresFullScreen: false`（iPad Split View / Slide Over / Stage Manager を有効化）
  - `UISupportedInterfaceOrientations`（iPhone）: `Portrait`, `LandscapeLeft`, `LandscapeRight`
  - `UISupportedInterfaceOrientations~ipad`（iPad）: 4方向すべて（`Portrait`, `PortraitUpsideDown`, `LandscapeLeft`, `LandscapeRight`）
  - `CFBundleURLTypes`: URL スキーム `ownnews` を登録（`ASWebAuthenticationSession` のコールバック `ownnews://auth/callback` 用。案 G1 採用時）
  - `LSApplicationQueriesSchemes`: `["twitter", "x"]`（必要時のみ）

### 2.2 ファイル構成（`ios/OwnNews/`）

```text
ios/OwnNews/
├── OwnNewsApp.swift              # 既存維持: UNUserNotificationCenter 1日5回 (8/12/15/18/22), APNs, 通知タップ
├── ContentView.swift             # 改修: GeometryReader で Posture 判定・Primary + Docked Secondary 配置
├── NativeBridgeModel.swift       # 新規: ObservableObject（外部記事状態・Posture・DwellTracker）
├── PrimaryWebView.swift          # 新規: 単一 WKWebView + window.OwnNewsNative 注入 + Haptics + JSハンドラ
├── ExternalArticleWebView.swift  # 新規: Secondary WKWebView（戻る/進む/ドメイン/再読込/共有/Safari/閉じる）
├── SafariView.swift              # 新規: iPhone / modal 用 SFSafariViewController + dismiss 時 dwell 確定
└── AuthCoordinator.swift         # 新規: ContentView.swift から SIWA を分離 + Google 認証を追加
```

### 2.3 各モジュールの詳細設計
- **`NativeBridgeModel.swift`**:
  - `@Published var externalArticle: ExternalArticleState?`（`id`, `url`, `articleId`, `side`）
  - `@Published var posture: DevicePosture`（`formFactor`: `.tablet` if `userInterfaceIdiom == .pad` or `width >= 768` else `.phone`、`dualCapable`: `width >= 768`、`hingeRect: nil`）
  - `DwellTracker` を内包し、`scenePhase` 変化・`open`・`close`・`switch` でアクティブ秒数を確定して `onFlushDwell?(articleId, sec)` を呼ぶ。
- **`PrimaryWebView.swift`**:
  - `WKUserScript(.atDocumentStart)` で `window.OwnNewsNative` を注入し、`window.webkit.messageHandlers.*`（`appleSignIn`, `googleSignIn`, `openExternalArticle`, `closeExternalArticle`, `haptic`）へ中継。
  - **既存の `appleSignIn` レガシーハンドラも維持**し、旧キャッシュページでも動作を保証する。
  - **iPad Safari 見切れ・誤バウンス対策**: Web 側が `fixed inset-0` と 3Dニュース地図（`touch-none`）を管理するため、`webView.scrollView.bounces = false` および `webView.scrollView.contentInsetAdjustmentBehavior = .never` を採用し、セーフエリアは Web 側の `env(safe-area-inset-*)` に一本化する（二重余白を防止）。
  - `UIRefreshControl` は 3Dニュース地図のドラッグと競合しやすいため、iOS では外す（または `/` の通常スクロール時のみ有効化する）。
  - Haptics: `style == "light"` は `UIImpactFeedbackGenerator(style: .light)`、`"selection"` は `UISelectionFeedbackGenerator()`。
  - `decidePolicyFor` で `http`/`https` かつ `url.host != "ownnews-web.pages.dev"` のリンクタップ（`.linkActivated` / `target="_blank"`）を `openExternalArticle` へ転送。非 HTTP スキームは `UIApplication.shared.open(url)` へ委譲。
- **`ContentView.swift`（2画面配置）**:
  - `GeometryReader` で実サイズを監視し、`updatePosture(size:)` が変化したら Primary WebView へ `window.OwnNewsNative` の更新と `ownnews:posture-change` イベントを送信。
  - `posture.dualCapable && externalArticle != nil && (side == .left || side == .right)` の場合、`HStack(spacing: 0)` で 50% / 50%（1px 区切り線付き）に並置する。
    - `side == .left`: 左に `ExternalArticleWebView`、右に `PrimaryWebView`
    - `side == .right`: 左に `PrimaryWebView`、右に `ExternalArticleWebView`
  - **注意**: SwiftUI の分岐で `PrimaryWebView` の identity が壊れて再生成されないよう、`PrimaryWebView` は同じビューツリー位置（または `.id("primary-webview")` を固定した `ZStack` / `overlay` ベースの配置）で維持し、幅・オフセットのみ切り替える。
  - `!posture.dualCapable` または `side == .modal` の場合:
    - iPhone: `SafariView`（`SFSafariViewController`）を `.sheet` 表示。`safariViewControllerDidFinish` で `DwellTracker.flush()` を発火。
    - iPad (`side == .modal`): `ExternalArticleWebView` を `.sheet` 表示（閉じる時に `flush()`）。
- **`AuthCoordinator.swift`（Google 認証 2案比較）**:
  - Apple Sign-In: 既存 `ContentView.swift` の `ASAuthorizationAppleIDProvider` + SHA-256 nonce 実装をそのまま移管。
  - Google Sign-In:

| 案 | 方式 | メリット | 必要作業 |
| --- | --- | --- | --- |
| **G1（推奨）** | Web 側 `signInWithOAuth({ provider: 'google', options: { redirectTo: 'ownnews://auth/callback', skipBrowserRedirect: true } })` → iOS `ASWebAuthenticationSession` で開き、`ownnews://auth/callback?code=...` を Primary `WKWebView` の `/auth/callback?code=...` へ遷移（PKCE `code_verifier` 維持） | 外部 SDK ゼロ、App Size 最小、Supabase 設定が単純 | `native-bridge.ts` / `login/page.tsx` に `openOAuthUrl(url)` を ~15 行追加＋Supabase Redirect URLs に `ownnews://auth/callback` 追加 |
| **G2** | `GoogleSignIn-iOS` SPM SDK（`GIDSignIn`）→ Google ID token を `__onGoogleSignIn({ token })` で返し `signInWithIdToken` | Web 側変更ゼロ | Google Cloud Console で iOS OAuth Client ID 発行、Supabase Authorized Client IDs 登録、SPM 依存追加 |

### 2.4 App Store 審査（Guideline 4.2 / iPad）対応ポイント
- 外部記事のネイティブ 2ペインリーダー（戻る/進む/共有/Safari 起動）、ネイティブ SIWA / Google 認証、触覚フィードバック（Haptics）、1日5回の定時ローカル通知によりネイティブ価値を明確化。
- iPad 対応時は App Store Connect に iPad 13インチ用スクリーンショットとマルチタスク動作説明を添付（既存 `docs/appstore/` を更新）。

---

## 3. Phase 4: Android 版 設計（`android/` 新規 — Kotlin + Jetpack Compose）

### 3.1 ビルド・依存構成
- **採用理由**: 折りたたみ端末の `FoldingFeature` 検知・ネイティブ2枚目 WebView・1日5回ローカル通知・Credential Manager を使うため、TWA ではなく **Kotlin + Jetpack Compose + WebView シェル** を採用。
- **パッケージ / Application ID**: `com.arakawalab.ownnews`（Play Console 登録前に最終確定。iOS 側の `com.arakawa-lab.ownnews` とハイフン有無のみ注意 — Android パッケージ名はハイフン不可のため `arakawalab` を採用）。
- **SDK**: `compileSdk = 35`, `targetSdk = 35`, `minSdk = 26`, JDK 17, Kotlin 2.x。
- **主要ライブラリ**:
  - Jetpack Compose BOM + Material 3 + `androidx.activity:activity-compose`
  - `androidx.webkit:webkit`（`WebViewCompat.addDocumentStartJavaScript`）
  - `androidx.window:window`（`WindowInfoTracker` / `FoldingFeature`）
  - `androidx.browser:browser`（Chrome Custom Tabs）
  - `androidx.credentials:credentials` + `credentials-play-services-auth` + `com.google.android.libraries.identity.googleid:googleid`
  - `androidx.work:work-runtime-ktx`（定時ローカル通知）
- **`AndroidManifest.xml` 必須設定**:
  - `MainActivity`:
    `android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden"`  
    → **折りたたみ開閉・画面回転・マルチウィンドウ時に Activity / Primary WebView が破棄・再ロードされるのを防ぐ。**
  - 権限: `INTERNET`, `POST_NOTIFICATIONS`（Android 13+ で起動時リクエスト）, `RECEIVE_BOOT_COMPLETED`（再起動後の通知再予約用）。
  - Deep Link: `ownnews://auth/callback`（Apple OAuth 戻り先、`launchMode="singleTask"`）。

### 3.2 ディレクトリ構成（`android/app/src/main/java/com/arakawalab/ownnews/`）

```text
android/app/src/main/java/com/arakawalab/ownnews/
├── MainActivity.kt              # Edge-to-Edge, WindowInfoTracker, Back処理, FileChooser, Lifecycle
├── bridge/
│   └── OwnNewsJsBridge.kt       # @JavascriptInterface (OwnNewsAndroid) + window.OwnNewsNative 注入
├── ui/
│   ├── OwnNewsRootScreen.kt     # movableContentOf で Primary を維持する適応型 1画面↔2画面コンテナ
│   ├── PrimaryWebView.kt        # 単一 OwnNews WebView（DOM Storage / Cookie / FileChooser / OA）
│   └── SecondaryArticleWebView.kt # 外部記事専用 WebView + Material 3 ツールバー
├── auth/
│   ├── GoogleAuthManager.kt     # Credential Manager (GetGoogleIdOption + SHA-256 nonce)
│   └── AppleAuthHelper.kt       # Chrome Custom Tabs + ownnews://auth/callback
├── notify/
│   ├── DailyNewsWorker.kt       # 毎日 8/12/15/18/22 時（JST）の逐次再スケジュール通知
│   └── BootReceiver.kt          # BOOT_COMPLETED / MY_PACKAGE_REPLACED で再予約
└── dwell/
    └── DwellTracker.kt          # Lifecycle 連動のアクティブ滞在時間計測
```

### 3.3 各モジュールの詳細設計
- **`MainActivity.kt`**:
  - `enableEdgeToEdge()` を適用し、システムバー領域のパディングは `WindowInsets` で処理する。
  - `lifecycleScope` で `WindowInfoTracker.getOrCreate(this).windowLayoutInfo(this)` を collect:
    - 縦方向の `FoldingFeature`（`orientation == VERTICAL` かつ `isSeparating` または `state == HALF_OPENED` / `FLAT`）がある場合: `formFactor = "foldable"`, `dualCapable = true`, `hingeRect = boundsPx / density`（CSS px / dp に換算）。
    - 折りたたみ以外で `smallestScreenWidthDp >= 600` または画面幅 `>= 720dp`: `formFactor = "tablet"`, `dualCapable = true`, `hingeRect = null`。
    - それ以外: `formFactor = "phone"`, `dualCapable = false`, `hingeRect = null`。
    - 変化時は Primary WebView へ `window.OwnNewsNative` 更新と `ownnews:posture-change` を dispatch。
  - 戻る操作（`OnBackPressedCallback`）優先順: ① Secondary WebView の `goBack()` → ② Secondary を閉じる → ③ Primary WebView の `goBack()` → ④ Activity 終了。
  - ファイル選択（設定画面の JSON インポート）: `ActivityResultContracts.OpenDocument` を `WebChromeClient.onShowFileChooser` に接続。
- **`OwnNewsJsBridge.kt`**:
  - `addJavascriptInterface(bridge, "OwnNewsAndroid")` で公開し、`WebViewCompat.addDocumentStartJavaScript`（許可オリジン `https://ownnews-web.pages.dev` 限定）で `window.OwnNewsNative` シムを注入する。
  - すべての JS コールバックは `Handler(Looper.getMainLooper()).post` 上で `primaryWebView.url` の host == `ownnews-web.pages.dev` を再確認してから実行。
  - Haptics: `window.decorView.performHapticFeedback(...)`（`selection` は `CLOCK_TICK` / `VIRTUAL_KEY`、`light` は `KEYBOARD_TAP`）。
- **`OwnNewsRootScreen.kt`（`movableContentOf` で再生成ゼロ）**:
  - `val primarySlot = remember { movableContentOf { PrimaryWebView(...) } }` を使い、1画面 ↔ 2画面（左右入替含む）が切り替わっても **Primary `WebView` インスタンスが絶対に破棄されない** 構造にする。
  - **外部記事なし**: `primarySlot()` が 100% 表示（Web 側の Split モード / 3Dニュース地図がそのまま全画面で動作）。
  - **外部記事あり（`dualCapable && (side == 'left' || side == 'right')`）**:
    - 縦 `FoldingFeature` あり: ヒンジ境界（`hingeRect.x` 〜 `hingeRect.x + hingeRect.width`）を境に左右分割し、ヒンジ上に文字が乗らないよう `Spacer(width = hingeWidth.dp)` を挟む。
    - ヒンジなし（タブレット等）: `weight(1f)` の 50% / 50% 分割。
  - **外部記事あり（`!dualCapable`）**: Chrome Custom Tabs で起動。`MainActivity.onPause()`〜`onResume()` 間の経過秒数を `DwellTracker` が記録して戻った際に `__onNativeExternalDwell` へ還元する。
  - **外部記事あり（`side == 'modal'` かつ `dualCapable`）**: Material 3 `ModalBottomSheet` または Dialog 内に `SecondaryArticleWebView` を表示。
- **`auth/GoogleAuthManager.kt` & `auth/AppleAuthHelper.kt`**:
  - **Google**: Credential Manager の `GetGoogleIdOption.Builder().setServerClientId(WEB_CLIENT_ID).setNonce(sha256(rawNonce))` を使用。取得した Google ID token と `rawNonce` を `window.__onGoogleSignIn({ token, nonce })` へ返すと、既存 [login/page.tsx](../web/src/app/login/page.tsx) の `signInWithIdToken` が **Web 側変更ゼロ** でそのまま動作する。
    - 事前設定: Google Cloud Console で Android OAuth Client ID（debug/release の SHA-1 指紋登録）と Web Client ID を作成し、Supabase Auth の Google プロバイダ設定に Client ID を登録。
  - **Apple**: Chrome Custom Tabs で Supabase Apple OAuth を開き、`ownnews://auth/callback?code=...` で `MainActivity.onNewIntent` が受けて Primary WebView の `/auth/callback?code=...` へ遷移（iOS 案 G1 と同一の PKCE フロー）。
- **`notify/DailyNewsWorker.kt`**:
  - 既存の iOS 仕様に合わせ、**毎日 8時・12時・15時・18時・22時（JST）** に静かなローカル通知（NotificationChannel `ownnews_daily_news`, `IMPORTANCE_DEFAULT`）を発行する。
  - 起動時・通知実行完了時・`BootReceiver` で「次のスロット時刻までの遅延」を計算して `OneTimeWorkRequest`（`ExistingWorkPolicy.REPLACE`）を逐次再スケジュールする（`PeriodicWorkRequest` のドリフトを回避）。
  - 通知タップで `MainActivity` を起動し `https://ownnews-web.pages.dev/` を開く。
- **アプリアイコン**:
  - `ios/OwnNews/Assets.xcassets/AppIcon.appiconset/icon-1024.png` から `mipmap-mdpi`〜`xxxhdpi` と Adaptive Icon（`ic_launcher_foreground.png` + 背景色 `#F7F7F5` XML）を自動生成する。

---

## 4. Web 側の最小限の追加差分（ネイティブ接続時のみ）

現時点の Web コアは既に統一ブリッジ・2画面 Split・3Dニュース地図に対応済みのため、追加変更は最小限に留まる。

| ファイル | 内容 | 必須度 |
| --- | --- | --- |
| [native-bridge.ts](../web/src/lib/client/native-bridge.ts), [login/page.tsx](../web/src/app/login/page.tsx) | iOS 案 G1 および Android Apple OAuth を採用する場合、`openOAuthUrl(url)` フックを追加（~15行）。`skipBrowserRedirect: true` で取得した URL をネイティブ認証セッションへ渡す | G1 / Android Apple 採用時のみ必須 |
| [dual-split-shell.tsx](../web/src/components/dual-split-shell.tsx) | Split モードで選択記事を切り替えた際、開いている外部記事 Secondary WebView を閉じる（または維持するか選ぶ）`closeExternalArticle()` 連携 | 任意（UX 磨き込み） |
| [local-feed.tsx](../web/src/components/local-feed.tsx), [fisheye-news-map.tsx](../web/src/components/fisheye-news-map.tsx) | `ownnews:posture-change` イベント受信（現在は `ResizeObserver` と CSS メディアクエリで自動追従済み） | 任意（`hingeRect` 回避を Web 側でも行う場合） |

---

## 5. 実装ステップと検証計画

### Phase 3（iOS / iPadOS）
1. `ios/project.yml` をユニバーサル・4方向回転・`UIRequiresFullScreen: false` に更新し、`cd ios && xcodegen generate` を実行。
2. `NativeBridgeModel.swift`, `PrimaryWebView.swift`, `ExternalArticleWebView.swift`, `SafariView.swift`, `AuthCoordinator.swift` を追加し、`ContentView.swift` を更新。
3. ビルド検証:
   ```bash
   cd ios && xcodegen generate && xcodebuild -project OwnNews.xcodeproj -scheme OwnNews -destination 'generic/platform=iOS Simulator' build
   ```
4. 確認項目（iPhone + iPad シミュレータ）:
   - iPad 横/縦・Split View 1/2 画面・1/3 Slide Over で下端見切れゼロ
   - 外部記事タップで左右 50/50 並置、`✕` で閉じて `recordDwell` が発火
   - 3Dニュース地図のドラッグ・ピンチが `UIRefreshControl` / `bounces` と競合しない
   - SIWA / Google ログイン・5回通知予約の動作確認

### Phase 4（Android）
1. `android/` Gradle プロジェクト（Kotlin + Compose + WebView + WindowManager + Credential Manager + WorkManager）をスキャフォールドし、アイコンを `icon-1024.png` から生成。
2. ビルド検証:
   ```bash
   cd android && ./gradlew assembleDebug
   ```
3. 確認項目（Pixel Fold / Tablet エミュレータ + `adb`）:
   - 折りたたみ閉（1画面）↔ 開（2画面）で Primary WebView が再ロードされずログイン維持
   - 縦ヒンジ（`FoldingFeature`）が中央余白に反映され、外部記事と OwnNews が左右に並ぶ
   - 戻るボタン階層（Secondary 履歴 → Secondary 終了 → Primary 履歴 → 終了）
   - 設定画面の JSON インポート（`OpenDocument`）、Credential Manager Google ログイン、通知スケジュール
