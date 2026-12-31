package tv.vaultt

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

class Playlist(val id: String, val name: String, val type: String, val url: String, val user: String, val secret: String, val updated: Long, val error: String, val icon: String, val color: String, val meta: JSONObject, val pos: Int, val mod: Long) { var n: Map<String, Int> = emptyMap(); val pass get() = Secret.dec(secret); val tz: String get() = meta.optString("tz"); val media get() = type in listOf("jellyfin", "emby", "plex") }
class Prog(val start: Long, val stop: Long, val title: String, val descr: String)
class Item(val key: String, val pl: String, val kind: String, val sid: String, val name: String, val title0: String, val year: Int, val q: String, val cat: String, val cid: String, val logo: String, val rating: Double, val ext: String, val url: String, val num: Int, val catchup: Int, val extra: String, val ch: String, var fav: Boolean, val versions: Int = 1) {
    var now: Prog? = null; var ep = ""; var label = ""; var pos = 0L; var dur = 0L
    val title get() = if (Conf.b("cleanNames")) title0 else name
}
class Cat(val id: String, val name: String, val n: Int, val hidden: Boolean = false)
class Profile(val id: String, val name: String, val color: String)
class DlJob(val id: String, val key: String, val ep: String, val title: String, val sub: String, val logo: String, val file: String, val state: String, val done: Long, val total: Long, val error: String)

class Db(c: Context) : SQLiteOpenHelper(c, "library.db", null, 1) {
    init { setWriteAheadLoggingEnabled(true) }
    override fun onCreate(d: SQLiteDatabase) { for (s in listOf(
        "CREATE TABLE playlists(id TEXT PRIMARY KEY,name TEXT,type TEXT,url TEXT,user TEXT,secret TEXT,updated INT DEFAULT 0,error TEXT DEFAULT '',icon TEXT DEFAULT 'tv',color TEXT DEFAULT '#D1D1D6',meta TEXT DEFAULT '{}',pos INT DEFAULT 0,mod INT DEFAULT 0)",
        "CREATE TABLE cats(pl TEXT,kind TEXT,cid TEXT,name TEXT,pos INT,gen INT,hidden INT DEFAULT 0,PRIMARY KEY(pl,kind,cid))",
        "CREATE TABLE items(id INTEGER PRIMARY KEY,key TEXT UNIQUE,pl TEXT,kind TEXT,sid TEXT,name TEXT,title TEXT,year INT,q TEXT,gkey TEXT,cat TEXT,logo TEXT,rating REAL,added INT,ext TEXT,url TEXT,epg TEXT,ech TEXT DEFAULT '',num INT,catchup INT,extra TEXT,pos INT,gen INT)",
        "CREATE INDEX i1 ON items(pl,kind,cat,pos)", "CREATE INDEX i2 ON items(kind,added)", "CREATE INDEX i3 ON items(pl,kind,gkey)", "CREATE INDEX i4 ON items(pl,kind,pos)",
        "CREATE TABLE profiles(id TEXT PRIMARY KEY,name TEXT,color TEXT,pos INT,mod INT DEFAULT 0)", "INSERT INTO profiles VALUES('me','Me','#D1D1D6',0,0)",
        "CREATE TABLE favs(profile TEXT,key TEXT,ts INT,del INT DEFAULT 0,PRIMARY KEY(profile,key))", "CREATE TABLE hist(profile TEXT,key TEXT,ep TEXT,label TEXT,pos INT,dur INT,ts INT,del INT DEFAULT 0,PRIMARY KEY(profile,key,ep))",
        "CREATE TABLE epg(src TEXT,ch TEXT,start INT,stop INT,title TEXT,descr TEXT,gen INT)", "CREATE INDEX e1 ON epg(ch,start)", "CREATE INDEX e2 ON epg(src,gen)", "CREATE TABLE epgsrc(src TEXT PRIMARY KEY,ts INT,n INT,error TEXT)",
        "CREATE TABLE jobs(id TEXT PRIMARY KEY,key TEXT,ep TEXT,title TEXT,sub TEXT,logo TEXT,file TEXT,state TEXT,done INT DEFAULT 0,total INT DEFAULT 0,error TEXT DEFAULT '',ts INT)")) d.execSQL(s) }
    override fun onUpgrade(d: SQLiteDatabase, a: Int, b: Int) {}
    val w: SQLiteDatabase get() = writableDatabase; private val me get() = Conf.profile
    fun run(s: String, vararg a: Any?) = w.execSQL(s, a)
    inline fun <T> q(s: String, vararg a: Any?, f: (Cursor) -> T): List<T> = w.rawQuery(s, Array(a.size) { a[it].toString() }).use { c -> val o = ArrayList<T>(c.count); while (c.moveToNext()) o.add(f(c)); o }
    fun num(s: String, vararg a: Any?) = q(s, *a) { it.getLong(0) }.firstOrNull() ?: 0L
    inline fun tx(f: (SQLiteDatabase) -> Unit) { w.beginTransactionNonExclusive(); try { f(w); w.setTransactionSuccessful() } finally { w.endTransaction() } }

    fun playlists() = q("SELECT id,name,type,url,user,secret,updated,error,icon,color,meta,pos,mod FROM playlists ORDER BY pos,rowid") { Playlist(it.getString(0), it.getString(1), it.getString(2), it.getString(3), it.getString(4), it.getString(5), it.getLong(6), it.getString(7), it.getString(8) ?: "tv", it.getString(9) ?: "#D1D1D6", JSONObject(it.getString(10) ?: "{}"), it.getInt(11), it.getLong(12)) }
    fun full(): List<Playlist> { val c = HashMap<String, HashMap<String, Int>>(); q("SELECT pl,kind,count(*) FROM items GROUP BY pl,kind") { c.getOrPut(it.getString(0)) { HashMap() }[it.getString(1)] = it.getInt(2) }; return playlists().onEach { it.n = c[it.id] ?: emptyMap() } }
    fun counts1(id: String) = q("SELECT kind,count(*) FROM items WHERE pl=? GROUP BY kind", id) { it.getString(0) to it.getInt(1) }.toMap()
    fun playlist(id: String) = playlists().find { it.id == id }
    fun meta(id: String, f: (JSONObject) -> Unit) { val m = playlist(id)?.meta ?: return; f(m); run("UPDATE playlists SET meta=? WHERE id=?", m.toString(), id) }
    fun move(id: String, d: Int) { val l = playlists().map { it.id }.toMutableList(); val i = l.indexOf(id); val j = i + d; if (j !in l.indices) return; l[i] = l[j]; l[j] = id; l.forEachIndexed { n, x -> run("UPDATE playlists SET pos=?,mod=? WHERE id=?", n, System.currentTimeMillis(), x) } }
    fun remove(id: String) { tx { wipe(it, id) }; Conf.gone = Conf.gone.put(id, System.currentTimeMillis()) }
    fun wipe(d: SQLiteDatabase, id: String) { for (t in listOf("items", "cats")) d.execSQL("DELETE FROM $t WHERE pl=?", arrayOf(id)); d.execSQL("DELETE FROM epg WHERE src=? OR src=?", arrayOf(id, "$id:ch")); d.execSQL("DELETE FROM epgsrc WHERE src=?", arrayOf(id)); d.execSQL("DELETE FROM playlists WHERE id=?", arrayOf(id)) }

    fun profiles() = q("SELECT id,name,color FROM profiles ORDER BY pos,rowid") { Profile(it.getString(0), it.getString(1), it.getString(2)) }.also { l -> if (l.none { it.id == Conf.profile }) Conf.profile = l[0].id }
    fun saveProfile(id: String?, name: String, color: String) { val t = System.currentTimeMillis(); if (id == null) run("INSERT INTO profiles VALUES(?,?,?,?,?)", java.util.UUID.randomUUID().toString().take(16), name, color, num("SELECT count(*) FROM profiles"), t) else run("UPDATE profiles SET name=?,color=?,mod=? WHERE id=?", name, color, t, id) }
    fun removeProfile(id: String) { for (t in listOf("favs", "hist")) run("DELETE FROM $t WHERE profile=?", id); run("DELETE FROM profiles WHERE id=?", id); Conf.gone = Conf.gone.put(id, System.currentTimeMillis()); profiles() }

    private val sel get() = "SELECT i.key,i.pl,i.kind,i.sid,i.name,i.title,i.year,i.q,(SELECT name FROM cats c WHERE c.pl=i.pl AND c.kind=i.kind AND c.cid=i.cat),i.logo,i.rating,i.ext,i.url,i.num,i.catchup,i.extra,CASE WHEN i.ech<>'' THEN i.ech ELSE i.epg END,EXISTS(SELECT 1 FROM favs f WHERE f.profile='$me' AND f.key=i.key AND f.del=0),i.cat"
    private val vis = "NOT EXISTS(SELECT 1 FROM cats h WHERE h.pl=i.pl AND h.kind=i.kind AND h.cid=i.cat AND h.hidden=1)"
    private fun item(c: Cursor, n: Int = 1) = Item(c.getString(0), c.getString(1), c.getString(2), c.getString(3), c.getString(4), c.getString(5), c.getInt(6), c.getString(7), c.getString(8) ?: "", c.getString(18), c.getString(9), c.getDouble(10), c.getString(11), c.getString(12), c.getInt(13), c.getInt(14), c.getString(15), c.getString(16), c.getInt(17) == 1, n)
    fun get(key: String) = q("$sel FROM items i WHERE i.key=?", key) { item(it) }.firstOrNull()
    fun cats(pl: String, kind: String, all: Boolean = false) = q("SELECT cid,name,(SELECT count(*) FROM items i WHERE i.pl=c.pl AND i.kind=c.kind AND i.cat=c.cid) n,hidden FROM cats c WHERE pl=? AND kind=? ${if (all) "" else "AND hidden=0"} ORDER BY pos", pl, kind) { Cat(it.getString(0), it.getString(1), it.getInt(2), it.getInt(3) == 1) }.filter { it.n > 0 }
    fun hide(pl: String, kind: String, cid: String?, h: Boolean) = if (cid == null) run("UPDATE cats SET hidden=? WHERE pl=? AND kind=?", if (h) 1 else 0, pl, kind) else run("UPDATE cats SET hidden=? WHERE pl=? AND kind=? AND cid=?", if (h) 1 else 0, pl, kind, cid)
    class Q(val pl: String?, val kind: String, val cat: String? = null, val text: String = "", val sort: String = "default", val fav: Boolean = false)
    private fun order(o: Q) = when (o.sort) { "added" -> "i.added DESC,i.pos"; "name" -> "i.title COLLATE NOCASE"; "rating" -> "i.rating DESC,i.pos"; "year" -> "i.year DESC,i.pos"; "num" -> "i.num"; else -> if (o.text.isNotEmpty() && o.kind != "live") "i.rating DESC,i.pos" else if (o.pl == null) "i.pl,i.pos" else "i.pos" }
    private fun where(o: Q, a: ArrayList<Any?>): String { var s = "i.kind=?"; a.add(o.kind); if (o.pl != null) { s += " AND i.pl=?"; a.add(o.pl) }; if (o.cat != null) { s += " AND i.cat=?"; a.add(o.cat) } else s += " AND $vis"; if (o.fav) s += " AND EXISTS(SELECT 1 FROM favs f WHERE f.profile='$me' AND f.key=i.key AND f.del=0)"; for (t in o.text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }) { s += " AND i.name LIKE ? ESCAPE '\\'"; a.add("%" + t.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%") }; return s }
    private fun grp(o: Q) = Conf.b("groupSimilar") && o.kind != "live"
    fun count(o: Q): Int { val a = ArrayList<Any?>(); val wh = where(o, a); return num("SELECT count(${if (grp(o)) "DISTINCT i.pl||i.gkey" else "*"}) FROM items i WHERE $wh", *a.toTypedArray()).toInt() }
    fun items(o: Q, limit: Int, offset: Int = 0): List<Item> { val a = ArrayList<Any?>(); val wh = where(o, a); val g = grp(o); return q("$sel${if (g) ",count(*)" else ""} FROM items i WHERE $wh ${if (g) "GROUP BY i.pl,i.gkey" else ""} ORDER BY ${order(o)} LIMIT $limit OFFSET $offset", *a.toTypedArray()) { item(it, if (g) it.getInt(19) else 1) }.also { if (o.kind == "live") now(it) } }
    fun favs(kind: String, pl: String? = null) = q("SELECT key FROM favs WHERE profile=? AND del=0 AND key LIKE ? ORDER BY ts DESC", me, "${pl ?: "%"}|$kind|%") { it.getString(0) }.mapNotNull { get(it) }.also { if (kind == "live") now(it) }
    fun versions(x: Item) = if (x.kind == "series") listOf(x) else q("$sel FROM items i WHERE i.pl=? AND i.kind=? AND i.gkey=(SELECT gkey FROM items WHERE key=?) ORDER BY CASE i.q WHEN '4K' THEN 0 WHEN 'FHD' THEN 1 WHEN 'HD' THEN 2 WHEN 'SD' THEN 4 ELSE 3 END,i.pos LIMIT 12", x.pl, x.kind, x.key) { item(it) }
    fun now(l: List<Item>) { val t = System.currentTimeMillis() / 1000; for (part in l.filter { it.ch.isNotEmpty() }.chunked(200)) { val m = HashMap<String, Prog>(); q("SELECT ch,start,stop,title,descr FROM epg WHERE ch IN(${part.joinToString(",") { "?" }}) AND start<=$t AND start>${t - 43200} AND stop>$t", *part.map { it.ch }.toTypedArray()) { m[it.getString(0)] = Prog(it.getLong(1), it.getLong(2), it.getString(3), it.getString(4)) }; for (x in part) x.now = m[x.ch] } }
    fun progs(ch: String, from: Long, to: Long): List<Prog> { var end = 0L; return if (ch.isEmpty()) emptyList() else q("SELECT start,stop,title,descr FROM epg WHERE ch=? AND start<? AND start>? AND stop>? ORDER BY start,rowid", ch, to, from - 86400, from) { Prog(it.getLong(0), it.getLong(1), it.getString(2), it.getString(3)) }.filter { p -> (p.start >= end - 60).also { if (it) end = p.stop } } }

    fun fav(x: Item, on: Boolean) { run("INSERT OR REPLACE INTO favs VALUES(?,?,?,?)", me, x.key, System.currentTimeMillis(), if (on) 0 else 1); x.fav = on }
    fun save(key: String, ep: String, label: String, pos: Long, dur: Long) = run("INSERT OR REPLACE INTO hist VALUES(?,?,?,?,?,?,?,0)", me, key, ep, label, pos, dur, System.currentTimeMillis())
    fun hist(key: String) = q("SELECT ep,pos,dur FROM hist WHERE profile=? AND key=? AND del=0 ORDER BY ts DESC", me, key) { Triple(it.getString(0), it.getLong(1), it.getLong(2)) }
    fun forget(key: String, ep: String? = null) = if (ep == null) run("UPDATE hist SET del=1,ts=? WHERE profile=? AND key=?", System.currentTimeMillis(), me, key) else run("UPDATE hist SET del=1,ts=? WHERE profile=? AND key=? AND ep=?", System.currentTimeMillis(), me, key, ep)
    fun continues(pl: String? = null, kind: String? = null): List<Item> = q("SELECT key,ep,label,pos,dur,max(ts) FROM hist WHERE profile=? AND del=0 AND key LIKE ? GROUP BY key ORDER BY max(ts) DESC LIMIT 60", me, "${pl ?: "%"}|${kind ?: "%"}|%") { arrayOf(it.getString(0), it.getString(1), it.getString(2), it.getLong(3), it.getLong(4)) }.mapNotNull { r -> get(r[0] as String)?.also { it.ep = r[1] as String; it.label = r[2] as String; it.pos = r[3] as Long; it.dur = r[4] as Long } }.filter { it.kind == "live" || it.dur == 0L || it.pos < it.dur * .93 }.take(30).also { now(it.filter { x -> x.kind == "live" }) }
    fun jobs() = q("SELECT id,key,ep,title,sub,logo,file,state,done,total,error FROM jobs ORDER BY ts DESC") { DlJob(it.getString(0), it.getString(1), it.getString(2), it.getString(3), it.getString(4), it.getString(5), it.getString(6), it.getString(7), it.getLong(8), it.getLong(9), it.getString(10)) }
}
