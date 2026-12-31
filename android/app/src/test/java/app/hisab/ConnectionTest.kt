package app.hisab

import android.content.Context
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ConnectionTest {
    /** Stands in for the phone's key store, which Robolectric does not have. */
    private class Reversing(var lost: Boolean = false) : Vault {
        override fun seal(text: String) = text.reversed()
        override fun open(sealed: String) = if (lost) error("the key is gone") else sealed.reversed()
    }

    @Test fun `keeps the sign-in sealed, and forgets it once the key is gone`() {
        val context: Context = RuntimeEnvironment.getApplication()
        val vault = Reversing()
        Session(context, vault).apply {
            token = "secret-token"
            pending = PendingAuth("login", "verifier")
        }
        val kept = context.getSharedPreferences("session", Context.MODE_PRIVATE)
        assertEquals("nekot-terces", kept.getString("token", null))
        val later = Session(context, vault)
        assertEquals("secret-token", later.token)
        assertEquals("login verifier", later.pending!!.run { "$purpose $verifier" })
        vault.lost = true
        assertNull(later.token)
        later.token = null
        assertNull(kept.getString("token", null))
    }

    @Test fun `forgets the sign-in when the server changes`() {
        val session = Session(RuntimeEnvironment.getApplication(), Reversing()).apply {
            server = "https://one.example"
            token = "secret-token"
            pending = PendingAuth("login", "verifier")
            server = "https://one.example"
        }
        assertEquals("secret-token", session.token)
        assertEquals("verifier", session.pending!!.verifier)
        session.server = "https://two.example"
        assertNull(session.token)
        assertNull(session.pending)
    }

    @Test fun `sends the sign-in only to the server it belongs to`() {
        val seen = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            seen += "${exchange.requestURI} ${exchange.requestHeaders.getFirst("Authorization")}"
            val (status, body) = when (exchange.requestURI.path) {
                "/ok" -> 200 to """{"id":1,"name":"Dining","removable":true,"added":"later"}"""
                "/moved" -> 302 to ""
                "/other" -> 200 to "<html>"
                "/list" -> 200 to "[]"
                "/refused" -> 400 to """{"error":"That name is taken"}"""
                "/silent" -> 400 to """{"error":""}"""
                "/null" -> 400 to """{"error":null}"""
                "/true" -> 400 to """{"error":true}"""
                "/number" -> 400 to """{"error":123}"""
                else -> 502 to "<html>"
            }
            exchange.responseHeaders.add("Location", "/elsewhere")
            exchange.sendResponseHeaders(status, 0)
            exchange.responseBody.use { it.write(body.toByteArray()) }
        }
        server.start()
        try {
            val api = Api("http://127.0.0.1:${server.address.port}", "secret")
            fun failure(path: String): ApiException = runBlocking { runCatching { api.post(path) } }.exceptionOrNull() as ApiException
            assertEquals(Category(1, "Dining", true), runBlocking { api.get<Category>("/ok") })
            assertEquals(302, failure("/moved").status)
            assertEquals("That name is taken", failure("/refused").message)
            val unexplained = listOf("/broken", "/silent", "/null", "/true", "/number")
            for (path in unexplained) assertEquals(path, "Something went wrong on the server. Try again.", failure(path).message)
            for (path in listOf("/other", "/list")) assertEquals(true, failure(path).message.startsWith("The server sent something"))
            val get = runBlocking { runCatching { api.get<Category>("/other") } }.exceptionOrNull() as ApiException
            assertEquals(true, get.message.startsWith("The server sent something"))
            assertEquals((listOf("/ok", "/moved", "/refused") + unexplained + listOf("/other", "/list", "/other")).map { "$it Bearer secret" }, seen)
        } finally {
            server.stop(0)
        }
        for (address in listOf("nonsense", "file:///tmp", "http://127.0.0.1:99999")) {
            val failure = runBlocking { runCatching { Api(address, null).post("/x") } }.exceptionOrNull()
            assertEquals(address, "That server address does not look right.", (failure as? ApiException)?.message)
        }
    }

    @Test fun `takes only the kind of value it asks for`() {
        val answer = body("number" to 3, "flag" to true, "text" to "x", "quotedNumber" to "3", "quotedFlag" to "true")
        assertEquals(3, answer.number("number"))
        assertEquals(true, answer.flag("flag"))
        assertEquals("x", answer.text("text"))
        assertThrows(ApiException::class.java) { answer.number("quotedNumber") }
        assertThrows(ApiException::class.java) { answer.flag("quotedFlag") }
        assertThrows(ApiException::class.java) { answer.text("number") }
    }
}
