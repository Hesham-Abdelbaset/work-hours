[Reading 19 lines from start (total: 19 lines, 0 remaining)]

import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.itsheco.workhours',
  appName: 'Work Hours',
  webDir: 'www',
  // TEMPORARY: load the Preview web app so Android uses the same-origin
  // account, device, license, and OTP APIs during device testing.
  // Remove this server.url before producing a production APK/AAB.
  server: {
    url: 'https://work-hours-preview.itsheco3.workers.dev/welcome.html',
    cleartext: false
  },
  android: {
    allowMixedContent: false
  }
};

export default config;

[executed on device: DESKTOP-IJRTQEB (441f93a3-ed31-4727-8c77-caebf9d60306)]