package tv.vaultt

import android.database.sqlite.SQLiteStatement
import android.net.Uri
import android.util.JsonReader
import android.util.JsonToken
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.*
import kotlinx.coroutines.launch

class Step(val text: String) { var state = 0; var n = -1; var why = "" } // 0 running, 1 done, 2 failed
class Ep(val id: String, val s: Int, val e: Int, val title: String, val ext: String, val plot: String, val img: String, val url: String = "", val dur: Long = 0) { val label get() = "S%02d E%02d".format(s, e) }
class Info(var plot: String = "", var bg: String = "", var genre: String = "", var cast: String = "", var director: String = "", var trailer: String = "", var dur: Long = 0, var seasons: List<Pair<String, List<Ep>>> = emptyList(), var error: String = "")

object Sources {
    fun base(url: String): String { var u = url.trim(); if (u.isEmpty()) throw IOException("Enter the server address"); if (!u.matches(Regex("(?i)^https?://.*"))) u = "http://$u"; return u.replace(Regex("(?i)/(player_api|get|xmltv|panel_api)\\.php.*$"), "").replace(Regex("(?i)/(c|index\\.html?)?/?$"), "") }
    private fun enc(s: String) = Uri.encode(s)
    fun api(p: Playlist, act: String = "", x: String = "") = "${base(p.url)}/player_api.php?username=${enc(p.user)}&password=${enc(p.pass)}${if (act.isEmpty()) "" else "&action=$act"}$x"

    // big lists are read as a stream, so a 60,000-film library never sits in memory at once
    private fun obj(r: JsonReader): HashMap<String, String> { val m = HashMap<String, String>(); r.beginObject(); while (r.hasNext()) { val k = r.nextName(); when (r.peek()) { JsonToken.STRING, JsonToken.NUMBER -> m[k] = r.nextString(); JsonToken.BEGIN_ARRAY -> { r.beginArray(); if (r.hasNext() && r.peek() == JsonToken.STRING) m[k] = r.nextString(); while (r.hasNext()) r.skipValue(); r.endArray() } else -> r.skipValue() } }; r.endObject(); return m }
    private fun each(url: String, f: (HashMap<String, String>) -> Unit) { Net.open(url).use { res -> val r = JsonReader(res.body!!.charStream()); r.isLenient = true; try { when (r.peek()) { JsonToken.BEGIN_ARRAY -> { r.beginArray(); while (r.hasNext()) if (r.peek() == JsonToken.BEGIN_OBJECT) f(obj(r)) else r.skipValue() } JsonToken.BEGIN_OBJECT -> { r.beginObject(); while (r.hasNext()) { r.nextName(); if (r.peek() == JsonToken.BEGIN_OBJECT) f(obj(r)) else r.skipValue() } } else -> {} } } catch (e: IllegalStateException) { throw IOException("The server sent something unexpected") } catch (e: android.util.MalformedJsonException) { throw IOException("The server sent something unexpected") } } }

    private class Writer(val pl: String) {
        val gen = System.currentTimeMillis(); private val buf = ArrayList<Array<Any>>(); private var pos = 0
        fun cat(kind: String, id: String, name: String, i: Int) { val s = db.w.compileStatement("UPDATE cats SET name=?,pos=?,gen=? WHERE pl=? AND kind=? AND cid=?"); s.bindString(1, name); s.bindLong(2, i.toLong()); s.bindLong(3, gen); s.bindString(4, pl); s.bindString(5, kind); s.bindString(6, id); if (s.executeUpdateDelete() == 0) db.run("INSERT INTO cats VALUES(?,?,?,?,?,?,0)", pl, kind, id, name, i, gen) }
        fun add(kind: String, sid: String, name: String, cat: String, logo: String?, rating: String? = null, added: String? = null, ext: String = "", url: String = "", epg: String? = null, num: String? = null, catchup: Int = 0, year: Int = 0, extra: String = "") {
            val c = Names.clean(name, kind); val y = if (year > 0) year else c.year
            buf.add(arrayOf("$pl|$kind|$sid", pl, kind, sid, name, c.title, y, c.q, Names.key(c.title, y), cat, logo ?: "", rating?.toDoubleOrNull() ?: 0.0, added?.toDoubleOrNull()?.toLong() ?: 0L, ext, url, (epg ?: "").trim().lowercase(), num?.toDoubleOrNull()?.toInt() ?: 0, catchup, extra, pos++, gen)); if (buf.size >= 800) flush() }
        fun flush() { if (buf.isEmpty()) return; db.tx { d ->
            val up = d.compileStatement("UPDATE items SET name=?5,title=?6,year=?7,q=?8,gkey=?9,cat=?10,logo=?11,rating=?12,added=?13,ext=?14,url=?15,epg=?16,num=?17,catchup=?18,extra=?19,pos=?20,gen=?21 WHERE key=?1 AND ?2=pl AND ?3=kind AND ?4=sid"); val ins = d.compileStatement("INSERT INTO items(key,pl,kind,sid,name,title,year,q,gkey,cat,logo,rating,added,ext,url,epg,num,catchup,extra,pos,gen) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)")
            for (r in buf) { bind(up, r); if (up.executeUpdateDelete() == 0) { bind(ins, r); ins.executeInsert() } } }; buf.clear() }
        private fun bind(s: SQLiteStatement, r: Array<Any>) { r.forEachIndexed { i, v -> when (v) { is String -> s.bindString(i + 1, v); is Double -> s.bindDouble(i + 1, v); is Long -> s.bindLong(i + 1, v); is Int -> s.bindLong(i + 1, v.toLong()) } } }
        fun done(kinds: List<String>) { flush(); db.tx { d -> for (k in kinds) { d.execSQL("DELETE FROM items WHERE pl=? AND kind=? AND gen<>?", arrayOf<Any>(pl, k, gen)); d.execSQL("DELETE FROM cats WHERE pl=? AND kind=? AND gen<>?", arrayOf<Any>(pl, k, gen)) } } }
    }

    fun test(p: Playlist) { when (p.type) { "xtream" -> login(p); "m3u" -> { if (p.url.isBlank()) throw IOException("Enter the playlist address"); Net.open(if (p.url.contains("://")) p.url else "http://${p.url}").close() }; "plex" -> { if (p.pass.isEmpty()) throw IOException("Enter your Plex token"); Net.text(mbase(p) + "/library/sections", mh(p)) }; else -> jfLogin(p) } }

    // ---- Jellyfin, Emby and Plex
    private val DEVICE by lazy { "MediaBrowser Client=\"Vaultt\", Device=\"Fire TV\", DeviceId=\"vaultt-${android.provider.Settings.Secure.getString(app.contentResolver, "android_id")}\", Version=\"1.0.0\"" }
    private fun mbase(p: Playlist) = p.url.trim().trimEnd('/').let { if (it.startsWith("http", true)) it else "http://$it" } + p.meta.optString("sub")
    private fun mh(p: Playlist): Map<String, String> = if (p.type == "plex") mapOf("X-Plex-Token" to p.pass, "Accept" to "application/json", "X-Plex-Client-Identifier" to "vaultt-firetv", "X-Plex-Product" to "Vaultt") else { val t = Secret.dec(p.meta.optString("token")); val d = DEVICE + if (t.isEmpty()) "" else ", Token=\"$t\""; mapOf("Authorization" to d, "X-Emby-Authorization" to d, "Accept" to "application/json") + if (t.isEmpty()) emptyMap() else mapOf("X-Emby-Token" to t) }
    private fun jfLogin(p: Playlist) { p.meta.remove("token"); val body = JSONObject().put("Username", p.user).put("Pw", p.pass).toString(); val r = try { JSONObject(Net.text(mbase(p) + "/Users/AuthenticateByName", mh(p), body)) } catch (e: Http) { if (e.code == 404 && p.type == "emby" && p.meta.optString("sub").isEmpty()) { p.meta.put("sub", "/emby"); return jfLogin(p) }; throw e } catch (e: org.json.JSONException) { throw IOException("This doesn’t look like a ${p.type.replaceFirstChar { it.uppercase() }} server") }; p.meta.put("token", Secret.enc(r.getString("AccessToken"))).put("uid", r.getJSONObject("User").getString("Id")) }
    private fun ticks(o: JSONObject) = o.optLong("RunTimeTicks") / 10_000_000
    private fun iso(s: String) = try { SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.parse(s.take(19))!!.time / 1000 } catch (e: Exception) { 0L }
    private fun jimg(p: Playlist, id: String, type: String, tag: String = "") = "${mbase(p)}/Items/$id/Images/$type?maxHeight=${if (type == "Primary") 450 else 720}${if (tag.isEmpty()) "" else "&tag=$tag"}"
    private fun each(a: JSONArray?, f: (JSONObject) -> Unit) { if (a != null) for (i in 0 until a.length()) f(a.getJSONObject(i)) }
    private fun names(a: JSONArray?, k: String, max: Int = 8): String { val l = ArrayList<String>(); if (a != null) for (i in 0 until minOf(max, a.length())) l.add(if (k.isEmpty()) a.getString(i) else a.getJSONObject(i).optString(k)); return l.joinToString(", ") }
    private fun jelly(p: Playlist, w: Writer, say: (String) -> Unit, count: (Int) -> Unit) { say("Signing in"); jfLogin(p); db.meta(p.id) { it.put("token", p.meta.getString("token")).put("uid", p.meta.getString("uid")).put("sub", p.meta.optString("sub")) }
        for ((kind, t) in listOf("movie" to "Movie", "series" to "Series")) { say("Loading ${if (kind == "movie") "movies" else "series"}"); val cats = HashSet<String>(); var i = 0
            while (true) { val r = JSONObject(Net.text("${mbase(p)}/Users/${p.meta.getString("uid")}/Items?IncludeItemTypes=$t&Recursive=true&SortBy=SortName&Fields=Genres,Overview,DateCreated,MediaSources&StartIndex=$i&Limit=300", mh(p))); val l = r.optJSONArray("Items") ?: break
                each(l) { x -> val g = x.optJSONArray("Genres")?.optString(0)?.ifEmpty { null } ?: "Other"; if (cats.add(g)) w.cat(kind, g, g, cats.size); val id = x.getString("Id"); val pr = x.optJSONObject("ImageTags")?.optString("Primary") ?: ""; w.add(kind, id, x.optString("Name", "Untitled"), g, if (pr.isEmpty()) "" else jimg(p, id, "Primary", pr), x.optString("CommunityRating"), iso(x.optString("DateCreated")).toString(), (x.optJSONArray("MediaSources")?.optJSONObject(0)?.optString("Container") ?: "mkv").substringBefore(','), year = x.optInt("ProductionYear"), extra = JSONObject().put("plot", x.optString("Overview")).put("bg", if ((x.optJSONArray("BackdropImageTags")?.length() ?: 0) > 0) jimg(p, id, "Backdrop/0") else "").put("dur", ticks(x)).toString()) }
                i += l.length(); count(i); if (l.length() == 0 || i >= r.optInt("TotalRecordCount")) break } } }
    private fun plex(p: Playlist, w: Writer, say: (String) -> Unit, count: (Int) -> Unit) { val b = mbase(p); val mc = { u: String -> JSONObject(Net.text(b + u, mh(p))).getJSONObject("MediaContainer") }; val im = { x: JSONObject, k: String -> x.optString(k).let { if (it.isEmpty()) "" else b + it } }; say("Reading libraries"); val cats = HashSet<String>()
        each(mc("/library/sections").optJSONArray("Directory")) { s -> val kind = when (s.optString("type")) { "movie" -> "movie"; "show" -> "series"; else -> return@each }; say("Loading ${s.optString("title")}"); var i = 0
            while (true) { val m = mc("/library/sections/${s.getString("key")}/all?type=${if (kind == "movie") 1 else 2}&X-Plex-Container-Start=$i&X-Plex-Container-Size=300"); val l = m.optJSONArray("Metadata") ?: break
                each(l) { x -> val g = x.optJSONArray("Genre")?.optJSONObject(0)?.optString("tag") ?: s.optString("title"); if (cats.add("$kind|$g")) w.cat(kind, g, g, cats.size); val md = x.optJSONArray("Media")?.optJSONObject(0); w.add(kind, x.getString("ratingKey"), x.optString("title", "Untitled"), g, im(x, "thumb"), x.optString("rating").ifEmpty { x.optString("audienceRating") }, x.optString("addedAt"), md?.optString("container") ?: "mkv", md?.optJSONArray("Part")?.optJSONObject(0)?.optString("key") ?: "", year = x.optInt("year"), extra = JSONObject().put("plot", x.optString("summary")).put("bg", im(x, "art")).put("dur", x.optLong("duration") / 1000).toString()) }
                i += l.length(); count(i); if (l.length() == 0 || i >= m.optInt("totalSize", m.optInt("size"))) break } } }
    @Volatile private var priv: List<Pair<String, Map<String, String>>>? = null; fun forgetPrivate() { priv = null }
    fun imgHeaders(u: String): Map<String, String> { val l = priv ?: db.playlists().filter { it.media }.map { mbase(it) to mh(it) }.also { priv = it }; return l.firstOrNull { u.startsWith(it.first) }?.second ?: emptyMap() }

    fun login(p: Playlist): JSONObject { val j = try { JSONObject(Net.text(api(p))) } catch (e: org.json.JSONException) { throw IOException("This doesn’t look like an Xtream server") }; val u = j.optJSONObject("user_info") ?: throw IOException("This doesn’t look like an Xtream server"); if (u.optString("auth") == "0") throw IOException("The server rejected the username or password"); val s = u.optString("status"); if (s.isNotEmpty() && !s.matches(Regex("(?i).*(active|trial).*"))) throw IOException("This account is ${s.lowercase()}"); return j }

    val steps = ArrayList<Step>(); @Volatile var running = ""; val queued: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet(); @Volatile var problem = ""; var listener: (() -> Unit)? = null
    private fun tell() { listener?.invoke() }
    @Synchronized fun import(id: String): Boolean {
        val p = db.playlist(id) ?: return false; synchronized(steps) { steps.clear() }; problem = ""; running = id; forgetPrivate()
        val say = { t: String -> synchronized(steps) { steps.lastOrNull()?.let { if (it.state == 0) it.state = 1 }; steps.add(Step(t)) }; tell() }; val count = { n: Int -> steps.last().n = n; tell() }
        try {
            val w = Writer(id); val ok = ArrayList<String>(); val bad = ArrayList<String>()
            if (p.type == "xtream") {
                say("Checking the server"); val lj = login(p); val si = lj.optJSONObject("server_info") ?: JSONObject(); val ui = lj.getJSONObject("user_info"); val pr = si.optString("server_protocol").ifEmpty { "http" }; val host = si.optString("url").replace(Regex("^https?://"), ""); db.meta(id) { it.put("tz", si.optString("timezone")).put("exp", ui.optString("exp_date").toLongOrNull() ?: 0).put("max", ui.optString("max_connections").toIntOrNull() ?: 0).put("remote", if (host.isEmpty()) "" else "$pr://$host:${if (pr == "https") si.optString("https_port").ifEmpty { "443" } else si.optString("port").ifEmpty { "80" }}") }
                for ((kind, acts, names) in listOf(Triple("live", "get_live_categories" to "get_live_streams", "channel" to "channels"), Triple("movie", "get_vod_categories" to "get_vod_streams", "movie" to "movies"), Triple("series", "get_series_categories" to "get_series", "series" to "series"))) try {
                    say("Loading ${names.first} categories"); val known = HashSet<String>(); val cl = ArrayList<Pair<String, String>>(); each(api(p, acts.first)) { cl.add((it["category_id"] ?: "") to (it["category_name"] ?: "Other")) }; db.tx { cl.forEachIndexed { i, c -> w.cat(kind, c.first, c.second, i); known.add(c.first) } }; count(cl.size)
                    say("Loading ${names.second}"); var n = 0
                    each(api(p, acts.second)) { m -> var cat = m["category_id"] ?: m["category_ids"] ?: ""; if (cat !in known) { cat = "~other"; if (known.add(cat)) w.cat(kind, cat, "Other", 9999) }; val nm = m["name"] ?: m["title"] ?: "Untitled"
                        when (kind) { "live" -> w.add(kind, m["stream_id"] ?: return@each, nm, cat, m["stream_icon"], added = m["added"], epg = m["epg_channel_id"], num = m["num"], catchup = if ((m["tv_archive"]?.toIntOrNull() ?: 0) > 0) m["tv_archive_duration"]?.toDoubleOrNull()?.toInt()?.coerceAtLeast(1) ?: 1 else 0)
                            "movie" -> w.add(kind, m["stream_id"] ?: return@each, nm, cat, m["stream_icon"], m["rating"], m["added"], m["container_extension"] ?: "mp4", year = m["year"]?.take(4)?.toIntOrNull() ?: 0)
                            else -> w.add(kind, m["series_id"] ?: return@each, nm, cat, m["cover"], m["rating"], m["last_modified"], year = (m["releaseDate"] ?: m["release_date"] ?: m["year"] ?: "").take(4).toIntOrNull() ?: 0, extra = JSONObject().put("plot", m["plot"] ?: "").put("bg", m["backdrop_path"] ?: "").toString()) }
                        if (++n % 500 == 0) count(n) }
                    count(n); ok.add(kind)
                } catch (e: IOException) { steps.last().apply { state = 2; why = e.message ?: "" }; tell(); bad.add("${names.second}: ${e.message}") }
                if (ok.isEmpty()) throw IOException(bad.first())
            } else if (p.type == "plex") { plex(p, w, say, count); ok.addAll(listOf("live", "movie", "series")) } else if (p.media) { jelly(p, w, say, count); ok.addAll(listOf("live", "movie", "series")) } else { say("Downloading the playlist"); m3u(p, w, { say("Sorting channels, movies and series") }, count); ok.addAll(listOf("live", "movie", "series")) }
            say("Saving your library"); w.done(ok); steps.last().state = 1; db.run("UPDATE playlists SET updated=?,error=? WHERE id=?", System.currentTimeMillis(), bad.joinToString(". "), id); infos.clear()
            running = ""; tell(); bg_epg(id); return bad.isEmpty()
        } catch (e: Exception) { val m = if (e is IOException) e.message ?: "The connection failed" else "Something went wrong: ${e.message}"; steps.lastOrNull()?.let { if (it.state == 0) { it.state = 2; it.why = m } }; problem = m; db.run("UPDATE playlists SET error=? WHERE id=?", m, id); running = ""; tell(); return false }
    }
    private fun bg_epg(id: String) { if (Conf.b("epgAuto") && db.num("SELECT count(*) FROM items WHERE pl=? AND kind='live'", id) > 0) Epg.refresh(id) }

    private val attr = Regex("([\\w-]+)=\"([^\"]*)\""); private val se = Regex("(?i)^(.*?)[\\s\\-._]*S(\\d{1,2})\\s*[ ._-]?E(\\d{1,3})(.*)$"); private val vodExt = setOf("mp4", "mkv", "avi", "mov", "m4v", "wmv", "flv", "mpg", "webm")
    private fun m3u(p: Playlist, w: Writer, sorting: () -> Unit, count: (Int) -> Unit) {
        val url = if (p.url.matches(Regex("(?i)^https?://.*"))) p.url else "http://${p.url}"
        Net.open(url).use { res -> val rd = res.body!!.charStream().buffered(); val cats = HashMap<String, Int>(); val seen = HashSet<String>(); val shows = LinkedHashMap<String, JSONObject>(); var a: Map<String, String> = emptyMap(); var name: String? = null; var grp = ""; val hd = JSONObject(); var n = 0; var first = true
            fun cat(k: String, g: String): String { val nm = g.ifEmpty { "Other" }; if (cats.put("$k|$nm", 1) == null) w.cat(k, nm, nm, cats.size); return nm }
            while (true) { val line = (rd.readLine() ?: break).trim().removePrefix("\uFEFF"); if (line.isEmpty()) continue
                if (first) { first = false; if (!line.startsWith("#EXT")) throw IOException("That address didn’t return an M3U playlist"); sorting() }
                if (line.startsWith("#EXTM3U")) { val h = attr.findAll(line).associate { it.groupValues[1].lowercase() to it.groupValues[2] }; db.meta(p.id) { it.put("epg", h["url-tvg"] ?: h["x-tvg-url"] ?: "") }; continue }
                if (line.startsWith("#EXTINF")) { a = attr.findAll(line).associate { it.groupValues[1].lowercase() to it.groupValues[2] }; name = attr.replace(line, "").substringAfter(',', "").trim().ifEmpty { a["tvg-name"] ?: "Untitled" }; grp = ""; for (k in listOf("User-Agent", "Referer", "Origin")) hd.remove(k); continue }
                if (line.startsWith("#EXTGRP:")) { grp = line.substring(8).trim(); continue }
                if (line.startsWith("#EXTVLCOPT:http-", true)) { val kv = line.substring(16).split("=", limit = 2); when (kv[0].lowercase()) { "user-agent" -> "User-Agent"; "referrer" -> "Referer"; "origin" -> "Origin"; else -> null }?.let { hd.put(it, kv.getOrElse(1) { "" }) }; continue }
                if (line[0] == '#') continue; val nm = name ?: continue; name = null; var u = line.substringBefore('|'); if (!u.contains("://")) u = res.request.url.resolve(u)?.toString() ?: continue
                val g = a["group-title"] ?: grp; val ext = u.substringBefore('?').substringAfterLast('/').substringAfterLast('.', "").lowercase().take(4); val m = se.find(nm); val vod = ext in vodExt; n++; if (n % 500 == 0) count(n)
                if (m != null && (vod || u.contains("/series/"))) { val show = m.groupValues[1].trim(' ', '-', '|', ':').ifEmpty { nm }; val k = Names.key(Names.clean(show, "series").title, 0) + "|" + g; val o = shows.getOrPut(k) { JSONObject().put("name", show).put("cat", cat("series", g)).put("logo", a["tvg-logo"] ?: "").put("eps", JSONArray()) }; o.getJSONArray("eps").put(JSONObject().put("s", m.groupValues[2].toInt()).put("e", m.groupValues[3].toInt()).put("t", m.groupValues[4].trim(' ', '-', ':', '.')).put("u", u).put("x", ext)) }
                else { val kind = if (vod || u.contains("/movie/")) "movie" else "live"; val s0 = (a["tvg-id"] ?: "") + "~" + Names.key(nm, 0) + "~" + ext; var sid = s0; var i = 2; while (!seen.add("$kind$sid")) sid = s0 + i++; val cu = a["catchup"] ?: a["catchup-type"]; val ex = JSONObject(); if (hd.length() > 0) ex.put("h", JSONObject(hd.toString())); if (cu != null) ex.put("cu", cu); a["catchup-source"]?.let { ex.put("cus", it) }
                    w.add(kind, sid, nm, cat(kind, g), a["tvg-logo"], ext = ext, url = u, epg = a["tvg-id"]?.ifEmpty { null } ?: a["tvg-name"], num = a["tvg-chno"], catchup = if (cu != null || a["catchup-source"] != null) a["catchup-days"]?.toIntOrNull() ?: 3 else 0, extra = if (ex.length() > 0) ex.toString() else "") } }
            if (n == 0) throw IOException("The playlist is empty"); for ((k, o) in shows) w.add("series", k, o.getString("name"), o.getString("cat"), o.getString("logo"), extra = JSONObject().put("eps", o.getJSONArray("eps")).toString()); count(n) }
    }

    private val infos = object : LinkedHashMap<String, Info>(16, .75f, true) { override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Info>) = size > 40 }
    private fun first(o: JSONObject, k: String): String = when (val v = o.opt(k)) { is JSONArray -> v.optString(0); is String -> v; else -> "" }
    private fun str(o: JSONObject, vararg k: String): String { for (x in k) { val v = o.opt(x); if (v is String && v.isNotBlank() && v != "null") return v }; return "" }
    fun info(x: Item): Info {
        synchronized(infos) { infos[x.key] }?.let { return it }; val i = Info(); val ex = if (x.extra.isEmpty()) JSONObject() else JSONObject(x.extra); i.plot = ex.optString("plot"); i.bg = ex.optString("bg"); i.dur = ex.optLong("dur"); val p = db.playlist(x.pl) ?: return i
        fun group(l: List<Ep>) = l.sortedWith(compareBy({ it.s }, { it.e })).groupBy { it.s }.map { (if (it.key == 0) "Specials" else "Season ${it.key}") to it.value }
        try {
            if (p.type == "m3u") { ex.optJSONArray("eps")?.let { a -> i.seasons = group((0 until a.length()).map { n -> a.getJSONObject(n).let { Ep("s${it.getInt("s")}e${it.getInt("e")}-$n", it.getInt("s"), it.getInt("e"), it.optString("t").ifEmpty { "Episode ${it.getInt("e")}" }, it.optString("x"), "", "", it.getString("u")) } }) } }
            else if (p.type == "plex") { val b = mbase(p); val md = { u: String -> JSONObject(Net.text(b + u, mh(p))).getJSONObject("MediaContainer").optJSONArray("Metadata") }; val o = md("/library/metadata/${x.sid}")!!.getJSONObject(0); i.genre = names(o.optJSONArray("Genre"), "tag"); i.cast = names(o.optJSONArray("Role"), "tag"); i.director = names(o.optJSONArray("Director"), "tag"); if (x.kind == "series") { val e = ArrayList<Ep>(); each(md("/library/metadata/${x.sid}/allLeaves")) { val m = it.optJSONArray("Media")?.optJSONObject(0); e.add(Ep(it.getString("ratingKey"), it.optInt("parentIndex"), it.optInt("index"), it.optString("title"), m?.optString("container") ?: "mkv", it.optString("summary"), it.optString("thumb").let { t -> if (t.isEmpty()) "" else b + t }, m?.optJSONArray("Part")?.optJSONObject(0)?.optString("key") ?: "", it.optLong("duration") / 1000)) }; i.seasons = group(e) } }
            else if (p.media) { val b = mbase(p); val uid = p.meta.optString("uid"); val o = JSONObject(Net.text("$b/Users/$uid/Items/${x.sid}", mh(p))); i.genre = names(o.optJSONArray("Genres"), ""); val a = ArrayList<String>(); val dr = ArrayList<String>(); each(o.optJSONArray("People")) { if (it.optString("Type") == "Actor" && a.size < 8) a.add(it.optString("Name")); if (it.optString("Type") == "Director") dr.add(it.optString("Name")) }; i.cast = a.joinToString(", "); i.director = dr.joinToString(", "); if (x.kind == "series") { val e = ArrayList<Ep>(); each(JSONObject(Net.text("$b/Shows/${x.sid}/Episodes?UserId=$uid&Fields=Overview,MediaSources", mh(p))).optJSONArray("Items")) { val t = it.optJSONObject("ImageTags")?.optString("Primary") ?: ""; e.add(Ep(it.getString("Id"), it.optInt("ParentIndexNumber"), it.optInt("IndexNumber"), it.optString("Name"), (it.optJSONArray("MediaSources")?.optJSONObject(0)?.optString("Container") ?: "mkv").substringBefore(','), it.optString("Overview"), if (t.isEmpty()) "" else jimg(p, it.getString("Id"), "Primary", t), "", ticks(it))) }; i.seasons = group(e) } }
            else if (x.kind == "movie") { val o = JSONObject(Net.text(api(p, "get_vod_info", "&vod_id=" + enc(x.sid)))).optJSONObject("info") ?: JSONObject(); i.plot = str(o, "plot", "description"); i.bg = first(o, "backdrop_path"); i.genre = str(o, "genre"); i.cast = str(o, "cast", "actors"); i.director = str(o, "director"); i.trailer = str(o, "youtube_trailer"); i.dur = o.optLong("duration_secs") }
            else { val r = JSONObject(Net.text(api(p, "get_series_info", "&series_id=" + enc(x.sid)))); val o = r.optJSONObject("info") ?: JSONObject(); str(o, "plot").let { if (it.isNotEmpty()) i.plot = it }; first(o, "backdrop_path").let { if (it.isNotEmpty()) i.bg = it }; i.genre = str(o, "genre"); i.cast = str(o, "cast"); i.director = str(o, "director"); i.trailer = str(o, "youtube_trailer"); val eps = ArrayList<Ep>()
                fun ep(e: JSONObject, sn: Int) { val n = e.optInt("episode_num"); val inf = e.optJSONObject("info") ?: JSONObject(); eps.add(Ep(e.optString("id"), e.optInt("season", sn), n, e.optString("title").replace(Regex("(?i)^.*?S\\d+\\s*E\\d+[\\s\\-:.]*"), "").ifEmpty { "Episode $n" }, e.optString("container_extension", "mp4"), str(inf, "plot"), first(inf, "movie_image"), "", inf.optLong("duration_secs"))) }
                val a = r.opt("episodes"); if (a is JSONObject) { for (k in a.keys()) { val l = a.optJSONArray(k) ?: continue; for (n in 0 until l.length()) ep(l.getJSONObject(n), k.toIntOrNull() ?: 0) } } else if (a is JSONArray) { for (s in 0 until a.length()) { val l = a.optJSONArray(s) ?: continue; for (n in 0 until l.length()) ep(l.getJSONObject(n), s) } }; i.seasons = group(eps) }
            synchronized(infos) { infos[x.key] = i }
        } catch (e: Exception) { i.error = e.message ?: "Couldn’t load the details" }
        return i
    }

    class Stream(val url: String, val headers: Map<String, String>, val live: Boolean)
    fun resolve(x: Item, ep: Ep?, cu: Prog?, alt: Boolean = false): Stream {
        if (cu == null) Jobs.file(x.key, ep?.id ?: "")?.let { return Stream(Uri.fromFile(it).toString(), emptyMap(), false) }; val p = db.playlist(x.pl) ?: throw IOException("That playlist was removed"); if (x.kind == "series" && ep == null) throw IOException("That episode is no longer available")
        if (p.type == "xtream") { val b = if (Conf.b("remoteUrls")) p.meta.optString("remote").ifEmpty { base(p.url) } else base(p.url); val up = "${enc(p.user)}/${enc(p.pass)}"
            if (x.kind == "live") { if (cu != null) { val f = SimpleDateFormat("yyyy-MM-dd:HH-mm", Locale.US); f.timeZone = if (p.tz.isEmpty()) TimeZone.getTimeZone("UTC") else TimeZone.getTimeZone(p.tz); return Stream("$b/timeshift/$up/${(cu.stop - cu.start + 59) / 60}/${f.format(Date(cu.start * 1000))}/${x.sid}.ts", emptyMap(), false) }; return Stream("$b/live/$up/${x.sid}.${Conf.s("streamFormat").let { if (!alt) it else if (it == "ts") "m3u8" else "ts" }}", emptyMap(), true) }
            return Stream("$b/${x.kind}/$up/${ep?.id ?: x.sid}.${ep?.ext ?: x.ext}", emptyMap(), false) }
        if (p.type == "plex") return Stream(mbase(p) + (ep?.url ?: x.url), mh(p) - "Accept", false); if (p.media) return Stream("${mbase(p)}/Videos/${ep?.id ?: x.sid}/stream?static=true", mapOf("X-Emby-Token" to Secret.dec(p.meta.optString("token"))), false)
        val ex = if (x.extra.isEmpty()) JSONObject() else JSONObject(x.extra); val h = HashMap<String, String>(); ex.optJSONObject("h")?.let { o -> for (k in o.keys()) h[k] = o.getString(k) }; var u = ep?.url ?: x.url
        if (cu != null) { val now = System.currentTimeMillis() / 1000; val v = mapOf("start" to cu.start, "utc" to cu.start, "end" to cu.stop, "utcend" to cu.stop, "timestamp" to now, "lutc" to now, "duration" to cu.stop - cu.start, "offset" to now - cu.start); val f = ex.optString("cus").ifEmpty { "?utc={utc}&lutc={lutc}" }.replace(Regex("\\$?\\{(\\w+)(?::\\w+)?\\}")) { m -> v[m.groupValues[1]]?.toString() ?: m.value }; u = if (f.startsWith("http")) f else u + if (u.contains('?')) f.replaceFirst("?", "&") else f }
        return Stream(u, h, x.kind == "live" && cu == null)
    }
}

fun kotlinx.coroutines.CoroutineScope.launchImport(id: String) { if (!Sources.queued.add(id)) return; launch { try { Sources.import(id) } finally { Sources.queued.remove(id); Bus.post() } } }
