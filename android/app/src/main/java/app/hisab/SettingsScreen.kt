package app.hisab

import android.content.ClipData
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private class Question(val title: String, val text: String, val action: String, val yes: () -> Unit)

@Composable
fun SettingsScreen(model: AppModel, state: ServerState, browse: (Uri) -> Unit) {
    var question by remember { mutableStateOf<Question?>(null) }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
        if (state.demo) Body("This is a demo with made-up transactions. Nothing here comes from a real mailbox.")

        SectionTitle("Gmail")
        if (state.gmail.isEmpty()) Body("No Gmail is connected, so no new transactions will appear.")
        for (g in state.gmail) {
            val note = when {
                g.status == "reconnect" -> "Access has ended. Reconnect to carry on."
                g.status == "error" -> "The last check failed. Hisab will try again."
                g.lastSyncedAt != null -> "Checked ${dateTime(g.lastSyncedAt)}"
                else -> "Not checked yet"
            }
            Line(g.email, note, "Disconnect", !model.busy) {
                question = Question("Disconnect ${g.email}?", "Hisab will stop reading it and give up its access at Google. Transactions already found stay.", "Disconnect") { model.disconnectGmail(g.email) }
            }
        }
        if (state.demo) Body("Gmail cannot be connected in the demo.")
        else OutlinedButton({ browse(model.startGmail()) }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { Text(if (state.gmail.isEmpty()) "Connect Gmail" else "Add another Gmail") }

        if (state.unread.isNotEmpty()) {
            SectionTitle("Alerts Hisab could not use")
            Body("These may be spending that is missing from your totals. Look for them in Gmail.")
            for (u in state.unread) {
                Line("${u.bank}, ${dateTime(u.receivedAt)}", if (u.unverified) "Gmail could not confirm that the bank sent this. Be careful with links in it." else "The wording is new to Hisab.", if (state.demo) null else "Open") {
                    browse(Uri.parse("https://mail.google.com/mail/?authuser=${Api.encode(u.mailbox)}#all/${u.messageId}"))
                }
            }
        }

        SectionTitle("Card bill payments")
        Row(
            Modifier.fillMaxWidth().toggleable(state.countCardPayments, !model.busy, Role.Switch) { model.countCardPayments(it) }.padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(16.dp), Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Count Emirates NBD card bill payments as spending")
                Small("Turn this on if the bank does not email you about each card purchase. Leave it off if it does, or that spending is counted twice.")
            }
            Switch(state.countCardPayments, null, enabled = !model.busy)
        }

        SectionTitle("Chatbots")
        Body("A chatbot that supports MCP can answer questions about your spending. It can read transactions, totals, categories and limits, and cannot change anything. What it reads goes to the company that runs it. Add this address in the chatbot’s connector settings:")
        SelectionContainer { Text(state.mcpUrl, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), fontFamily = FontFamily.Monospace) }
        OutlinedButton({ scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Hisab address", state.mcpUrl))) } }, Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) { Text("Copy address") }
        for (bot in state.chatbots) Line(bot.name, "Connected ${dateTime(bot.createdAt)}", "Disconnect", !model.busy) { model.disconnectChatbot(bot) }

        SectionTitle("Account")
        Body("Signed in as ${state.email} at ${model.server}")
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
            OutlinedButton(model::signOut, enabled = !model.busy) { Text("Sign out") }
            OutlinedButton(
                { question = Question("Delete your account?", "This wipes every transaction, category and limit, your Gmail connection and any chatbot access. It cannot be undone.", "Delete everything", model::deleteAccount) },
                enabled = !model.busy,
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) { Text("Delete account") }
        }
    }
    question?.let { q -> Confirm(q.title, q.text, q.action, { question = null }, !model.busy, q.yes) }
}

@Composable
private fun Body(text: String) = Text(text, Modifier.padding(horizontal = 16.dp, vertical = 4.dp))

@Composable
private fun Small(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Line(title: String, note: String, action: String?, enabled: Boolean = true, onAction: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Medium)
            Small(note)
        }
        if (action != null) TextButton(onAction, enabled = enabled) { Text(action) }
    }
}
