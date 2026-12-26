package com.saralsoftware.saralplayer

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// Cinema Quiet (dark): graphite canvas, near-white ink, hairline outlines.
// The app is dark-first; light system theme still renders this scheme on purpose.
private val SaralDark = darkColorScheme(
    primary = Color(0xFFFFFFFF),
    onPrimary = Color(0xFF101116),
    primaryContainer = Color(0xFF1A1C22),
    onPrimaryContainer = Color(0xFFF5F5F7),
    secondary = Color(0xFFA6A9B3),
    onSecondary = Color(0xFF101116),
    secondaryContainer = Color(0xFF23252D),
    onSecondaryContainer = Color(0xFFF5F5F7),
    background = Color(0xFF101116),
    onBackground = Color(0xFFF5F5F7),
    surface = Color(0xFF14161D),
    onSurface = Color(0xFFF5F5F7),
    surfaceVariant = Color(0xFF1A1C22),
    onSurfaceVariant = Color(0xFFA6A9B3),
    outline = Color(0xFF2A2D37),
    outlineVariant = Color(0xFF23252D),
    error = Color(0xFFF28B82),
)

@Composable
fun SaralTheme(content: @Composable () -> Unit) {
    // Dark-first by design; isSystemInDarkTheme reserved for a future light variant.
    isSystemInDarkTheme()
    MaterialTheme(colorScheme = SaralDark, content = content)
}
