"""Avoq accent palette for Element X Android: a persisted accent choice (DataStore) exposed through the
existing enterprise colour hooks, plus an "Accent" dropdown next to "Appearance" in Settings.
Idempotent; run by apply-avoq.sh with the vendor path as argv[1]."""
import pathlib
import re
import sys

src = pathlib.Path(sys.argv[1])


def edit(rel, pairs):
    p = src / rel
    s = p.read_text()
    for old, new in pairs:
        if new in s:
            continue
        assert old in s, f"{rel}: pattern not found: {old[:70]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s)


# ---------------------------------------------------------------- enterprise service: store + colours
ent = "features/enterprise/impl-foss/src/main/kotlin/io/element/android/features/enterprise/impl/DefaultEnterpriseService.kt"
s = (src / ent).read_text()
if "AvoqAccent" not in s:
    s = s.replace(
        "import io.element.android.libraries.core.uri.ensureProtocol",
        "import io.element.android.libraries.core.uri.ensureProtocol\n"
        "import io.element.android.libraries.preferences.api.store.PreferenceDataStoreFactory\n"
        "import androidx.datastore.preferences.core.edit\n"
        "import androidx.datastore.preferences.core.stringPreferencesKey\n"
        "import kotlinx.coroutines.flow.map",
    )
    s = s.replace(
        "    private val dispatchers: CoroutineDispatchers,\n) : EnterpriseService {",
        "    private val dispatchers: CoroutineDispatchers,\n"
        "    preferenceDataStoreFactory: PreferenceDataStoreFactory,\n"
        ") : EnterpriseService {\n"
        "    private val avoqStore = preferenceDataStoreFactory.create(\"avoq_appearance\")\n"
        "    private val accentKey = stringPreferencesKey(\"accent\")\n"
        "    private val accentFlow: Flow<AvoqAccent> = avoqStore.data.map { AvoqAccent.fromId(it[accentKey]) }\n",
    )
    # overrideBrandColor persists the accent id (we pass the id, not a hex colour)
    s = s.replace(
        "    override suspend fun overrideBrandColor(sessionId: SessionId?, brandColor: String?) = Unit",
        "    override suspend fun overrideBrandColor(sessionId: SessionId?, brandColor: String?) {\n"
        "        avoqStore.edit { prefs ->\n"
        "            if (brandColor == null) prefs.remove(accentKey) else prefs[accentKey] = brandColor\n"
        "        }\n"
        "    }",
    )
    s = s.replace(
        "    override fun brandColorsFlow(sessionId: SessionId?): Flow<Color?> {\n        return flowOf(AVOQ_ACCENT)\n    }",
        "    override fun brandColorsFlow(sessionId: SessionId?): Flow<Color?> {\n        return accentFlow.map { it.dark }\n    }",
    )
    s = s.replace(
        "    override fun semanticColorsFlow(sessionId: SessionId?): Flow<SemanticColorsLightDark> {\n        return flowOf(AVOQ_SEMANTIC_COLORS)\n    }",
        "    override fun semanticColorsFlow(sessionId: SessionId?): Flow<SemanticColorsLightDark> {\n        return accentFlow.map { it.semanticColors() }\n    }",
    )
    # replace the static companion with the palette enum
    s = re.sub(r"\n    private companion object \{\n        val AVOQ_ACCENT = .*?\n    \}\n\}", "\n}", s, flags=re.S)
    s += '''
/** Official Avoq surfaces (brand kit): Midnight Navy canvas, navy cards and borders, blue-family sender colours. */
private object AvoqBrand {
    val darkCanvas = Color(0xFF070E1D)
    val darkCard = Color(0xFF0A1224)
    val darkBubble = Color(0xFF101A2C)
    val darkLine = Color(0xFF1D2B4D)
    val darkLineStrong = Color(0xFF2A3A5E)
    val darkHi = Color(0xFF12254D)
    val darkText = Color(0xFFFFFFFF)
    val darkTextSecondary = Color(0xFFB9C7E6)
    val darkTextTertiary = Color(0xFF8FA0C4)
    val lightCanvas = Color(0xFFFFFFFF)
    val lightCard = Color(0xFFF3F6FC)
    val lightLine = Color(0xFFD9E2F2)
    val lightText = Color(0xFF0B1630)
    val lightTextSecondary = Color(0xFF4D5F85)
    val lightTextTertiary = Color(0xFF8FA0C4)
    val darkSenders = listOf(Color(0xFF89CFF0), Color(0xFFA8DCF5), Color(0xFF9FC7FF), Color(0xFFB9C7E6), Color(0xFF7CC4F2), Color(0xFFC4E4FA))
    val darkAvatars = listOf(Color(0xFF12254D), Color(0xFF0F2A4A), Color(0xFF16305E), Color(0xFF1A2D57), Color(0xFF0D2340), Color(0xFF1C3566))
    val lightSenders = listOf(Color(0xFF2D5BB8), Color(0xFF1D7FC1), Color(0xFF0047AB), Color(0xFF3B6FD1), Color(0xFF2A86C9), Color(0xFF1F5FA8))
    val lightAvatars = listOf(Color(0xFFE1EFFF), Color(0xFFDDEBFA), Color(0xFFD6E4FF), Color(0xFFE6EEFB), Color(0xFFDCEEFC), Color(0xFFE0EAFB))
}

/** Avoq accent palettes. Ids are persisted; order is the order shown to the user. Ice Blue is the official default. */
enum class AvoqAccent(val id: String, val light: Color, val dark: Color, val darkText: Color, val lightPressed: Color, val darkPressed: Color) {
    Ice("ice", Color(0xFF2D5BB8), Color(0xFF89CFF0), Color(0xFF89CFF0), Color(0xFF0047AB), Color(0xFF6FB6E8)),
    Purple("purple", Color(0xFF6D4CF5), Color(0xFF7C5CFF), Color(0xFF9F8BFF), Color(0xFF5B3DE0), Color(0xFF6A4BE6)),
    Green("green", Color(0xFF1F9D6A), Color(0xFF36C38A), Color(0xFF6FE0B3), Color(0xFF178254), Color(0xFF2EA977)),
    Gold("gold", Color(0xFFB7791F), Color(0xFFFFB84D), Color(0xFFFFD68F), Color(0xFF96621A), Color(0xFFE6A33F)),
    Rose("rose", Color(0xFFC2417A), Color(0xFFFF6B9D), Color(0xFFFFA3C4), Color(0xFFA33566), Color(0xFFE65B8A)),
    ;

    fun semanticColors(): SemanticColorsLightDark = SemanticColorsLightDark(
        light = compoundColorsLight.copy(
            bgCanvasDefault = AvoqBrand.lightCanvas,
            bgCanvasDefaultLevel1 = AvoqBrand.lightCard,
            bgSubtlePrimary = AvoqBrand.lightLine,
            bgSubtleSecondary = AvoqBrand.lightCard,
            bgSubtleSecondaryLevel0 = AvoqBrand.lightCanvas,
            borderInteractiveSecondary = AvoqBrand.lightLine,
            borderDisabled = AvoqBrand.lightLine,
            borderFocused = light,
            textPrimary = AvoqBrand.lightText,
            textSecondary = AvoqBrand.lightTextSecondary,
            iconPrimary = AvoqBrand.lightText,
            iconSecondary = AvoqBrand.lightTextSecondary,
            bgAccentRest = light,
            bgAccentHovered = lightPressed,
            bgAccentPressed = lightPressed,
            borderAccentPrimary = light,
            iconAccentPrimary = light,
            textActionAccent = light,
            textLinkExternal = light,
            gradientActionStop1 = light, gradientActionStop2 = light, gradientActionStop3 = lightPressed, gradientActionStop4 = lightPressed,
            gradientSubtleStop1 = Color(0x3312254D), gradientSubtleStop2 = Color(0x2912254D), gradientSubtleStop3 = Color(0x1F12254D),
            gradientSubtleStop4 = Color(0x1412254D), gradientSubtleStop5 = Color(0x0A12254D), gradientSubtleStop6 = Color(0x0012254D),
            textDecorative1 = AvoqBrand.lightSenders[0], textDecorative2 = AvoqBrand.lightSenders[1], textDecorative3 = AvoqBrand.lightSenders[2],
            textDecorative4 = AvoqBrand.lightSenders[3], textDecorative5 = AvoqBrand.lightSenders[4], textDecorative6 = AvoqBrand.lightSenders[5],
            bgDecorative1 = AvoqBrand.lightAvatars[0], bgDecorative2 = AvoqBrand.lightAvatars[1], bgDecorative3 = AvoqBrand.lightAvatars[2],
            bgDecorative4 = AvoqBrand.lightAvatars[3], bgDecorative5 = AvoqBrand.lightAvatars[4], bgDecorative6 = AvoqBrand.lightAvatars[5],
        ),
        dark = compoundColorsDark.copy(
            bgCanvasDefault = AvoqBrand.darkCanvas,
            bgCanvasDefaultLevel1 = AvoqBrand.darkCard,
            bgSubtlePrimary = AvoqBrand.darkLine,
            bgSubtleSecondary = AvoqBrand.darkBubble,
            bgSubtleSecondaryLevel0 = AvoqBrand.darkCanvas,
            bgSubtleTertiary = AvoqBrand.darkCard,
            borderInteractiveSecondary = AvoqBrand.darkLine,
            borderInteractivePrimary = AvoqBrand.darkLineStrong,
            borderDisabled = AvoqBrand.darkLine,
            borderFocused = dark,
            textPrimary = AvoqBrand.darkText,
            textSecondary = AvoqBrand.darkTextSecondary,
            iconPrimary = AvoqBrand.darkText,
            iconSecondary = AvoqBrand.darkTextSecondary,
            bgAccentRest = dark,
            bgAccentHovered = darkPressed,
            bgAccentPressed = darkPressed,
            borderAccentPrimary = dark,
            iconAccentPrimary = dark,
            textActionAccent = darkText,
            textLinkExternal = darkText,
            gradientActionStop1 = dark, gradientActionStop2 = dark, gradientActionStop3 = darkPressed, gradientActionStop4 = darkPressed,
            gradientSubtleStop1 = Color(0xE612254D), gradientSubtleStop2 = Color(0xB312254D), gradientSubtleStop3 = Color(0x8012254D),
            gradientSubtleStop4 = Color(0x4D12254D), gradientSubtleStop5 = Color(0x2612254D), gradientSubtleStop6 = Color(0x00070E1D),
            textDecorative1 = AvoqBrand.darkSenders[0], textDecorative2 = AvoqBrand.darkSenders[1], textDecorative3 = AvoqBrand.darkSenders[2],
            textDecorative4 = AvoqBrand.darkSenders[3], textDecorative5 = AvoqBrand.darkSenders[4], textDecorative6 = AvoqBrand.darkSenders[5],
            bgDecorative1 = AvoqBrand.darkAvatars[0], bgDecorative2 = AvoqBrand.darkAvatars[1], bgDecorative3 = AvoqBrand.darkAvatars[2],
            bgDecorative4 = AvoqBrand.darkAvatars[3], bgDecorative5 = AvoqBrand.darkAvatars[4], bgDecorative6 = AvoqBrand.darkAvatars[5],
        ),
    )

    companion object {
        fun fromId(id: String?): AvoqAccent = entries.firstOrNull { it.id == id } ?: Ice
    }
}
'''
    (src / ent).write_text(s)

# impl-foss needs the preferences api for the DataStore factory
edit("features/enterprise/impl-foss/build.gradle.kts", [
    ("    api(projects.features.enterprise.api)", "    api(projects.features.enterprise.api)\n    implementation(projects.libraries.preferences.api)\n    implementation(libs.androidx.datastore.preferences)"),
])

# ---------------------------------------------------------------- message bubbles: brand navy instead of hard-coded greys
edit("libraries/designsystem/src/main/kotlin/io/element/android/libraries/designsystem/theme/ColorAliases.kt", [
    ("val SemanticColors.messageFromMeBackground\n    get() = if (isLight) LightColorTokens.colorGray400 else DarkColorTokens.colorGray500",
     "val SemanticColors.messageFromMeBackground\n    get() = if (isLight) Color(0xFFE1EFFF) else Color(0xFF13294A)"),
    ("val SemanticColors.messageFromOtherBackground\n    get() = if (isLight) LightColorTokens.colorGray300 else DarkColorTokens.colorGray400",
     "val SemanticColors.messageFromOtherBackground\n    get() = if (isLight) Color(0xFFF3F6FC) else Color(0xFF101A2C)"),
    ("val SemanticColors.pinDigitBg\n    get() = if (isLight) LightColorTokens.colorGray300 else DarkColorTokens.colorGray400",
     "val SemanticColors.pinDigitBg\n    get() = if (isLight) Color(0xFFF3F6FC) else Color(0xFF101A2C)"),
    ("val SemanticColors.temporaryColorBgSpecial\n    get() = if (isLight) Color(0xFFE4E8F0) else Color(0xFF3A4048)",
     "val SemanticColors.temporaryColorBgSpecial\n    get() = if (isLight) Color(0xFFE6EEFB) else Color(0xFF12254D)"),
])

# ---------------------------------------------------------------- people search: "+696 INFINITY" -> "+696 4634 6489"
us = "libraries/usersearch/impl/src/main/kotlin/io/element/android/libraries/usersearch/impl/MatrixUserListDataSource.kt"
s = (src / us).read_text()
if "AvoqVanity" not in s:
    s = s.replace("        val res = client.searchUsers(query, count)", "        val res = client.searchUsers(AvoqVanity.searchTerm(query), count)")
    s += '''
/** Avoq: T9 / E.161 vanity words. Letters after a +696 prefix become keypad digits; other terms pass through. */
object AvoqVanity {
    private val keypad = mapOf(
        'A' to '2', 'B' to '2', 'C' to '2', 'D' to '3', 'E' to '3', 'F' to '3', 'G' to '4', 'H' to '4', 'I' to '4',
        'J' to '5', 'K' to '5', 'L' to '5', 'M' to '6', 'N' to '6', 'O' to '6', 'P' to '7', 'Q' to '7', 'R' to '7', 'S' to '7',
        'T' to '8', 'U' to '8', 'V' to '8', 'W' to '9', 'X' to '9', 'Y' to '9', 'Z' to '9',
    )
    private val prefixed = Regex("""^\\s*(\\+|00)?696[\\s.-]*([A-Za-z0-9\\s.-]{1,14})$""")

    fun searchTerm(term: String): String {
        val m = prefixed.find(term) ?: return term
        val rest = m.groupValues[2].replace(Regex("""[\\s.-]"""), "").uppercase()
        if (rest.none { it.isLetter() }) return term
        val digits = rest.map { keypad[it] ?: it }.joinToString("")
        return "+696 " + digits.take(4) + if (digits.length > 4) " " + digits.drop(4) else ""
    }
}
'''
    (src / us).write_text(s)

# ---------------------------------------------------------------- settings: Accent dropdown
state = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootState.kt"
edit(state, [
    ("    val availableThemeOptions: ImmutableList<ThemeOption>,",
     "    val availableThemeOptions: ImmutableList<ThemeOption>,\n    val accent: AccentOption = AccentOption.Ice,\n    val availableAccentOptions: ImmutableList<AccentOption> = kotlinx.collections.immutable.persistentListOf(*AccentOption.entries.toTypedArray()),"),
    ("enum class ThemeOption : DropdownOption {",
     '''/** Avoq accent colours; ids match `AvoqAccent` in the enterprise module and the web `accent_palettes`. */
enum class AccentOption(val id: String, val label: String) : DropdownOption {
    Ice("ice", "Ice Blue"),
    Purple("purple", "Purple"),
    Green("green", "Green"),
        Gold("gold", "Gold"),
    Rose("rose", "Rose"),
    ;

    @Composable
    @ReadOnlyComposable
    override fun getText(): String = label

    companion object {
        fun fromId(id: String?): AccentOption = entries.firstOrNull { it.id == id } ?: Ice
    }
}

enum class ThemeOption : DropdownOption {'''),
])

event = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootEvent.kt"
edit(event, [
    ("    data class SetTheme(val theme: ThemeOption) : PreferencesRootEvent",
     "    data class SetTheme(val theme: ThemeOption) : PreferencesRootEvent\n    data class SetAccent(val accent: AccentOption) : PreferencesRootEvent"),
])

view = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootView.kt"
edit(view, [
    ('''            onSelectOption = { themeOption ->
                state.eventSink(PreferencesRootEvent.SetTheme(themeOption))
            }
        )''', '''            onSelectOption = { themeOption ->
                state.eventSink(PreferencesRootEvent.SetTheme(themeOption))
            }
        )
        PreferenceDropdown(
            icon = CompoundIcons.Favourite(),
            dropDownIcon = CompoundIcons.ChevronUpDown(),
            title = "Accent colour",
            selectedOption = state.accent,
            options = state.availableAccentOptions,
            onSelectOption = { accentOption ->
                state.eventSink(PreferencesRootEvent.SetAccent(accentOption))
            }
        )'''),
])

pres = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootPresenter.kt"
s = (src / pres).read_text()
if "SetAccent" not in s:
    s = s.replace(
        "    private val appPreferencesStore: AppPreferencesStore,\n",
        "    private val appPreferencesStore: AppPreferencesStore,\n    private val enterpriseService: io.element.android.features.enterprise.api.EnterpriseService,\n",
        1,
    )
    s = s.replace(
        "                is PreferencesRootEvent.SetTheme -> sessionCoroutineScope.launch {",
        "                is PreferencesRootEvent.SetAccent -> sessionCoroutineScope.launch {\n"
        "                    enterpriseService.overrideBrandColor(sessionId = null, brandColor = event.accent.id)\n"
        "                }\n"
        "                is PreferencesRootEvent.SetTheme -> sessionCoroutineScope.launch {",
        1,
    )
    # current accent: derive from the brand colour flow (the enterprise service exposes the dark accent)
    s = s.replace(
        "        val themeOption by remember {",
        "        val accentColor by remember { enterpriseService.brandColorsFlow(null) }.collectAsState(initial = null)\n"
        "        val accentOption = AccentOption.entries.firstOrNull { it.id == accentIdFor(accentColor) } ?: AccentOption.Ice\n"
        "        val themeOption by remember {",
        1,
    )
    s = s.replace(
        "            availableThemeOptions = ",
        "            accent = accentOption,\n            availableThemeOptions = ",
        1,
    )
    s += '''

/** Maps the enterprise brand colour back to an accent id (the FOSS service emits the dark accent colour). */
private fun accentIdFor(color: androidx.compose.ui.graphics.Color?): String? = when (color?.value?.toULong()) {
    0xFF89CFF0000000UL -> "ice"
    0xFF7C5CFF000000UL -> "purple"
    0xFF36C38A000000UL -> "green"
    0xFFFFB84D000000UL -> "gold"
    0xFFFF6B9D000000UL -> "rose"
    else -> null
}
'''
    (src / pres).write_text(s)

print("accent patch applied")

# The presenter takes the enterprise service for the accent; its unit test builds the presenter too (fixed 2026-12-01:
# the test did not compile since the accent patch)
edit("features/preferences/impl/src/test/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootPresenterTest.kt", [
    ("    ) = PreferencesRootPresenter(\n        matrixClient = matrixClient,\n",
     "    ) = PreferencesRootPresenter(\n        matrixClient = matrixClient,\n"
     "        enterpriseService = io.element.android.features.enterprise.test.FakeEnterpriseService(), // Avoq: accent\n"),
])
