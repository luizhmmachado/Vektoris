package expo.modules.vektorisnotifications

import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VektorisNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VektorisNotifications")

    Function("setAppVisible") { visible: Boolean ->
      preferences().edit().putBoolean(VektorisNotificationService.KEY_APP_VISIBLE, visible).apply()
    }

    AsyncFunction("start") { wsUrl: String, workspaceName: String ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable")
      // The URL may be a newline separated list of routes (LAN, then tailnet).
      preferences().edit()
        .putString(VektorisNotificationService.KEY_WS_URL, wsUrl)
        .putString(VektorisNotificationService.KEY_WORKSPACE, workspaceName)
        .putBoolean(VektorisNotificationService.KEY_APP_VISIBLE, true)
        .apply()
      val intent = Intent(context, VektorisNotificationService::class.java).apply {
        action = VektorisNotificationService.ACTION_START
        putExtra(VektorisNotificationService.EXTRA_WS_URL, wsUrl)
        putExtra(VektorisNotificationService.EXTRA_WORKSPACE, workspaceName)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    AsyncFunction("stop") {
      val context = appContext.reactContext
      if (context != null) {
        context.stopService(Intent(context, VektorisNotificationService::class.java))
        preferences().edit()
          .remove(VektorisNotificationService.KEY_WS_URL)
          .apply()
      }
    }
  }

  private fun preferences() =
    appContext.reactContext?.getSharedPreferences(VektorisNotificationService.PREFERENCES, 0)
      ?: throw IllegalStateException("Android context is unavailable")
}
