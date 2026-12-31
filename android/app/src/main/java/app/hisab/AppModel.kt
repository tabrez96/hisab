package app.hisab

import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.referentialEqualityPolicy
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.time.YearMonth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

enum class Screen(val title: String, val icon: Int) {
    Overview("Overview", R.drawable.ic_overview),
    Transactions("Transactions", R.drawable.ic_list),
    Categories("Categories", R.drawable.ic_label),
    Settings("Settings", R.drawable.ic_settings),
}

data class Filter(val month: String? = null, val search: String = "", val categoryId: Long? = null, val account: AccountTotal? = null) {
    val isEmpty get() = this == Filter()
}

fun body(vararg fields: Pair<String, Any?>): JsonObject = JsonObject(
    fields.associate { (k, v) ->
        k to when (v) {
            is Boolean -> JsonPrimitive(v)
            is Number -> JsonPrimitive(v)
            is String -> JsonPrimitive(v)
            else -> JsonPrimitive(null as String?)
        }
    },
)

class AppModel(private val session: Session) : ViewModel() {
    var signedIn by mutableStateOf(session.token != null)
        private set
    var server by mutableStateOf(session.server)
        private set
    var state by mutableStateOf<ServerState?>(null)
        private set
    var currency by mutableStateOf(session.currency ?: "AED")
        private set
    var month by mutableStateOf(YearMonth.now().toString())
        private set
    var overview by mutableStateOf<MonthView?>(null)
        private set
    var filter by mutableStateOf(Filter())
        private set
    var page by mutableStateOf<TransactionPage?>(null, referentialEqualityPolicy()) // Even the same rows again are news to the list.
        private set
    var screen by mutableStateOf(Screen.Overview)
    var refreshing by mutableStateOf(false)
        private set
    /** Something is being sent. Stops a second tap from sending it twice. */
    var busy by mutableStateOf(false)
        private set
    private val problems = mutableStateMapOf<Part, String>()
    /** Why something on the screen could not be loaded, until it is. */
    val problem: String? get() = Part.entries.firstNotNullOfOrNull { problems[it] }
    var message by mutableStateOf<String?>(null)

    private var api = Api(session.server, session.token)
    /** Everything being loaded for the person signed in. Signing out stops it, so it cannot arrive afterwards. */
    private val loads = SupervisorJob(viewModelScope.coroutineContext.job)
    private var overviewJob: Job? = null
    private var pageJob: Job? = null
    private var watchJob: Job? = null
    private var changing: Job? = null
    /** The sign-in is being ended, so nothing more may be loaded with it. */
    private var leaving = false
    private var stateAsks = 0
    /** The latest question whose answer is on the screen, and the latest that was answered or failed. */
    private var stateShown = 0
    private var stateSettled = 0
    /** What the rows in [page] were found with. */
    private var pageFilter: Filter? = null

    val months: List<String> get() = (listOf(YearMonth.now().toString()) + state?.months.orEmpty()).distinct().sortedDescending()

    // ---------- Signing in and connecting Gmail ----------

    /** The page to open in the browser, or null if the address is no good. */
    fun startSignIn(address: String): Uri? {
        val typed = address.trim().trimEnd('/')
        val uri = Uri.parse(if ("://" in typed) typed else "https://$typed").normalizeScheme()
        val url = uri.toString()
        val schemeOk = uri.scheme == "https" || (BuildConfig.DEBUG && uri.scheme == "http")
        val plain = uri.path.isNullOrEmpty() && uri.query == null && uri.fragment == null && uri.userInfo == null
        if (!schemeOk || uri.host.isNullOrEmpty() || !plain) {
            message = "Enter the server's address, such as https://hisab.example.com"
            return null
        }
        message = null
        session.server = url
        server = url
        api = Api(url, null)
        return browserPage("login", null)
    }

    fun startGmail(email: String? = null): Uri = browserPage("gmail", email)

    private fun browserPage(purpose: String, email: String?): Uri {
        val pending = PendingAuth(purpose)
        session.pending = pending
        return Uri.parse(server + Api.withQuery("/auth/app", "purpose" to purpose, "challenge" to pending.challenge, "email" to email))
    }

    /** The browser came back with the server's answer. */
    fun finishAuth(link: Uri) {
        val pending = session.pending ?: return // Not something this app started.
        if (link.getQueryParameter("for") != pending.challenge) return // An answer to an earlier try.
        session.pending = null
        val code = link.getQueryParameter("code")
        if (code == null) {
            message = link.getQueryParameter("problem") ?: "That did not work. Try again."
            return
        }
        val answer = body("code" to code, "verifier" to pending.verifier)
        val asked = api
        viewModelScope.launch {
            while (busy) changing?.join() // The answer works only once, so it waits its turn.
            if (api !== asked) return@launch // Signed out, or signing in elsewhere, in the meantime.
            if (pending.purpose == "login") {
                act {
                    val token = asked.post("/auth/app/token", answer).text("token")
                    if (api !== asked) return@act // This server's sign-in must not go to another.
                    session.token = token
                    api = Api(server, token)
                    signedIn = true
                }
            } else if (signedIn) {
                act { message = "${asked.post("/api/gmail", answer).text("email")} connected" }
            }
        }
    }

    private fun forget() {
        loads.cancelChildren()
        session.token = null
        api = Api(server, null)
        signedIn = false
        state = null
        overview = null
        page = null
        filter = Filter()
        month = YearMonth.now().toString()
        problems.clear()
        screen = Screen.Overview
    }

    // ---------- Loading ----------

    private enum class Part { State, Overview, Page }

    private fun load(part: Part, block: suspend () -> Unit): Job = viewModelScope.launch(loads) {
        if (!signedIn || leaving) return@launch
        try {
            block()
            if (part != Part.State) problems.remove(part) // State sees to its own.
        } catch (e: ApiException) {
            currentCoroutineContext().ensureActive() // A stopped load may still fail, and must change nothing.
            if (e.status == 401 && signedIn) {
                changing?.cancel() // Its result would hide why the person has to sign in again.
                forget()
                message = e.message
            } else {
                problems[part] = e.message
            }
        }
    }

    private suspend fun loadState() {
        val ask = ++stateAsks
        val fresh: ServerState = try {
            api.get("/api/state")
        } catch (e: ApiException) {
            currentCoroutineContext().ensureActive()
            // Once a later question is settled, only being signed out still matters.
            if (ask < stateSettled && e.status != 401) return
            stateSettled = maxOf(stateSettled, ask)
            throw e
        }
        if (ask > stateSettled) {
            stateSettled = ask
            problems.remove(Part.State)
        }
        if (ask <= stateShown) return
        stateShown = ask
        state = fresh
        if (currency !in fresh.currencies) fresh.currencies.firstOrNull()?.let { currency = it }
        if (fresh.syncing != null) watchSync()
    }

    /** While alerts are being read, looks again every so often, and once more at the end. */
    private fun watchSync() {
        if (watchJob?.isActive == true) return
        watchJob = load(Part.State) {
            do {
                delay(1500)
                loadState()
            } while (state?.syncing != null)
            loadOverview()
            loadPage()
        }
    }

    /** What is on the screen stays there while newer figures load. */
    fun reload() {
        if (!signedIn) return
        load(Part.State) {
            loadState()
            loadOverview()
            loadPage()
        }
    }

    /** Pulling down also asks the server to check Gmail now. */
    fun refresh() {
        refreshing = true
        load(Part.State) {
            if (state?.gmail?.isNotEmpty() == true) api.post("/api/sync")
            loadState()
            loadOverview()
            loadPage()
        }.invokeOnCompletion { refreshing = false }
    }

    private fun loadOverview() {
        overviewJob?.cancel()
        overviewJob = load(Part.Overview) { overview = api.get("/api/month", "month" to month, "currency" to currency) }
    }

    private suspend fun fetch(offset: Int): TransactionPage = api.get(
        "/api/transactions",
        "currency" to currency, "month" to filter.month, "search" to filter.search, "categoryId" to filter.categoryId, "accountId" to filter.account?.id, "offset" to offset,
    )

    /** At least the first [count] rows, or all there are. */
    private suspend fun fetchFirst(count: Int): TransactionPage {
        val parts = coroutineScope { (0..maxOf(0, count - 1) step PAGE_SIZE).map { async { fetch(it) } }.awaitAll() }
        return TransactionPage(parts.first().total, parts.flatMap { it.transactions }.distinctBy { it.id })
    }

    /** Loads as many as are already shown, so that a change does not lose the reader's place. */
    private fun loadPage(waitMs: Long = 0) {
        val shown = page?.transactions?.size ?: 0
        pageJob?.cancel()
        pageJob = load(Part.Page) {
            delay(waitMs)
            val first = fetchFirst(shown)
            pageFilter = filter
            page = first
        }
    }

    fun loadMore() {
        val now = page ?: return
        if (pageJob?.isActive == true) return
        if (pageFilter != filter) return loadPage() // The rows are still those of an earlier search.
        if (now.transactions.size >= now.total) return
        pageJob = load(Part.Page) {
            val shown = now.transactions.size
            val more = fetch(shown)
            var next = TransactionPage(more.total, (now.transactions + more.transactions).distinctBy { it.id })
            if (next.transactions.size == shown) {
                // A newer transaction has moved the rest along, so read from the top. If that brings nothing either, stop: the list asks again whenever the page changes.
                next = fetchFirst(shown + PAGE_SIZE)
                if (next.transactions.size <= shown && next.transactions.size < next.total) throw ApiException(0, "The list changed while it was loading")
            }
            page = next
        }
    }

    fun show(currency: String) {
        this.currency = currency
        session.currency = currency
        overview = null
        page = null
        loadOverview()
        loadPage()
    }

    fun showMonth(month: String) {
        if (month == this.month) return
        this.month = month
        overview = null // Another month's figures must not stand under this one's name.
        loadOverview()
    }

    fun showTransactions(filter: Filter, typing: Boolean = false) {
        val searchOnly = typing && this.filter.copy(search = "") == filter.copy(search = "")
        this.filter = filter
        if (!searchOnly) page = null else page = page?.copy(transactions = page!!.transactions.take(PAGE_SIZE))
        screen = Screen.Transactions
        loadPage(if (searchOnly) 250 else 0)
    }

    // ---------- Changes ----------

    /** Makes one change, then loads again either way. Problems are shown as a message. [then] runs only if it worked. */
    private fun act(done: String? = null, then: () -> Unit = {}, change: suspend () -> Unit) {
        if (busy) return
        busy = true
        changing = viewModelScope.launch {
            try {
                change()
                if (done != null) message = done
                then()
                reload()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                currentCoroutineContext().ensureActive()
                if (e.status == 401 && signedIn) forget()
                message = e.message
                reload() // Part of it may have been saved.
            } finally {
                busy = false
            }
        }
    }

    fun setCategory(t: Transaction, category: Category) = act {
        val result = api.post("/api/transactions/${t.id}/category", body("categoryId" to category.id))
        val changed = result.number("changed")
        message = "${result.text("merchant")} is now ${category.name}, here and from now on. ${plural(changed, "transaction")} moved."
    }

    fun setCounted(t: Transaction, counted: Boolean) = act(if (counted) "${t.merchant} is in your totals" else "${t.merchant} is left out of your totals") {
        api.post("/api/transactions/${t.id}/counted", body("counted" to counted))
    }

    fun addCategory(name: String, then: () -> Unit = {}) = act("${name.trim()} added", then) { api.post("/api/categories", body("name" to name)) }

    /** Sends all of it, because what this phone last loaded may be out of date. */
    fun saveCategory(category: Category, name: String, limits: Map<String, Double?>, then: () -> Unit = {}) = act("${name.trim()} saved", then) {
        api.put("/api/categories/${category.id}", body("name" to name))
        for ((currency, amount) in limits) {
            api.put("/api/categories/${category.id}/limit", body("currency" to currency, "amount" to amount))
        }
        // Shown at once, or the category could be opened again with the old values and saved with them.
        stateShown = stateAsks
        state = state?.let { now ->
            now.copy(
                categories = now.categories.map { if (it.id == category.id) it.copy(name = name.trim()) else it },
                limits = now.limits.filterNot { it.categoryId == category.id && it.currency in limits } + limits.mapNotNull { (currency, amount) -> amount?.let { SetLimit(category.id, currency, it) } },
            )
        }
    }

    fun limitOf(categoryId: Long, currency: String): Double? = state?.limits?.find { it.categoryId == categoryId && it.currency == currency }?.amount

    fun removeCategory(category: Category, then: () -> Unit = {}) = act("${category.name} removed", then) { api.delete("/api/categories/${category.id}") }

    fun countCardPayments(on: Boolean) = act { api.put("/api/settings/count-card-payments", body("on" to on)) }

    fun disconnectGmail(email: String) = act {
        val revoked = api.delete("/api/gmail/${Api.encode(email)}").flag("revoked")
        message = if (revoked) "$email disconnected" else "$email disconnected here, but $NOT_REVOKED"
    }

    fun disconnectChatbot(bot: Chatbot) = act("${bot.name} disconnected") { api.delete("/api/chatbots/${Api.encode(bot.id)}") }

    /** Stops loading meanwhile, or a load may be refused and ask for a new sign-in. */
    private suspend fun <T> leave(request: suspend () -> T): T {
        leaving = true
        loads.cancelChildren()
        try { return request() } finally { leaving = false }
    }

    fun signOut() = act {
        // Signs out on this phone even if the server cannot be reached.
        try { leave { api.post("/api/logout") } } catch (_: ApiException) {}
        forget()
    }

    fun deleteAccount() = act {
        val revoked = leave { api.delete("/api/account") }.flag("revoked")
        forget()
        message = if (revoked) "Your account and all its data are deleted" else "Your data is deleted, but $NOT_REVOKED"
    }

    private companion object {
        const val PAGE_SIZE = 50
        const val NOT_REVOKED = "Google did not confirm. Remove Hisab at myaccount.google.com/connections too."
    }
}
