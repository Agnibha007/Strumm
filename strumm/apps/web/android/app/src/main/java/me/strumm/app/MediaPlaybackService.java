package me.strumm.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/**
 * Foreground service started while the WebView plays audio.
 *
 * A plain WebView is suspended by the OS the moment the activity is stopped or
 * the screen turns off, which kills music playback — the exact bug this app
 * ships to fix (webapps in Samsung browsers stop playing when the window loses
 * focus or the device locks). A foreground service with the
 * mediaPlayback type tells the OS this process is actively producing audio, so
 * the WebView's <audio>/<video> element and timers keep running while the
 * screen is locked or the app is backgrounded.
 *
 * The service holds no player of its own; the WebView remains the player. The
 * web app signals playback state through Capacitor (MediaSessionHelper) and
 * the service simply keeps the process alive with an ongoing notification.
 */
public class MediaPlaybackService extends Service {

    public static final String CHANNEL_ID = "strumm_media_playback";
    private static final int NOTIFICATION_ID = 1001;

    /**
     * True while a playback session is active (set by the Capacitor plugin
     * when the web app starts playback, cleared on stop/destroy).
     * MainActivity consults this so it only (re)starts the service while
     * music is actually playing — starting it unconditionally on every
     * pause raced the OS freeze and crashed the process with
     * ForegroundServiceDidNotStartInTimeException.
     */
    public static volatile boolean playbackActive = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = buildNotification(this);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            // Some OEM builds reject the typed call; the untyped form still
            // promotes the service in time to satisfy the start deadline.
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {
                // Nothing else we can do — surface as inactive.
            }
        }
        playbackActive = true;

        // START_STICKY: if the OS reclaims the process mid-playback, restart the
        // service so a still-playing WebView session resumes with its notification.
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        playbackActive = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private static void createChannel(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Media playback",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Keeps music playing while the screen is off or the app is in the background");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    private static Notification buildNotification(Context context) {
        Intent openApp = new Intent(context, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(context, 0, openApp, piFlags);

        return new NotificationCompat.Builder(context, CHANNEL_ID)
            .setContentTitle("Strumm")
            .setContentText("Playing music")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setOngoing(true)
            .setContentIntent(contentIntent)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }
}
