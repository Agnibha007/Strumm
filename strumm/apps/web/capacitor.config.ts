import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'me.strumm.app',
  appName: 'strumm',
  webDir: 'www',
  server: {
    // Use localhost for development; change to production URL for release builds
    url: 'http://10.0.2.2:3000',  // Android emulator localhost
    cleartext: true,  // Allow HTTP for development
    androidScheme: 'http',
    allowNavigation: [
      'localhost',
      '10.0.2.2',
      '127.0.0.1',
    ],
  },
  // Use a standard browser UA so Google OAuth does not block the WebView.
  overrideUserAgent:
    'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
    },
    // Register custom native plugins
    YouTubeExtractor: {
      // Plugin configured in MainActivity
    },
    MediaPlayback: {
      // Plugin configured in MainActivity
    },
  },
};

export default config;
