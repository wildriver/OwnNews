package com.arakawalab.ownnews.model

import android.net.Uri
import org.json.JSONObject

object AppConfig {
    const val HOST = "ownnews-web.pages.dev"
    const val ORIGIN = "https://$HOST"
    const val BASE_URL = "$ORIGIN/"
    const val OAUTH_CALLBACK_SCHEME = "ownnews"
    const val USER_AGENT_SUFFIX = "OwnNewsAndroid/1.0"
    const val EXTRA_OPEN_URL = "extra_open_url"

    fun isOwnNewsHost(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return uri.scheme.equals("https", ignoreCase = true) &&
            uri.host.equals(HOST, ignoreCase = true)
    }

    fun isAllowedExternalHttp(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        return (scheme == "http" || scheme == "https") && !uri.host.isNullOrBlank()
    }

    fun isAllowedOAuthUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank()
    }

    /**
     * Converts ownnews://auth/callback?... into https://ownnews-web.pages.dev/auth/callback?...
     * preserving the raw query string (PKCE code / state).
     */
    fun callbackWebUrl(uri: Uri?): String? {
        if (uri == null) return null
        if (!uri.scheme.equals(OAUTH_CALLBACK_SCHEME, ignoreCase = true)) return null
        if (!uri.host.equals("auth", ignoreCase = true)) return null
        val path = uri.encodedPath.orEmpty()
        val mappedPath = if (path.isEmpty() || path == "/") "/auth/callback" else "/auth$path"
        val query = uri.encodedQuery
        return if (query.isNullOrEmpty()) {
            "$ORIGIN$mappedPath"
        } else {
            "$ORIGIN$mappedPath?$query"
        }
    }
}

enum class ExternalSide(val raw: String) {
    LEFT("left"),
    RIGHT("right"),
    MODAL("modal");

    companion object {
        fun fromRaw(raw: String?): ExternalSide =
            entries.firstOrNull { it.raw.equals(raw, ignoreCase = true) } ?: MODAL
    }
}

data class ExternalArticleState(
    val id: Long,
    val url: String,
    val articleId: String?,
    val side: ExternalSide,
)

data class HingeRect(
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("x", x.toDouble())
        put("y", y.toDouble())
        put("width", width.toDouble())
        put("height", height.toDouble())
    }
}

data class PostureState(
    val formFactor: String, // "phone" | "foldable" | "tablet"
    val dualCapable: Boolean,
    val hingeRect: HingeRect? = null,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("formFactor", formFactor)
        put("dualCapable", dualCapable)
        put("hingeRect", hingeRect?.toJsonObject() ?: JSONObject.NULL)
    }

    fun toJsonString(): String = toJsonObject().toString()
}
