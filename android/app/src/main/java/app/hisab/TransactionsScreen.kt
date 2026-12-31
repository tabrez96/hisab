@file:OptIn(ExperimentalMaterial3Api::class)

package app.hisab

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role

private val KINDS = mapOf("refund" to "Refund", "transfer" to "Transfer", "own_transfer" to "Between your own accounts", "card_payment" to "Card bill payment", "cash" to "Cash")

@Composable
fun TransactionsScreen(model: AppModel, state: ServerState) {
    val page = model.page
    val filter = model.filter
    var openId by remember { mutableStateOf<Long?>(null) }
    LaunchedEffect(Unit) { if (model.page == null) model.showTransactions(filter) }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item(key = "filters") { Filters(model, state) }
        if (page == null) {
            item { Box(Modifier.fillMaxWidth().padding(48.dp), Alignment.Center) { if (model.problem == null) CircularProgressIndicator() } }
            return@LazyColumn
        }
        item(key = "count") {
            val none = if (filter.isEmpty) "No ${model.currency} transactions yet" else "No ${model.currency} transactions match"
            Text(if (page.total == 0) none else "${plural(page.total, "transaction")} in ${model.currency}", Modifier.padding(horizontal = 16.dp, vertical = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
        for ((date, list) in page.transactions.groupBy { it.date }) {
            stickyHeader(key = date) {
                Surface(Modifier.fillMaxWidth()) {
                    Text(dayName(date), Modifier.padding(start = 16.dp, top = 16.dp, bottom = 6.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            items(list, key = { it.id }) { t -> TransactionRow(t) { openId = t.id } }
        }
        if (page.transactions.size < page.total) {
            item(key = "more ${page.transactions.size}") {
                LaunchedEffect(System.identityHashCode(page)) { model.loadMore() } // Each load counts, so that a retry carries on.
                Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { CircularProgressIndicator() }
            }
        }
    }
    page?.transactions?.find { it.id == openId }?.let { TransactionSheet(it, state.categories, model) { openId = null } }
}

@Composable
private fun Filters(model: AppModel, state: ServerState) {
    val filter = model.filter
    Column(Modifier.padding(horizontal = 16.dp)) {
        OutlinedTextField(
            filter.search, { model.showTransactions(filter.copy(search = it.take(100)), typing = true) }, Modifier.fillMaxWidth(),
            singleLine = true, placeholder = { Text("Merchant, category or card digits") },
            trailingIcon = { if (filter.search.isNotEmpty()) IconButton({ model.showTransactions(filter.copy(search = ""), typing = true) }) { Icon(painterResource(R.drawable.ic_close), "Clear search") } },
        )
        Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
            Choice(filter.month?.let(::monthName), "All months", model.months.map { it to monthName(it) }) { model.showTransactions(filter.copy(month = it)) }
            Choice(state.categories.find { it.id == filter.categoryId }?.name, "All categories", state.categories.map { it.id to it.name }) { model.showTransactions(filter.copy(categoryId = it)) }
            filter.account?.let { account ->
                InputChip(true, { model.showTransactions(filter.copy(account = null)) }, { Text(account.account) }, trailingIcon = { Icon(painterResource(R.drawable.ic_close), "Show all accounts") })
            }
        }
    }
}

@Composable
private fun <T> Choice(chosen: String?, all: String, options: List<Pair<T, String>>, pick: (T?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(chosen != null, { open = true }, { Text(chosen ?: all) }, trailingIcon = { Icon(painterResource(R.drawable.ic_down), null) })
        DropdownMenu(open, { open = false }) {
            DropdownMenuItem({ Text(all) }, { open = false; pick(null) })
            for ((value, name) in options) DropdownMenuItem({ Text(name) }, { open = false; pick(value) })
        }
    }
}

@Composable
private fun TransactionRow(t: Transaction, open: () -> Unit) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    val small = MaterialTheme.typography.bodySmall
    Column(Modifier.fillMaxWidth().clickable(onClickLabel = "Change", onClick = open)) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), Arrangement.spacedBy(16.dp)) {
            Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                    Text(t.merchant, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                    KINDS[t.kind]?.let { Tag(it) }
                    if (t.possibleDuplicate) Tag("Possible duplicate")
                }
                Text("${t.category} · ${t.account}", style = small, color = soft)
                Text("From alert email, not verified", style = small, color = soft)
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(money(t.amount, t.currency), style = MaterialTheme.typography.bodyLarge.tabular, fontWeight = if (t.counted) FontWeight.SemiBold else FontWeight.Normal, color = if (t.counted) MaterialTheme.colorScheme.onSurface else soft)
                if (!t.counted) Text("Not in totals", style = small, color = soft)
            }
        }
        HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
    }
}

@Composable
private fun Tag(text: String) {
    Surface(shape = RoundedCornerShape(4.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
        Text(text, Modifier.padding(horizontal = 6.dp, vertical = 1.dp), style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
private fun TransactionSheet(t: Transaction, categories: List<Category>, model: AppModel, close: () -> Unit) {
    ModalBottomSheet(close, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        TransactionDetails(t, categories, model, close)
    }
}

@Composable
fun TransactionDetails(t: Transaction, categories: List<Category>, model: AppModel, close: () -> Unit) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 32.dp), Arrangement.spacedBy(4.dp)) {
        Text(t.merchant, style = MaterialTheme.typography.titleLarge)
        Text(money(t.amount, t.currency), style = MaterialTheme.typography.headlineMedium.tabular, fontWeight = FontWeight.SemiBold)
        Text(listOfNotNull(KINDS[t.kind], dayName(t.date), t.account).joinToString(" · "), color = soft)
        Text("From alert email, not verified", color = soft)
        if (t.possibleDuplicate) Text("The bank sent the same alert twice within minutes. If you only paid once, leave this one out of your totals.", Modifier.padding(top = 8.dp))
        Row(
            Modifier.fillMaxWidth().padding(vertical = 12.dp).toggleable(t.counted, !model.busy, Role.Switch) { model.setCounted(t, it) },
            Arrangement.SpaceBetween, Alignment.CenterVertically,
        ) {
            Text("Count in totals")
            Switch(t.counted, null, enabled = !model.busy)
        }
        Text("Category", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Text("Changes every ${t.merchant} transaction, past and future.", style = MaterialTheme.typography.bodyMedium, color = soft)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (c in categories) {
                FilterChip(c.id == t.categoryId, { if (c.id != t.categoryId) { model.setCategory(t, c); close() } }, { Text(c.name) }, enabled = !model.busy)
            }
        }
    }
}
