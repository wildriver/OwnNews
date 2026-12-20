package com.arakawalab.ownnews.ui

import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.arakawalab.ownnews.model.ExternalArticleState
import com.arakawalab.ownnews.model.ExternalSide
import com.arakawalab.ownnews.model.PostureState

private val AppBackground = Color(0xFFF7F7F5)
private val DividerColor = Color(0xFFE5E5E0)

@Composable
fun OwnNewsRootScreen(
    primaryWebView: WebView,
    posture: PostureState,
    externalArticle: ExternalArticleState?,
    secondaryController: SecondaryWebViewController,
    onCloseExternalArticle: () -> Unit,
) {
    // Preserve the single Primary WebView instance across 1-screen <-> 2-screen and side switches.
    val primarySlot = remember(primaryWebView) {
        movableContentOf {
            PrimaryWebViewContainer(
                webView = primaryWebView,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }

    val showDockedSplit = posture.dualCapable &&
        externalArticle != null &&
        (externalArticle.side == ExternalSide.LEFT || externalArticle.side == ExternalSide.RIGHT)
    val showModalDialog = posture.dualCapable &&
        externalArticle != null &&
        externalArticle.side == ExternalSide.MODAL

    val density = LocalDensity.current
    val layoutDirection = LocalLayoutDirection.current
    val leftInsetDp = with(density) {
        WindowInsets.safeDrawing.getLeft(this, layoutDirection).toDp().value
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(AppBackground)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        if (showDockedSplit && externalArticle != null) {
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                val totalWidthDp = maxWidth.value
                val hinge = posture.hingeRect
                val hasVerticalHinge = hinge != null && hinge.width > 0f &&
                    totalWidthDp >= (440f + hinge.width)

                if (hasVerticalHinge && hinge != null) {
                    val hingeWidthDp = hinge.width.coerceAtLeast(1f)
                    val hingeStartInContainer = hinge.x - leftInsetDp
                    val leftPaneDp = hingeStartInContainer.coerceIn(
                        220f,
                        (totalWidthDp - hingeWidthDp - 220f).coerceAtLeast(220f),
                    )
                    Row(modifier = Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .width(leftPaneDp.dp)
                                .fillMaxHeight(),
                        ) {
                            if (externalArticle.side == ExternalSide.LEFT) {
                                SecondaryArticleWebView(
                                    url = externalArticle.url,
                                    controller = secondaryController,
                                    onClose = onCloseExternalArticle,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            } else {
                                primarySlot()
                            }
                        }
                        Spacer(
                            modifier = Modifier
                                .width(hingeWidthDp.dp)
                                .fillMaxHeight()
                                .background(DividerColor),
                        )
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                        ) {
                            if (externalArticle.side == ExternalSide.LEFT) {
                                primarySlot()
                            } else {
                                SecondaryArticleWebView(
                                    url = externalArticle.url,
                                    controller = secondaryController,
                                    onClose = onCloseExternalArticle,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                        }
                    }
                } else {
                    Row(modifier = Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                        ) {
                            if (externalArticle.side == ExternalSide.LEFT) {
                                SecondaryArticleWebView(
                                    url = externalArticle.url,
                                    controller = secondaryController,
                                    onClose = onCloseExternalArticle,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            } else {
                                primarySlot()
                            }
                        }
                        Spacer(
                            modifier = Modifier
                                .width(1.dp)
                                .fillMaxHeight()
                                .background(DividerColor),
                        )
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                        ) {
                            if (externalArticle.side == ExternalSide.LEFT) {
                                primarySlot()
                            } else {
                                SecondaryArticleWebView(
                                    url = externalArticle.url,
                                    controller = secondaryController,
                                    onClose = onCloseExternalArticle,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                        }
                    }
                }
            }
        } else {
            primarySlot()
        }

        if (showModalDialog && externalArticle != null) {
            Dialog(
                onDismissRequest = onCloseExternalArticle,
                properties = DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = true,
                    dismissOnClickOutside = true,
                ),
            ) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = Color.White,
                    shadowElevation = 8.dp,
                    modifier = Modifier
                        .fillMaxSize(0.92f)
                        .clip(RoundedCornerShape(16.dp)),
                ) {
                    SecondaryArticleWebView(
                        url = externalArticle.url,
                        controller = secondaryController,
                        onClose = onCloseExternalArticle,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }
    }
}
