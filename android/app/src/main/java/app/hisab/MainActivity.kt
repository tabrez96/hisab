package app.hisab

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory

open class HisabApp : Application() {
    open val vault: Vault = KeystoreVault()
}

class MainActivity : ComponentActivity() {
    private val model: AppModel by viewModels {
        viewModelFactory { initializer { AppModel(Session(applicationContext, (application as HisabApp).vault)) } }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // After a rotation the same link is still here, but it was already used.
        if (savedInstanceState == null) receive(intent)
        setContent { HisabTheme { HisabUi(model, ::browse) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    override fun onStart() {
        super.onStart()
        model.reload()
    }

    private fun receive(intent: Intent) {
        val link = intent.data
        // Other apps can send anything here, whatever the manifest says.
        if (link?.scheme == "hisab" && link.host == "auth") model.finishAuth(link)
    }

    private fun browse(uri: Uri) {
        try {
            CustomTabsIntent.Builder().build().launchUrl(this, uri)
        } catch (_: ActivityNotFoundException) {
            model.message = "No browser was found to open that page"
        }
    }
}
