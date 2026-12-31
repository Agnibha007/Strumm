package me.strumm.app;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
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