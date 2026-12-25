// Client Vault's use of the Android Keystore. CI copies this next to
// MainActivity (see .github/workflows/build.yml).
//
// The Keystore makes an AES key that lives in the phone's secure hardware and
// can't be read out, not even by this app. The vault key is locked with it
// before the page stores it, so a copy of the app's files opens nowhere else.
package com.sotbom.clientvault

import android.app.Activity
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class DeviceKeysArgs {
  var data: String = ""
}

@TauriPlugin
class DeviceKeysPlugin(activity: Activity) : Plugin(activity) {
  private val alias = "client-vault-device-key"
  private val store: KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun existing(): SecretKey? = store.getKey(alias, null) as? SecretKey

  private fun create(): SecretKey {
    val maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    maker.init(
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build()
    )
    return maker.generateKey()
  }

  private fun answer(invoke: Invoke, work: (ByteArray) -> ByteArray) {
    try {
      val input = Base64.decode(invoke.parseArgs(DeviceKeysArgs::class.java).data, Base64.NO_WRAP)
      val out = JSObject()
      out.put("data", Base64.encodeToString(work(input), Base64.NO_WRAP))
      invoke.resolve(out)
    } catch (e: Exception) {
      invoke.reject("The phone's key store refused: " + e.javaClass.simpleName)
    }
  }

  @Command
  fun seal(invoke: Invoke) = answer(invoke) { plain ->
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, existing() ?: create())
    cipher.iv + cipher.doFinal(plain)
  }

  @Command
  fun open(invoke: Invoke) = answer(invoke) { box ->
    val key = existing() ?: throw IllegalStateException("no key")
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, box, 0, 12))
    cipher.doFinal(box, 12, box.size - 12)
  }

  @Command
  fun forget(invoke: Invoke) = answer(invoke) {
    if (store.containsAlias(alias)) store.deleteEntry(alias)
    ByteArray(0)
  }
}
