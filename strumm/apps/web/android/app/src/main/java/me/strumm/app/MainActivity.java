package me.strumm.app;

import android.content.Intent;
import android.os.Bundle;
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
        // When the screen turns off, the WebView may suspend audio.
        // Restart the foreground media service to ensure playback continues.
        // This runs BEFORE the WebView is suspended, so audio keeps playing.
        try {
            Intent serviceIntent = new Intent(this, MediaPlaybackService.class);
            startForegroundService(serviceIntent);
        } catch (Exception e) {
            // Ignore — service will be restarted when needed
        }
        super.onPause();
    }
}
