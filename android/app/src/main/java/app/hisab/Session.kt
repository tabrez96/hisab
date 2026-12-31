package app.hisab

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Encrypts what the app keeps. The real one uses a key that cannot leave the phone. */
interface Vault {
    fun seal(text: String): String
    fun open(sealed: String): String
}

class KeystoreVault : Vault {
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
        store.getKey(ALIAS, null) as SecretKey? ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    override fun seal(text: String): String {
        val cipher = Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, key) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    override fun open(sealed: String): String {
        val bytes = Base64.decode(sealed, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(MODE).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12)) }
        return String(cipher.doFinal(bytes, 12, bytes.size - 12))
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val ALIAS = "session"
        const val MODE = "AES/GCM/NoPadding"
    }
}

/** What stays on the phone: which server, the sign-in, and the last currency looked at. No transactions. */
class Session(context: Context, private val vault: Vault) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    var server: String
        get() = prefs.getString("server", null) ?: BuildConfig.SERVER
        set(value) = prefs.edit(commit = true) {
            // A sign-in belongs to the server that gave it, and must never be sent to another.
            if (value != server) remove("token").remove("pending")
            putString("server", value)
        }
    var currency: String?
        get() = prefs.getString("currency", null)
        set(value) = prefs.edit { putString("currency", value) }
    var token: String?
        get() = secret("token")
        set(value) = keep("token", value)

    /** Kept while the browser is open, because Android may close the app meanwhile. */
    var pending: PendingAuth?
        get() = secret("pending")?.split(' ')?.let { PendingAuth(it[0], it[1]) }
        set(value) = keep("pending", value?.let { "${it.purpose} ${it.verifier}" })

    // Unreadable means the key is gone, so signing in again is the only way on.
    private fun secret(name: String): String? = prefs.getString(name, null)?.let { runCatching { vault.open(it) }.getOrNull() }
    private fun keep(name: String, value: String?) = prefs.edit(commit = true) { if (value == null) remove(name) else putString(name, vault.seal(value)) }
}

/** The secret behind one trip to the browser. The server answers only whoever holds it. */
class PendingAuth(val purpose: String, val verifier: String = random()) {
    val challenge: String get() = encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

    private companion object {
        fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        fun random(): String = encode(ByteArray(32).also { SecureRandom().nextBytes(it) })
    }
}
