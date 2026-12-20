package com.arakawalab.ownnews

import android.app.Application
import com.arakawalab.ownnews.notify.DailyNewsWorker

class OwnNewsApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        DailyNewsWorker.ensureChannel(this)
        DailyNewsWorker.scheduleNext(this)
    }
}
