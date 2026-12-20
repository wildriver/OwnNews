package com.arakawalab.ownnews.notify

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.arakawalab.ownnews.MainActivity
import com.arakawalab.ownnews.R
import com.arakawalab.ownnews.model.AppConfig
import java.time.Duration
import java.time.ZonedDateTime
import java.time.ZoneId
import java.util.concurrent.TimeUnit

class DailyNewsWorker(
    appContext: Context,
    params: WorkerParameters,
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val hour = inputData.getInt(KEY_HOUR, -1)
        val slot = SLOTS.firstOrNull { it.hour == hour }
        if (slot != null) {
            postNotification(slot)
        }
        scheduleNext(applicationContext)
        return Result.success()
    }

    private fun postNotification(slot: NotificationSlot) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                applicationContext,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        ensureChannel(applicationContext)

        val openIntent = Intent(applicationContext, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(AppConfig.EXTRA_OPEN_URL, AppConfig.BASE_URL)
        }
        val pendingIntent = PendingIntent.getActivity(
            applicationContext,
            slot.hour,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_ownnews)
            .setContentTitle(slot.title)
            .setContentText(slot.body)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .build()

        runCatching {
            NotificationManagerCompat.from(applicationContext).notify(slot.hour, notification)
        }
    }

    data class NotificationSlot(val hour: Int, val title: String, val body: String)

    companion object {
        const val CHANNEL_ID = "ownnews_daily_news"
        private const val UNIQUE_WORK_NAME = "ownnews_daily_news_work"
        private const val KEY_HOUR = "slot_hour"
        private val TOKYO_ZONE: ZoneId = ZoneId.of("Asia/Tokyo")

        private val SLOTS = listOf(
            NotificationSlot(8, "朝のニュース", "おはようございます。今朝の世の中の動きをチェックしましょう"),
            NotificationSlot(12, "昼のニュース", "昼休みのひとときに、午前中のニュースをどうぞ"),
            NotificationSlot(15, "午後のニュース", "午後のニュースが届いています。少し息抜きしませんか"),
            NotificationSlot(18, "夕方のニュース", "今日の主要ニュースを夕方のうちにおさらいしましょう"),
            NotificationSlot(22, "夜のニュース", "一日の締めくくりに、今日のニュースを振り返りましょう"),
        )

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            val channel = NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = context.getString(R.string.notification_channel_desc)
            }
            manager.createNotificationChannel(channel)
        }

        fun scheduleNext(context: Context) {
            val now = ZonedDateTime.now(TOKYO_ZONE)
            val threshold = now.plusSeconds(30)
            var nextTarget: Pair<NotificationSlot, ZonedDateTime>? = null
            for (slot in SLOTS) {
                val candidate = now.withHour(slot.hour).withMinute(0).withSecond(0).withNano(0)
                if (candidate.isAfter(threshold)) {
                    nextTarget = slot to candidate
                    break
                }
            }
            if (nextTarget == null) {
                val firstSlot = SLOTS.first()
                val tomorrow = now.plusDays(1)
                    .withHour(firstSlot.hour)
                    .withMinute(0)
                    .withSecond(0)
                    .withNano(0)
                nextTarget = firstSlot to tomorrow
            }
            val delayMs = Duration.between(now, nextTarget.second).toMillis().coerceAtLeast(1_000L)
            val request = OneTimeWorkRequestBuilder<DailyNewsWorker>()
                .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
                .setInputData(
                    Data.Builder()
                        .putInt(KEY_HOUR, nextTarget.first.hour)
                        .build()
                )
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }
    }
}
