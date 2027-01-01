import type { CapacitorConfig } from '@capacitor/cli';

const isDevServer = process.env.CAPACITOR_USE_DEV_SERVER === 'true';
const devServerUrl = process.env.CAPACITOR_DEV_SERVER_URL || 'http://10.0.2.2:3000';

const config: CapacitorConfig = {
  appId: 'me.strumm.app',
  appName: 'strumm',
  webDir: 'www',
  server: isDevServer
    ? {
        // Local development only (Android emulator host loopback by default).
        url: devServerUrl,
        cleartext: true,
        androidScheme: 'http',
        allowNavigation: ['localhost', '10.0.2.2', '127.0.0.1'],
      }
    : {
        // Production: load the deployed Strumm web app.
        url: 'https://www.strumm.me',
        androidScheme: 'https',
        allowNavigation: ['www.strumm.me', 'strumm.me'],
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
