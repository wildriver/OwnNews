package com.arakawalab.ownnews

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import androidx.window.layout.WindowMetricsCalculator
import com.arakawalab.ownnews.auth.GoogleAuthManager
import com.arakawalab.ownnews.auth.OAuthCustomTabHelper
import com.arakawalab.ownnews.bridge.OwnNewsJsBridge
import com.arakawalab.ownnews.bridge.OwnNewsJsBridgeWithGoogle
import com.arakawalab.ownnews.dwell.DwellTracker
import com.arakawalab.ownnews.model.AppConfig
import com.arakawalab.ownnews.model.ExternalArticleState
import com.arakawalab.ownnews.model.ExternalSide
import com.arakawalab.ownnews.model.HingeRect
import com.arakawalab.ownnews.model.PostureState
import com.arakawalab.ownnews.notify.DailyNewsWorker
import com.arakawalab.ownnews.ui.OwnNewsRootScreen
import com.arakawalab.ownnews.ui.SecondaryWebViewController
import com.arakawalab.ownnews.ui.createPrimaryWebView
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicLong

class MainActivity : ComponentActivity() {
    private val postureState = mutableStateOf(PostureState("phone", false, null))
    private val externalArticleState = mutableStateOf<ExternalArticleState?>(null)
    private val secondaryController = SecondaryWebViewController()
    private val dwellTracker = DwellTracker()
    private val nextArticleKey = AtomicLong(1L)

    @Volatile
    private var currentPrimaryUrl: String? = AppConfig.BASE_URL
    private var primaryWebView: WebView? = null
    private var googleAuthManager: GoogleAuthManager? = null
    private var pendingOAuthLaunch = false
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var latestLayoutInfo: WindowLayoutInfo? = null

    private val openDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        callback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        DailyNewsWorker.scheduleNext(this)
    }

    private val backPressedCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            val activeArticle = externalArticleState.value
            val primary = primaryWebView
            when {
                activeArticle != null && secondaryController.canGoBack() -> {
                    secondaryController.goBack()
                }
                activeArticle != null -> {
                    closeExternalArticle()
                }
                primary != null && primary.canGoBack() -> {
                    primary.goBack()
                }
                else -> {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val webClientId = BuildConfig.GOOGLE_WEB_CLIENT_ID
        val hasGoogleNative = webClientId.isNotBlank()
        if (hasGoogleNative) {
            googleAuthManager = GoogleAuthManager(this, webClientId)
        }

        // Compute initial posture before creating PrimaryWebView so document-start script has it.
        updatePosture(layoutInfo = null, syncToWeb = false)

        val jsBridge = createJsBridge(hasGoogleNative)
        val webView = createPrimaryWebView(
            context = this,
            jsBridge = jsBridge,
            hasGoogleNative = hasGoogleNative,
            initialPosture = { postureState.value },
            onUrlChanged = { url -> currentPrimaryUrl = url },
            onExternalLinkTap = { url ->
                openExternalArticle(url = url, articleId = null, side = ExternalSide.MODAL)
            },
            onOAuthCallback = { callbackUrl ->
                pendingOAuthLaunch = false
                primaryWebView?.loadUrl(callbackUrl)
            },
            onSyncPosture = {
                OwnNewsJsBridge.evaluatePostureUpdate(primaryWebView, postureState.value)
            },
            onShowFileChooser = { callback, _ ->
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = callback
                runCatching {
                    openDocumentLauncher.launch(arrayOf("*/*"))
                }.isSuccess.also { launched ->
                    if (!launched) {
                        pendingFileCallback = null
                        callback.onReceiveValue(null)
                    }
                }
            },
        )
        primaryWebView = webView

        onBackPressedDispatcher.addCallback(this, backPressedCallback)

        requestNotificationPermissionIfNeeded()
        observeWindowLayout()
        handleIncomingIntent(intent)

        setContent {
            MaterialTheme {
                OwnNewsRootScreen(
                    primaryWebView = webView,
                    posture = postureState.value,
                    externalArticle = externalArticleState.value,
                    secondaryController = secondaryController,
                    onCloseExternalArticle = { closeExternalArticle() },
                )
            }
        }
    }

    private fun createJsBridge(hasGoogleNative: Boolean): OwnNewsJsBridge {
        return if (hasGoogleNative) {
            OwnNewsJsBridgeWithGoogle(
                primaryWebViewProvider = { primaryWebView },
                currentUrlProvider = { currentPrimaryUrl },
                postureProvider = { postureState.value },
                onSignInWithGoogle = { startGoogleSignIn() },
                onOpenOAuthUrl = { url -> launchOAuthCustomTab(url) },
                onOpenExternalArticle = { url, articleId, side ->
                    openExternalArticle(url, articleId, side)
                },
                onCloseExternalArticle = { closeExternalArticle() },
                onHaptic = { style -> performHaptic(style) },
            )
        } else {
            OwnNewsJsBridge(
                primaryWebViewProvider = { primaryWebView },
                currentUrlProvider = { currentPrimaryUrl },
                postureProvider = { postureState.value },
                onOpenOAuthUrl = { url -> launchOAuthCustomTab(url) },
                onOpenExternalArticle = { url, articleId, side ->
                    openExternalArticle(url, articleId, side)
                },
                onCloseExternalArticle = { closeExternalArticle() },
                onHaptic = { style -> performHaptic(style) },
            )
        }
    }

    private fun startGoogleSignIn() {
        val manager = googleAuthManager
        if (manager == null) {
            OwnNewsJsBridge.evaluateGoogleSignInError(primaryWebView)
            return
        }
        lifecycleScope.launch {
            manager.signIn()
                .onSuccess { payload ->
                    OwnNewsJsBridge.evaluateGoogleSignIn(
                        primaryWebView,
                        payload.idToken,
                        payload.rawNonce,
                    )
                }
                .onFailure {
                    OwnNewsJsBridge.evaluateGoogleSignInError(primaryWebView)
                }
        }
    }

    private fun launchOAuthCustomTab(url: String) {
        val launched = OAuthCustomTabHelper.openOAuthUrl(this, url)
        if (launched) {
            pendingOAuthLaunch = true
        } else {
            OwnNewsJsBridge.evaluateOAuthCancel(primaryWebView)
        }
    }

    private fun openExternalArticle(url: String, articleId: String?, side: ExternalSide) {
        if (!AppConfig.isAllowedExternalHttp(url)) return
        flushDwellToWeb()

        if (!postureState.value.dualCapable) {
            if (OAuthCustomTabHelper.openExternalArticle(this, url)) {
                dwellTracker.startExternalBrowser(articleId)
            }
            return
        }

        dwellTracker.start(articleId)
        externalArticleState.value = ExternalArticleState(
            id = nextArticleKey.getAndIncrement(),
            url = url,
            articleId = articleId,
            side = side,
        )
    }

    private fun closeExternalArticle() {
        flushDwellToWeb()
        externalArticleState.value = null
    }

    private fun flushDwellToWeb() {
        val result = dwellTracker.flush() ?: return
        OwnNewsJsBridge.evaluateExternalDwell(primaryWebView, result.first, result.second)
    }

    private fun performHaptic(style: String) {
        val constant = if (style == "light") {
            HapticFeedbackConstants.KEYBOARD_TAP
        } else {
            HapticFeedbackConstants.CLOCK_TICK
        }
        window?.decorView?.performHapticFeedback(constant)
    }

    private fun observeWindowLayout() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                WindowInfoTracker.getOrCreate(this@MainActivity)
                    .windowLayoutInfo(this@MainActivity)
                    .collect { layoutInfo ->
                        latestLayoutInfo = layoutInfo
                        updatePosture(layoutInfo, syncToWeb = true)
                    }
            }
        }
    }

    private fun updatePosture(layoutInfo: WindowLayoutInfo?, syncToWeb: Boolean) {
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val bounds = WindowMetricsCalculator.getOrCreate().computeCurrentWindowMetrics(this).bounds
        val windowWidthDp = bounds.width() / density

        val verticalHinge = layoutInfo?.displayFeatures
            ?.filterIsInstance<FoldingFeature>()
            ?.firstOrNull { feature ->
                feature.orientation == FoldingFeature.Orientation.VERTICAL &&
                    (feature.isSeparating ||
                        feature.state == FoldingFeature.State.HALF_OPENED ||
                        feature.state == FoldingFeature.State.FLAT)
            }

        val next = when {
            verticalHinge != null -> {
                val rect = verticalHinge.bounds
                PostureState(
                    formFactor = "foldable",
                    dualCapable = true,
                    hingeRect = HingeRect(
                        x = rect.left / density,
                        y = rect.top / density,
                        width = rect.width() / density,
                        height = rect.height() / density,
                    ),
                )
            }
            resources.configuration.smallestScreenWidthDp >= 600 || windowWidthDp >= 720f -> {
                PostureState(formFactor = "tablet", dualCapable = true, hingeRect = null)
            }
            else -> {
                PostureState(formFactor = "phone", dualCapable = false, hingeRect = null)
            }
        }

        if (next != postureState.value) {
            postureState.value = next
            if (syncToWeb) {
                OwnNewsJsBridge.evaluatePostureUpdate(primaryWebView, next)
            }
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        DailyNewsWorker.scheduleNext(this)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        updatePosture(latestLayoutInfo, syncToWeb = true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        val callbackUrl = AppConfig.callbackWebUrl(intent.data)
        if (callbackUrl != null) {
            pendingOAuthLaunch = false
            primaryWebView?.loadUrl(callbackUrl)
            return
        }
        val targetUrl = intent.getStringExtra(AppConfig.EXTRA_OPEN_URL)
        if (targetUrl != null && AppConfig.isOwnNewsHost(targetUrl)) {
            primaryWebView?.loadUrl(targetUrl)
        }
    }

    override fun onPause() {
        super.onPause()
        dwellTracker.pause()
    }

    override fun onResume() {
        super.onResume()
        if (dwellTracker.isInExternalBrowser()) {
            val result = dwellTracker.finishExternalBrowser()
            if (result != null) {
                OwnNewsJsBridge.evaluateExternalDwell(primaryWebView, result.first, result.second)
            }
        } else if (externalArticleState.value != null) {
            dwellTracker.resume()
        }
        if (pendingOAuthLaunch) {
            pendingOAuthLaunch = false
            OwnNewsJsBridge.evaluateOAuthCancel(primaryWebView)
        }
    }

    override fun onDestroy() {
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        primaryWebView?.let { webView ->
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.destroy()
        }
        primaryWebView = null
        super.onDestroy()
    }
}
