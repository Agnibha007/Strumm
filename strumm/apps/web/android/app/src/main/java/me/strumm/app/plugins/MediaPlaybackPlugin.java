package me.strumm.app.plugins;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor plugin bridging the web app to the foreground media-playback
 * service (MediaPlaybackService). The web app calls
 * MediaPlayback.start()/update() when audio begins or track changes and
 * MediaPlayback.stop() when playback fully stops.
 */
@CapacitorPlugin(name = "MediaPlayback")
public class MediaPlaybackPlugin extends Plugin {

    private boolean started = false;

    /** TEMP debug channel: JS breadcrumbs → logcat. */
    @PluginMethod
    public void debugLog(PluginCall call) {
        String message = call.getString("message");
        android.util.Log.i("BGDBG", message != null ? message : "(null)");
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        startOrUpdate(call, true);
    }

    @PluginMethod
    public void update(PluginCall call) {
        // Update notification metadata while playing. If not started, start it.
        startOrUpdate(call, !started);
    }

    private void startOrUpdate(PluginCall call, boolean forceStart) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("No context");
            return;
        }
        createChannel(ctx);
        Intent serviceIntent = new Intent(ctx, me.strumm.app.MediaPlaybackService.class);
        putMetadata(serviceIntent, call);

        me.strumm.app.MediaPlaybackService.playbackActive = true;
        try {
            if (!started || forceStart) {
                ctx.startForegroundService(serviceIntent);
                started = true;
            } else {
                // Service already foreground; deliver updated metadata.
                ctx.startForegroundService(serviceIntent);
            }
        } catch (Exception e) {
            call.reject("Failed to start service: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    private void putMetadata(Intent intent, PluginCall call) {
        String title = call.getString("title");
        String artist = call.getString("artist");
        String artwork = call.getString("artwork");
        Boolean isPlaying = call.getBoolean("isPlaying");
        if (title != null) intent.putExtra(me.strumm.app.MediaPlaybackService.EXTRA_TITLE, title);
        if (artist != null) intent.putExtra(me.strumm.app.MediaPlaybackService.EXTRA_ARTIST, artist);
        if (artwork != null) intent.putExtra(me.strumm.app.MediaPlaybackService.EXTRA_ARTWORK, artwork);
        if (isPlaying != null) intent.putExtra(me.strumm.app.MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("No context");
            return;
        }
        if (!started) {
            call.resolve();
            return;
        }
        try {
            ctx.stopService(new Intent(ctx, me.strumm.app.MediaPlaybackService.class));
            started = false;
            me.strumm.app.MediaPlaybackService.playbackActive = false;
        } catch (Exception e) {
            call.reject("Failed to stop service: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @Override
    protected void handleOnResume() {
        if (started) {
            Context ctx = getContext();
            if (ctx != null) {
                try {
                    Intent i = new Intent(ctx, me.strumm.app.MediaPlaybackService.class);
                    ctx.startForegroundService(i);
                } catch (Exception e) {
                    // Ignore.
                }
            }
        }
    }

    private void createChannel(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                me.strumm.app.MediaPlaybackService.CHANNEL_ID,
                "Media playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps music playing while the screen is off or the app is in the background");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
    }
}
