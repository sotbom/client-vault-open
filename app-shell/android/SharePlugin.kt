// Hands a finished file, or a short text, to another app on the phone. CI copies this next to
// MainActivity (see scripts/android-project.sh).
//
// The page sends the file in pieces. It is kept in the app's cache only until
// the next one, and other apps get it through Android's own file sharing, for
// the one app the person picked.
package com.sotbom.clientvault

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import android.webkit.WebView
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

@InvokeArg
class ShareArgs {
  var name: String = ""
  var data: String = ""
  var first: Boolean = false
  var type: String = ""
  var to: String = ""
  var text: String = ""
}

@TauriPlugin
class SharePlugin(private val activity: Activity) : Plugin(activity) {
  // The apps with a button of their own. These are also named in the manifest,
  // or Android would not say whether they are here.
  private val known = mapOf(
    "drive" to listOf("com.google.android.apps.docs"),
    "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
    "claude" to listOf("com.anthropic.claude"),
    "chatgpt" to listOf("com.openai.chatgpt")
  )
  private val dir get() = File(activity.cacheDir, "share")

  // A file that was waiting to be saved when the app was closed doesn't stay.
  override fun load(webView: WebView) { super.load(webView); File(dir, "save.tmp").delete() }

  private fun file(name: String): File {
    require(name.isNotBlank() && name == File(name).name && name != "." && name != "..") { "name" }
    return File(dir, name)
  }
  private fun intent(type: String) = Intent(Intent.ACTION_SEND).setType(type)
  private fun takes(pkg: String, type: String) =
    activity.packageManager.queryIntentActivities(intent(type).setPackage(pkg), PackageManager.MATCH_DEFAULT_ONLY).isNotEmpty()

  // The app's own icon, as the phone shows it. So the app needs no logo files.
  private fun icon(pkg: String): String? = try {
    val side = 144; val bmp = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
    val d = activity.packageManager.getApplicationIcon(pkg); d.setBounds(0, 0, side, side); d.draw(Canvas(bmp))
    val out = ByteArrayOutputStream(); bmp.compress(Bitmap.CompressFormat.PNG, 100, out); bmp.recycle()
    Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  } catch (e: Exception) { null }

  @Command
  fun put(invoke: Invoke) {
    try {
      val a = invoke.parseArgs(ShareArgs::class.java)
      if (a.first) { dir.deleteRecursively(); dir.mkdirs() }
      FileOutputStream(file(a.name), !a.first).use { it.write(Base64.decode(a.data, Base64.NO_WRAP)) }
      invoke.resolve(JSObject())
    } catch (e: Exception) { invoke.reject("The file could not be prepared: " + e.javaClass.simpleName) }
  }

  // Writes the kept file to the place the person picked in Android's save window
  // and says how many bytes are really there. Nothing half-written is left behind.
  @Command
  fun save(invoke: Invoke) {
    val a = invoke.parseArgs(ShareArgs::class.java)
    Thread {
      val cr = activity.contentResolver; val place = Uri.parse(a.to); var opened = false; var from: File? = null
      try {
        val f = file(a.name); from = f; require(place.scheme == "content" && f.isFile) { "place" }
        val out = cr.openOutputStream(place, "wt") ?: throw IOException("closed"); opened = true
        val n = out.use { o -> f.inputStream().use { it.copyTo(o, 1 shl 16) } }
        // On the phone's own storage the size can be read back. An online drive is
        // still sending it, so there the count has to do.
        val near = (place.authority ?: "").startsWith("com.android.")
        val there = if (near) cr.openFileDescriptor(place, "r")?.use { it.statSize } ?: -1L else n
        if (n != f.length() || there != n) throw IOException("short")
        val r = JSObject(); r.put("size", n); invoke.resolve(r)
      } catch (e: Exception) {
        if (opened) try { DocumentsContract.deleteDocument(cr, place) } catch (x: Exception) { /* it stays, and the app says so */ }
        invoke.reject("The file could not be saved: " + e.javaClass.simpleName)
      } finally { from?.delete() }
    }.start()
  }

  @Command
  fun apps(invoke: Invoke) {
    val out = JSObject()
    for ((key, pkgs) in known) for (pkg in pkgs) {
      val zip = takes(pkg, "application/zip"); val text = takes(pkg, "text/plain")
      if (!zip && !text || out.has(key)) continue
      val one = JSObject(); one.put("zip", zip); one.put("text", text); one.put("pkg", pkg); icon(pkg)?.let { one.put("icon", it) }; out.put(key, one)
    }
    val all = JSObject(); all.put("apps", out); invoke.resolve(all)
  }

  @Command
  fun send(invoke: Invoke) {
    try {
      val a = invoke.parseArgs(ShareArgs::class.java)
      if (a.text.isNotEmpty()) { // only words, no file
        val t = intent("text/plain").putExtra(Intent.EXTRA_TEXT, a.text)
        val app = known[a.to]?.firstOrNull { takes(it, "text/plain") }
        activity.startActivity(if (app != null) t.setPackage(app) else Intent.createChooser(t, null))
        invoke.resolve(JSObject()); return
      }
      val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file(a.name))
      val i = intent(a.type).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, a.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      i.clipData = ClipData.newUri(activity.contentResolver, a.name, uri)
      val pkg = known[a.to]?.firstOrNull { takes(it, a.type) }
      activity.startActivity(if (pkg != null) i.setPackage(pkg) else Intent.createChooser(i, a.name))
      invoke.resolve(JSObject())
    } catch (e: Exception) { invoke.reject("The phone could not share it: " + e.javaClass.simpleName) }
  }
}
