import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'me.strumm.app',
  appName: 'strumm',
  webDir: 'www',
  server: {
    url: 'https://www.strumm.me',
    cleartext: false,
    androidScheme: 'https',
    allowNavigation: [
      'www.strumm.me',
      'strumm.me',
      'accounts.google.com',
      '*.google.com',
      '*.googleapis.com',
      '*.gstatic.com',
    ],
  },
  // Use a standard browser UA so Google OAuth does not block the WebView.
  overrideUserAgent:
    'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
    },
  },
};

export default config;
