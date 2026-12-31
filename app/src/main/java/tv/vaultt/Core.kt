package tv.vaultt

import android.app.Application
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.SvgDecoder
import coil.disk.DiskCache
import coil.memory.MemoryCache
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.security.KeyStore
import java.text.Normalizer
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

lateinit var app: App
val db get() = app.dbx
val bg = CoroutineScope(SupervisorJob() + Dispatchers.IO)

class App : Application(), ImageLoaderFactory {
    val dbx by lazy { Db(this) }
    override fun onCreate() { super.onCreate(); app = this; bg.launch { Epg.auto(); Jobs.boot() }; if (Conf.b("consoleOn")) Web.console() }
    // posters are decoded small and in 16-bit colour, which matters on sticks with 1 GB of memory
    override fun newImageLoader() = ImageLoader.Builder(this).components { add(SvgDecoder.Factory()) }.okHttpClient { Net.client.newBuilder().addInterceptor { c -> val h = Sources.imgHeaders(c.request().url.toString()); c.proceed(if (h.isEmpty()) c.request() else c.request().newBuilder().apply { for ((k, v) in h) header(k, v) }.build()) }.dispatcher(Dispatcher().apply { maxRequestsPerHost = 8 }).build() }
        .memoryCache { MemoryCache.Builder(this).maxSizePercent(0.18).build() }.diskCache { DiskCache.Builder().directory(cacheDir.resolve("img")).maxSizeBytes(120L shl 20).build() }
        .respectCacheHeaders(false).allowRgb565(true).crossfade(160).build()
}

// the same settings, under the same names, as the Windows app, so a backup moves between them
object Conf {
    private val p by lazy { app.getSharedPreferences("s", Context.MODE_PRIVATE) }
    val DEF = JSONObject("""{"updateHours":0,"userAgent":"","remoteUrls":false,"streamFormat":"ts","debug":false,"askProfile":false,"homeSections":[["hero",1],["continue",1],["guide",1],["favorites",1],["newMovies",1],["newSeries",1]],"launch":"home","groupSimilar":false,"cleanNames":true,"showFavorites":true,"expandSections":true,"theme":"dark","accent":"silver","epgStyle":"color","epgLayout":"list","epgAuto":true,"epgSources":[],"player":"auto","buffer":1,"zapDelay":0,"autoNext":true,"showNext":true,"fallback":true,"autoFirst":false,"audioLang":"","audioChannels":"surround","normalize":false,"subLang":"","subsOn":false,"subSize":100,"subColor":"#ffffff","subBg":"shadow","subPos":8,"sidebar":true,"consoleOn":false,"consolePin":"","downloadDir":"","sort":{}}""")
    private val LOCAL = setOf("consoleOn", "consolePin", "downloadDir", "audioChannels")
    @Volatile private var j: JSONObject? = null
    fun all(): JSONObject = j ?: JSONObject(DEF.toString()).also { o -> val x = JSONObject(p.getString("conf", "{}")!!); for (k in x.keys()) o.put(k, x.get(k)); j = o }
    fun b(k: String) = all().optBoolean(k); fun i(k: String) = all().optInt(k); fun s(k: String): String = all().optString(k)
    fun set(k: String, v: Any) { val o = JSONObject(all().toString()); o.put(k, v); j = o; p.edit().putString("conf", o.toString()).putLong("setTs", System.currentTimeMillis()).apply() }
    var ts get() = p.getLong("setTs", 0); set(v) = p.edit().putLong("setTs", v).apply()
    fun export() = JSONObject(all().toString()).apply { for (k in LOCAL) remove(k) }
    fun merge(o: JSONObject, t: Long) { for (k in o.keys()) if (DEF.has(k) && k !in LOCAL) set(k, o.get(k)); ts = t }
    var profile get() = p.getString("prof", "me")!!; set(v) = p.edit().putString("prof", v).apply()
    var gone get() = JSONObject(p.getString("gone", "{}")!!); set(v) = p.edit().putString("gone", v.toString()).apply()
}
object Log { private val l = ArrayDeque<String>(); fun add(vararg a: Any?) { val s = a.joinToString("  "); synchronized(l) { l.add(java.text.SimpleDateFormat("HH:mm:ss.SSS", java.util.Locale.UK).format(java.util.Date()) + "  " + s); if (l.size > 400) l.removeFirst() }; if (Conf.b("debug")) try { val f = java.io.File(app.filesDir, "log.txt"); if (f.length() > 500_000) f.delete(); f.appendText(l.last() + "\n") } catch (_: Exception) {} }; fun text(): List<String> { val h = db.playlists().flatMap { listOf(it.user, it.pass) }.filter { it.length > 2 }; return synchronized(l) { l.toList() }.map { s -> h.fold(s) { a, x -> a.replace(x, "•••") } } } }

object Net {
    val UA get() = Conf.s("userAgent").trim().ifEmpty { "VLC/3.0.20 LibVLC/3.0.20" }
    val client: OkHttpClient by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).protocols(listOf(Protocol.HTTP_1_1)).addInterceptor { c -> c.proceed(if (c.request().header("User-Agent") == null) c.request().newBuilder().header("User-Agent", UA).build() else c.request()) }.build() }
    fun open(url: String, headers: Map<String, String> = emptyMap(), post: String? = null): Response {
        val u = url.toHttpUrlOrNull() ?: throw IOException("That address isn’t valid")
        val r = try { client.newCall(Request.Builder().url(u).apply { for ((k, v) in headers) header(k, v); if (post != null) post(post.toByteArray().toRequestBody("application/json".toMediaType())) }.build()).execute() } catch (e: IOException) { throw nice(e, u.host) }
        if (!r.isSuccessful) { r.close(); Log.add("http", r.code, u.host); throw Http(r.code, when (r.code) { 401 -> "The server rejected the username or password"; 403 -> "The server refused access (403)"; 404 -> "Nothing found at that address (404)"; else -> "The server answered with an error (${r.code})" }) }
        return r
    }
    private fun nice(e: IOException, h: String) = IOException(when (e) { is java.net.UnknownHostException -> "Can’t find $h. Check the address and your connection"; is java.net.ConnectException -> "$h refused the connection"; is java.net.SocketTimeoutException -> "$h took too long to answer"; is javax.net.ssl.SSLException -> "$h has a security certificate problem"; else -> e.message ?: "The connection failed" }, e)
    fun text(url: String, headers: Map<String, String> = emptyMap(), post: String? = null) = open(url, headers, post).use { it.body!!.string() }
}

class Http(val code: Int, m: String) : IOException(m)

// Logins are encrypted with a key held in the device's secure storage
object Secret {
    private fun key(): SecretKey { val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }; (ks.getKey("v", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(KeyGenParameterSpec.Builder("v", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()) }.generateKey() }
    fun enc(s: String): String = try { val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, key()); "k:" + Base64.encodeToString(c.iv + c.doFinal(s.toByteArray()), Base64.NO_WRAP) } catch (e: Exception) { "p:$s" } // some sticks have a broken keystore; app storage is still private
    fun dec(s: String): String = if (s.startsWith("k:")) try { val b = Base64.decode(s.substring(2), 0); val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)); String(c.doFinal(b, 12, b.size - 12)) } catch (e: Exception) { "" } else s.removePrefix("p:")
}

// "4K: Batman Begins-2005-2160p" becomes title "Batman Begins", year 2005, quality 4K
object Names {
    class N(val title: String, val year: Int, val q: String)
    private val Q = listOf(Regex("\\b(2160p|4k|uhd|3840p)\\b", RegexOption.IGNORE_CASE) to "4K", Regex("\\b(1080[pi]|fhd|full ?hd)\\b", RegexOption.IGNORE_CASE) to "FHD", Regex("\\b(720p|hd)\\b", RegexOption.IGNORE_CASE) to "HD", Regex("\\b(480p|576p|sd)\\b", RegexOption.IGNORE_CASE) to "SD")
    private val junk = Regex("\\b(2160p|1080[pi]|720p|576p|480p|4k|uhd|fhd|hdr(10)?\\+?|dv|x26[45]|h\\.?26[45]|hevc|10 ?bit|web[- .]?(dl|rip)|blu[- ]?ray|br[- ]?rip|dvd[- ]?rip|hdtv|hdcam|remux|multi[- ]?subs?|aac|ac3|dts)\\b", RegexOption.IGNORE_CASE)
    private val deco = Regex("[\\u2500-\\u27bf]+"); private val pre = Regex("^\\s*(\\|?[A-Z]{2,4}\\|?\\s*[:|]|\\[[A-Z]{2,4}]|[A-Z]{2,3}\\s+-\\s+)\\s*"); private val liveQ = Regex("\\b(4K|UHD|FHD|HD|SD|HEVC|H\\.?265|RAW|50 ?FPS|60 ?FPS|1080[pi]|720p|2160p)\\b"); private val sup = Regex("[ᴴᴰᶠᵁᴿᴬᵂ⁴ᴷ]+")
    private val vod1 = Regex("^\\s*(movies?|films?|series|4k|uhd|vod)\\s*[:|]\\s*", RegexOption.IGNORE_CASE); private val vod2 = Regex("^\\s*(\\|[A-Z]{2,5}\\||\\[[A-Z]{2,5}]|[A-Z]{2,3}\\s*[:|]|(?:EN|UK|US|FR|DE|ES|IT|NL|PT|AR|TR|PL)\\s+-)\\s*")
    private val y1 = Regex("[(\\[]((?:19|20)\\d{2})[)\\]]"); private val y2 = Regex("^(.+?)\\s*[-–]\\s*((?:19|20)\\d{2})\\s*(?:[-–. ].*)?$"); private val ws = Regex("\\s{2,}"); private val ends = Regex("^[\\s\\-–|:.]+|[\\s\\-–|:]+$"); private val empt = Regex("[(\\[]\\s*[)\\]]")
    fun clean(raw: String, kind: String): N {
        var s = deco.replace(raw, " ").trim(); var y = 0; val q = Q.firstOrNull { it.first.containsMatchIn(s) }?.second ?: ""
        if (kind == "live") s = sup.replace(liveQ.replace(pre.replace(s, ""), " "), " ")
        else { s = vod2.replace(vod1.replace(s, ""), ""); val m = y1.find(s); if (m != null) { y = m.groupValues[1].toInt(); s = s.replace(m.value, " ") } else y2.find(s)?.let { y = it.groupValues[2].toInt(); s = it.groupValues[1] }; s = empt.replace(junk.replace(s, " "), " ") }
        s = ends.replace(ws.replace(s, " "), "").trim(); return N(s.ifEmpty { raw.trim().ifEmpty { "Untitled" } }, y, q)
    }
    private val non = Regex("[^\\p{L}\\p{N}]+"); private val tag = Regex("\\b(hd|fhd|uhd|sd|4k|hevc|uk|us|usa)\\b"); private val nonP = Regex("[^\\p{L}\\p{N}+]+")
    fun key(t: String, y: Int) = non.replace(Normalizer.normalize(t.lowercase(), Normalizer.Form.NFKD), "") + if (y > 0) ":$y" else ""
    fun norm(t: String) = nonP.replace(tag.replace(Normalizer.normalize(t.lowercase(), Normalizer.Form.NFKD), ""), "")
}
