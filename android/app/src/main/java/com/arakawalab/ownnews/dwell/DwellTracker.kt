package com.arakawalab.ownnews.dwell

import android.os.SystemClock
import kotlin.math.roundToInt

/**
 * Tracks active reading dwell time for external articles opened either in
 * SecondaryArticleWebView (embedded / modal) or Chrome Custom Tabs (1-screen).
 */
class DwellTracker {
    private var currentArticleId: String? = null
    private var activeStartMs: Long? = null
    private var accumulatedMs: Long = 0L
    private var externalBrowserMode: Boolean = false

    fun start(articleId: String?) {
        currentArticleId = articleId?.takeIf { it.isNotBlank() }
        accumulatedMs = 0L
        externalBrowserMode = false
        activeStartMs = if (currentArticleId != null) SystemClock.elapsedRealtime() else null
    }

    fun startExternalBrowser(articleId: String?) {
        currentArticleId = articleId?.takeIf { it.isNotBlank() }
        accumulatedMs = 0L
        externalBrowserMode = true
        activeStartMs = if (currentArticleId != null) SystemClock.elapsedRealtime() else null
    }

    fun isInExternalBrowser(): Boolean = externalBrowserMode

    fun pause() {
        if (externalBrowserMode) return
        val start = activeStartMs ?: return
        accumulatedMs += (SystemClock.elapsedRealtime() - start).coerceAtLeast(0L)
        activeStartMs = null
    }

    fun resume() {
        if (externalBrowserMode) return
        if (currentArticleId != null && activeStartMs == null) {
            activeStartMs = SystemClock.elapsedRealtime()
        }
    }

    fun finishExternalBrowser(): Pair<String, Int>? {
        if (!externalBrowserMode) return null
        val start = activeStartMs
        if (start != null) {
            accumulatedMs += (SystemClock.elapsedRealtime() - start).coerceAtLeast(0L)
            activeStartMs = null
        }
        return consumeAndReset()
    }

    fun flush(): Pair<String, Int>? {
        if (externalBrowserMode) {
            return finishExternalBrowser()
        }
        pause()
        return consumeAndReset()
    }

    private fun consumeAndReset(): Pair<String, Int>? {
        val articleId = currentArticleId
        val totalMs = accumulatedMs
        currentArticleId = null
        accumulatedMs = 0L
        activeStartMs = null
        externalBrowserMode = false
        if (articleId.isNullOrBlank()) return null
        val seconds = (totalMs / 1000.0).roundToInt()
        return if (seconds >= MIN_DWELL_SECONDS) articleId to seconds else null
    }

    companion object {
        private const val MIN_DWELL_SECONDS = 2
    }
}
