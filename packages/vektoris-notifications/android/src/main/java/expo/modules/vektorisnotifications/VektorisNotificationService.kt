package expo.modules.vektorisnotifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Collections
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

class VektorisNotificationService : Service() {
  companion object {
    const val ACTION_START = "dev.vektoris.notifications.START"
    const val ACTION_STOP = "dev.vektoris.notifications.STOP"
    const val EXTRA_WS_URL = "wsUrl"
    const val EXTRA_WORKSPACE = "workspace"
    const val PREFERENCES = "vektoris_notifications"
    const val KEY_WS_URL = "ws_url"
    const val KEY_WORKSPACE = "workspace"
    const val KEY_APP_VISIBLE = "app_visible"

    private const val CHANNEL_ONGOING = "vektoris_connection"
    private const val CHANNEL_COMPLETE = "vektoris_ai_complete"
    private const val ONGOING_ID = 41001
    private const val COMPLETE_ID_BASE = 41100
  }

  private val handler = Handler(Looper.getMainLooper())
  private val notifiedIds = Collections.synchronizedSet(LinkedHashSet<String>())
  private val client = OkHttpClient.Builder()
    .pingInterval(25, TimeUnit.SECONDS)
    .retryOnConnectionFailure(true)
    .build()

  private var socket: WebSocket? = null
  private var stopped = false
  private var reconnectAttempt = 0
  private var candidateIndex = 0
  private var connectionLabel = "Conectando…"

  private val reconnectRunnable = Runnable {
    if (!stopped) connect()
  }

  override fun onCreate() {
    super.onCreate()
    createChannels()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      shutdown()
      return START_NOT_STICKY
    }
    if (intent != null) {
      intent.getStringExtra(EXTRA_WS_URL)?.takeIf { it.isNotBlank() }?.let {
        preferences().edit().putString(KEY_WS_URL, it).apply()
        // The caller orders the routes with the one that just worked first.
        candidateIndex = 0
      }
      intent.getStringExtra(EXTRA_WORKSPACE)?.let {
        preferences().edit().putString(KEY_WORKSPACE, it).apply()
      }
    }
    val url = preferences().getString(KEY_WS_URL, null)
    if (url.isNullOrBlank()) {
      stopSelf()
      return START_NOT_STICKY
    }
    stopped = false
    startForeground(ONGOING_ID, ongoingNotification("Conectando ao desktop…"))
    connect()
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    stopped = true
    handler.removeCallbacks(reconnectRunnable)
    socket?.close(1000, "service stopped")
    socket = null
    client.connectionPool.evictAll()
    super.onDestroy()
  }

  /** Newline separated candidates: the last working route, the LAN address, then the tailnet. */
  private fun candidateUrls(): List<String> =
    preferences().getString(KEY_WS_URL, null)
      ?.split('\n')
      ?.map { it.trim() }
      ?.filter { it.isNotEmpty() }
      .orEmpty()

  private fun connect() {
    if (stopped) return
    val urls = candidateUrls()
    if (urls.isEmpty()) {
      stopSelf()
      return
    }
    val url = urls[candidateIndex % urls.size]
    socket?.cancel()
    val request = Request.Builder().url(url).build()
    socket = client.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (socket !== webSocket) return
        reconnectAttempt = 0
        updateOngoing("Conectado ao desktop")
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (socket !== webSocket) return
        handleEvent(text)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (socket === webSocket) {
          socket = null
          candidateIndex += 1
          scheduleReconnect()
        }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (socket === webSocket) {
          socket = null
          candidateIndex += 1
          scheduleReconnect()
        }
      }
    })
  }

  private fun scheduleReconnect() {
    if (stopped) return
    reconnectAttempt += 1
    val delay = minOf(60_000L, 3_000L * reconnectAttempt)
    updateOngoing("Reconectando ao desktop…")
    handler.removeCallbacks(reconnectRunnable)
    handler.postDelayed(reconnectRunnable, delay)
  }

  private fun handleEvent(raw: String) {
    val event = runCatching { JSONObject(raw) }.getOrNull() ?: return
    if (event.optString("type") != "chat_message") return
    val message = event.optJSONObject("message") ?: return
    if (message.optString("role") != "assistant") return
    val toolCalls = message.optJSONArray("toolCalls")
    if (toolCalls != null && toolCalls.length() > 0) return
    if (preferences().getBoolean(KEY_APP_VISIBLE, false)) return
    if (message.isNull("content")) return
    val content = message.optString("content", "").trim()
    if (content.isEmpty()) return
    val messageId = message.optString("id", "")
    if (messageId.isNotEmpty() && !notifiedIds.add(messageId)) return
    if (notifiedIds.size > 60) {
      val iterator = notifiedIds.iterator()
      if (iterator.hasNext()) {
        iterator.next()
        iterator.remove()
      }
    }
    val provider = message.optString("providerId", "").trim().ifEmpty { "IA" }
    val workspace = preferences().getString(KEY_WORKSPACE, null).orEmpty()
    postCompletion(messageId, provider, content, workspace)
  }

  private fun postCompletion(messageId: String, provider: String, content: String, workspace: String) {
    if (!canNotify()) return
    val preview = content
      .replace(Regex("```[\\s\\S]*?```"), " [código] ")
      .replace(Regex("[#>*_`~]"), "")
      .replace(Regex("\\s+"), " ")
      .trim()
      .let { if (it.length <= 180) it else it.take(179).trimEnd() + "…" }
    val title = if (provider == "IA") "IA concluiu" else "IA concluiu · $provider"
    val body = if (workspace.isBlank()) preview else "$workspace · $preview"
    val builder = NotificationCompat.Builder(this, CHANNEL_COMPLETE)
      .setSmallIcon(R.drawable.ic_vektoris_notification)
      .setContentTitle(title)
      .setContentText(preview)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setSubText(workspace.ifBlank { "Vektoris" })
      .setColor(0xFFBACDF8.toInt())
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(launchIntent())
    val id = COMPLETE_ID_BASE + (messageId.hashCode() and 0x0FFF)
    NotificationManagerCompat.from(this).notify(id, builder.build())
  }

  private fun canNotify(): Boolean {
    if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      return false
    }
    return true
  }

  private fun updateOngoing(label: String) {
    connectionLabel = label
    if (canNotify()) {
      NotificationManagerCompat.from(this).notify(ONGOING_ID, ongoingNotification(label))
    }
  }

  private fun ongoingNotification(label: String): Notification {
    return NotificationCompat.Builder(this, CHANNEL_ONGOING)
      .setSmallIcon(R.drawable.ic_vektoris_notification)
      .setContentTitle("Vektoris")
      .setContentText(label)
      .setSubText(connectionLabel)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setContentIntent(launchIntent())
      .build()
  }

  private fun launchIntent(): PendingIntent? {
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    intent.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    return PendingIntent.getActivity(
      this,
      0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun createChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ONGOING, "Conexão com o desktop", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Mantém o Vektoris conectado para avisar quando a IA terminar."
        setShowBadge(false)
      },
    )
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_COMPLETE, "Conclusão da IA", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "Avisa quando a IA selecionada termina uma resposta."
        enableVibration(true)
      },
    )
  }

  private fun preferences() = getSharedPreferences(PREFERENCES, 0)

  private fun shutdown() {
    stopped = true
    handler.removeCallbacks(reconnectRunnable)
    socket?.close(1000, "stopped by user")
    socket = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }
}
