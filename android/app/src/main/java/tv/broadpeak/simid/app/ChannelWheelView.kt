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
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = 0xFF00B5E6.toInt(); strokeWidth = 4 * d }
    private val innerRing = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = 0x3300B5E6; strokeWidth = 2 * d }
    private val tick = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x6600B5E6 }
    private val pointer = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF00B5E6.toInt() }
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x3300B5E6 }
    private val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val numberPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF00B5E6.toInt(); textSize = 40 * d; typeface = Typeface.DEFAULT_BOLD }
    private val namePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFFFFFF.toInt(); textSize = 26 * d }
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
        val radius = h * 1.15f
        val visible = 430 * d // how much of the wheel shows from the left edge
        val cx = visible - radius
        val cy = h / 2
        val step = 38f // degrees between two channels

        canvas.drawCircle(cx, cy, radius, fill)
        canvas.drawCircle(cx, cy, radius, ring)
        canvas.drawCircle(cx, cy, radius - 230 * d, innerRing)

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
        val itemRadius = radius - 300 * d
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
            val size = (64 + 56 * focus) * d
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
                val labelX = x + size * 0.7f
                numberPaint.alpha = (focus * 255).toInt()
                namePaint.alpha = (focus * 255).toInt()
                canvas.drawText(channels[i].number, labelX, y + 4 * d, numberPaint)
                canvas.drawText(channels[i].name, labelX, y + 34 * d, namePaint)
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
}
