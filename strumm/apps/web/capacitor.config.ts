import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'me.strumm.app',
  appName: 'strumm',
  webDir: 'www',
  server: {
    url: 'https://www.strumm.me',
    cleartext: false,
    androidScheme: 'https',
    allowNavigation: ['https://www.strumm.me'],
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
    },
  },
};

export default config;
