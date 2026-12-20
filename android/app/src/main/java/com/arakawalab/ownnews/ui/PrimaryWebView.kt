package com.arakawalab.ownnews.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.arakawalab.ownnews.bridge.OwnNewsJsBridge
import com.arakawalab.ownnews.model.AppConfig
import com.arakawalab.ownnews.model.PostureState

@SuppressLint("SetJavaScriptEnabled")
fun createPrimaryWebView(
    context: Context,
    jsBridge: OwnNewsJsBridge,
    hasGoogleNative: Boolean,
    initialPosture: () -> PostureState,
    onUrlChanged: (String?) -> Unit,
    onExternalLinkTap: (String) -> Unit,
    onOAuthCallback: (String) -> Unit,
    onSyncPosture: () -> Unit,
    onShowFileChooser: (ValueCallback<Array<Uri>>, WebChromeClient.FileChooserParams) -> Boolean,
): WebView {
    val webView = WebView(context).apply {
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        overScrollMode = View.OVER_SCROLL_NEVER
        isHorizontalScrollBarEnabled = false
        isVerticalScrollBarEnabled = false
        setBackgroundColor(android.graphics.Color.parseColor("#F7F7F5"))

        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            loadsImagesAutomatically = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = true
            userAgentString = "$userAgentString ${AppConfig.USER_AGENT_SUFFIX}"
        }
    }

    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(webView, true)

    webView.addJavascriptInterface(jsBridge, OwnNewsJsBridge.JS_INTERFACE_NAME)

    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        runCatching {
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                OwnNewsJsBridge.buildDocumentStartScript(initialPosture(), hasGoogleNative),
                setOf(AppConfig.ORIGIN),
            )
        }
    }

    webView.webViewClient = object : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            super.onPageStarted(view, url, favicon)
            onUrlChanged(url)
            if (AppConfig.isOwnNewsHost(url)) {
                val script = OwnNewsJsBridge.buildDocumentStartScript(initialPosture(), hasGoogleNative)
                view.evaluateJavascript(script, null)
            }
        }

        override fun onPageFinished(view: WebView, url: String?) {
            super.onPageFinished(view, url)
            onUrlChanged(url)
            if (AppConfig.isOwnNewsHost(url)) {
                onSyncPosture()
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            super.doUpdateVisitedHistory(view, url, isReload)
            onUrlChanged(url)
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url ?: return false
            return handleUri(view.context, uri, isMainFrame = request.isForMainFrame, hasGesture = request.hasGesture(), onExternalLinkTap, onOAuthCallback)
        }
    }

    webView.webChromeClient = object : WebChromeClient() {
        override fun onCreateWindow(
            view: WebView,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: Message?,
        ): Boolean {
            if (resultMsg == null) return false
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val tempWebView = WebView(view.context)
            var handled = false
            val cleanupHandler = Handler(Looper.getMainLooper())
            val cleanup = Runnable {
                if (!handled) {
                    handled = true
                    tempWebView.destroy()
                }
            }
            cleanupHandler.postDelayed(cleanup, 5_000L)

            tempWebView.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    innerView: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    if (!handled) {
                        handled = true
                        cleanupHandler.removeCallbacks(cleanup)
                        val uri = request.url
                        if (uri != null) {
                            handleUri(
                                view.context,
                                uri,
                                isMainFrame = true,
                                hasGesture = true,
                                onExternalLinkTap = onExternalLinkTap,
                                onOAuthCallback = onOAuthCallback,
                            )
                        }
                        cleanupHandler.post { innerView.destroy() }
                    }
                    return true
                }
            }
            transport.webView = tempWebView
            resultMsg.sendToTarget()
            return true
        }

        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean = onShowFileChooser(filePathCallback, fileChooserParams)
    }

    webView.loadUrl(AppConfig.BASE_URL)
    return webView
}

private fun handleUri(
    context: Context,
    uri: Uri,
    isMainFrame: Boolean,
    hasGesture: Boolean,
    onExternalLinkTap: (String) -> Unit,
    onOAuthCallback: (String) -> Unit,
): Boolean {
    val scheme = uri.scheme?.lowercase().orEmpty()
    if (scheme == AppConfig.OAUTH_CALLBACK_SCHEME) {
        val mapped = AppConfig.callbackWebUrl(uri)
        if (mapped != null) {
            onOAuthCallback(mapped)
        }
        return true
    }
    if (scheme == "http" || scheme == "https") {
        val urlString = uri.toString()
        if (uri.host.equals(AppConfig.HOST, ignoreCase = true) && scheme == "https") {
            return false
        }
        if (isMainFrame && hasGesture) {
            onExternalLinkTap(urlString)
            return true
        }
        return false
    }
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri))
    }
    return true
}

@Composable
fun PrimaryWebViewContainer(
    webView: WebView,
    modifier: Modifier = Modifier,
) {
    AndroidView(
        modifier = modifier,
        factory = {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView
        },
        update = { /* Single persistent WebView instance; never reload on layout updates */ },
    )
}
