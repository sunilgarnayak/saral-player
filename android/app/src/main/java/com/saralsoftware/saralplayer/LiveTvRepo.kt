package com.saralsoftware.saralplayer

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

data class Channel(val name: String, val url: String, val group: String, val logo: String)

/** Fetches and parses an iptv-org M3U lineup (Unlicense). No data leaves the device. */
object LiveTvRepo {
    const val DEFAULT_LINEUP =
        "https://iptv-org.github.io/iptv/countries/in.m3u"

    suspend fun load(lineupUrl: String = DEFAULT_LINEUP): List<Channel> = withContext(Dispatchers.IO) {
        val text = runCatching {
            val conn = URL(lineupUrl).openConnection() as HttpURLConnection
            conn.connectTimeout = 15000
            conn.readTimeout = 20000
            conn.inputStream.bufferedReader().use { it.readText() }
        }.getOrNull() ?: return@withContext emptyList()
        parseM3u(text)
    }

    /** Minimal M3U: #EXTINF attributes + the following non-# URL line. */
    fun parseM3u(text: String): List<Channel> {
        val out = mutableListOf<Channel>()
        var name = ""
        var group = "Other"
        var logo = ""
        var seen = mutableSetOf<String>()
        for (raw in text.lineSequence()) {
            val line = raw.trim()
            when {
                line.startsWith("#EXTINF") -> {
                    val close = line.lastIndexOf("\",")
                    name = if (close >= 0) line.substring(close + 2).trim() else ""
                    group = Regex("group-title=\"([^\"]*)\"").find(line)?.groupValues?.get(1)?.takeIf { it.isNotEmpty() } ?: "Other"
                    logo = Regex("tvg-logo=\"([^\"]*)\"").find(line)?.groupValues?.get(1).orEmpty()
                }
                line.isNotEmpty() && !line.startsWith("#") -> {
                    if (line.startsWith("http") && seen.add(line)) {
                        out.add(Channel(name.ifEmpty { "Channel" }, line, group, logo))
                    }
                    name = ""; group = "Other"; logo = ""
                }
            }
        }
        return out
    }
}
