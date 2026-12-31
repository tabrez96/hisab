@file:OptIn(ExperimentalMaterial3Api::class)

package app.hisab

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Composable
fun OverviewScreen(model: AppModel, state: ServerState) {
    val view = model.overview
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item { MonthPicker(model.month, model.months, model::showMonth) }
        if (view == null) {
            item { Box(Modifier.fillMaxWidth().padding(48.dp), Alignment.Center) { if (model.problem == null) CircularProgressIndicator() } }
            return@LazyColumn
        }
        val totals = view.totals
        val currency = model.currency
        item { Total(totals, currency, model.month, state) }
        if (totals.count > 0) item { TextButton({ model.showTransactions(Filter(month = model.month)) }, Modifier.padding(horizontal = 4.dp)) { Text("See ${plural(totals.count, "transaction")}") } }

        val categories = view.categories.filter { it.net != 0.0 || it.limit != null }
        section("Categories", categories) { c ->
            TotalRow(c.category, money(c.net, currency), { model.showTransactions(Filter(month = model.month, categoryId = c.categoryId)) }) {
                if (c.limit != null && c.status != null) LimitMeter(c.net, c.limit, c.status, currency)
            }
        }
        if (categories.isNotEmpty() && categories.none { it.limit != null }) item { TextButton({ model.screen = Screen.Categories }, Modifier.padding(horizontal = 4.dp)) { Text("Set a monthly limit") } }

        val topAccount = totals.byAccount.maxOfOrNull { it.net } ?: 0.0
        section("Accounts", totals.byAccount) { a ->
            TotalRow(a.account, money(a.net, currency), { model.showTransactions(Filter(month = model.month, account = a)) }) {
                if (a.net > 0) Bar((a.net / topAccount).toFloat(), 6.dp)
            }
        }
        val topMerchant = totals.topMerchants.maxOfOrNull { it.net } ?: 0.0
        section("Top merchants", totals.topMerchants) { m ->
            TotalRow(m.merchant, money(m.net, currency), { model.showTransactions(Filter(month = model.month, search = m.merchant)) }, if (m.count > 1) "${m.count} times" else null) {
                Bar((m.net / topMerchant).toFloat(), 6.dp)
            }
        }
    }
}

@Composable
private fun MonthPicker(month: String, months: List<String>, pick: (String) -> Unit) {
    val at = months.indexOf(month)
    var open by remember { mutableStateOf(false) }
    Row(Modifier.padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton({ pick(months[at + 1]) }, enabled = at in 0..<months.lastIndex) { Icon(painterResource(R.drawable.ic_back), "Earlier month") }
        Box {
            TextButton({ open = true }) {
                Text(monthName(month), style = MaterialTheme.typography.titleMedium)
                Icon(painterResource(R.drawable.ic_down), null)
            }
            DropdownMenu(open, { open = false }) {
                for (m in months) DropdownMenuItem({ Text(monthName(m)) }, { open = false; pick(m) })
            }
        }
        IconButton({ pick(months[at - 1]) }, enabled = at > 0) { Icon(painterResource(R.drawable.ic_forward), "Later month") }
    }
}

@Composable
private fun Total(totals: Totals, currency: String, month: String, state: ServerState) {
    Column(Modifier.padding(horizontal = 16.dp)) {
        Text(money(totals.net, currency), style = MaterialTheme.typography.displayMedium.tabular, fontWeight = FontWeight.SemiBold)
        val spent = when {
            totals.count == 0 -> "No $currency spending in ${monthName(month)}."
            totals.refunded > 0 -> "Spent, after ${money(totals.refunded, currency)} of refunds."
            else -> "Spent."
        }
        val others = state.currencies.filter { it != currency }.joinToString(" and ")
        Text("$spent From alert emails, not verified. $others spending is separate.", Modifier.padding(top = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun <T> LazyListScope.section(title: String, rows: List<T>, row: @Composable (T) -> Unit) {
    if (rows.isEmpty()) return
    item { SectionTitle(title) }
    items(rows) { row(it) }
}

@Composable
fun SectionTitle(title: String) {
    Text(title, Modifier.padding(start = 16.dp, end = 16.dp, top = 28.dp, bottom = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun TotalRow(name: String, amount: String, onClick: () -> Unit, note: String? = null, below: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick)) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp), Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp), Alignment.Bottom) {
                Row(Modifier.weight(1f), Arrangement.spacedBy(8.dp), Alignment.Bottom) {
                    Text(name, Modifier.weight(1f, fill = false))
                    if (note != null) Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(amount, style = MaterialTheme.typography.bodyLarge.tabular, fontWeight = FontWeight.SemiBold)
            }
            below()
        }
        HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
    }
}

@Composable
private fun Bar(share: Float, height: Dp, color: Color = MaterialTheme.colorScheme.primary, track: Color = Color.Transparent) {
    Box(Modifier.fillMaxWidth().height(height).clip(RoundedCornerShape(height / 2)).background(track)) {
        Box(Modifier.fillMaxWidth(share.coerceIn(0f, 1f)).fillMaxHeight().background(color, RoundedCornerShape(height / 2)))
    }
}

/** How close a category is to its limit, in words as well as colour. */
@Composable
private fun LimitMeter(net: Double, limit: Double, status: String, currency: String) {
    val color = when (status) {
        "over limit" -> MaterialTheme.colorScheme.error
        "near limit" -> MaterialTheme.nearLimit
        else -> MaterialTheme.colorScheme.primary
    }
    Bar((net / limit).toFloat(), 10.dp, color, MaterialTheme.colorScheme.surfaceVariant)
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
        val small = MaterialTheme.typography.bodyMedium
        when (status) {
            "over limit" -> Text("▲ Over limit", style = small, color = color, fontWeight = FontWeight.SemiBold)
            "near limit" -> Text("● Near limit", style = small, color = color, fontWeight = FontWeight.SemiBold)
            else -> Text("${maxOf(0, (net / limit * 100).toInt())}% used", style = small, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val left = limit - net
        Text(
            if (left < 0) "${money(-left, currency)} over ${money(limit, currency)}" else "${money(left, currency)} left of ${money(limit, currency)}",
            Modifier.weight(1f), style = small.tabular, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.End,
        )
    }
}

@Composable
fun ConnectGmail(connect: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), Arrangement.spacedBy(16.dp)) {
        Text("Connect the Gmail that gets your bank alerts", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        Text("Hisab will look back over the last few months of alerts, then check for new ones every few minutes. If your banks write to more than one Gmail, you can add the others in Settings.")
        Text("Google will ask you to allow reading all of your email, because it has no narrower permission. Hisab searches only for mail from the banks it supports, keeps the transactions and never stores the emails.")
        Button(connect, Modifier.fillMaxWidth()) { Text("Connect Gmail") }
    }
}
