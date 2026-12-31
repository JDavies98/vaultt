package tv.vaultt

import android.app.*
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.StatFs
import kotlinx.coroutines.*
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

// Downloads: one at a time, and they carry on from where they stopped
object Jobs {
    private var run: Job? = null; @Volatile var active = ""; @Volatile private var stop = false; var speed = 0L; val on = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()
    private fun tell() { for (f in on) f() }
    fun dirs(): List<File> = app.getExternalFilesDirs("Downloads").filterNotNull(); fun dir(): File = dirs().find { it.path == Conf.s("downloadDir") && (it.exists() || it.mkdirs()) } ?: dirs().firstOrNull() ?: File(app.filesDir, "Downloads").apply { mkdirs() }
    fun file(key: String, ep: String) = db.q("SELECT file FROM jobs WHERE key=? AND ep=? AND state='done'", key, ep) { File(it.getString(0)) }.firstOrNull { it.exists() }
    fun state(key: String, ep: String) = db.q("SELECT state FROM jobs WHERE key=? AND ep=?", key, ep) { it.getString(0) }.firstOrNull() ?: ""
    fun add(x: Item, ep: Ep?) { val s = state(x.key, ep?.id ?: ""); if (s.isNotEmpty() && s != "error") return; val e = (ep?.ext ?: x.ext).ifEmpty { "mp4" }; if (e == "m3u8") throw IOException("This one is a live-style stream, so it can’t be downloaded"); db.run("DELETE FROM jobs WHERE key=? AND ep=?", x.key, ep?.id ?: ""); val id = java.util.UUID.randomUUID().toString().take(12); val nm = (x.title + (ep?.let { " " + it.label } ?: "")).replace(Regex("[^\\p{L}\\p{N} ._-]"), " ").trim().take(80)
        db.run("INSERT INTO jobs(id,key,ep,title,sub,logo,file,state,ts) VALUES(?,?,?,?,?,?,?,?,?)", id, x.key, ep?.id ?: "", x.title, ep?.let { "${it.label} · ${it.title}" } ?: if (x.year > 0) "${x.year}" else "", x.logo, File(dir(), "$nm-$id.$e").path, "queued", System.currentTimeMillis()); next() }
    fun boot() { db.run("UPDATE jobs SET state='queued' WHERE state='active'"); next() }
    @Synchronized fun next() { tell(); if (active.isNotEmpty()) return; val j = db.q("SELECT id FROM jobs WHERE state='queued' ORDER BY ts") { it.getString(0) }.firstOrNull() ?: return svc(false); active = j; stop = false; svc(true); run = bg.launch { try { load(j) } catch (e: Exception) { if (!stop) set(j, "error", if (e is IOException) e.message ?: "The connection failed" else "Something went wrong") } finally { active = ""; next() } } }
    private fun set(id: String, s: String, e: String = "") { db.run("UPDATE jobs SET state=?,error=? WHERE id=?", s, e, id); tell() }
    fun pause(id: String) { db.run("UPDATE jobs SET state='paused' WHERE id=?", id); if (active == id) stop = true; tell() }
    fun resume(id: String) { db.run("UPDATE jobs SET state='queued',error='' WHERE id=?", id); next() }
    fun remove(id: String) { val f = db.jobs().find { it.id == id }?.file; if (active == id) stop = true; db.run("DELETE FROM jobs WHERE id=?", id); if (f != null) bg.launch { delay(600); File(f).delete(); File("$f.part").delete() }; tell() }
    private suspend fun load(id: String) { val j = db.jobs().first { it.id == id }; set(id, "active"); val x = db.get(j.key) ?: throw IOException("That is no longer in the playlist"); val ep = if (j.ep.isEmpty()) null else Sources.info(x).seasons.flatMap { it.second }.find { it.id == j.ep } ?: throw IOException("That episode is no longer available"); val part = File(j.file + ".part"); File(j.file).parentFile?.mkdirs(); var t = 0
        while (true) try { val r = Sources.resolve(x, ep, null); var have = if (part.exists()) part.length() else 0L
            val res = try { Net.open(r.url, r.headers + if (have > 0) mapOf("Range" to "bytes=$have-") else emptyMap()) } catch (e: Http) { if (e.code == 416 && have > 0) break; if (e.code < 500) t = 99; throw e }
            res.use { if (res.header("Content-Type")?.contains("text/html") == true) { t = 99; throw IOException("The server sent a web page instead of a video") }; if (res.code != 206) have = 0; val len = res.body!!.contentLength(); val total = if (len > 0) have + len else 0L; val room = StatFs(part.parent!!).availableBytes; if (len > room - (200L shl 20)) { t = 99; throw IOException("Not enough space. This needs ${size(len)} and ${size(room)} is free") }
                RandomAccessFile(part, "rw").use { f -> f.setLength(have); f.seek(have); val b = ByteArray(65536); var n = have; var last = 0L; var ln = have; val i = res.body!!.byteStream(); while (true) { if (stop) return; val k = i.read(b); if (k < 0) break; f.write(b, 0, k); n += k; val now = System.currentTimeMillis(); if (now - last > 1000) { if (last > 0) speed = (n - ln) * 1000 / (now - last); last = now; ln = n; db.run("UPDATE jobs SET done=?,total=? WHERE id=?", n, total, id); tell() } }; if (total > 0 && n < total) throw IOException("The connection dropped"); db.run("UPDATE jobs SET done=?,total=? WHERE id=?", n, n, id) } }; break
        } catch (e: IOException) { if (stop) return; if (t++ >= 5) throw e; delay(1000L shl t); if (stop) return }
        if (!part.renameTo(File(j.file))) throw IOException("The file couldn’t be saved"); set(id, "done"); ui.launch { app.toast("${j.title} has finished downloading") } }
    fun size(n: Long) = if (n >= 1L shl 30) "%.1f GB".format(n / 1073741824.0) else "%.0f MB".format(n / 1048576.0)
    private fun svc(on: Boolean) { val i = Intent(app, JobService::class.java); try { if (!on) app.stopService(i) else if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i) else app.startService(i) } catch (e: Exception) { Log.add("service", e.message) } }
}
// keeps a download going when you leave the app
class JobService : Service() { override fun onBind(i: Intent?): IBinder? = null
    override fun onStartCommand(i: Intent?, f: Int, s: Int): Int { val b = if (Build.VERSION.SDK_INT >= 26) { getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("d", "Downloads", NotificationManager.IMPORTANCE_LOW)); Notification.Builder(this, "d") } else @Suppress("DEPRECATION") Notification.Builder(this); startForeground(1, b.setSmallIcon(R.drawable.ic_down).setContentTitle("Vaultt is downloading").build()); if (Jobs.active.isEmpty()) stopSelf(); return START_NOT_STICKY } }
