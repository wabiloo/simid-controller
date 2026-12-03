package tv.broadpeak.simid.app

import android.content.Context
import org.json.JSONArray

data class Channel(
    val id: String,
    val number: String,
    val name: String,
    val category: String,
    val logo: Int,
    val stream: String
) {
    companion object {
        // Channels come from assets/channels.json; "thumbnail" is the name of a drawable
        fun load(context: Context): List<Channel> {
            val json = context.assets.open("channels.json").bufferedReader().use { it.readText() }
            val array = JSONArray(json)
            return (0 until array.length()).map { i ->
                val o = array.getJSONObject(i)
                Channel(
                    id = o.getString("id"),
                    number = o.getString("number"),
                    name = o.getString("name"),
                    category = o.optString("category"),
                    logo = context.resources.getIdentifier(o.getString("thumbnail"), "drawable", context.packageName),
                    stream = o.getString("stream")
                )
            }
        }
    }
}
