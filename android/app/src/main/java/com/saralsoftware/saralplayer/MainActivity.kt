package com.saralsoftware.saralplayer

import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import coil.compose.SubcomposeAsyncImage
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        setContent { SaralTheme { SaralApp() } }
    }
}

@Composable
fun SaralApp() {
    val context = LocalContext.current
    var playing by remember { mutableStateOf<Pair<String, String>?>(null) }
    var tab by remember { mutableIntStateOf(0) }
    var channels by remember { mutableStateOf<List<Channel>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }

    val scope = rememberCoroutineScope()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            context.contentResolver.takePersistableUriPermission(
                uri,
                android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
            playing = uri.toString() to "Local media"
        }
    }

    BackHandler(enabled = playing != null) { playing = null }

    if (playing != null) {
        DisposableEffect(Unit) {
            val window = (context as? MainActivity)?.window
            window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }
        Box(Modifier.fillMaxSize()) {
            PlayerScreen(playing!!.first)
            PillButton(
                "Channels",
                Modifier.statusBarsPadding().padding(16.dp)
            ) { playing = null }
        }
        return
    }

    Scaffold(containerColor = MaterialTheme.colorScheme.background, bottomBar = {
        NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
            NavigationBarItem(
                tab == 0, { tab = 0 },
                icon = { Icon(Icons.Filled.PlayArrow, null) },
                label = { Text("Live TV") }
            )
            NavigationBarItem(
                tab == 1, { tab = 1 },
                icon = { Icon(Icons.Filled.List, null) },
                label = { Text("Media") }
            )
        }
    }) { pad ->
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .padding(pad)
                    .fillMaxSize()
                    .widthIn(max = 720.dp)
            ) {
                when (tab) {
                    0 -> {
                        Row(
                            Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(
                                    "Live TV",
                                    style = MaterialTheme.typography.headlineSmall,
                                    fontWeight = FontWeight.Bold
                                )
                                Text(
                                    "Free channels from the iptv-org project",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            Spacer(Modifier.weight(1f))
                            Button(
                                onClick = {
                                    loading = true; error = ""
                                    scope.launch {
                                        channels = LiveTvRepo.load()
                                        loading = false
                                        if (channels.isEmpty()) error = "Could not load the lineup. Check your connection."
                                    }
                                },
                                enabled = !loading
                            ) { Text(if (channels.isEmpty()) "Load lineup" else "Refresh") }
                        }
                        if (loading) {
                            Row(
                                Modifier.fillMaxWidth().padding(20.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                                Text(
                                    "  Fetching channels…",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        if (error.isNotEmpty()) {
                            Text(
                                error,
                                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                        OutlinedTextField(
                            query, { query = it },
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 8.dp),
                            placeholder = { Text("Search channels", color = MaterialTheme.colorScheme.onSurfaceVariant) },
                            leadingIcon = { Icon(Icons.Filled.Search, null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
                            trailingIcon = {
                                if (query.isNotEmpty()) TextButton(onClick = { query = "" }) { Text("Clear") }
                            },
                            singleLine = true,
                            shape = RoundedCornerShape(24.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
                                focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
                                unfocusedBorderColor = Color.Transparent,
                                focusedBorderColor = MaterialTheme.colorScheme.outline
                            )
                        )
                        if (channels.isEmpty() && !loading && error.isEmpty()) {
                            Column(
                                Modifier.fillMaxWidth().padding(40.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Surface(
                                    shape = RoundedCornerShape(20.dp),
                                    color = MaterialTheme.colorScheme.primaryContainer
                                ) {
                                    Icon(
                                        Icons.Filled.PlayArrow, null,
                                        Modifier.padding(20.dp).size(40.dp),
                                        tint = MaterialTheme.colorScheme.primary
                                    )
                                }
                                Text(
                                    "Hundreds of free live channels",
                                    Modifier.padding(top = 12.dp),
                                    style = MaterialTheme.typography.titleMedium
                                )
                                Text(
                                    "Tap Load lineup to browse",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        val shown = channels.filter {
                            query.isEmpty() || it.name.contains(query, true) || it.group.contains(query, true)
                        }
                        LazyColumn(Modifier.fillMaxSize()) {
                            items(shown) { ch -> ChannelRow(ch) { playing = ch.url to ch.name } }
                        }
                    }
                    else -> {
                        Column(
                            Modifier.fillMaxWidth().padding(20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(
                                "Your media",
                                style = MaterialTheme.typography.headlineSmall,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.align(Alignment.Start)
                            )
                            Spacer(Modifier.height(24.dp))
                            Button(onClick = { picker.launch(arrayOf("video/*", "audio/*")) }) {
                                Text("Open a file from this device")
                            }
                            Spacer(Modifier.height(16.dp))
                            Text(
                                "Hardware decoding for every format the device supports — H.264, HEVC, VP9, AV1.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChannelRow(ch: Channel, onPlay: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onPlay)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.primaryContainer) {
            Box(Modifier.size(64.dp, 36.dp), contentAlignment = Alignment.Center) {
                if (ch.logo.isEmpty()) {
                    Icon(
                        Icons.Filled.PlayArrow, null,
                        Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    SubcomposeAsyncImage(
                        model = ch.logo,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize(),
                        loading = {
                            Box(Modifier.fillMaxSize())
                        },
                        error = {
                            Icon(
                                Icons.Filled.PlayArrow, null,
                                Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    )
                }
            }
        }
        Column(Modifier.padding(start = 12.dp).weight(1f)) {
            Text(ch.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                ch.group,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
}

@Composable
private fun PillButton(label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Surface(
        modifier = modifier.clickable(onClick = onClick),
        shape = RoundedCornerShape(24.dp),
        color = Color(0xCC14161D)
    ) {
        Text(
            label,
            Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            color = Color.White,
            style = MaterialTheme.typography.labelLarge
        )
    }
}
