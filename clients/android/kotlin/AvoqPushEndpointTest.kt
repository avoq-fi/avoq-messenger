/*
 * Avoq: push only through our own server. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.pushproviders.unifiedpush

import com.google.common.truth.Truth.assertThat
import io.element.android.libraries.matrix.test.FakeMatrixClient
import io.element.android.libraries.pushproviders.api.Distributor
import io.element.android.libraries.pushproviders.unifiedpush.troubleshoot.FakeUnifiedPushDistributorProvider
import io.element.android.libraries.pushproviders.unifiedpush.troubleshoot.FakeUnifiedPushSessionPushConfigProvider
import io.element.android.libraries.pushstore.test.userpushstore.clientsecret.FakePushClientSecret
import kotlinx.coroutines.test.runTest
import org.junit.Test

class AvoqPushEndpointTest {
    private val host = "push.avoq.fi"

    @Test
    fun `only https on the default port of our own host is accepted`() {
        for (ok in listOf("https://push.avoq.fi/upAbC123", "https://push.avoq.fi:443/upAbC123", "HTTPS://PUSH.AVOQ.FI/upAbC123", "https://push.avoq.fi/upX?up=1")) {
            assertThat(AvoqPushEndpoint.isAllowed(ok, host)).isTrue()
        }
        val refused = listOf(
            "http://push.avoq.fi/upAbC123", // cleartext
            "https://push.avoq.fi:8443/upAbC123", // another service on the same host
            "https://push.avoq.fi:80/upAbC123",
            "https://push.avoq.fi@evil.example/upAbC123", // user info
            "https://user:pw@push.avoq.fi/upAbC123",
            "https://push.avoq.fi.evil.example/upAbC123", // suffix
            "https://evil.example/push.avoq.fi/upAbC123",
            "https://evil.example/?x=https://push.avoq.fi/",
            "https://evil.example#@push.avoq.fi/",
            "https://push.avoq.fi\\@evil.example/", // parser differences
            "https://push.avoq.fi%2f@evil.example/",
            "https://push.avoq.fi./upAbC123", // trailing dot
            "https://xn--push-avoq.fi/up",
            "https://ntfy.sh/upAbC123",
            "ftp://push.avoq.fi/up",
            "//push.avoq.fi/up",
            "push.avoq.fi/up",
            "https:///up",
            "not a url",
            "",
        )
        for (bad in refused) assertThat(AvoqPushEndpoint.isAllowed(bad, host)).isFalse()
        assertThat(AvoqPushEndpoint.isAllowed(null, host)).isFalse()
    }

    @Test
    fun `the built-in host comes from the configured gateway`() {
        assertThat(AvoqPushEndpoint.host).isEqualTo(java.net.URI(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL).host)
        assertThat(AvoqPushEndpoint.isAllowed(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL)).isTrue()
    }

    private fun provider(
        stored: String?,
        unregister: FakeUnregisterUnifiedPushUseCase,
        register: FakeRegisterUnifiedPushUseCase,
    ) = UnifiedPushProvider(
        unifiedPushDistributorProvider = FakeUnifiedPushDistributorProvider(),
        registerUnifiedPushUseCase = register,
        unRegisterUnifiedPushUseCase = unregister,
        pushClientSecret = FakePushClientSecret(getSecretForUserResult = { "secret" }),
        unifiedPushStore = FakeUnifiedPushStore(getEndpointResult = { stored }, setDistributorValueResult = { _, _ -> }),
        unifiedPushSessionPushConfigProvider = FakeUnifiedPushSessionPushConfigProvider(),
    )

    @Test
    fun `start - an endpoint stored by an earlier version on another server is withdrawn before registering again`() = runTest {
        val calls = mutableListOf<String>()
        val p = provider(
            stored = "https://ntfy.sh/upOld",
            unregister = FakeUnregisterUnifiedPushUseCase(unregisterLambda = { _, secret, alsoDistributor -> calls += "unregister:$secret:$alsoDistributor"; Result.success(Unit) }),
            register = FakeRegisterUnifiedPushUseCase { _, _, _ -> calls += "register"; Result.success(Unit) },
        )
        assertThat(p.registerWith(FakeMatrixClient(), Distributor("value", "Name")).isSuccess).isTrue()
        assertThat(calls).containsExactly("unregister:secret:true", "register").inOrder()
    }

    @Test
    fun `start - while the old pusher cannot be removed, nothing new is registered and it is tried again later`() = runTest {
        val calls = mutableListOf<String>()
        val p = provider(
            stored = "http://push.avoq.fi/upCleartext",
            unregister = FakeUnregisterUnifiedPushUseCase(unregisterLambda = { _, _, _ -> calls += "unregister"; Result.failure(IllegalStateException("offline")) }),
            register = FakeRegisterUnifiedPushUseCase { _, _, _ -> calls += "register"; Result.success(Unit) },
        )
        assertThat(p.registerWith(FakeMatrixClient(), Distributor("value", "Name")).isFailure).isTrue()
        assertThat(calls).containsExactly("unregister")
    }

    @Test
    fun `start - an endpoint on our own server, or none, is left alone`() = runTest {
        for (stored in listOf("https://" + AvoqPushEndpoint.host + "/upGood", null)) {
            val calls = mutableListOf<String>()
            val p = provider(
                stored = stored,
                unregister = FakeUnregisterUnifiedPushUseCase(unregisterLambda = { _, _, _ -> calls += "unregister"; Result.success(Unit) }),
                register = FakeRegisterUnifiedPushUseCase { _, _, _ -> calls += "register"; Result.success(Unit) },
            )
            assertThat(p.registerWith(FakeMatrixClient(), Distributor("value", "Name")).isSuccess).isTrue()
            assertThat(calls).containsExactly("register")
        }
    }
}
