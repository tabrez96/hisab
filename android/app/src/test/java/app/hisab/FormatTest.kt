package app.hisab

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = TestApp::class)
class FormatTest {
    @Test fun `groups each currency as its country does`() {
        assertEquals("₹1,23,456.70", money(123456.7, "INR"))
        assertEquals("AED\u00a0123,456.70", money(123456.7, "AED"))
        assertEquals("−AED\u00a054.60", money(-54.6, "AED"))
    }

    @Test fun `reads amounts as people type them`() {
        assertEquals(1250.5, amountOrNull("1,250.50")!!, 0.0)
        for (bad in listOf("", "0", "-5", "abc", "NaN", "Infinity")) assertNull(bad, amountOrNull(bad))
        assertEquals("1250.5", plainAmount(1250.5))
        assertEquals("10000", plainAmount(10000.0))
    }

    @Test fun `leaves empty filters out of an address and escapes the rest`() {
        assertEquals("/a?q=caf%C3%A9%20%26%20co", Api.withQuery("/a", "month" to null, "s" to " ", "q" to "café & co"))
    }

    @Test fun `hashes the sign-in secret as the server expects`() {
        // The example in RFC 7636, appendix B.
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", PendingAuth("login", "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").challenge)
    }
}
