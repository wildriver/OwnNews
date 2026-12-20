package com.arakawalab.ownnews.bridge

import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.arakawalab.ownnews.model.AppConfig
import com.arakawalab.ownnews.model.ExternalSide
import com.arakawalab.ownnews.model.PostureState
import org.json.JSONObject

/**
 * Android JS bridge exposed ONLY on PrimaryWebView as `window.OwnNewsAndroid`.
 * Note: `signInWithGoogle` is intentionally omitted here and only exposed on
 * [OwnNewsJsBridgeWithGoogle] when `BuildConfig.GOOGLE_WEB_CLIENT_ID` is configured,
 * because web `native-bridge.ts` checks `window.OwnNewsAndroid?.signInWithGoogle`.
 */
open class OwnNewsJsBridge(
    private val primaryWebViewProvider: () -> WebView?,
    private val currentUrlProvider: () -> String?,
    private val postureProvider: () -> PostureState,
    private val onOpenOAuthUrl: (String) -> Unit,
    private val onOpenExternalArticle: (url: String, articleId: String?, side: ExternalSide) -> Unit,
    private val onCloseExternalArticle: () -> Unit,
    private val onHaptic: (String) -> Unit,
) {
    protected val mainHandler = Handler(Looper.getMainLooper())

    protected fun runIfOwnNewsOrigin(action: () -> Unit) {
        mainHandler.post {
            val webView = primaryWebViewProvider() ?: return@post
            if (AppConfig.isOwnNewsHost(webView.url)) {
                action()
            }
        }
    }

    @JavascriptInterface
    fun openOAuthUrl(url: String): Boolean {
        if (!AppConfig.isOwnNewsHost(currentUrlProvider())) return false
        if (!AppConfig.isAllowedOAuthUrl(url)) return false
        runIfOwnNewsOrigin { onOpenOAuthUrl(url) }
        return true
    }

    @JavascriptInterface
    fun openExternalArticle(payloadJson: String): Boolean {
        if (!AppConfig.isOwnNewsHost(currentUrlProvider())) return false
        val json = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return false
        val url = json.optString("url", "").trim()
        if (!AppConfig.isAllowedExternalHttp(url)) return false
        val articleId = json.optString("articleId", "").trim().takeIf { it.isNotEmpty() }
        val side = ExternalSide.fromRaw(json.optString("side", "modal"))
        runIfOwnNewsOrigin { onOpenExternalArticle(url, articleId, side) }
        return true
    }

    @JavascriptInterface
    fun closeExternalArticle() {
        runIfOwnNewsOrigin { onCloseExternalArticle() }
    }

    @JavascriptInterface
    fun haptic(style: String) {
        runIfOwnNewsOrigin { onHaptic(style) }
    }

    @JavascriptInterface
    fun getPosture(): String = postureProvider().toJsonString()

    companion object {
        const val JS_INTERFACE_NAME = "OwnNewsAndroid"

        fun buildDocumentStartScript(posture: PostureState, hasGoogleNative: Boolean): String {
            val postureJson = posture.toJsonString()
            val googleMethodLine = if (hasGoogleNative) {
                "signInWithGoogle: function() { if (window.OwnNewsAndroid && window.OwnNewsAndroid.signInWithGoogle) window.OwnNewsAndroid.signInWithGoogle(); },"
            } else {
                ""
            }
            return """
                (function() {
                  var initialPosture = $postureJson;
                  var prev = window.OwnNewsNative;
                  var hasPrev = prev && prev.platform === 'android';
                  window.OwnNewsNative = {
                    platform: 'android',
                    formFactor: hasPrev && prev.formFactor ? prev.formFactor : initialPosture.formFactor,
                    dualCapable: hasPrev && typeof prev.dualCapable === 'boolean' ? prev.dualCapable : initialPosture.dualCapable,
                    hingeRect: hasPrev && ('hingeRect' in prev) ? prev.hingeRect : initialPosture.hingeRect,
                    $googleMethodLine
                    openOAuthUrl: function(url) {
                      return !!(window.OwnNewsAndroid && window.OwnNewsAndroid.openOAuthUrl(String(url)));
                    },
                    openExternalArticle: function(payload) {
                      if (!window.OwnNewsAndroid) return false;
                      return !!window.OwnNewsAndroid.openExternalArticle(JSON.stringify(payload || {}));
                    },
                    closeExternalArticle: function() {
                      if (window.OwnNewsAndroid) window.OwnNewsAndroid.closeExternalArticle();
                    },
                    haptic: function(style) {
                      if (window.OwnNewsAndroid) window.OwnNewsAndroid.haptic(String(style || 'selection'));
                    }
                  };
                })();
            """.trimIndent()
        }

        private fun evaluateIfOwnNews(webView: WebView?, script: String) {
            if (webView == null) return
            Handler(Looper.getMainLooper()).post {
                if (AppConfig.isOwnNewsHost(webView.url)) {
                    webView.evaluateJavascript(script, null)
                }
            }
        }

        fun evaluatePostureUpdate(webView: WebView?, posture: PostureState) {
            val postureJson = posture.toJsonString()
            val script = """
                (function() {
                  var p = $postureJson;
                  window.OwnNewsNative = window.OwnNewsNative || {};
                  window.OwnNewsNative.platform = 'android';
                  window.OwnNewsNative.formFactor = p.formFactor;
                  window.OwnNewsNative.dualCapable = p.dualCapable;
                  window.OwnNewsNative.hingeRect = p.hingeRect;
                  window.dispatchEvent(new CustomEvent('ownnews:posture-change', { detail: p }));
                })();
            """.trimIndent()
            evaluateIfOwnNews(webView, script)
        }

        fun evaluateGoogleSignIn(webView: WebView?, idToken: String, rawNonce: String) {
            val tokenQuoted = JSONObject.quote(idToken)
            val nonceQuoted = JSONObject.quote(rawNonce)
            val script = "window.__onGoogleSignIn && window.__onGoogleSignIn({ token: $tokenQuoted, nonce: $nonceQuoted });"
            evaluateIfOwnNews(webView, script)
        }

        fun evaluateGoogleSignInError(webView: WebView?) {
            evaluateIfOwnNews(webView, "window.__onGoogleSignInError && window.__onGoogleSignInError();")
        }

        fun evaluateOAuthCancel(webView: WebView?) {
            evaluateIfOwnNews(webView, "window.__onNativeOAuthCancel && window.__onNativeOAuthCancel();")
        }

        fun evaluateExternalDwell(webView: WebView?, articleId: String, dwellSec: Int) {
            val idQuoted = JSONObject.quote(articleId)
            val script = "window.__onNativeExternalDwell && window.__onNativeExternalDwell($idQuoted, $dwellSec);"
            evaluateIfOwnNews(webView, script)
        }
    }
}

class OwnNewsJsBridgeWithGoogle(
    primaryWebViewProvider: () -> WebView?,
    currentUrlProvider: () -> String?,
    postureProvider: () -> PostureState,
    private val onSignInWithGoogle: () -> Unit,
    onOpenOAuthUrl: (String) -> Unit,
    onOpenExternalArticle: (url: String, articleId: String?, side: ExternalSide) -> Unit,
    onCloseExternalArticle: () -> Unit,
    onHaptic: (String) -> Unit,
) : OwnNewsJsBridge(
    primaryWebViewProvider = primaryWebViewProvider,
    currentUrlProvider = currentUrlProvider,
    postureProvider = postureProvider,
    onOpenOAuthUrl = onOpenOAuthUrl,
    onOpenExternalArticle = onOpenExternalArticle,
    onCloseExternalArticle = onCloseExternalArticle,
    onHaptic = onHaptic,
) {
    @JavascriptInterface
    fun signInWithGoogle() {
        runIfOwnNewsOrigin { onSignInWithGoogle() }
    }
}
