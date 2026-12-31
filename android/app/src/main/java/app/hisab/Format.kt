package app.hisab

import android.icu.text.NumberFormat
import android.icu.util.Currency
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs

private val INDIA = Locale.forLanguageTag("en-IN")

/** ₹1,23,456.70 or AED 1,234.50. Refunds get a minus. */
fun money(amount: Double, currency: String): String {
    val places = Currency.getInstance(currency).defaultFractionDigits
    val digits = NumberFormat.getNumberInstance(if (currency == "INR") INDIA else Locale.UK).apply {
        minimumFractionDigits = places
        maximumFractionDigits = places
    }.format(abs(amount))
    return (if (amount < 0) "−" else "") + if (currency == "INR") "₹$digits" else "$currency\u00a0$digits"
}

private val MONTH = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.UK)
private val DAY = DateTimeFormatter.ofPattern("EEE, d MMMM yyyy", Locale.UK)
private val TIME = DateTimeFormatter.ofPattern("d MMM, HH:mm", Locale.UK)

fun monthName(month: String): String = YearMonth.parse(month).format(MONTH)
fun dayName(date: String): String = LocalDate.parse(date).format(DAY)
fun dateTime(ms: Long): String = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).format(TIME)
fun plural(n: Int, one: String): String = "%,d %s".format(Locale.UK, n, if (n == 1) one else "${one}s")

/** Reads an amount as people type it. Null if it is not one. */
fun amountOrNull(text: String): Double? = text.replace(",", "").trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0 }

/** 5000 or 1250.50, without separators, for editing. */
fun plainAmount(amount: Double): String = amount.toBigDecimal().stripTrailingZeros().toPlainString()
