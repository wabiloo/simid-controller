package tv.broadpeak.simid.app

import android.content.Intent
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView

// Entry point: the channel list. OK on a channel opens the full-screen player on it.
class MainActivity : AppCompatActivity() {

    private lateinit var channels: List<Channel>

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        channels = Channel.load(this)
        findViewById<RecyclerView>(R.id.channelGrid).apply {
            layoutManager = GridLayoutManager(this@MainActivity, 4)
            adapter = ChannelAdapter()
        }

        val deviceId = findViewById<TextView>(R.id.deviceId)
        deviceId.text = getString(R.string.device_id, DeviceId.get(this))
        findViewById<View>(R.id.buttonResetDeviceId).setOnClickListener {
            deviceId.text = getString(R.string.device_id, DeviceId.reset(this))
        }
    }

    private fun open(index: Int) {
        startActivity(Intent(this, PlayerActivity::class.java).putExtra(PlayerActivity.EXTRA_CHANNEL_INDEX, index))
    }

    private inner class ChannelAdapter : RecyclerView.Adapter<ChannelAdapter.Holder>() {
        inner class Holder(view: View) : RecyclerView.ViewHolder(view) {
            val logo: ImageView = view.findViewById(R.id.channelLogo)
            val number: TextView = view.findViewById(R.id.channelNumber)
            val name: TextView = view.findViewById(R.id.channelName)
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
            val view = LayoutInflater.from(parent.context).inflate(R.layout.item_channel, parent, false)
            view.setOnFocusChangeListener { v, hasFocus ->
                v.animate().scaleX(if (hasFocus) 1.08f else 1f).scaleY(if (hasFocus) 1.08f else 1f).setDuration(120).start()
            }
            return Holder(view)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            val channel = channels[position]
            holder.logo.setImageResource(channel.logo)
            holder.number.text = channel.number
            holder.name.text = channel.name
            holder.itemView.setOnClickListener { open(position) }
            if (position == 0) holder.itemView.requestFocus()
        }

        override fun getItemCount() = channels.size
    }
}
