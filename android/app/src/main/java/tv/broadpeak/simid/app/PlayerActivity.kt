package tv.broadpeak.simid.app

import android.animation.ValueAnimator
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.animation.AccelerateDecelerateInterpolator
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.net.toUri
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.ui.PlayerView
import tv.broadpeak.simid.controller.CreativeData
import tv.broadpeak.simid.controller.Dimensions
import tv.broadpeak.simid.controller.MediaState
import tv.broadpeak.simid.controller.SimidController
import tv.broadpeak.smartlib.SmartLib
import tv.broadpeak.smartlib.ad.AdBreakData
import tv.broadpeak.smartlib.ad.AdData
import tv.broadpeak.smartlib.ad.AdManager
import tv.broadpeak.smartlib.ad.simid.GenericSimidControllerApi
import tv.broadpeak.smartlib.session.streaming.StreamingSession
import tv.broadpeak.smartlib.session.streaming.StreamingSessionOptions
import java.net.URL
import java.util.concurrent.Executors

class SimidControllerAdapter : GenericSimidControllerApi() {
    override fun getSimidControllerName(): String = "LondonFtag"
}

// Full-screen zapping player. Zapping uses CH+/CH-, or the digit keys (channel number).
// Ads are out-of-band: "on-zap" a few seconds after tuning, "pause" a few seconds after the viewer pauses.
class PlayerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_CHANNEL_INDEX = "channelIndex"

        private const val TAG = "LondonFtag"

        private val DPAD_ARROWS = setOf(KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT)

        private const val ZAP_AD_DELAY_MS = 3000L
        private const val ZAP_AD_DURATION_S = 30f
        private const val ZAP_AD_TAG = "nonlinear-pairing"
        private const val PAUSE_AD_DELAY_MS = 3000L
        // The names and key code creatives recognise for Back
        private val BACK_KEY_SCRIPT = """
            (function () {
                var target = document.activeElement || document;
                var handled = false;
                ['keydown', 'keyup'].forEach(function (type) {
                    var e = new KeyboardEvent(type, { key: 'GoBack', code: 'BrowserBack', keyCode: 4, which: 4, bubbles: true, cancelable: true });
                    if (!target.dispatchEvent(e)) handled = true;
                });
                return handled;
            })()
        """.trimIndent()
        private const val PAUSE_AD_TAG = "pause-games-random"
        // SmartLib ends an out-of-band break that begins before its first position update (see nudgeAdTracking)
        private const val AD_TRACKING_NUDGE_BEFORE_MS = 500L
        private const val AD_TRACKING_NUDGE_MS = 150L

        private const val DIGIT_ENTRY_TIMEOUT_MS = 1500L
        private const val WHEEL_HOLD_MS = 2200L
        private const val RESIZE_ANIMATION_MS = 300L
    }

    private lateinit var channels: List<Channel>
    private var channelIndex = -1

    private lateinit var playerContainer: ViewGroup
    private lateinit var playerView: PlayerView
    private lateinit var zapDim: View
    private lateinit var wheel: ChannelWheelView
    private lateinit var digitEntry: TextView

    private var player: ExoPlayer? = null
    private var session: StreamingSession? = null
    private var simidControllerAdapter: SimidControllerAdapter? = null
    private val simidControllers = mutableMapOf<String, SimidController>()
    private val simidWebViews = mutableMapOf<String, WebView>()

    private val handler = Handler(Looper.getMainLooper())
    private val sessionExecutor = Executors.newSingleThreadExecutor()
    // Incremented on every tune: callbacks from a previous channel are dropped
    private var generation = 0

    private var zapAdRequest: Runnable? = null
    private var zapAdEnd: Runnable? = null
    private var activeZapAdBreak: AdBreakData? = null

    private var adTrackingNudge: Runnable? = null
    private var nudging = false

    private var pauseAdRequest: Runnable? = null
    private var activePauseAdBreak: AdBreakData? = null

    private var digits = ""
    private val commitDigits = Runnable { commitDigitEntry() }
    private val hideWheel = Runnable {
        wheel.animate().alpha(0f).translationX(-wheel.width * 0.15f).setDuration(450).start()
    }
    private var deviceId = ""

    // While a pause ad is shown, Back goes to the creative, which decides what it means (skip, an exit
    // confirmation, a step back in its game...). The app only dismisses the ad (the video stays paused) when the
    // creative did not take the key. Otherwise Back leaves the player.
    private val dismissOnBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            val adBreak = activePauseAdBreak ?: return
            val creative = simidWebViews.values.firstOrNull { it.visibility == View.VISIBLE }
            if (creative == null) {
                endPauseAd()
                return
            }
            // WebView does not pass the Android Back key to the page: send it as a DOM key event instead.
            // The script answers true when the creative consumed it (preventDefault)
            creative.evaluateJavascript(BACK_KEY_SCRIPT) { handled ->
                Log.d(TAG, "Back sent to the pause creative, handled: $handled")
                if (handled != "true" && activePauseAdBreak?.id == adBreak.id) endPauseAd()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
        setContentView(R.layout.activity_player)
        onBackPressedDispatcher.addCallback(this, dismissOnBack)

        playerContainer = findViewById(R.id.playerContainer)
        playerView = findViewById(R.id.playerView)
        zapDim = findViewById(R.id.zapDim)
        wheel = findViewById(R.id.channelWheel)
        digitEntry = findViewById(R.id.digitEntry)

        channels = Channel.load(this)
        wheel.setChannels(channels)
        deviceId = DeviceId.get(this)

        val exo = ExoPlayer.Builder(this).build()
        exo.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                Log.e(TAG, "Playback error", error)
                (generateSequence<Throwable>(error) { it.cause }.firstOrNull { it is HttpDataSource.InvalidResponseCodeException } as? HttpDataSource.InvalidResponseCodeException)
                    ?.let { Log.e(TAG, "HTTP ${it.responseCode} for ${it.dataSpec.uri}") }
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (playWhenReady) {
                    onVideoPlay()
                } else if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST && !nudging) {
                    onVideoPaused()
                }
            }
        })
        playerView.player = exo
        player = exo

        SmartLib.getInstance().init(applicationContext, "", "", URL(channels[0].stream).host)

        tune(intent.getIntExtra(EXTRA_CHANNEL_INDEX, 0).coerceIn(0, channels.size - 1))
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacksAndMessages(null)
        sessionExecutor.shutdownNow()
        generation++
        resetAds()
        session?.stopStreamingSession()
        session = null
        player?.release()
        player = null
        SmartLib.getInstance().release()
    }

    // ---- Keys ------------------------------------------------------------

    // Channel (CH+/CH-, D-pad up/down, digits) and playback keys are taken before the view hierarchy, so they also work while a creative has the focus
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // While a creative is shown, the arrows are for it alone: they go straight to its WebView (which takes the
        // focus back if it lost it), and never reach the zapping or the native focus search
        if (event.keyCode in DPAD_ARROWS) {
            val creative = simidWebViews.values.firstOrNull { it.visibility == View.VISIBLE }
            if (creative != null) {
                if (!creative.hasFocus()) creative.requestFocus()
                creative.dispatchKeyEvent(event)
                return true
            }
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val key = event.keyCode
            when {
                key == KeyEvent.KEYCODE_CHANNEL_UP || key == KeyEvent.KEYCODE_PAGE_UP -> { zap(1); return true }
                key == KeyEvent.KEYCODE_CHANNEL_DOWN || key == KeyEvent.KEYCODE_PAGE_DOWN -> { zap(-1); return true }
                // D-pad up/down zap too, unless a creative (pause ad) has the focus and handles the arrows itself
                (key == KeyEvent.KEYCODE_DPAD_UP || key == KeyEvent.KEYCODE_DPAD_DOWN) && currentFocus !is WebView -> {
                    zap(if (key == KeyEvent.KEYCODE_DPAD_DOWN) 1 else -1); return true
                }
                key in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> { onDigit(key - KeyEvent.KEYCODE_0); return true }
                key in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> { onDigit(key - KeyEvent.KEYCODE_NUMPAD_0); return true }
                key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> { togglePlayback(); return true }
                key == KeyEvent.KEYCODE_MEDIA_PLAY -> { player?.play(); return true }
                key == KeyEvent.KEYCODE_MEDIA_PAUSE -> { player?.pause(); return true }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    // OK pauses/resumes, unless a pause ad is shown: the creative has the focus then and handles it
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            togglePlayback()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun togglePlayback() {
        val p = player ?: return
        if (p.playWhenReady) p.pause() else p.play()
    }

    private fun zap(offset: Int) {
        cancelDigitEntry()
        tune((channelIndex + offset + channels.size) % channels.size)
    }

    private fun onDigit(digit: Int) {
        digits += digit
        digitEntry.text = digits
        digitEntry.visibility = View.VISIBLE
        handler.removeCallbacks(commitDigits)
        val number = digits.toInt()
        val complete = digits.length >= channels.maxOf { it.number.length } || number * 10 > channels.maxOf { it.number.toInt() }
        if (complete) commitDigitEntry() else handler.postDelayed(commitDigits, DIGIT_ENTRY_TIMEOUT_MS)
    }

    private fun commitDigitEntry() {
        val number = digits.toIntOrNull()
        cancelDigitEntry()
        val index = channels.indexOfFirst { it.number.toIntOrNull() == number }
        if (index >= 0) tune(index)
    }

    private fun cancelDigitEntry() {
        handler.removeCallbacks(commitDigits)
        digits = ""
        digitEntry.visibility = View.GONE
    }

    // ---- Tuning ----------------------------------------------------------

    @OptIn(UnstableApi::class)
    private fun tune(index: Int) {
        if (index == channelIndex) return
        val previous = channelIndex
        channelIndex = index
        val channel = channels[index]
        val gen = ++generation
        val tuneTime = SystemClock.elapsedRealtime()
        Log.d(TAG, "Tune ${channel.number} ${channel.name}")

        showZapAnimation(index, first = previous < 0)

        // Tear down the previous channel: ads, session, playback
        resetAds()
        resetPlayerSize()
        player?.stop()
        session?.stopStreamingSession()

        val sSession = SmartLib.getInstance().createStreamingSession()
        session = sSession
        val adapter = SimidControllerAdapter()
        simidControllerAdapter = adapter
        sSession.activateAdvertising()
        // Trackers are sent explicitly when the creative is shown (see showSimidWebView)
        sSession.setOption(StreamingSessionOptions.AD_TRACKERS_NON_LINEAR_AUTO_SEND, false)
        sSession.setAdEventsListener(adEventsListener(gen, sSession))
        sSession.attachPlayer(player!!)
        sSession.attachSimidController(adapter)

        val url = URL(channel.stream)
        val baseUrl = "${url.protocol}://${url.authority}${url.path}"
        sSession.setAdParameter("preroll", "0")
        sSession.setAdParameter("entity", deviceId)
        url.query?.split("&")?.filter { it.isNotEmpty() }?.forEach {
            val kv = it.split("=", limit = 2)
            sSession.setAdParameter(kv[0], kv.getOrElse(1) { "" })
        }

        sessionExecutor.execute {
            val result = try { sSession.getURL(baseUrl) } catch (e: Exception) { Log.e(TAG, "getURL failed", e); null }
            runOnUiThread {
                if (gen != generation) return@runOnUiThread
                val streamUrl = if (result != null && !result.isError) result.url else channel.stream
                play(streamUrl)
                if (channel.oobaOnZap) scheduleZapAd(gen, sSession, tuneTime)
            }
        }
    }

    @OptIn(UnstableApi::class)
    private fun play(streamUrl: String) {
        val p = player ?: return
        val item = MediaItem.Builder().setUri(streamUrl.toUri()).build()
        val dataSourceFactory: DataSource.Factory = DefaultDataSource.Factory(this)
        val source: MediaSource = if (streamUrl.contains("m3u8")) {
            HlsMediaSource.Factory(dataSourceFactory).createMediaSource(item)
        } else {
            DashMediaSource.Factory(dataSourceFactory).createMediaSource(item)
        }
        p.setMediaSource(source)
        p.prepare()
        p.playWhenReady = true
    }

    private fun resetPlayerSize() {
        (playerView.tag as? ValueAnimator)?.cancel()
        playerView.tag = null
        (playerView.layoutParams as FrameLayout.LayoutParams).apply {
            leftMargin = 0; topMargin = 0; width = ViewGroup.LayoutParams.MATCH_PARENT; height = ViewGroup.LayoutParams.MATCH_PARENT
        }
        playerView.requestLayout()
    }

    private fun showZapAnimation(index: Int, first: Boolean) {
        // Brief fade through black, and the channel wheel sliding in from the left and rotating to the new channel
        zapDim.animate().cancel()
        zapDim.alpha = 0.85f
        zapDim.animate().alpha(0f).setStartDelay(150).setDuration(600).start()

        handler.removeCallbacks(hideWheel)
        wheel.animate().cancel()
        if (wheel.alpha < 0.05f) wheel.translationX = -wheel.width * 0.15f
        wheel.animate().alpha(1f).translationX(0f).setDuration(300).start()
        wheel.spinTo(index, animate = !first)
        handler.postDelayed(hideWheel, WHEEL_HOLD_MS)
    }

    // ---- Out-of-band ads: on zap -----------------------------------------

    private fun scheduleZapAd(gen: Int, sSession: StreamingSession, tuneTime: Long) {
        val remaining = (ZAP_AD_DELAY_MS - (SystemClock.elapsedRealtime() - tuneTime)).coerceAtLeast(0)
        val request = Runnable {
            zapAdRequest = null
            if (gen != generation || session !== sSession) return@Runnable
            Log.d(TAG, "requestOutOfBandAds('on-zap')")
            try {
                sSession.requestOutOfBandAds("on-zap", ZAP_AD_DURATION_S, true, hashMapOf("ooba-tag" to ZAP_AD_TAG))
            } catch (e: Exception) {
                Log.e(TAG, "requestOutOfBandAds('on-zap') failed: ${e.cause?.message ?: e.message}")
            }
        }
        zapAdRequest = request
        handler.postDelayed(request, remaining)
        if (remaining > AD_TRACKING_NUDGE_BEFORE_MS) {
            val nudge = Runnable { adTrackingNudge = null; nudgeAdTracking(gen, sSession) }
            adTrackingNudge = nudge
            handler.postDelayed(nudge, remaining - AD_TRACKING_NUDGE_BEFORE_MS)
        }
    }

    // SmartLib only processes its first ad-tracking file at the next player position event (pause, buffering...),
    // replaying the positions since tuning. An out-of-band break that began before that is ended by the replay, since
    // those positions precede the break: an on-zap ad lasted ~2s instead of 30s. A very short pause/play, before the
    // ad is requested, makes SmartLib do that replay while no break is active.
    private fun nudgeAdTracking(gen: Int, sSession: StreamingSession) {
        val p = player ?: return
        if (gen != generation || session !== sSession || !p.playWhenReady) return
        Log.d(TAG, "Nudging SmartLib ad tracking (short pause)")
        nudging = true
        p.pause()
        handler.postDelayed({
            nudging = false
            if (gen == generation && player?.playWhenReady == false) player?.play()
        }, AD_TRACKING_NUDGE_MS)
    }

    private fun endZapAd() {
        zapAdEnd?.let { handler.removeCallbacks(it) }
        zapAdEnd = null
        val adBreak = activeZapAdBreak ?: return
        activeZapAdBreak = null
        session?.endOutOfBandAdBreak(adBreak.id)
    }

    // ---- Out-of-band ads: on pause ---------------------------------------

    private fun onVideoPaused() {
        if (session == null || activePauseAdBreak != null || player?.playbackState == Player.STATE_ENDED) return
        cancelPauseAdRequest()
        val gen = generation
        Log.d(TAG, "Video paused: requesting the pause ad in ${PAUSE_AD_DELAY_MS / 1000.0}s")
        pauseAdRequest = Runnable { requestPauseAd(gen) }.also { handler.postDelayed(it, PAUSE_AD_DELAY_MS) }
    }

    private fun requestPauseAd(gen: Int) {
        pauseAdRequest = null
        val sSession = session
        if (sSession == null || gen != generation || player?.playWhenReady == true) return
        Log.d(TAG, "requestOutOfBandAds('pause')")
        try {
            sSession.requestOutOfBandAds("pause", 0f, true, hashMapOf("ooba-tag" to PAUSE_AD_TAG))
        } catch (e: Exception) {
            Log.e(TAG, "requestOutOfBandAds('pause') failed: ${e.cause?.message ?: e.message}")
        }
    }

    private fun onVideoPlay() {
        cancelPauseAdRequest()
        endPauseAd()
    }

    private fun cancelPauseAdRequest() {
        pauseAdRequest?.let { handler.removeCallbacks(it) }
        pauseAdRequest = null
    }

    private fun endPauseAd() {
        val adBreak = activePauseAdBreak ?: return
        Log.d(TAG, "Pause ad dismissed: endOutOfBandAdBreak")
        activePauseAdBreak = null
        session?.endOutOfBandAdBreak(adBreak.id)
        dismissOnBack.isEnabled = false
        playerView.requestFocus()
    }

    // ---- Ads and SIMID ---------------------------------------------------

    private fun resetAds() {
        zapAdRequest?.let { handler.removeCallbacks(it) }
        zapAdRequest = null
        zapAdEnd?.let { handler.removeCallbacks(it) }
        zapAdEnd = null
        adTrackingNudge?.let { handler.removeCallbacks(it) }
        adTrackingNudge = null
        nudging = false
        activeZapAdBreak = null
        cancelPauseAdRequest()
        activePauseAdBreak = null
        dismissOnBack.isEnabled = false
        simidControllers.values.forEach { it.reset() }
        simidControllers.clear()
        simidWebViews.values.forEach { playerContainer.removeView(it) }
        simidWebViews.clear()
    }

    private fun adEventsListener(gen: Int, sSession: StreamingSession) = object : AdManager.AdEventsListener {
        // Ad event callbacks can be invoked off the UI thread: everything is handled there, in order,
        // and dropped when the channel changed in the meantime
        private fun ui(action: () -> Unit) = runOnUiThread { if (gen == generation && session === sSession) action() }

        override fun onPrepareAdBreak(adBreak: AdBreakData) {
            Log.d(TAG, "onPrepareAdBreak: ${adBreak.id}")
        }

        override fun onAdBreakBegin(adBreakData: AdBreakData) = ui {
            val name = adBreakData.ooba?.name
            Log.d(TAG, "onAdBreakBegin: ${adBreakData.id} $name")
            if (name == "pause") {
                activePauseAdBreak = adBreakData
                dismissOnBack.isEnabled = true
            } else if (name == "on-zap" || name == "zap") {
                activeZapAdBreak = adBreakData
                zapAdEnd?.let { handler.removeCallbacks(it) }
                zapAdEnd = Runnable { zapAdEnd = null; endZapAd() }.also { handler.postDelayed(it, (ZAP_AD_DURATION_S * 1000).toLong()) }
            }
        }

        override fun onPrepareAd(adData: AdData, adBreakData: AdBreakData) = ui {
            Log.d(TAG, "onAdPrepare: ${adData.adId}")
            if (adData.nonLinearIframeResources.isNotEmpty()) {
                val resource = adData.nonLinearIframeResources[0]
                loadSimid(adData.adId, resource.url, resource.parameters, resource.clickURL, adData.duration.toFloat() / 1000.0F)
            }
        }

        override fun onAdBegin(adData: AdData, adBreakData: AdBreakData) = ui {
            Log.d(TAG, "onAdBegin: ${adData.adId} ${adData.duration}")
            simidControllers[adData.adId]?.start()
        }

        override fun onAdSkippable(adData: AdData, adBreakData: AdBreakData, adSkippablePosition: Long, adEndPosition: Long, adBreakEndPosition: Long) {
            Log.d(TAG, "onAdSkippable: $adSkippablePosition $adEndPosition $adBreakEndPosition")
        }

        override fun onAdEnd(adData: AdData, adBreakData: AdBreakData) = ui {
            Log.d(TAG, "onAdEnd: ${adData.adId}")
            simidControllers.remove(adData.adId)?.reset()
            simidWebViews.remove(adData.adId)?.let { playerContainer.removeView(it) }
        }

        override fun onAdBreakEnd(adBreakData: AdBreakData) = ui {
            Log.d(TAG, "onAdBreakEnd: ${adBreakData.id}")
            if (activePauseAdBreak?.id == adBreakData.id) {
                activePauseAdBreak = null
                dismissOnBack.isEnabled = false
            }
            if (activeZapAdBreak?.id == adBreakData.id) {
                zapAdEnd?.let { handler.removeCallbacks(it) }
                zapAdEnd = null
                activeZapAdBreak = null
            }
        }
    }

    private fun loadSimid(adId: String, creativeUri: String, adParameters: String, clickThruUrl: String?, duration: Float) {
        // The full-screen player container is the initial creative area. The WebView lays out in dp, and so does the creative
        val density = resources.displayMetrics.density
        val playerDimensions = Dimensions(0, 0, (playerContainer.width / density).toInt(), (playerContainer.height / density).toInt())
        Log.d(TAG, "Load SIMID: $creativeUri $duration")

        val controller = SimidController(this, applicationContext, playerDimensions, playerDimensions, creativeUri, CreativeData(adParameters, clickThruUrl), duration,
            // A pause creative can be discarded by the viewer (Back = skip): it handles that itself
            adSkippable = activePauseAdBreak != null)
        controller.onMessageReceived { message -> simidControllerAdapter?.onMessageReceived(message) }
        controller.onMessageSent { message -> simidControllerAdapter?.onMessageSent(message) }
        controller.onAddSimid { webView -> addSimidWebView(adId, webView) }
        controller.onShowSimid { show -> showSimidWebView(adId, show) }
        controller.onResizeSimid { dimensions -> resizeSimid(adId, dimensions) }
        controller.onResizePlayer { dimensions -> resizePlayer(dimensions) }
        controller.onGetMediaState { getMediaState() }
        controller.onPauseMedia { runOnUiThread { player?.pause() }; true }
        controller.onPlayMedia { runOnUiThread { player?.play() }; true }
        controller.onOpenPage { uri -> Log.d(TAG, "Open page: $uri (not supported on TV, ignored)") }
        controller.onComplete { skipped -> runOnUiThread { completeAd(adId, skipped) } }
        controller.onError { messageType, errorCode, errorMessage -> Log.e(TAG, "SIMID error: $messageType $errorCode $errorMessage") }

        simidControllers[adId] = controller
        controller.load(false)
    }

    private fun getMediaState(): MediaState {
        val p = player
        return MediaState(
            "",
            (p?.currentPosition ?: 0L).toFloat() / 1000.0F,
            (p?.duration ?: 0L).toFloat() / 1000.0F,
            false,
            p?.isDeviceMuted,
            p?.playWhenReady == false,
            p?.volume,
            true
        )
    }

    private fun addSimidWebView(adId: String, webView: WebView): Boolean {
        simidWebViews[adId] = webView
        playerContainer.addView(webView)
        return true
    }

    private fun showSimidWebView(adId: String, show: Boolean) {
        val webView = simidWebViews[adId] ?: return
        runOnUiThread {
            webView.visibility = if (show) View.VISIBLE else View.GONE
            if (show) {
                // Creatives handle keys themselves (OK on their button, resume, discard...): they need the focus
                webView.isFocusable = true
                webView.requestFocus()
                session?.sendTracker("impression", adId)
                session?.sendTracker("creativeView", adId)
            }
        }
    }

    private fun resizeSimid(adId: String, dimensions: Dimensions): Boolean {
        val webView = simidWebViews[adId] ?: return false
        val density = resources.displayMetrics.density
        val x = (dimensions.x * density).toInt()
        val y = (dimensions.y * density).toInt()
        val w = (dimensions.width * density).toInt()
        val h = (dimensions.height * density).toInt()
        if (x + w > playerContainer.width + 1 || y + h > playerContainer.height + 1) return false
        runOnUiThread {
            (webView.layoutParams as ViewGroup.MarginLayoutParams).apply {
                leftMargin = x
                topMargin = y
                width = w
                height = h
            }
            webView.requestLayout()
        }
        return true
    }

    // Squeeze-back: the creative asks for the video to shrink to a rectangle (in dp), and later to go back to full screen
    private fun resizePlayer(dimensions: Dimensions): Boolean {
        Log.d(TAG, "Resize player: ${dimensions.x},${dimensions.y} ${dimensions.width}x${dimensions.height}")
        val density = resources.displayMetrics.density
        val toX = (dimensions.x * density).toInt()
        val toY = (dimensions.y * density).toInt()
        val toW = (dimensions.width * density).toInt()
        val toH = (dimensions.height * density).toInt()
        runOnUiThread {
            val lp = playerView.layoutParams as FrameLayout.LayoutParams
            val fromX = lp.leftMargin
            val fromY = lp.topMargin
            val fromW = if (lp.width > 0) lp.width else playerContainer.width
            val fromH = if (lp.height > 0) lp.height else playerContainer.height
            playerView.tag?.let { (it as ValueAnimator).cancel() }
            playerView.tag = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = RESIZE_ANIMATION_MS
                interpolator = AccelerateDecelerateInterpolator()
                addUpdateListener { va ->
                    val f = va.animatedFraction
                    lp.leftMargin = (fromX + (toX - fromX) * f).toInt()
                    lp.topMargin = (fromY + (toY - fromY) * f).toInt()
                    lp.width = (fromW + (toW - fromW) * f).toInt()
                    lp.height = (fromH + (toH - fromH) * f).toInt()
                    playerView.layoutParams = lp
                }
                start()
            }
        }
        return true
    }

    private fun completeAd(adId: String, skipped: Boolean) {
        Log.d(TAG, "Complete ad $adId, skipped: $skipped")
        // Skipping a pause ad means the viewer discarded it: close the break but stay paused
        if (skipped && activePauseAdBreak != null) endPauseAd()
    }
}
