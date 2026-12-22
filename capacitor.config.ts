import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.itsheco.workhours',
  appName: 'Work Hours',
  webDir: 'www',
  // Keep the web bundle local. Do not point this app at the public preview URL.
  android: {
    allowMixedContent: false
  }
};

export default config;
