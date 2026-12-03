package tv.broadpeak.simid.app

import android.content.Context
import java.security.SecureRandom

// Persistent per-install id, sent as the "entity" ad parameter
object DeviceId {
    private const val PREFS = "london_ftag"
    private const val KEY = "deviceId"
    private const val LENGTH = 8
    private const val ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"

    fun get(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return prefs.getString(KEY, null) ?: generate().also { prefs.edit().putString(KEY, it).apply() }
    }

    fun reset(context: Context): String {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).apply()
        return get(context)
    }

    private fun generate(): String {
        val random = SecureRandom()
        return (1..LENGTH).map { ALPHABET[random.nextInt(ALPHABET.length)] }.joinToString("")
    }
}
