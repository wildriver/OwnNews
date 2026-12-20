import Foundation
import WebKit
import AuthenticationServices
import CryptoKit

/// ネイティブ認証（Sign in with Apple / ASWebAuthenticationSession PKCE OAuth）の調整役
final class AuthCoordinator: NSObject,
                             ASAuthorizationControllerDelegate,
                             ASAuthorizationControllerPresentationContextProviding,
                             ASWebAuthenticationPresentationContextProviding {
    weak var webView: WKWebView?
    /// Sign in with Apple のリプレイ攻撃対策nonce（生値）。ハッシュをAppleへ、生値をSupabaseへ渡す
    private var appleNonce: String?
    private var activeOAuthSession: ASWebAuthenticationSession?

    // MARK: - Sign in with Apple

    func startAppleSignIn() {
        let nonce = Self.randomNonce()
        appleNonce = nonce
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.fullName, .email]
        request.nonce = Self.sha256(nonce)
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        controller.performRequests()
    }

    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard let cred = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = cred.identityToken,
              let token = String(data: tokenData, encoding: .utf8),
              let nonce = appleNonce,
              let payload = try? JSONSerialization.data(withJSONObject: ["token": token, "nonce": nonce]),
              let json = String(data: payload, encoding: .utf8) else {
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.__onAppleSignInError && window.__onAppleSignInError()")
            }
            return
        }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__onAppleSignIn && window.__onAppleSignIn(\(json))")
        }
    }

    func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        if let e = error as? ASAuthorizationError, e.code == .canceled {
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.__onAppleSignInError && window.__onAppleSignInError()")
            }
            return
        }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__onAppleSignInError && window.__onAppleSignInError()")
        }
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        webView?.window ?? ASPresentationAnchor()
    }

    // MARK: - Google / OAuth (案G1: ASWebAuthenticationSession + PKCE)

    func startOAuthSession(url: URL, onCallback: @escaping (URL) -> Void) {
        guard url.scheme?.lowercased() == "https" else {
            notifyOAuthCancel()
            return
        }
        activeOAuthSession?.cancel()

        let session = ASWebAuthenticationSession(
            url: url,
            callbackURLScheme: AppConfig.oauthCallbackScheme
        ) { [weak self] callbackURL, error in
            DispatchQueue.main.async {
                self?.activeOAuthSession = nil
                if let callbackURL, error == nil {
                    onCallback(callbackURL)
                } else {
                    self?.notifyOAuthCancel()
                }
            }
        }
        session.prefersEphemeralWebBrowserSession = false
        session.presentationContextProvider = self
        activeOAuthSession = session
        if !session.start() {
            activeOAuthSession = nil
            notifyOAuthCancel()
        }
    }

    private func notifyOAuthCancel() {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__onNativeOAuthCancel && window.__onNativeOAuthCancel()")
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        webView?.window ?? ASPresentationAnchor()
    }

    // MARK: - Helpers

    private static func randomNonce(length: Int = 32) -> String {
        let charset = Array("0123456789ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvwxyz-._")
        var result = ""
        while result.count < length {
            var random: UInt8 = 0
            guard SecRandomCopyBytes(kSecRandomDefault, 1, &random) == errSecSuccess else { continue }
            if random < charset.count {
                result.append(charset[Int(random)])
            }
        }
        return result
    }

    private static func sha256(_ input: String) -> String {
        SHA256.hash(data: Data(input.utf8))
            .map { String(format: "%02x", $0) }
            .joined()
    }
}
