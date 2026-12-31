package app.hisab

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Serializable data class Category(val id: Long, val name: String, val removable: Boolean)
@Serializable data class SetLimit(val categoryId: Long, val currency: String, val amount: Double)
@Serializable data class Gmail(val email: String, val status: String, val lastSyncedAt: Long? = null)
@Serializable data class Syncing(val done: Int, val total: Int)
@Serializable data class Unread(val bank: String, val mailbox: String, val messageId: String, val receivedAt: Long, val unverified: Boolean)
@Serializable data class Chatbot(val id: String, val name: String, val createdAt: Long)

@Serializable
data class ServerState(
    val email: String,
    val demo: Boolean,
    val mcpUrl: String,
    val gmail: List<Gmail>,
    val syncing: Syncing? = null,
    val months: List<String>,
    val currencies: List<String>,
    val categories: List<Category>,
    val limits: List<SetLimit>,
    val countCardPayments: Boolean,
    val unread: List<Unread>,
    val chatbots: List<Chatbot>,
)

@Serializable data class AccountTotal(val id: Long, val account: String, val net: Double)
@Serializable data class MerchantTotal(val merchant: String, val net: Double, val count: Int)
@Serializable data class CategoryTotal(val categoryId: Long, val category: String, val net: Double, val limit: Double? = null, val status: String? = null)
@Serializable data class Totals(val spent: Double, val refunded: Double, val net: Double, val count: Int, val byAccount: List<AccountTotal>, val topMerchants: List<MerchantTotal>)
@Serializable data class MonthView(val totals: Totals, val categories: List<CategoryTotal>)

@Serializable
data class Transaction(
    val id: Long,
    val date: String,
    val merchant: String,
    val amount: Double,
    val currency: String,
    val kind: String,
    val account: String,
    val categoryId: Long,
    val category: String,
    val counted: Boolean,
    val possibleDuplicate: Boolean,
)
@Serializable data class TransactionPage(val total: Int, val transactions: List<Transaction>)

/** A failure with a message that can be shown as it is. Status 0 means the server was not reached. */
class ApiException(val status: Int, override val message: String) : Exception(message)

fun JsonObject.text(name: String): String = value(name) { if (isString) content else null }
fun JsonObject.number(name: String): Int = value(name) { if (isString) null else intOrNull }
fun JsonObject.flag(name: String): Boolean = value(name) { if (isString) null else booleanOrNull }
private fun <T : Any> JsonObject.value(name: String, read: JsonPrimitive.() -> T?): T = (get(name) as? JsonPrimitive)?.read() ?: throw Api.notUnderstood()

class Api(val server: String, private val token: String?) {
    suspend inline fun <reified T> get(path: String, vararg query: Pair<String, Any?>): T = send("GET", withQuery(path, *query), null).let { read { json.decodeFromString(it) } }

    suspend fun post(path: String, body: JsonObject? = null): JsonObject = change("POST", path, body)
    suspend fun put(path: String, body: JsonObject): JsonObject = change("PUT", path, body)
    suspend fun delete(path: String): JsonObject = change("DELETE", path, null)

    private suspend fun change(method: String, path: String, body: JsonObject?): JsonObject = send(method, path, body).let { read { json.parseToJsonElement(it).jsonObject } }

    suspend fun send(method: String, path: String, body: JsonObject?): String = withContext(Dispatchers.IO) {
        val connection = try {
            val url = URL(server + path)
            if (url.port > 65535) throw IOException()
            url.openConnection() as? HttpURLConnection ?: throw IOException()
        } catch (_: IOException) {
            throw ApiException(0, "That server address does not look right.")
        }
        try {
            connection.requestMethod = method
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.instanceFollowRedirects = false // The sign-in must never follow a redirect elsewhere.
            connection.useCaches = false
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (status !in 200..299) throw ApiException(status, errorIn(text))
            text
        } catch (_: IOException) {
            throw ApiException(0, "Could not reach the server. Check your connection and try again.")
        } finally {
            connection.disconnect()
        }
    }

    private fun errorIn(text: String): String =
        runCatching { json.parseToJsonElement(text).jsonObject["error"]!!.jsonPrimitive.takeIf { it.isString && it.content.isNotBlank() }?.content }.getOrNull() ?: "Something went wrong on the server. Try again."

    companion object {
        val json = Json { ignoreUnknownKeys = true }

        /** Something other than Hisab may answer, such as a proxy's own page. */
        inline fun <T> read(parse: () -> T): T = try {
            parse()
        } catch (_: IllegalArgumentException) {
            throw notUnderstood()
        }

        fun notUnderstood() = ApiException(0, "The server sent something this app does not understand. The app or the server may need an update.")

        fun encode(value: Any): String = URLEncoder.encode(value.toString(), "UTF-8").replace("+", "%20")

        /** Leaves out anything null or blank. */
        fun withQuery(path: String, vararg query: Pair<String, Any?>): String {
            val given = query.filter { (_, v) -> v != null && v.toString().isNotBlank() }
            return if (given.isEmpty()) path else path + given.joinToString("&", "?") { (k, v) -> "$k=${encode(v!!)}" }
        }
    }
}
