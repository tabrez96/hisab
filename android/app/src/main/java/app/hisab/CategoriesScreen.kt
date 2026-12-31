package app.hisab

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

@Composable
fun CategoriesScreen(model: AppModel, state: ServerState) {
    var editingId by rememberSaveable { mutableStateOf<Long?>(null) }
    val editing = state.categories.find { it.id == editingId }
    if (editing != null) {
        BackHandler { editingId = null }
        EditCategory(model, state, editing) { if (editingId == editing.id) editingId = null } // Another may be open once a change is saved.
        return
    }
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = PaddingValues(bottom = 96.dp)) {
        item { Text("Tap a category to rename it or set a monthly limit. Each currency has its own limit.", Modifier.padding(16.dp), color = soft) }
        items(state.categories, key = { it.id }) { c ->
            Column(Modifier.fillMaxWidth().clickable { editingId = c.id }) {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp), Arrangement.spacedBy(2.dp)) {
                    Text(c.name, style = MaterialTheme.typography.bodyLarge)
                    val limits = state.limits.filter { it.categoryId == c.id }
                    Text(if (limits.isEmpty()) "No limit" else limits.joinToString(" and ") { money(it.amount, it.currency) } + " a month", style = MaterialTheme.typography.bodyMedium, color = soft)
                }
                HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        item(key = "add") {
            var name by rememberSaveable { mutableStateOf("") }
            Row(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                NameField("New category", name, Modifier.weight(1f)) { name = it }
                OutlinedButton({ val sent = name; model.addCategory(sent) { if (name == sent) name = "" } }, enabled = name.isNotBlank() && !model.busy) { Text("Add") }
            }
        }
    }
}

@Composable
private fun NameField(label: String, name: String, modifier: Modifier, enabled: Boolean = true, change: (String) -> Unit) {
    OutlinedTextField(name, { change(it.take(40)) }, modifier, enabled, label = { Text(label) }, singleLine = true, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
}

@Composable
private fun EditCategory(model: AppModel, state: ServerState, category: Category, close: () -> Unit) {
    var name by rememberSaveable { mutableStateOf(category.name) }
    var removing by remember { mutableStateOf(false) }
    var limits by rememberSaveable { mutableStateOf(state.currencies.associateWith { model.limitOf(category.id, it)?.let(::plainAmount).orEmpty() }) }
    val valid = name.isNotBlank() && limits.values.all { it.isBlank() || amountOrNull(it) != null }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(16.dp), Arrangement.spacedBy(16.dp)) {
        Text(category.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        NameField("Name", name, Modifier.fillMaxWidth(), !model.busy) { name = it }
        for (currency in state.currencies) {
            val typed = limits[currency].orEmpty()
            val bad = typed.isNotBlank() && amountOrNull(typed) == null
            OutlinedTextField(
                typed, { limits = limits + (currency to it) }, Modifier.fillMaxWidth(), !model.busy, singleLine = true, isError = bad,
                label = { Text("$currency limit a month") }, placeholder = { Text("No limit") },
                supportingText = if (bad) ({ Text("Enter an amount more than zero") }) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button({ model.saveCategory(category, name, limits.mapValues { amountOrNull(it.value) }, close) }, enabled = valid && !model.busy) { Text("Save") }
            TextButton(close) { Text("Cancel") }
        }
        if (category.removable) {
            TextButton({ removing = true }, enabled = !model.busy, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("Remove category") }
        }
    }
    if (removing) {
        val other = state.categories.find { !it.removable }?.name ?: "Other"
        Confirm("Remove ${category.name}?", "Its transactions move to $other, and its limits are removed.", "Remove", { removing = false }, !model.busy) { model.removeCategory(category, close) }
    }
}
