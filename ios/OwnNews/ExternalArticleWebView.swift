import SwiftUI
import WebKit
import UIKit

@MainActor
final class ExternalWebController: ObservableObject {
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var progress: Double = 0
    @Published var currentURL: URL

    weak var webView: WKWebView?

    init(initialURL: URL) {
        self.currentURL = initialURL
    }

    func goBack() { webView?.goBack() }
    func goForward() { webView?.goForward() }
    func reload() { webView?.reload() }
}

/// 外部一次媒体記事専用のネイティブ2枚目 WKWebView コンテナ
struct ExternalArticleWebView: View {
    let initialURL: URL
    let onClose: () -> Void
    @StateObject private var controller: ExternalWebController

    init(initialURL: URL, onClose: @escaping () -> Void) {
        self.initialURL = initialURL
        self.onClose = onClose
        _controller = StateObject(wrappedValue: ExternalWebController(initialURL: initialURL))
    }

    var body: some View {
        VStack(spacing: 0) {
            // コンパクトなネイティブツールバー
            HStack(spacing: 10) {
                Button(action: controller.goBack) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 15, weight: .semibold))
                }
                .disabled(!controller.canGoBack)

                Button(action: controller.goForward) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 15, weight: .semibold))
                }
                .disabled(!controller.canGoForward)

                Text(controller.currentURL.host ?? controller.currentURL.absoluteString)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)

                Button(action: controller.reload) {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 14, weight: .medium))
                }

                ShareLink(item: controller.currentURL) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 14, weight: .medium))
                }

                Button {
                    UIApplication.shared.open(controller.currentURL, options: [:], completionHandler: nil)
                } label: {
                    Image(systemName: "safari")
                        .font(.system(size: 15, weight: .medium))
                }

                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .bold))
                        .padding(6)
                        .background(Color(UIColor.tertiarySystemFill))
                        .clipShape(Circle())
                }
                .accessibilityLabel("外部記事を閉じる")
            }
            .foregroundColor(.primary)
            .padding(.horizontal, 12)
            .frame(height: 44)
            .background(Color(UIColor.secondarySystemBackground))

            // 読み込み進捗バー
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(Color(UIColor.separator).opacity(0.4))
                    if controller.progress > 0 && controller.progress < 1 {
                        Rectangle()
                            .fill(Color(red: 0x0E / 255.0, green: 0x9F / 255.0, blue: 0x6E / 255.0))
                            .frame(width: geo.size.width * controller.progress)
                    }
                }
            }
            .frame(height: 2)

            ExternalWebViewRepresentable(url: initialURL, controller: controller)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(UIColor.systemBackground))
        .onChange(of: initialURL) { newURL in
            controller.currentURL = newURL
            controller.webView?.load(URLRequest(url: newURL))
        }
    }
}

private struct ExternalWebViewRepresentable: UIViewRepresentable {
    let url: URL
    @ObservedObject var controller: ExternalWebController

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true

        context.coordinator.observe(webView)
        controller.webView = webView
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let controller: ExternalWebController
        private var observations: [NSKeyValueObservation] = []

        init(controller: ExternalWebController) {
            self.controller = controller
        }

        func observe(_ webView: WKWebView) {
            observations = [
                webView.observe(\.canGoBack, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.canGoBack = wv.canGoBack }
                },
                webView.observe(\.canGoForward, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.canGoForward = wv.canGoForward }
                },
                webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.progress = wv.estimatedProgress }
                },
                webView.observe(\.url, options: [.new]) { [weak self] wv, _ in
                    guard let newURL = wv.url else { return }
                    Task { @MainActor in self?.controller.currentURL = newURL }
                },
            ]
        }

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
            if !scheme.isEmpty && !["http", "https", "about", "blob", "data", "javascript"].contains(scheme) {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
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
                webView.load(URLRequest(url: url))
            }
            return nil
        }
    }
}
