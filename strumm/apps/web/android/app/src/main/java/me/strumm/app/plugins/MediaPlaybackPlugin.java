package me.strumm.app.plugins;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor plugin bridging the web app to the foreground media-playback
 * service (MediaPlaybackService). The web app calls
 * MediaPlayback.start() when audio begins and MediaPlayback.stop() when
 * playback fully stops, so the OS keeps the WebView's audio alive while
 * the screen is locked or the app is backgrounded — the exact capability
 * Samsung browsers deny to plain webapps.
 */
@CapacitorPlugin(name = "MediaPlayback")
public class MediaPlaybackPlugin extends Plugin {

    private boolean started = false;

    /** TEMP debug channel: JS breadcrumbs → logcat (release builds gate the
     *  Capacitor console Logger). Remove after background-playback diagnosis. */
    @PluginMethod
    public void debugLog(PluginCall call) {
        String message = call.getString("message");
        Log.i("BGDBG", message != null ? message : "(null)");
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("No context");
            return;
        }
        if (started) {
            call.resolve();
            return;
        }
        createChannel(ctx);
        Intent serviceIntent = new Intent(ctx, me.strumm.app.MediaPlaybackService.class);
        // Mark the session active BEFORE starting so MainActivity.onPause can
        // tell a real playback session from an idle pause (see
        // MediaPlaybackService.playbackActive).
        me.strumm.app.MediaPlaybackService.playbackActive = true;
        try {
            ctx.startForegroundService(serviceIntent);
            started = true;
        } catch (Exception e) {
            call.reject("Failed to start service: " + e.getMessage());
            return;
        }
        call.resolve();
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
        // The service may have been stopped by the system while backgrounded.
        // Re-assert it if the web app still believes it is playing.
        if (started) {
            Context ctx = getContext();
            if (ctx != null) {
                try {
                    ctx.startForegroundService(new Intent(ctx, me.strumm.app.MediaPlaybackService.class));
                } catch (Exception e) {
                    // Ignore — the next explicit start() will retry.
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
