package me.strumm.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        handleAuthDeepLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAuthDeepLink(intent);
    }

    private void handleAuthDeepLink(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"me.strumm.app".equals(data.getScheme())) return;
        if (!"auth".equals(data.getHost())) return;
        String code = data.getQueryParameter("code");
        String next = data.getQueryParameter("next");
        if (code == null || code.isEmpty()) return;
        String target = "https://www.strumm.me/auth/native-redeem?code=" + Uri.encode(code);
        if (next != null && !next.isEmpty()) {
            target += "&next=" + Uri.encode(next);
        }
        final String url = target;
        // Clear data so we don't re-handle on recreate.
        intent.setData(null);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().post(() -> this.bridge.getWebView().loadUrl(url));
        }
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
        // Keep service alive only while backgrounded; stop when user returns.
        try {
            stopService(new Intent(this, MediaPlaybackService.class));
        } catch (Exception e) {
            // Ignore
        }
    }
}
