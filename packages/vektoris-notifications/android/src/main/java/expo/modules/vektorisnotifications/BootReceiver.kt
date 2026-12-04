package expo.modules.vektorisnotifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
    val preferences = context.getSharedPreferences(VektorisNotificationService.PREFERENCES, 0)
    val wsUrl = preferences.getString(VektorisNotificationService.KEY_WS_URL, null)
    if (wsUrl.isNullOrBlank()) return
    val service = Intent(context, VektorisNotificationService::class.java).apply {
      action = VektorisNotificationService.ACTION_START
      putExtra(VektorisNotificationService.EXTRA_WS_URL, wsUrl)
    }
    runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(service)
      } else {
        context.startService(service)
      }
    }
  }
}
