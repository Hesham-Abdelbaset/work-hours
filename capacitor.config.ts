import type { CapacitorConfig } from '@capacitor/cli';

// Bundle the shared web assets. The native API transport selects an explicitly
// configured backend; never load a live remote document into the plugin bridge.
const config: CapacitorConfig = {
  appId: 'com.itsheco.workhours',
  appName: 'Work Hours',
  webDir: 'www',
  server: { cleartext: false, androidScheme: 'https' },
  android: { allowMixedContent: false }
};

export default config;
