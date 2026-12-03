package tv.broadpeak.simid.app

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.AttributeSet
import android.view.View
import android.view.animation.DecelerateInterpolator
import androidx.core.content.res.ResourcesCompat
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin
import kotlin.math.sqrt

// A very large wheel centred off-screen on the left: only its right-hand rim is visible, with the channel logos
// laid out along it. spinTo() rotates the wheel so the selected channel stops at the pointer (mid-height).
class ChannelWheelView @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {

    private var channels: List<Channel> = emptyList()
    private var logos: List<Bitmap> = emptyList()
    // Position of the wheel, in channels: the channel at this position sits at the pointer
    private var position = 0f
    private var animator: ValueAnimator? = null

    private val d = resources.displayMetrics.density
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xE60A1220.toInt() }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = 0xFF00B5E6.toInt(); strokeWidth = 3 * d }
    private val innerRing = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = 0x3300B5E6; strokeWidth = 2 * d }
    private val tick = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x6600B5E6 }
    private val pointer = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF00B5E6.toInt() }
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x3300B5E6 }
    private val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val numberPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF00B5E6.toInt(); textSize = 30 * d; typeface = Typeface.DEFAULT_BOLD }
    private val namePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt(); textSize = 18 * d }
    private val src = Rect()
    private val dst = RectF()

    fun setChannels(list: List<Channel>) {
        channels = list
        logos = list.map { BitmapFactory.decodeResource(resources, it.logo) }
        invalidate()
    }

    // Rotates by the shortest way to the channel at [index], or jumps there when [animate] is false
    fun spinTo(index: Int, animate: Boolean) {
        val n = channels.size
        if (n == 0) return
        animator?.cancel()
        var delta = (index - position) % n
        if (delta > n / 2f) delta -= n
        if (delta < -n / 2f) delta += n
        if (!animate || abs(delta) < 0.001f) {
            position = ((position + delta) % n + n) % n
            invalidate()
            return
        }
        val from = position
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 380L + 140L * abs(delta).toLong()
            interpolator = DecelerateInterpolator(1.6f)
            addUpdateListener { position = from + delta * it.animatedFraction; invalidate() }
            start()
        }
    }

    override fun onDraw(canvas: Canvas) {
        val n = channels.size
        if (n == 0) return
        val h = height.toFloat()
        val radius = h * 0.9f
        val visible = 330 * d // how much of the wheel shows from the left edge
        val cx = visible - radius
        val cy = h / 2
        val step = 30f // degrees between two channels

        canvas.drawCircle(cx, cy, radius, fill)
        canvas.drawCircle(cx, cy, radius, ring)
        canvas.drawCircle(cx, cy, radius - 160 * d, innerRing)

        // Tick marks follow the rotation
        val ticksPerStep = 4
        val tickStep = step / ticksPerStep
        val rot = position * step
        val first = floor((-60f + rot) / tickStep).toInt()
        for (t in first..first + (120f / tickStep).toInt() + 1) {
            val a = Math.toRadians((t * tickStep - rot).toDouble())
            val major = t % ticksPerStep == 0
            val r1 = radius - (if (major) 22 else 14) * d
            val r2 = radius - 6 * d
            canvas.drawCircle(cx + (r2 * cos(a)).toFloat(), cy + (r2 * sin(a)).toFloat(), (if (major) 3.5f else 2f) * d, tick)
            if (major) canvas.drawCircle(cx + (r1 * cos(a)).toFloat(), cy + (r1 * sin(a)).toFloat(), 1.5f * d, tick)
        }

        // Channels (the wheel is repeated so the neighbours of the first and last channels show up)
        val itemRadius = radius - 190 * d
        for (i in 0 until n) {
            var delta = (i - position) % n
            if (delta > n / 2f) delta -= n
            if (delta < -n / 2f) delta += n
            val angle = delta * step
            if (abs(angle) > 62f) continue
            val rad = Math.toRadians(angle.toDouble())
            val x = cx + (itemRadius * cos(rad)).toFloat()
            val y = cy + (itemRadius * sin(rad)).toFloat()
            val focus = (1f - abs(delta)).coerceIn(0f, 1f)
            val size = (46 + 46 * focus) * d
            logoPaint.alpha = (110 + 145 * focus).toInt()
            if (focus > 0f) {
                halo.alpha = (focus * 60).toInt()
                canvas.drawCircle(x, y, size * 0.78f, halo)
            }
            val bmp = logos[i]
            src.set(0, 0, bmp.width, bmp.height)
            dst.set(x - size / 2, y - size / 2, x + size / 2, y + size / 2)
            canvas.drawBitmap(bmp, src, dst, logoPaint)

            if (focus > 0.05f) {
                numberPaint.alpha = (focus * 255).toInt()
                namePaint.alpha = (focus * 255).toInt()
                drawLabel(canvas, channels[i], x + size * 0.7f, y, cx, cy, radius, focus)
            }
        }

        // Pointer notch on the rim, at mid-height
        val rimX = cx + radius
        val notch = Path().apply {
            moveTo(rimX + 2 * d, cy)
            lineTo(rimX - 26 * d, cy - 16 * d)
            lineTo(rimX - 26 * d, cy + 16 * d)
            close()
        }
        canvas.drawPath(notch, pointer)
    }

    // The channel number and name, wrapped on several lines so that the block stays inside the circle,
    // [LABEL_MARGIN] away from its rim (and from the pointer notch)
    private fun drawLabel(canvas: Canvas, channel: Channel, left: Float, y: Float, cx: Float, cy: Float, radius: Float, focus: Float) {
        val margin = LABEL_MARGIN * d
        val numberHeight = numberPaint.descent() - numberPaint.ascent()
        fun roomAt(dy: Float): Float = cx + sqrt((radius * radius - dy * dy).coerceAtLeast(0f)) - margin - left
        fun layoutFor(width: Int) = StaticLayout.Builder.obtain(channel.name, 0, channel.name.length, namePaint, width)
            .setMaxLines(3).setEllipsize(TextUtils.TruncateAt.END).setAlignment(Layout.Alignment.ALIGN_NORMAL).build()

        // The circle narrows away from mid-height: size the block for its top and bottom, in two passes
        var layout = layoutFor(roomAt(abs(y - cy) + 30 * d).toInt().coerceAtLeast((MIN_LABEL_WIDTH * d).toInt()))
        val half = (numberHeight + layout.height) / 2
        val width = roomAt(abs(y - cy) + half).toInt().coerceAtLeast((MIN_LABEL_WIDTH * d).toInt())
        if (width != layout.width) layout = layoutFor(width)

        val top = y - (numberHeight + layout.height) / 2
        canvas.drawText(channel.number, left, top - numberPaint.ascent(), numberPaint)
        canvas.save()
        canvas.translate(left, top + numberHeight)
        layout.draw(canvas)
        canvas.restore()
    }

    private companion object {
        const val LABEL_MARGIN = 44f // dp
        const val MIN_LABEL_WIDTH = 60 // dp
    }
}
