package me.strumm.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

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
        // Start foreground service while still foreground-visible to keep process alive.
        try {
            Intent serviceIntent = new Intent(this, MediaPlaybackService.class);
            startForegroundService(serviceIntent);
        } catch (Exception e) {
            // Ignore — service will be restarted when needed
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
        // Keep service alive only while backgrounded; stop when user returns.
        try {
            stopService(new Intent(this, MediaPlaybackService.class));
        } catch (Exception e) {
            // Ignore
        }
    }
}
