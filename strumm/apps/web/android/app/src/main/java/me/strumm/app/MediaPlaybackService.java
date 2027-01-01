package me.strumm.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground service started while the WebView plays audio.
 *
 * A plain WebView is suspended by the OS the moment the activity is stopped or
 * the screen turns off, which kills music playback. A foreground service with
 * the mediaPlayback type tells the OS this process is actively producing audio,
 * so the WebView's audio element and timers keep running while the screen is
 * locked or the app is backgrounded.
 *
 * The service holds no player of its own; the WebView remains the player. The
 * web app signals playback state/metadata through Capacitor and the service
 * keeps the process alive with an ongoing media-style notification.
 */
public class MediaPlaybackService extends Service {

    public static final String CHANNEL_ID = "strumm_media_playback";
    private static final int NOTIFICATION_ID = 1001;

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ARTWORK = "artwork";
    public static final String EXTRA_IS_PLAYING = "is_playing";

    /**
     * True while a playback session is active (set by the Capacitor plugin
     * when the web app starts playback, cleared on stop/destroy).
     */
    public static volatile boolean playbackActive = false;

    private static volatile String lastTitle = "Strumm";
    private static volatile String lastArtist = "Playing music";
    private static volatile String lastArtwork = "";
    private static volatile boolean lastIsPlaying = true;
    private static volatile Bitmap lastBitmap = null;
    private static volatile String lastBitmapUrl = "";

    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String title = intent.getStringExtra(EXTRA_TITLE);
            String artist = intent.getStringExtra(EXTRA_ARTIST);
            String artwork = intent.getStringExtra(EXTRA_ARTWORK);
            if (title != null && !title.trim().isEmpty()) lastTitle = title;
            if (artist != null && !artist.trim().isEmpty()) lastArtist = artist;
            if (artwork != null) lastArtwork = artwork;
            if (intent.hasExtra(EXTRA_IS_PLAYING)) {
                lastIsPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, true);
            }
        }

        playbackActive = true;
        Notification notification = buildNotification(this, lastTitle, lastArtist, lastIsPlaying, getBitmapFor(lastArtwork));
        startForegroundCompat(notification);
        maybeFetchArtwork(lastArtwork);

        return START_STICKY;
    }

    private void startForegroundCompat(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {
                // Nothing else we can do.
            }
        }
    }

    private Bitmap getBitmapFor(String url) {
        if (url == null || url.isEmpty()) return null;
        if (url.equals(lastBitmapUrl)) return lastBitmap;
        return null;
    }

    private void maybeFetchArtwork(String url) {
        if (url == null || url.trim().isEmpty()) return;
        if (url.equals(lastBitmapUrl) && lastBitmap != null) return;
        final String target = url;
        artworkExecutor.execute(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(target).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.connect();
                try (InputStream in = conn.getInputStream()) {
                    Bitmap bmp = BitmapFactory.decodeStream(in);
                    if (bmp != null) {
                        lastBitmap = bmp;
                        lastBitmapUrl = target;
                        Notification n = buildNotification(MediaPlaybackService.this, lastTitle, lastArtist, lastIsPlaying, bmp);
                        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                        if (nm != null) nm.notify(NOTIFICATION_ID, n);
                    }
                } finally {
                    conn.disconnect();
                }
            } catch (Exception ignored) {
                // Artwork is optional.
            }
        });
    }

    @Override
    public void onDestroy() {
        playbackActive = false;
        artworkExecutor.shutdownNow();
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
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(channel);
    }

    static Notification buildNotification(Context context, String title, String artist, boolean isPlaying, Bitmap artwork) {
        Intent openApp = new Intent(context, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentIntent = PendingIntent.getActivity(context, 0, openApp, piFlags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setContentTitle((title == null || title.isEmpty()) ? "Strumm" : title)
            .setContentText((artist == null || artist.isEmpty()) ? (isPlaying ? "Playing music" : "Paused") : artist)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setContentIntent(contentIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setPriority(NotificationCompat.PRIORITY_LOW);

        if (artwork != null) {
            builder.setLargeIcon(artwork);
        }
        return builder.build();
    }
}
