package com.saralsoftware.saralplayer

import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { SaralApp() }
    }
}

@Composable
fun SaralApp() {
    val context = LocalContext.current
    var playing by remember { mutableStateOf<Pair<String, String>?>(null) } // url to title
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

    if (playing != null) {
        Box(Modifier.fillMaxSize()) {
            PlayerScreen(playing!!.first, playing!!.second)
            Button(
                onClick = { playing = null },
                modifier = Modifier.padding(12.dp)
            ) { Text("Back") }
        }
        return
    }

    Scaffold(bottomBar = {
        NavigationBar {
            NavigationBarItem(tab == 0, { tab = 0 }, icon = { Text("📡") }, label = { Text("Live TV") })
            NavigationBarItem(tab == 1, { tab = 1 }, icon = { Text("🎞") }, label = { Text("Media") })
        }
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            when (tab) {
                0 -> {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Live TV", style = MaterialTheme.typography.titleLarge)
                        Spacer(Modifier.weight(1f))
                        Button(onClick = {
                            loading = true; error = ""
                            scope.launch {
                                channels = LiveTvRepo.load()
                                loading = false
                                if (channels.isEmpty()) error = "Could not load the lineup. Check your connection."
                            }
                        }) { Text(if (channels.isEmpty()) "Load lineup" else "Refresh") }
                    }
                    if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 12.dp))
                    if (error.isNotEmpty()) Text(error, Modifier.padding(12.dp), color = MaterialTheme.colorScheme.error)
                    val shown = channels.filter { query.isEmpty() || it.name.contains(query, true) || it.group.contains(query, true) }
                    OutlinedTextField(
                        query, { query = it },
                        Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                        placeholder = { Text("Search channels") }, singleLine = true
                    )
                    LazyColumn(Modifier.fillMaxSize()) {
                        items(shown) { ch ->
                            Column(Modifier.fillMaxWidth().clickable { playing = ch.url to ch.name }.padding(14.dp, 10.dp)) {
                                Text(ch.name, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(ch.group, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                            }
                            HorizontalDivider()
                        }
                    }
                }
                else -> {
                    Column(Modifier.fillMaxSize().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("Your media", style = MaterialTheme.typography.titleLarge, modifier = Modifier.align(Alignment.Start))
                        Spacer(Modifier.height(20.dp))
                        Button(onClick = {
                            picker.launch(arrayOf("video/*", "audio/*"))
                        }) { Text("Open a file from this device") }
                        Spacer(Modifier.height(12.dp))
                        Text(
                            "Uses Android's hardware decoding for every format the device supports (H.264, HEVC, VP9, AV1).",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            }
        }
    }
}
