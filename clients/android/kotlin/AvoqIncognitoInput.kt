/*
 * Avoq: incognito keyboard for every Compose text field. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.designsystem.theme

import android.view.inputmethod.EditorInfo
import androidx.compose.runtime.Composable
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.PlatformTextInputMethodRequest

/**
 * Wraps a request for the keyboard so that it carries IME_FLAG_NO_PERSONALIZED_LEARNING: the keyboard is asked not to
 * learn from what is typed (Gboard and most keyboards switch to incognito).
 */
fun avoqIncognitoRequest(request: PlatformTextInputMethodRequest): PlatformTextInputMethodRequest =
    PlatformTextInputMethodRequest { outAttributes ->
        val connection = request.createInputConnection(outAttributes)
        outAttributes.imeOptions = outAttributes.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        connection
    }

/**
 * Placed at the root of the Compose tree of every activity (inside ElementThemeApp): every Compose text field below
 * it, in the window itself and in its dialogs and sheets, starts the keyboard through [avoqIncognitoRequest]. Searches
 * for rooms and people, profile and room names, polls, reports and every other Compose field are covered; the classic
 * EditText composers are covered by AvoqIncognitoKeyboard.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun AvoqIncognitoInput(content: @Composable () -> Unit) {
    InterceptPlatformTextInput(
        interceptor = { request, nextHandler -> nextHandler.startInputMethod(avoqIncognitoRequest(request)) },
        content = content,
    )
}
