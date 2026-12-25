// Client Vault's Android activity. CI copies this over the MainActivity that
// `tauri android init` generates (see .github/workflows/build.yml).
//
// Android 15 draws apps edge to edge, under the status bar and under the
// back / home / recent-apps buttons. Without this, buttons at the bottom of
// the app sit under the system buttons. Here the app's content is padded by
// the system bars (and the keyboard when it is open), and the space behind
// the bars matches the app's light or dark background, following the phone.
package com.sotbom.clientvault

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    window.decorView.setBackgroundColor(Color.parseColor(if (night) "#050807" else "#ffffff"))
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
