package app.hisab

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle

private val Light = lightColorScheme(
    primary = Color(0xFF0B6B57), onPrimary = Color.White,
    primaryContainer = Color(0xFFCFE9E0), onPrimaryContainer = Color(0xFF06382D),
    secondary = Color(0xFF0B6B57), onSecondary = Color.White, inverseSurface = Color(0xFF14201C), inverseOnSurface = Color.White,
    secondaryContainer = Color(0xFFCFE9E0), onSecondaryContainer = Color(0xFF06382D),
    background = Color.White, onBackground = Color(0xFF14201C),
    surface = Color.White, onSurface = Color(0xFF14201C),
    surfaceVariant = Color(0xFFE3EAE7), onSurfaceVariant = Color(0xFF53625C),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFF6F9F8), surfaceContainer = Color(0xFFF1F5F3),
    surfaceContainerHigh = Color(0xFFEBF0EE), surfaceContainerHighest = Color(0xFFE3EAE7),
    outline = Color(0xFF7D8B85), outlineVariant = Color(0xFFD9E0DD),
    error = Color(0xFFB3261E), onError = Color.White,
)
private val Dark = darkColorScheme(
    primary = Color(0xFF3FAE92), onPrimary = Color(0xFF0C1512),
    primaryContainer = Color(0xFF17483C), onPrimaryContainer = Color(0xFFCFE9E0),
    secondary = Color(0xFF3FAE92), onSecondary = Color(0xFF0C1512), inverseSurface = Color(0xFFE9EFEC), inverseOnSurface = Color(0xFF14201C),
    secondaryContainer = Color(0xFF17483C), onSecondaryContainer = Color(0xFFCFE9E0),
    background = Color(0xFF121615), onBackground = Color(0xFFE9EFEC),
    surface = Color(0xFF121615), onSurface = Color(0xFFE9EFEC),
    surfaceVariant = Color(0xFF2A3330), onSurfaceVariant = Color(0xFFA3B1AB),
    surfaceContainerLowest = Color(0xFF0D100F), surfaceContainerLow = Color(0xFF181D1C), surfaceContainer = Color(0xFF1C2220),
    surfaceContainerHigh = Color(0xFF232A28), surfaceContainerHighest = Color(0xFF2A3330),
    outline = Color(0xFF71807A), outlineVariant = Color(0xFF313A37),
    error = Color(0xFFFF8A7D), onError = Color(0xFF3A0905),
)

private val NearLimit = staticCompositionLocalOf { Color.Unspecified }

val MaterialTheme.nearLimit: Color @Composable get() = NearLimit.current

/** Digits of equal width, so that amounts line up. */
val TextStyle.tabular: TextStyle get() = copy(fontFeatureSettings = "tnum")

@Composable
fun HisabTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    CompositionLocalProvider(NearLimit provides if (dark) Color(0xFFF0B24A) else Color(0xFF8A5300)) {
        MaterialTheme(colorScheme = if (dark) Dark else Light, typography = Typography(), content = content)
    }
}
