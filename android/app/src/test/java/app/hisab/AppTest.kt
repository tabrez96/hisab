package app.hisab

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import java.io.File
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The phone's key store does not exist on a computer. */
class TestApp : HisabApp() {
    override val vault = object : Vault {
        override fun seal(text: String) = text
        override fun open(sealed: String) = sealed
    }
}

/** Drives the real app against a real server in demo mode, whose address is in HISAB_DEMO. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = TestApp::class, qualifiers = "w411dp-h891dp-xhdpi")
class AppTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val server = System.getenv("HISAB_DEMO").orEmpty()

    private fun waitFor(what: SemanticsMatcher) = compose.waitUntil(what.description, 15_000) { compose.onAllNodes(what, true).fetchSemanticsNodes().isNotEmpty() }
    private fun waitFor(text: String) = waitFor(hasText(text, substring = true))
    private fun tap(text: String) { waitFor(hasText(text)); compose.onAllNodesWithText(text).onLast().performClick() }

    private fun shot(name: String) {
        val dir = System.getenv("HISAB_SHOTS").orEmpty().ifEmpty { return }
        compose.waitForIdle()
        val image = compose.onAllNodes(isRoot()).onFirst().captureToImage().asAndroidBitmap()
        File(dir, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun `from first opening to the overview`() {
        assumeTrue("HISAB_DEMO is not set", server.isNotEmpty())
        val activity = Robolectric.buildActivity(MainActivity::class.java).setup()

        // Signing in: the app opens the browser, and the server's page sends it back.
        waitFor("Sign in with Google"); shot("signin")
        if (BuildConfig.SERVER.isNotEmpty()) tap("Use another server")
        waitFor("Server address")
        compose.onNode(hasSetTextAction()).performTextReplacement("ftp://nowhere"); tap("Sign in with Google")
        waitFor("Enter the server's address")
        compose.onNode(hasSetTextAction()).performTextReplacement(server); tap("Sign in with Google")
        compose.waitForIdle()
        val opened = shadowOf(RuntimeEnvironment.getApplication()).nextStartedActivity.data!!
        val link = Regex("href=\"(hisab:[^\"]+)\"").find(URL(opened.toString()).readText())!!.groupValues[1].replace("&#38;", "&")
        activity.newIntent(Intent(Intent.ACTION_VIEW, Uri.parse(link)))
        waitFor("From alert emails, not verified"); compose.waitUntil(15_000) { compose.onAllNodesWithText("Reading bank alerts", true).fetchSemanticsNodes().isEmpty() }
        // Last month, because this one may have only just begun.
        compose.onNodeWithContentDescription("Earlier month").performClick()
        waitFor("Over limit"); shot("overview-aed")

        // The two currencies are separate.
        tap("INR"); waitFor("AED spending is separate"); shot("overview-inr")
    }

    @Test fun `offers many currencies as a menu`() {
        var chosen = ""
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent { CurrencySwitch(listOf("AED", "INR", "EUR", "USD"), "AED") { chosen = it } }
        tap("AED"); shot("currencies"); tap("USD")
        compose.runOnIdle { assertEquals("USD", chosen) }
    }

    @Test fun `ignores a malformed link while signing in`() {
        val app = RuntimeEnvironment.getApplication() as TestApp
        val session = Session(app, app.vault)
        session.pending = PendingAuth("login")
        for (link in listOf("hisab:garbage", "hisab://elsewhere?problem=Fake&for=${session.pending!!.challenge}")) {
            Robolectric.buildActivity(MainActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(link))).setup()
            compose.waitForIdle()
            compose.onNodeWithText("Fake").assertDoesNotExist()
        }
        assertNotNull(session.pending)
    }

    @Test fun `ignores a sign-in link it did not ask for`() {
        val activity = Robolectric.buildActivity(MainActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse("hisab://auth?code=stolen"))).setup()
        compose.waitForIdle()
        activity.get()
        compose.onNodeWithText("Sign in with Google").assertExists()
        assertEquals(0, compose.onAllNodesWithText("Try again", true).fetchSemanticsNodes().size)
    }
}
