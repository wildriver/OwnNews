import SwiftUI
import WebKit

enum AppConfig {
    static let host = "ownnews-web.pages.dev"
    static let oauthCallbackScheme = "ownnews"

    /// 起動時に開くURL。スクリーンショット撮影用に起動引数 -initialPath /welcome 等で上書きできる
    static let initialURL: URL = {
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "-initialPath"), i + 1 < args.count {
            let path = args[i + 1].hasPrefix("/") ? args[i + 1] : "/\(args[i + 1])"
            if let url = URL(string: "https://\(host)\(path)") {
                return url
            }
        }
        return URL(string: "https://\(host)/")!
    }()

    static func callbackWebURL(from url: URL) -> URL? {
        guard url.scheme?.lowercased() == oauthCallbackScheme,
              url.host?.lowercased() == "auth" else {
            return nil
        }
        var comps = URLComponents()
        comps.scheme = "https"
        comps.host = host
        comps.path = url.path.isEmpty ? "/auth/callback" : "/auth\(url.path)"
        comps.queryItems = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        return comps.url
    }

    static func isAllowedExternalHTTP(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https"
    }
}

enum ExternalSide: String, Equatable {
    case left
    case right
    case modal
}

struct ExternalArticleState: Identifiable, Equatable {
    let id = UUID()
    let url: URL
    let articleId: String?
    let side: ExternalSide
}

struct DevicePosture: Equatable {
    let formFactor: String // "phone" | "tablet"
    let dualCapable: Bool

    static func compute(for size: CGSize) -> DevicePosture {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let wideEnough = size.width >= 768
        return DevicePosture(
            formFactor: (isPad || wideEnough) ? "tablet" : "phone",
            dualCapable: wideEnough
        )
    }

    var jsonObject: [String: Any] {
        [
            "formFactor": formFactor,
            "dualCapable": dualCapable,
            "hingeRect": NSNull(),
        ]
    }
}

/// 外部記事WebView / SFSafariViewController のアクティブ滞在時間計測
final class DwellTracker {
    private var currentArticleId: String?
    private var activeStart: Date?
    private var accumulatedSec: TimeInterval = 0

    func start(articleId: String?) {
        currentArticleId = articleId
        accumulatedSec = 0
        activeStart = articleId != nil ? Date() : nil
    }

    func pause() {
        guard let start = activeStart else { return }
        accumulatedSec += Date().timeIntervalSince(start)
        activeStart = nil
    }

    func resume() {
        guard currentArticleId != nil, activeStart == nil else { return }
        activeStart = Date()
    }

    func flush() -> (articleId: String, dwellSec: Int)? {
        pause()
        defer {
            currentArticleId = nil
            accumulatedSec = 0
            activeStart = nil
        }
        guard let articleId = currentArticleId else { return nil }
        let sec = Int(accumulatedSec.rounded())
        return sec >= 2 ? (articleId, sec) : nil
    }
}

@MainActor
final class NativeBridgeModel: ObservableObject {
    @Published var externalArticle: ExternalArticleState?
    @Published var posture: DevicePosture = DevicePosture(
        formFactor: UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone",
        dualCapable: UIDevice.current.userInterfaceIdiom == .pad
    )

    weak var primaryWebView: WKWebView?
    let dwellTracker = DwellTracker()

    func updatePosture(for size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        let next = DevicePosture.compute(for: size)
        guard next != posture else { return }
        posture = next
        syncPostureToWeb()
    }

    func syncPostureToWeb() {
        guard let webView = primaryWebView,
              let data = try? JSONSerialization.data(withJSONObject: posture.jsonObject),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        let js = """
        (function(){
          var p = \(json);
          window.OwnNewsNative = window.OwnNewsNative || {};
          window.OwnNewsNative.platform = 'ios';
          window.OwnNewsNative.formFactor = p.formFactor;
          window.OwnNewsNative.dualCapable = p.dualCapable;
          window.OwnNewsNative.hingeRect = null;
          window.dispatchEvent(new CustomEvent('ownnews:posture-change', { detail: p }));
        })();
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func openExternalArticle(url: URL, articleId: String?, side: ExternalSide) {
        guard AppConfig.isAllowedExternalHTTP(url) else { return }
        if externalArticle != nil {
            flushDwellToWeb()
        }
        dwellTracker.start(articleId: articleId)
        externalArticle = ExternalArticleState(url: url, articleId: articleId, side: side)
    }

    func closeExternalArticle() {
        flushDwellToWeb()
        externalArticle = nil
    }

    func handleScenePhase(_ phase: ScenePhase) {
        switch phase {
        case .active:
            if externalArticle != nil {
                dwellTracker.resume()
            }
        case .inactive, .background:
            dwellTracker.pause()
        @unknown default:
            break
        }
    }

    func flushDwellToWeb() {
        guard let result = dwellTracker.flush(),
              let webView = primaryWebView,
              let idData = try? JSONSerialization.data(withJSONObject: [result.articleId]),
              let idArr = String(data: idData, encoding: .utf8),
              idArr.count >= 2 else {
            return
        }
        let quotedId = String(idArr.dropFirst().dropLast())
        webView.evaluateJavaScript(
            "window.__onNativeExternalDwell && window.__onNativeExternalDwell(\(quotedId), \(result.dwellSec))",
            completionHandler: nil
        )
    }

    func loadCallbackInPrimary(callbackURL: URL) {
        guard let webURL = AppConfig.callbackWebURL(from: callbackURL) else { return }
        primaryWebView?.load(URLRequest(url: webURL))
    }
}
