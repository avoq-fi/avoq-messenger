/*
 * Avoq: incognito keyboard for Compose text fields. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.designsystem.theme

import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.element.android.tests.testutils.robolectric.RobolectricTest
import org.junit.Test

class AvoqIncognitoInputTest : RobolectricTest() {
    @Test
    fun `every keyboard request of a Compose field carries the no-learning flag and keeps its own options`() {
        val view = View(InstrumentationRegistry.getInstrumentation().context)
        val connection = BaseInputConnection(view, false)
        // what a search field, a poll question or a room name field asks for
        val original = PlatformTextInputMethodRequest { outAttributes ->
            outAttributes.imeOptions = EditorInfo.IME_ACTION_SEARCH
            outAttributes.inputType = EditorInfo.TYPE_CLASS_TEXT
            connection
        }
        val info = EditorInfo()
        val result = avoqIncognitoRequest(original).createInputConnection(info)
        assertThat(result).isSameInstanceAs(connection)
        assertThat(info.imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING).isEqualTo(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING)
        assertThat(info.imeOptions and EditorInfo.IME_MASK_ACTION).isEqualTo(EditorInfo.IME_ACTION_SEARCH)
        assertThat(info.inputType).isEqualTo(EditorInfo.TYPE_CLASS_TEXT)
    }
}
