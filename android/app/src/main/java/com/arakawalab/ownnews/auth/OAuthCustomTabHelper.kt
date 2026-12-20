package com.arakawalab.ownnews.auth

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import com.arakawalab.ownnews.model.AppConfig

object OAuthCustomTabHelper {
    private val TOOLBAR_COLOR = Color.parseColor("#F7F7F5")

    fun openOAuthUrl(context: Context, url: String): Boolean {
        if (!AppConfig.isAllowedOAuthUrl(url)) return false
        return launchCustomTab(context, url, showTitle = false, shareEnabled = false)
    }

    fun openExternalArticle(context: Context, url: String): Boolean {
        if (!AppConfig.isAllowedExternalHttp(url)) return false
        return launchCustomTab(context, url, showTitle = true, shareEnabled = true)
    }

    private fun launchCustomTab(
        context: Context,
        url: String,
        showTitle: Boolean,
        shareEnabled: Boolean,
    ): Boolean {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        val colorScheme = CustomTabColorSchemeParams.Builder()
            .setToolbarColor(TOOLBAR_COLOR)
            .build()
        val intent = CustomTabsIntent.Builder()
            .setDefaultColorSchemeParams(colorScheme)
            .setShowTitle(showTitle)
            .setShareState(
                if (shareEnabled) CustomTabsIntent.SHARE_STATE_ON
                else CustomTabsIntent.SHARE_STATE_OFF
            )
            .build()
        return try {
            intent.launchUrl(context, uri)
            true
        } catch (_: ActivityNotFoundException) {
            runCatching {
                context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                true
            }.getOrDefault(false)
        }
    }
}
