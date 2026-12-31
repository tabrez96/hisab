package app.hisab

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp

@Composable
fun SignIn(model: AppModel, browse: (Uri) -> Unit, modifier: Modifier) {
    var address by rememberSaveable { mutableStateOf(model.server) }
    var editing by rememberSaveable { mutableStateOf(model.server.isEmpty()) }
    val scheme = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text("Hisab", style = type.titleLarge, fontWeight = FontWeight.Bold, color = scheme.primary)
        Text("See where your money goes without typing any of it in", style = type.headlineMedium, fontWeight = FontWeight.SemiBold)
        Example()
        Text("Your bank already emails you when you spend. Hisab reads those alerts from Gmail and adds them up. The emails are never stored.")
        if (editing) {
            OutlinedTextField(
                address, { address = it }, Modifier.fillMaxWidth(), singleLine = true,
                label = { Text("Server address") }, placeholder = { Text("https://hisab.example.com") },
                supportingText = { Text("Whoever runs your Hisab server can tell you this.") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            )
        }
        Column {
            Button({ model.startSignIn(address)?.let(browse) }, Modifier.fillMaxWidth(), enabled = !model.busy) { Text("Sign in with Google") }
            if (!editing) TextButton({ editing = true }, Modifier.align(Alignment.CenterHorizontally)) { Text("Use another server") }
        }
        Text("This only signs you in. You choose whether to connect Gmail afterwards.", style = type.bodySmall, color = scheme.onSurfaceVariant)
    }
}

/** An alert, with the parts Hisab keeps marked, and the line it becomes. */
@Composable
private fun Example() {
    val scheme = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val kept = SpanStyle(background = scheme.primaryContainer, color = scheme.onPrimaryContainer, fontWeight = FontWeight.Medium)
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().background(scheme.surfaceContainer, shape)) {
        Text(
            buildAnnotatedString {
                append("Rs.")
                withStyle(kept) { append("817.00") }
                append(" has been spent on your Credit Card ending ")
                withStyle(kept) { append("4321") }
                append(" at ")
                withStyle(kept) { append("SWIGGY FOOD") }
                append(" on ")
                withStyle(kept) { append("22-12-26") }
                append(".")
            },
            Modifier.padding(16.dp),
            color = scheme.onSurfaceVariant,
        )
        Row(Modifier.fillMaxWidth().background(scheme.primary, shape).padding(16.dp), Arrangement.SpaceBetween) {
            Column {
                Text("Swiggy", color = scheme.onPrimary, style = type.titleMedium)
                Text("22 December", color = scheme.onPrimary, style = type.bodyMedium)
            }
            Column(horizontalAlignment = Alignment.End) {
                Text("₹817.00", color = scheme.onPrimary, style = type.titleMedium)
                Text("Dining", color = scheme.onPrimary, style = type.bodyMedium)
            }
        }
    }
}
