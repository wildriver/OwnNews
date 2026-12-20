import SwiftUI
import WebKit
import UIKit

/// WKUserContentController -> Coordinator 間の循環参照を防ぐ弱参照プロキシ
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?
    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

struct PrimaryWebView: UIViewRepresentable {
    @ObservedObject var model: NativeBridgeModel

    func makeCoordinator() -> Coordinator {
        Coordinator(model: model)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.applicationNameForUserAgent = "OwnNewsApp/1.0"

        let initialPosture = model.posture
        let scriptSource = """
        (function(){
          if (window.OwnNewsNative && window.OwnNewsNative.platform === 'ios') return;
          var handlers = window.webkit && window.webkit.messageHandlers;
          if (!handlers) return;
          window.OwnNewsNative = {
            platform: 'ios',
            formFactor: '\(initialPosture.formFactor)',
            dualCapable: \(initialPosture.dualCapable ? "true" : "false"),
            hingeRect: null,
            signInWithApple: function(){
              handlers.appleSignIn && handlers.appleSignIn.postMessage({});
            },
            openOAuthUrl: function(url){
              if (!handlers.openOAuthUrl) return false;
              handlers.openOAuthUrl.postMessage({ url: String(url || '') });
              return true;
            },
            openExternalArticle: function(payload){
              if (!handlers.openExternalArticle) return false;
              handlers.openExternalArticle.postMessage(payload || {});
              return true;
            },
            closeExternalArticle: function(){
              handlers.closeExternalArticle && handlers.closeExternalArticle.postMessage({});
            },
            haptic: function(style){
              handlers.haptic && handlers.haptic.postMessage({ style: style || 'selection' });
            }
          };
        })();
        """
        let userScript = WKUserScript(source: scriptSource, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(userScript)

        let weakProxy = WeakScriptMessageHandler(delegate: context.coordinator)
        for name in ["appleSignIn", "openOAuthUrl", "openExternalArticle", "closeExternalArticle", "haptic"] {
            config.userContentController.add(weakProxy, name: name)
        }

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        // Web 側の fixed inset-0 / 3Dニュース地図のドラッグ操作と競合させない
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.backgroundColor = UIColor(red: 0xF7 / 255.0, green: 0xF7 / 255.0, blue: 0xF5 / 255.0, alpha: 1.0)
        webView.isOpaque = true

        context.coordinator.webView = webView
        context.coordinator.authCoordinator.webView = webView
        model.primaryWebView = webView
        webView.load(URLRequest(url: AppConfig.initialURL))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        private let model: NativeBridgeModel
        let authCoordinator = AuthCoordinator()
        weak var webView: WKWebView?
        private var observer: NSObjectProtocol?

        init(model: NativeBridgeModel) {
            self.model = model
            super.init()
            observer = NotificationCenter.default.addObserver(
                forName: .openURLInWebView,
                object: nil,
                queue: .main
            ) { [weak self] note in
                if let url = note.object as? URL {
                    self?.webView?.load(URLRequest(url: url))
                }
            }
        }

        deinit {
            if let observer {
                NotificationCenter.default.removeObserver(observer)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task { @MainActor in
                model.syncPostureToWeb()
            }
        }

        // MARK: - Link routing

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            let scheme = url.scheme?.lowercased() ?? ""

            // 非HTTP外部スキーム（mailto:, tel:, twitter:, x: 等）はOSに委譲
            if !scheme.isEmpty && !["http", "https", "about", "blob", "data", "javascript"].contains(scheme) {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
                decisionHandler(.cancel)
                return
            }

            guard navigationAction.navigationType == .linkActivated else {
                decisionHandler(.allow)
                return
            }

            if url.host != AppConfig.host, AppConfig.isAllowedExternalHTTP(url) {
                Task { @MainActor in
                    model.openExternalArticle(url: url, articleId: nil, side: .modal)
                }
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url, AppConfig.isAllowedExternalHTTP(url) {
                if url.host == AppConfig.host {
                    webView.load(URLRequest(url: url))
                } else {
                    Task { @MainActor in
                        model.openExternalArticle(url: url, articleId: nil, side: .modal)
                    }
                }
            }
            return nil
        }

        // MARK: - JS Bridge Handlers (origin-gated)

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            // 信頼ホスト以外からのブリッジ呼び出しを拒否
            guard message.frameInfo.request.url?.host == AppConfig.host else { return }

            switch message.name {
            case "appleSignIn":
                authCoordinator.startAppleSignIn()

            case "openOAuthUrl":
                let rawUrl: String?
                if let dict = message.body as? [String: Any] {
                    rawUrl = dict["url"] as? String
                } else {
                    rawUrl = message.body as? String
                }
                guard let urlStr = rawUrl,
                      let url = URL(string: urlStr),
                      url.scheme?.lowercased() == "https" else {
                    webView?.evaluateJavaScript("window.__onNativeOAuthCancel && window.__onNativeOAuthCancel()", completionHandler: nil)
                    return
                }
                authCoordinator.startOAuthSession(url: url) { [weak self] callbackURL in
                    Task { @MainActor in
                        self?.model.loadCallbackInPrimary(callbackURL: callbackURL)
                    }
                }

            case "openExternalArticle":
                guard let dict = message.body as? [String: Any],
                      let urlStr = dict["url"] as? String,
                      let url = URL(string: urlStr),
                      AppConfig.isAllowedExternalHTTP(url) else {
                    return
                }
                let articleId = dict["articleId"] as? String
                let sideRaw = (dict["side"] as? String) ?? "modal"
                let side = ExternalSide(rawValue: sideRaw) ?? .modal
                Task { @MainActor in
                    model.openExternalArticle(url: url, articleId: articleId, side: side)
                }

            case "closeExternalArticle":
                Task { @MainActor in
                    model.closeExternalArticle()
                }

            case "haptic":
                let style = (message.body as? [String: Any])?["style"] as? String ?? "selection"
                DispatchQueue.main.async {
                    if style == "light" {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    } else {
                        UISelectionFeedbackGenerator().selectionChanged()
                    }
                }

            default:
                break
            }
        }
    }
}
