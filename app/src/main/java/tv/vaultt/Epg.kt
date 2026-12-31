package tv.vaultt

import android.util.Base64
import android.util.Xml
import kotlinx.coroutines.launch
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.BufferedInputStream
import java.io.IOException
import java.util.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.zip.GZIPInputStream

object Epg {
    private val one = Executors.newSingleThreadExecutor(); private val two = Executors.newFixedThreadPool(2); private val asked = ConcurrentHashMap<String, Long>()
    @Volatile var busy = 0; val listeners = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()
    private fun tell() { for (l in listeners) l() }
    fun refreshAll() { for (p in db.playlists()) if (url(p).isNotEmpty()) refresh(p.id); val a = extra(); for (i in 0 until a.length()) refresh("x:" + a.getJSONObject(i).getString("id")) }
    fun extra(): org.json.JSONArray = Conf.all().getJSONArray("epgSources")
    private fun url(p: Playlist): String = p.meta.optString("epgOverride").ifEmpty { if (p.type == "xtream") "${Sources.base(p.url)}/xmltv.php?username=${android.net.Uri.encode(p.user)}&password=${android.net.Uri.encode(p.pass)}" else p.meta.optString("epg").split(',').first().trim() }
    fun clear() { db.run("DELETE FROM epg"); db.run("DELETE FROM epgsrc"); db.run("UPDATE items SET ech='' WHERE ech<>''"); asked.clear(); tell() }
    fun drop(src: String) { db.run("DELETE FROM epg WHERE src=?", src); db.run("DELETE FROM epgsrc WHERE src=?", src) }
    fun refresh(pl: String) { busy++; tell(); one.execute { try { load(pl) } catch (e: Throwable) { android.util.Log.w("epg", e.toString()) } finally { busy--; tell() } } }
    suspend fun auto() { val now = System.currentTimeMillis(); for (p in db.playlists()) { val h = Conf.i("updateHours"); if (p.updated == 0L || h > 0 && now - p.updated > h * 3600_000L) bg.launchImport(p.id) else if (Conf.b("epgAuto") && url(p).isNotEmpty() && now - db.num("SELECT ts FROM epgsrc WHERE src=?", p.id) > 12 * 3600_000L) refresh(p.id) }; val a = extra(); if (Conf.b("epgAuto")) for (i in 0 until a.length()) { val id = "x:" + a.getJSONObject(i).getString("id"); if (now - db.num("SELECT ts FROM epgsrc WHERE src=?", id) > 12 * 3600_000L) refresh(id) }; kotlinx.coroutines.delay(600_000); auto() }
    fun status(pl: String) = db.q("SELECT ts,n,error FROM epgsrc WHERE src=?", pl) { Triple(it.getLong(0), it.getInt(1), it.getString(2)) }.firstOrNull()

    fun time(s: String?): Long { if (s == null || s.length < 12) return 0; val d = { a: Int, b: Int -> s.substring(a, b).toInt() }; return try { val c = GregorianCalendar(TimeZone.getTimeZone("UTC")); c.clear(); c.set(d(0, 4), d(4, 6) - 1, d(6, 8), d(8, 10), d(10, 12), if (s.length >= 14 && s[12].isDigit()) d(12, 14) else 0); var t = c.timeInMillis / 1000; val z = s.indexOfAny(charArrayOf('+', '-'), 12); if (z > 0 && s.length >= z + 5) t -= (if (s[z] == '-') -1 else 1) * (d(z + 1, z + 3) * 3600 + d(z + 3, z + 5) * 60); t } catch (e: Exception) { 0 } }

    private fun load(id: String) {
        val x0 = id.startsWith("x:"); val url = if (x0) { val a = extra(); (0 until a.length()).map { a.getJSONObject(it) }.find { "x:" + it.getString("id") == id }?.getString("url") ?: return } else url(db.playlist(id) ?: return); if (url.isEmpty()) return
        val rows = db.q("SELECT id,epg,title,name,ech FROM items WHERE kind='live' AND (pl=? OR ?=1)", id, if (x0) 1 else 0) { arrayOf(it.getLong(0).toString(), it.getString(1), it.getString(2), it.getString(3), it.getString(4)) }; if (rows.isEmpty()) return
        val ids = HashSet<String>(); val names = HashSet<String>(); for (r in rows) { if (r[1].isNotEmpty()) ids.add(r[1]); names.add(Names.norm(r[2])); names.add(Names.norm(r[3])) }; names.remove("")
        val gen = System.currentTimeMillis(); val now = gen / 1000; val back = db.num("SELECT max(catchup) FROM items WHERE kind='live' AND (pl=? OR ?=1)", id, if (x0) 1 else 0).coerceIn(1, 4); val lo = now - back * 86400; val hi = now + 4 * 86400
        val want = HashMap<String, String>(); val named = HashMap<String, LinkedHashSet<String>>(); val filled = HashSet<String>(); val buf = ArrayList<Array<Any>>(); var n = 0; var err = ""
        fun flush() { if (buf.isEmpty()) return; db.tx { d -> val s = d.compileStatement("INSERT INTO epg VALUES(?,?,?,?,?,?,?)"); for (r in buf) { s.bindString(1, id); s.bindString(2, r[0] as String); s.bindLong(3, r[1] as Long); s.bindLong(4, r[2] as Long); s.bindString(5, r[3] as String); s.bindString(6, r[4] as String); s.bindLong(7, gen); s.executeInsert(); filled.add(r[0] as String) } }; n += buf.size; buf.clear() }
        try { Net.open(url).use { res -> val b = BufferedInputStream(res.body!!.byteStream(), 65536); b.mark(4); val gz = b.read() == 0x1f && b.read() == 0x8b; b.reset(); val x = Xml.newPullParser(); try { x.setFeature("http://xmlpull.org/v1/doc/features.html#relaxed", true) } catch (_: Exception) {}; x.setInput(if (gz) GZIPInputStream(b, 65536) else b, null)
            var any = false; var ev = x.eventType
            while (ev != XmlPullParser.END_DOCUMENT) { if (ev == XmlPullParser.START_TAG) when (x.name) {
                "channel" -> { any = true; val cid = x.getAttributeValue(null, "id") ?: ""; val k = cid.trim().lowercase(); if (k in ids) want[cid] = k; while (!(x.next() == XmlPullParser.END_TAG && x.name == "channel")) if (x.eventType == XmlPullParser.START_TAG && x.name == "display-name") { x.next(); val nm = Names.norm(x.text ?: ""); if (nm in names) { want[cid] = k; named.getOrPut(nm) { LinkedHashSet() }.add(k) } } }
                "programme" -> { any = true; val cid = x.getAttributeValue(null, "channel") ?: ""; val c = want[cid] ?: cid.trim().lowercase().let { if (it in ids) it else null }; val st = if (c == null) 0 else time(x.getAttributeValue(null, "start")); var en = if (c == null) 0 else time(x.getAttributeValue(null, "stop")); if (en == 0L) en = st + 1800
                    if (c != null && en > lo && st in 1 until hi) { var t = ""; var ds = ""; while (!(x.next() == XmlPullParser.END_TAG && x.name == "programme")) if (x.eventType == XmlPullParser.START_TAG) { val nm = x.name; if (x.next() == XmlPullParser.TEXT) { if (nm == "title" && t.isEmpty()) t = x.text.trim() else if (nm == "desc") ds = x.text.trim().take(600) } }; buf.add(arrayOf(c, st, en, t.ifEmpty { "Untitled" }, ds)); if (buf.size >= 600) flush() }
                    else while (!(x.next() == XmlPullParser.END_TAG && x.name == "programme")) { if (x.eventType == XmlPullParser.END_DOCUMENT) break } } }
                ev = x.next() }
            if (!any) throw IOException("That address didn’t return a TV guide") } } catch (e: Exception) { err = if (e is org.xmlpull.v1.XmlPullParserException || e is java.io.EOFException || e is java.net.ProtocolException) "The guide stopped part-way, so some programmes may be missing" else e.message ?: "The connection failed" }
        flush(); val old = db.num("SELECT count(*) FROM epg WHERE src=? AND gen<>?", id, gen); val keep = err.isEmpty() || n > 0 && n >= old
        while (db.w.compileStatement("DELETE FROM epg WHERE rowid IN(SELECT rowid FROM epg WHERE src='$id' AND gen${if (keep) "<>" else "="}$gen LIMIT 3000)").executeUpdateDelete() > 0) {}
        if (keep) for (part in rows.chunked(500)) db.tx { d -> val s = d.compileStatement("UPDATE items SET ech=? WHERE id=?"); for (r in part) { val own = r[1]; val cur = r[4].ifEmpty { own }; if (cur in filled || x0 && cur.isNotEmpty() && d.compileStatement("SELECT count(*) FROM epg WHERE ch=?").let { st -> st.bindString(1, cur); st.simpleQueryForLong() } > 0) continue; val to = if (own in filled) own else listOf(r[2], r[3]).firstNotNullOfOrNull { named[Names.norm(it)]?.firstOrNull { c -> c in filled } }; if (to != null) { s.bindString(1, to); s.bindLong(2, r[0].toLong()); s.executeUpdateDelete() } } }
        db.run("INSERT OR REPLACE INTO epgsrc VALUES(?,?,?,?)", id, System.currentTimeMillis(), if (keep) n else old.toInt(), err); asked.clear()
    }

    // channels the guide file misses: ask the provider for that one channel
    fun fill(x: Item, done: (() -> Unit)? = null) { val t = System.currentTimeMillis(); if (t - (asked[x.key] ?: 0) < 7200_000L || busy > 0) { done?.invoke(); return }; asked[x.key] = t; two.execute { try { val l = one(x); if (l.isNotEmpty()) { val ch = "~" + x.key; db.tx { d -> d.execSQL("DELETE FROM epg WHERE ch=?", arrayOf(ch)); for (e in l) d.execSQL("INSERT INTO epg VALUES(?,?,?,?,?,?,?)", arrayOf<Any>(x.pl + ":ch", ch, e.start, e.stop, e.title, e.descr, t)); d.execSQL("UPDATE items SET ech=? WHERE key=?", arrayOf(ch, x.key)) }; tell() } } catch (e: Exception) { asked[x.key] = t - 7140_000L }; done?.invoke() } }
    private fun one(x: Item): List<Prog> { val p = db.playlist(x.pl) ?: return emptyList(); if (p.type != "xtream") return emptyList(); fun b(s: String) = try { String(Base64.decode(s, 0)) } catch (e: Exception) { s }
        for (a in listOf("get_simple_data_table" to "", "get_short_epg" to "&limit=40")) try { val l = JSONObject(Net.text(Sources.api(p, a.first, "&stream_id=${x.sid}${a.second}"))).optJSONArray("epg_listings") ?: continue; val o = (0 until l.length()).map { l.getJSONObject(it) }.map { Prog(it.optString("start_timestamp").toLongOrNull() ?: 0, (it.optString("stop_timestamp").ifEmpty { it.optString("end_timestamp") }).toLongOrNull() ?: 0, b(it.optString("title")).ifEmpty { "Untitled" }, b(it.optString("description"))) }.filter { it.start > 0 && it.stop > it.start }.sortedBy { it.start }; if (o.isNotEmpty()) return o } catch (e: org.json.JSONException) {}
        return emptyList() }
}
