import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.kcrafter.app',
  appName: 'Lineage Kernelcrafter',
  webDir: 'out',
  server: {
    androidScheme: 'https'
  }
};

export default config;