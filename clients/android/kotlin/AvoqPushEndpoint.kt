/*
 * Avoq: push only through our own server. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.pushproviders.unifiedpush

import java.net.URI

/**
 * A UnifiedPush endpoint (and the gateway derived from it) is accepted only on our own push server: `https`, the
 * default port, exactly that host, no user info. Everything else is refused, including `http://` on the same host,
 * another port, `host@elsewhere`, `host.elsewhere` and anything that does not parse.
 */
object AvoqPushEndpoint {
    val host: String get() = URI(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL).host

    /** Withdraws a registration at the distributor (a refused endpoint must not keep a topic alive elsewhere). Tests replace it. */
    @Volatile
    var unregister: (android.content.Context, String) -> Unit = { context, instance ->
        org.unifiedpush.android.connector.UnifiedPush.unregister(context, instance)
    }

    fun isAllowed(url: String?, expectedHost: String = host): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { URI(url) }.getOrNull() ?: return false
        val endpointHost = uri.host ?: return false
        return "https".equals(uri.scheme, ignoreCase = true) &&
            uri.rawUserInfo == null &&
            (uri.port == -1 || uri.port == 443) &&
            endpointHost.equals(expectedHost, ignoreCase = true)
    }
}
