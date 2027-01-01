package me.strumm.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    // Register local plugins before BridgeActivity.load() builds the bridge.
    // PluginManager only loads cap-sync-generated plugins from node_modules
    // dependencies; app-local plugins must be added to initialPlugins or the
    // JS bridge reports them as not implemented.
    {
        initialPlugins.add(me.strumm.app.plugins.MediaPlaybackPlugin.class);
        initialPlugins.add(me.strumm.app.plugins.YouTubeExtractorPlugin.class);
    }

    /**
     * Deep-link URL waiting to be loaded into the WebView.
     *
     * The bridge/WebView is not guaranteed to exist while onCreate runs (and the
     * initial https://www.strumm.me load is still in flight), so the auth handoff
     * is parked here and applied on the first onResume, when Capacitor is ready.
     */
    private String pendingAuthUrl = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        captureAuthDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // singleTask: this is followed by onResume, which flushes the pending URL.
        captureAuthDeepLink(intent);
    }

    private void captureAuthDeepLink(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"me.strumm.app".equals(data.getScheme())) return;
        if (!"auth".equals(data.getHost())) return;
        String code = data.getQueryParameter("code");
        if (code == null || code.isEmpty()) return;

        String target = "https://www.strumm.me/auth/native-redeem?code=" + Uri.encode(code);
        String next = data.getQueryParameter("next");
        if (next != null && !next.isEmpty()) {
            target += "&next=" + Uri.encode(next);
        }
        pendingAuthUrl = target;
        // Consume the intent so a configuration change / recreate cannot replay
        // a code that has already been redeemed.
        intent.setData(null);
    }

    private void flushPendingAuthUrl() {
        if (pendingAuthUrl == null) return;
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final String url = pendingAuthUrl;
        pendingAuthUrl = null;
        this.bridge.getWebView().post(() -> this.bridge.getWebView().loadUrl(url));
    }

    @Override
    public void onPause() {
        super.onPause();
        // Only (re)assert the foreground service while a playback session is
        // active. The service is normally already running (the web app starts
        // it at play time via MediaPlaybackPlugin, while still foreground);
        // starting it unconditionally here raced the OS freeze on minimize
        // and crashed the process — ForegroundServiceDidNotStartInTimeException.
        if (MediaPlaybackService.playbackActive) {
            try {
                Intent serviceIntent = new Intent(this, MediaPlaybackService.class);
                startForegroundService(serviceIntent);
            } catch (Exception e) {
                // Ignore — plugin re-asserts on the next resume/play.
            }
        }
        // Prevent WebView from pausing JS/audio when app/screen goes to background.
        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().onResume();
            }
        } catch (Exception e) {
            // Ignore
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        flushPendingAuthUrl();
        maybeRequestNotificationPermission();
        maybeRequestBatteryOptimizationExemption();
        // Do NOT stop the media service here: it is started by the web app at
        // play time and stopped when playback ends (MediaPlaybackPlugin), so
        // it spans foreground and background for the whole session. Stopping
        // it on every resume forced a cold startForegroundService at the next
        // minimize — the race that crashed the app.
    }

    private void maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return; // Android 13+
        try {
            if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
            SharedPreferences prefs = getSharedPreferences("strumm_bg_playback", Context.MODE_PRIVATE);
            if (prefs.getBoolean("notif_perm_prompted", false)) return;
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1001);
            prefs.edit().putBoolean("notif_perm_prompted", true).apply();
        } catch (Exception ignored) {
            // Best effort.
        }
    }

    private void maybeRequestBatteryOptimizationExemption() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            SharedPreferences prefs = getSharedPreferences("strumm_bg_playback", Context.MODE_PRIVATE);
            if (prefs.getBoolean("battery_opt_prompted", false)) return;
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
            prefs.edit().putBoolean("battery_opt_prompted", true).apply();
        } catch (Exception ignored) {
            // Some OEMs/contexts may not support this intent.
        }
    }
}
