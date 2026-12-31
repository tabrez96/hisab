@file:OptIn(ExperimentalMaterial3Api::class)

package app.hisab

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
fun HisabUi(model: AppModel, browse: (Uri) -> Unit) {
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(model.message) {
        model.message?.let {
            snackbar.showSnackbar(it, withDismissAction = true, duration = if (it.length > 80) SnackbarDuration.Long else SnackbarDuration.Short)
            if (model.message == it) model.message = null
        }
    }
    if (!model.signedIn) {
        Scaffold(snackbarHost = { SnackbarHost(snackbar) }) { SignIn(model, browse, Modifier.padding(it)) }
        return
    }
    BackHandler(model.screen != Screen.Overview) { model.screen = Screen.Overview }

    val state = model.state
    val attention = state != null && (state.unread.isNotEmpty() || state.gmail.any { it.status != "ok" })
    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = { Text(model.screen.title, fontWeight = FontWeight.SemiBold) },
                actions = {
                    if (state != null && (model.screen == Screen.Overview || model.screen == Screen.Transactions)) CurrencySwitch(state.currencies, model.currency, model::show)
                },
            )
        },
        bottomBar = {
            NavigationBar {
                for (screen in Screen.entries) {
                    NavigationBarItem(
                        selected = model.screen == screen,
                        // The bar always opens the full list, not whatever was last looked up.
                        onClick = { if (screen == Screen.Transactions) model.showTransactions(Filter()) else model.screen = screen },
                        label = { Text(screen.title) },
                        icon = {
                            BadgedBox(badge = { if (screen == Screen.Settings && attention) Badge(Modifier.semantics { contentDescription = "Needs a look" }) }) {
                                Icon(painterResource(screen.icon), null)
                            }
                        },
                    )
                }
            }
        },
    ) { insets ->
        Column(Modifier.padding(insets).fillMaxSize()) {
            state?.syncing?.let { Notice(if (it.total > 0) "Reading bank alerts: ${it.done} of ${it.total}" else "Reading bank alerts") }
            if (state != null) model.problem?.let { Notice(it, "Try again", model::reload) }
            state?.gmail?.filter { it.status == "reconnect" }?.forEach { gmail ->
                Notice("Hisab can no longer read ${gmail.email}, so new spending there is missing.", "Reconnect") { browse(model.startGmail(gmail.email)) }
            }
            PullToRefreshBox(model.refreshing, model::refresh, Modifier.weight(1f)) {
                when {
                    state == null -> Centered { model.problem?.let { Text(it); Button(model::reload) { Text("Try again") } } ?: CircularProgressIndicator() }
                    model.screen == Screen.Settings -> SettingsScreen(model, state, browse)
                    model.screen == Screen.Categories -> CategoriesScreen(model, state)
                    state.gmail.isEmpty() && state.months.isEmpty() -> ConnectGmail { browse(model.startGmail()) }
                    model.screen == Screen.Overview -> OverviewScreen(model, state)
                    else -> TransactionsScreen(model, state)
                }
            }
        }
    }
}

@Composable
internal fun CurrencySwitch(currencies: List<String>, selected: String, select: (String) -> Unit) {
    // Foreign purchases add currencies, and more than three buttons leave no room for the title.
    if (currencies.size > 3) {
        var open by remember { mutableStateOf(false) }
        Box(Modifier.padding(end = 4.dp)) {
            TextButton({ open = true }) {
                Text(selected)
                Icon(painterResource(R.drawable.ic_down), "Change currency")
            }
            DropdownMenu(open, { open = false }) {
                for (currency in currencies) DropdownMenuItem({ Text(currency) }, { open = false; if (currency != selected) select(currency) })
            }
        }
        return
    }
    SingleChoiceSegmentedButtonRow(Modifier.padding(end = 12.dp)) {
        currencies.forEachIndexed { i, currency ->
            SegmentedButton(currency == selected, { if (currency != selected) select(currency) }, SegmentedButtonDefaults.itemShape(i, currencies.size), icon = {}) { Text(currency) }
        }
    }
}

@Composable
fun Notice(text: String, action: String? = null, onAction: () -> Unit = {}) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp).widthIn(max = 640.dp)) {
            Text(text, style = MaterialTheme.typography.bodyMedium)
            if (action != null) TextButton(onAction, contentPadding = PaddingValues(0.dp)) { Text(action) }
        }
    }
}

@Composable
fun Centered(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) { content() }
    }
}

@Composable
fun Confirm(title: String, text: String, action: String, close: () -> Unit, enabled: Boolean, onYes: () -> Unit) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(title) },
        text = { Text(text) },
        dismissButton = { TextButton(close) { Text("Cancel") } },
        confirmButton = { TextButton({ close(); onYes() }, enabled = enabled, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text(action) } },
    )
}
