package app.hisab

import android.net.Uri
import android.os.Looper
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private object Plain : Vault {
    override fun seal(text: String) = text
    override fun open(sealed: String) = sealed
}

private const val STATE = """{"email":"a@example.com","demo":false,"mcpUrl":"","gmail":[],"months":["2026-01"],"currencies":["AED","INR"],"categories":[],"limits":[],"countCardPayments":false,"unread":[],"chatbots":[]}"""
private const val MONTH = """{"totals":{"spent":5,"refunded":0,"net":5,"count":1,"byAccount":[],"topMerchants":[]},"categories":[]}"""
private const val PAGE = """{"total":0,"transactions":[]}"""

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppModelTest {
    private val answers = mutableMapOf("/api/state" to (200 to STATE), "/api/month" to (200 to MONTH), "/api/transactions" to (200 to PAGE))
    private val asked = CopyOnWriteArrayList<String>()
    /** While set, answers to this path wait. */
    @Volatile private var held: Pair<String, CountDownLatch>? = null
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        executor = threads
        createContext("/") { exchange ->
            asked += "${exchange.requestMethod} ${exchange.requestURI}"
            held?.let { (path, latch) -> if (exchange.requestURI.path == path) latch.await(10, TimeUnit.SECONDS) }
            val (status, body) = answers[exchange.requestURI.path] ?: (200 to "{}")
            runCatching {
                exchange.sendResponseHeaders(status, 0)
                exchange.responseBody.use { it.write(body.toByteArray()) }
            }
        }
        start()
    }
    private val session = Session(RuntimeEnvironment.getApplication(), Plain).apply { server = "http://127.0.0.1:${this@AppModelTest.server.address.port}" }

    @After fun stop() {
        held?.second?.countDown()
        server.stop(0)
        threads.shutdownNow()
    }

    private fun until(what: String, ready: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!ready()) {
            check(System.nanoTime() < end) { "Never happened: $what" }
            shadowOf(Looper.getMainLooper()).idleFor(20, TimeUnit.MILLISECONDS)
            Thread.sleep(5)
        }
    }
    private fun settle() = repeat(40) { shadowOf(Looper.getMainLooper()).idleFor(20, TimeUnit.MILLISECONDS); Thread.sleep(5) }

    private fun loaded(): AppModel {
        session.token = "token"
        return AppModel(session).also { it.reload(); until("loaded") { it.state != null && it.overview != null && it.page != null } }
    }

    @Test fun `signs in only with the answer it asked for`() {
        answers["/auth/app/token"] = 200 to """{"token":"new-token"}"""
        val address = session.server
        val model = AppModel(session)
        model.finishAuth(Uri.parse("hisab://auth?code=stolen"))
        settle()
        assertEquals(emptyList<String>(), asked)

        for (bad in listOf("", "ftp://nowhere", "https://hisab.example/some/page", "https://hisab.example?x=1", "https://hisab.example#x", "https://me@hisab.example")) {
            assertNull(bad, model.startSignIn(bad))
        }
        for (good in listOf("hisab.example", " Https://hisab.example/ ")) assertEquals("https://hisab.example/auth/app", model.startSignIn(good).toString().substringBefore('?'))
        val page = model.startSignIn("$address/")!!
        assertEquals("/auth/app", page.path)
        assertEquals(session.pending!!.challenge, page.getQueryParameter("challenge"))
        model.finishAuth(Uri.parse("hisab://auth?code=mine"))
        until("signed in") { model.signedIn && model.state != null }
        assertEquals("new-token", session.token)
        assertNull(session.pending)
    }

    @Test fun `shows nothing that arrives after signing out`() {
        val model = loaded()
        held = "/api/state" to CountDownLatch(1)
        asked.clear()
        model.reload()
        until("asked again") { "GET /api/state" in asked }
        model.signOut()
        until("signed out") { !model.signedIn }
        held!!.second.countDown()
        settle()
        assertNull(model.state)
        assertNull(model.problem)
        assertNull(session.token)
    }

    @Test fun `signs out when the server no longer knows the phone`() {
        val model = loaded()
        answers["/api/month"] = 401 to """{"error":"Sign in again"}"""
        model.reload()
        until("signed out") { !model.signedIn }
        assertEquals("Sign in again", model.message)
        assertNull(model.state)
        assertNull(session.token)
    }

    @Test fun `never shows one month's figures under another's name`() {
        val model = loaded()
        held = "/api/month" to CountDownLatch(1)
        model.showMonth("2026-01")
        assertNull(model.overview)
        held!!.second.countDown()
        until("the other month") { model.overview != null }
        assertEquals(true, asked.last { "/api/month" in it }.contains("month=2026-01"))
    }

    @Test fun `keeps saying that a part failed until that part loads`() {
        val model = loaded()
        answers["/api/month"] = 500 to """{"error":"No totals"}"""
        model.reload()
        until("the problem") { model.problem != null }
        settle()
        assertEquals("No totals", model.problem)
        assertNotNull(model.overview)
        answers["/api/month"] = 200 to MONTH
        model.reload()
        until("no problem") { model.problem == null }
    }

    @Test fun `loads again after a change that failed halfway`() {
        val model = loaded()
        answers["/api/categories/7/limit"] = 500 to """{"error":"No limit"}"""
        asked.clear()
        model.saveCategory(Category(7, "Pets", true), "Pets", mapOf("AED" to 50.0))
        until("the message") { model.message == "No limit" }
        until("loaded again") { "GET /api/state" in asked }
        assertEquals(false, model.busy)
    }
}
