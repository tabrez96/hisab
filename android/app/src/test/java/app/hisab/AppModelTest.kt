package app.hisab

import android.net.Uri
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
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
    private val answers = ConcurrentHashMap(mapOf("/api/state" to (200 to STATE), "/api/month" to (200 to MONTH), "/api/transactions" to (200 to PAGE)))
    private val asked = CopyOnWriteArrayList<String>()
    /** While set, answers to this path wait. */
    @Volatile private var held: Pair<String, CountDownLatch>? = null
    private val threads = Executors.newCachedThreadPool()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        executor = threads
        createContext("/") { exchange ->
            // Both are settled before the test hears of the request, so that a held answer is an old one.
            val offset = Regex("offset=\\d+").find(exchange.requestURI.query.orEmpty())?.value
            val answer = answers["${exchange.requestURI.path} $offset"] ?: answers[exchange.requestURI.path] ?: (200 to "{}")
            val hold = held
            asked += "${exchange.requestMethod} ${exchange.requestURI}"
            hold?.let { (path, latch) -> if (exchange.requestURI.path == path) latch.await(10, TimeUnit.SECONDS) }
            val (status, body) = answer
            runCatching {
                exchange.sendResponseHeaders(status, 0)
                exchange.responseBody.use { it.write(body.toByteArray()) }
            }
        }
        start()
    }
    private val session = Session(RuntimeEnvironment.getApplication(), Plain).apply { server = "http://127.0.0.1:${this@AppModelTest.server.address.port}" }

    @get:Rule val compose = createEmptyComposeRule()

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

    private fun answer(params: String = "code=mine", challenge: String = session.pending!!.challenge) = Uri.parse("hisab://auth?$params&for=$challenge")

    @Test fun `signs in only with the answer it asked for`() {
        answers["/auth/app/token"] = 200 to """{"token":"new-token"}"""
        val address = session.server
        val model = AppModel(session)
        model.finishAuth(Uri.parse("hisab://auth?code=stolen"))
        settle()
        assertEquals(emptyList<String>(), asked)

        for (bad in listOf("", "ftp://nowhere", "https://hisab.example/some/page", "https://hisab.example?x=1", "https://hisab.example#x", "https://hisab.example?", "https://hisab.example#", "https://me@hisab.example")) {
            assertNull(bad, model.startSignIn(bad))
        }
        for (good in listOf("hisab.example", " Https://hisab.example/ ")) assertEquals("https://hisab.example/auth/app", model.startSignIn(good).toString().substringBefore('?'))
        val page = model.startSignIn("$address/")!!
        assertEquals("/auth/app", page.path)
        assertEquals(session.pending!!.challenge, page.getQueryParameter("challenge"))
        model.finishAuth(answer())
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

    @Test fun `never gives one server's sign-in to another`() {
        answers["/auth/app/token"] = 200 to """{"token":"first-token"}"""
        val address = session.server
        val model = AppModel(session)
        model.startSignIn(address)
        val latch = CountDownLatch(1)
        held = "/auth/app/token" to latch
        model.finishAuth(answer())
        until("asked") { asked.any { "/auth/app/token" in it } }
        model.startSignIn(address.replace("127.0.0.1", "localhost"))
        latch.countDown()
        until("finished") { !model.busy }
        settle()
        assertEquals(false, model.signedIn)
        assertNull(session.token)
        assertEquals(1, asked.size)
    }

    @Test fun `connects Gmail once the change before it is done`() {
        answers["/api/gmail"] = 200 to """{"email":"a@example.com"}"""
        val model = loaded()
        model.startGmail()
        val latch = CountDownLatch(1)
        held = "/api/categories" to latch
        model.addCategory("Pets")
        model.finishAuth(answer())
        settle()
        assertEquals(false, asked.any { "/api/gmail" in it })
        latch.countDown()
        until("connected") { model.message == "a@example.com connected" }
    }

    @Test fun `is not signed out by a refusal meant for the sign-in before`() {
        val model = loaded()
        val latch = CountDownLatch(1)
        answers["/api/month"] = 401 to """{"error":"Sign in again"}"""
        held = "/api/month" to latch
        asked.clear()
        model.reload()
        until("asked again") { asked.any { "/api/month" in it } }
        held = null
        model.signOut()
        until("signed out") { !model.signedIn && !model.busy }
        answers["/api/month"] = 200 to MONTH
        answers["/auth/app/token"] = 200 to """{"token":"new-token"}"""
        model.startSignIn(session.server)
        model.finishAuth(answer())
        until("signed in") { model.signedIn && model.overview != null }
        latch.countDown()
        settle()
        assertEquals(true, model.signedIn)
        assertEquals("new-token", session.token)
    }

    @Test fun `keeps the newest answer when an older one comes last`() {
        val model = loaded()
        val latch = CountDownLatch(1)
        held = "/api/state" to latch
        asked.clear()
        model.reload()
        until("asked again") { "GET /api/state" in asked }
        held = null
        answers["/api/state"] = 200 to STATE.replace("2026-01", "2026-02")
        model.reload()
        until("the newer one") { model.state!!.months == listOf("2026-02") }
        latch.countDown()
        settle()
        assertEquals(listOf("2026-02"), model.state!!.months)
    }

    @Test fun `keeps an error only from the newest question`() {
        val model = loaded()
        fun askTwice(first: Pair<Int, String>, second: Pair<Int, String>, settled: () -> Boolean): CountDownLatch {
            val hold = CountDownLatch(1)
            answers["/api/state"] = first
            held = "/api/state" to hold
            asked.clear()
            model.reload()
            until("asked") { "GET /api/state" in asked }
            held = null
            answers["/api/state"] = second
            model.reload()
            until("the newer answer", settled)
            return hold
        }
        val broken = 500 to """{"error":"No state"}"""
        val newer = 200 to STATE.replace("2026-01", "2026-02")
        askTwice(broken, newer) { model.state!!.months == listOf("2026-02") }.countDown()
        settle()
        assertNull(model.problem)
        askTwice(newer, broken) { model.problem != null }.countDown()
        settle()
        assertEquals("No state", model.problem)
    }

    @Test fun `does not add a new search to the rows of the last one`() {
        fun rows(from: Int, total: Int) = """{"total":$total,"transactions":[${(from until from + 50).joinToString { """{"id":$it,"date":"2026-01-02","merchant":"M$it","amount":1,"currency":"AED","kind":"purchase","account":"Card","category":"Other","categoryId":1,"counted":true,"possibleDuplicate":false}""" }}]}"""
        answers["/api/transactions"] = 200 to rows(0, 90)
        val model = loaded()
        answers["/api/transactions"] = 500 to """{"error":"No rows"}"""
        model.showTransactions(Filter(search = "coffee"), typing = true)
        until("the problem") { model.problem == "No rows" }
        answers["/api/transactions"] = 200 to rows(200, 90)
        asked.clear()
        model.loadMore()
        until("the new rows") { model.page!!.transactions.first().id == 200L }
        assertEquals(50, model.page!!.transactions.size)
        assertEquals(true, asked.single().contains("offset=0"))
    }

    @Test fun `signs out without asking for a new sign-in`() {
        val model = loaded()
        val load = CountDownLatch(1)
        answers["/api/month"] = 401 to """{"error":"Sign in again"}"""
        held = "/api/month" to load
        asked.clear()
        model.reload()
        until("asked") { asked.any { "/api/month" in it } }
        val logout = CountDownLatch(1)
        held = "/api/logout" to logout
        model.signOut()
        until("signing out") { "POST /api/logout" in asked }
        load.countDown()
        settle()
        logout.countDown()
        until("signed out") { !model.signedIn && !model.busy }
        assertNull(model.message)
    }

    @Test fun `says so when an answer lacks what was asked for`() {
        for (answer in listOf("{}", """{"token":null}""", """{"token":{}}""")) {
            answers["/auth/app/token"] = 200 to answer
            val model = AppModel(session)
            model.startSignIn(session.server)
            model.finishAuth(answer())
            until("the message") { model.message != null }
            assertEquals(true, model.message!!.startsWith("The server sent something"))
            assertEquals(false, model.busy || model.signedIn)
        }
    }

    @Test fun `an answer to an earlier try leaves the present one alone`() {
        answers["/auth/app/token"] = 200 to """{"token":"new-token"}"""
        val model = AppModel(session)
        model.startSignIn(session.server)
        val first = session.pending!!.challenge
        model.startSignIn(session.server)
        model.finishAuth(answer("code=old", first))
        model.finishAuth(answer("problem=Cancelled", first))
        model.finishAuth(Uri.parse("hisab://auth?code=nameless"))
        settle()
        assertEquals(emptyList<String>(), asked)
        assertNull(model.message)
        model.finishAuth(answer())
        until("signed in") { model.signedIn }
    }

    @Test fun `loads nothing while signing out or afterwards`() {
        val model = loaded()
        val logout = CountDownLatch(1)
        held = "/api/logout" to logout
        asked.clear()
        model.signOut()
        until("signing out") { "POST /api/logout" in asked }
        model.refresh()
        model.show("INR")
        settle()
        logout.countDown()
        until("signed out") { !model.signedIn && !model.busy }
        model.refresh()
        settle()
        assertEquals(listOf("POST /api/logout"), asked.toList())
        assertEquals(false, model.refreshing)
        assertNull(model.problem)
    }

    @Test fun `goes on loading when the account could not be deleted`() {
        val model = loaded()
        answers["/api/account"] = 500 to """{"error":"Not deleted"}"""
        asked.clear()
        model.deleteAccount()
        until("loaded again") { model.message == "Not deleted" && asked.any { "/api/month" in it } }
        assertEquals(true, model.signedIn)
    }

    @Test fun `keeps watching a sync when an old look at it fails`() {
        val syncing = STATE.dropLast(1) + ""","syncing":{"done":1,"total":2}}"""
        answers["/api/state"] = 200 to syncing
        val model = loaded()
        val hold = CountDownLatch(1)
        answers["/api/state"] = 500 to """{"error":"Old"}"""
        held = "/api/state" to hold
        asked.clear()
        until("the watcher's look") { "GET /api/state" in asked }
        held = null
        answers["/api/state"] = 200 to syncing.replace("2026-01", "2026-02")
        model.reload()
        until("the newer answer") { model.state!!.months == listOf("2026-02") }
        hold.countDown()
        settle()
        answers["/api/state"] = 200 to STATE
        until("the end of the sync") { model.state!!.syncing == null }
        assertNull(model.problem)
    }

    @Test fun `a change does not hide why the person was signed out`() {
        val model = loaded()
        answers["/api/categories"] = 200 to "{}"
        val change = CountDownLatch(1)
        held = "/api/categories" to change
        asked.clear()
        model.addCategory("Pets")
        until("asked") { "POST /api/categories" in asked }
        held = null
        for (path in listOf("/api/state", "/api/month", "/api/transactions")) answers[path] = 401 to """{"error":"Sign in again"}"""
        model.reload()
        until("signed out") { !model.signedIn }
        change.countDown()
        until("finished") { !model.busy }
        settle()
        assertEquals("Sign in again", model.message)
    }

    /** The server's answer: these of [total] transactions. */
    private fun rows(total: Int, vararg ids: Int) = 200 to ids.joinToString(",", """{"total":$total,"transactions":[""", "]}") {
        """{"id":$it,"date":"2026-01-02","merchant":"M$it","amount":1,"currency":"AED","kind":"purchase","account":"Card","category":"Other","categoryId":1,"counted":true,"possibleDuplicate":false}"""
    }
    private fun AppModel.ids() = page?.transactions?.map { it.id.toInt() }
    private fun show(content: @Composable () -> Unit) = Robolectric.buildActivity(ComponentActivity::class.java).setup().get().setContent(content = content)
    private fun waitFor(ready: () -> Boolean) = compose.waitUntil(10_000) { compose.waitForIdle(); ready() }

    @Config(qualifiers = "w411dp-h891dp") // Tall enough to show the end of the list.
    @Test fun `the list goes on loading after a failure`() {
        answers["/api/transactions"] = rows(2, 1)
        val model = loaded()
        answers["/api/transactions"] = 500 to """{"error":"No rows"}"""
        show { TransactionsScreen(model, model.state!!) }
        waitFor { model.problem == "No rows" }
        answers["/api/transactions"] = rows(2, 1)
        answers["/api/transactions offset=1"] = rows(2, 2)
        asked.clear()
        model.reload()
        waitFor { model.ids() == listOf(1, 2) }
        settle()
        assertEquals(1, asked.count { "offset=1" in it })
    }

    @Test fun `finds the transaction that arrived while the list was being read`() {
        answers["/api/transactions"] = rows(2, 1)
        val model = loaded()
        answers["/api/transactions"] = rows(3, 3, 1, 2)
        answers["/api/transactions offset=1"] = rows(3, 1)
        model.loadMore()
        until("all three") { model.ids() == listOf(3, 1, 2) }
        assertNull(model.problem)
    }

    @Config(qualifiers = "w411dp-h891dp")
    @Test fun `does not ask for ever when no more rows come`() {
        answers["/api/transactions"] = rows(2, 1)
        val model = loaded()
        asked.clear()
        show { TransactionsScreen(model, model.state!!) }
        waitFor { model.problem != null || asked.size > 20 }
        settle(); compose.waitForIdle(); settle()
        assertEquals("The list changed while it was loading", model.problem)
        assertEquals(listOf(1), model.ids())
        assertEquals(asked.toString(), 3, asked.size)
    }

    @Test fun `keeps what was typed until a category is saved`() {
        answers["/api/state"] = 200 to STATE.replace(""""categories":[]""", """"categories":[{"id":7,"name":"Fuel","removable":true}]""")
        answers["/api/categories"] = 400 to """{"error":"Taken"}"""
        answers["/api/categories/7"] = 400 to """{"error":"Taken too"}"""
        val model = loaded()
        show { CategoriesScreen(model, model.state!!) }
        compose.onNode(hasSetTextAction()).performTextInput("Dining")
        compose.onNodeWithText("Add").performClick()
        waitFor { model.message == "Taken" && !model.busy }
        compose.onNode(hasSetTextAction()).assertTextContains("Dining")
        answers["/api/categories"] = 200 to "{}"
        compose.onNodeWithText("Add").performClick()
        waitFor { model.message == "Dining added" && !model.busy }
        compose.onNodeWithText("Dining").assertDoesNotExist()

        compose.onNodeWithText("Fuel").performClick()
        compose.onNode(hasSetTextAction() and hasText("Name")).performTextReplacement("Petrol")
        compose.onNodeWithText("Save").performClick()
        waitFor { model.message == "Taken too" && !model.busy }
        compose.onNodeWithText("Petrol").assertExists()
        answers["/api/categories/7"] = 200 to "{}"
        val save = CountDownLatch(1)
        held = "/api/categories/7" to save
        compose.onNodeWithText("Save").performClick()
        waitFor { model.busy }
        val fields = compose.onAllNodes(hasSetTextAction() or hasText("limit a month", substring = true) or hasText("Petrol"))
        assertEquals(3, fields.fetchSemanticsNodes().size) // The name and two limits: nothing typed now could be saved.
        repeat(3) { fields[it].assertIsNotEnabled() }
        save.countDown()
        waitFor { model.message == "Petrol saved" && !model.busy }
        compose.onNodeWithText("Save").assertDoesNotExist()
    }

    @Test fun `offers no second change while one is being sent`() {
        answers["/api/state"] = 200 to STATE.replace(""""chatbots":[]""", """"chatbots":[{"id":"b","name":"Bot","createdAt":0}]""")
            .replace(""""gmail":[]""", """"gmail":[{"email":"a@example.com","status":"ok","lastSyncedAt":null}]""")
        val model = loaded()
        show { SettingsScreen(model, model.state!!) {} }
        val change = CountDownLatch(1)
        held = "/api/settings/count-card-payments" to change
        val buttons = listOf("Disconnect", "Sign out", "Delete account")
        fun nodes() = buttons.flatMap { b -> compose.onAllNodesWithText(b).let { all -> List(all.fetchSemanticsNodes().size) { all[it] } } }
        assertEquals(4, nodes().size)
        nodes().forEach { it.assertIsEnabled() }
        compose.onNodeWithText("Delete account").performScrollTo().performClick()
        compose.onNodeWithText("Delete everything").assertIsEnabled()
        model.countCardPayments(true)
        waitFor { model.busy }
        nodes().forEach { it.assertIsNotEnabled() }
        compose.onNodeWithText("Delete everything").assertIsNotEnabled()
        change.countDown()
        waitFor { !model.busy }
        nodes().forEach { it.assertIsEnabled() }
    }

    @Test fun `saves a limit even if it equals the one last loaded`() {
        answers["/api/state"] = 200 to STATE.replace(""""limits":[]""", """"limits":[{"categoryId":7,"currency":"AED","amount":50}]""")
        val model = loaded()
        assertEquals(50.0, model.limitOf(7, "AED")!!, 0.0)
        asked.clear()
        model.saveCategory(Category(7, "Pets", true), "Pets", mapOf("AED" to 50.0))
        until("saved") { model.message == "Pets saved" }
        assertEquals(listOf("PUT /api/categories/7", "PUT /api/categories/7/limit"), asked.filter { "GET" !in it })
    }

    @Test fun `shows a saved category before the server is asked again`() {
        fun state(name: String, limit: Int) = 200 to STATE.replace(""""categories":[]""", """"categories":[{"id":7,"name":"$name","removable":true}]""")
            .replace(""""limits":[]""", """"limits":[{"categoryId":7,"currency":"AED","amount":$limit},{"categoryId":7,"currency":"INR","amount":9}]""")
        answers["/api/state"] = state("Pets", 50)
        val model = loaded()
        val old = CountDownLatch(1)
        held = "/api/state" to old
        asked.clear()
        model.reload()
        until("asked before the change") { "GET /api/state" in asked }
        val new = CountDownLatch(1)
        held = "/api/state" to new
        answers["/api/state"] = state("Animals", 100)
        fun saved() = assertEquals(listOf("Animals", 100.0, null), listOf(model.state!!.categories.single().name, model.limitOf(7, "AED"), model.limitOf(7, "INR")))
        model.saveCategory(model.state!!.categories.single(), " Animals ", mapOf("AED" to 100.0, "INR" to null)) { saved() }
        until("saved") { model.message == "Animals saved" && !model.busy }
        saved()
        old.countDown() // An answer from before the change must not undo it.
        settle()
        saved()
        new.countDown()
        until("the new answer") { model.limitOf(7, "INR") == 9.0 }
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
