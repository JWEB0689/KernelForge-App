import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.kcrafter.app',
  appName: 'KernelForge',
  webDir: 'out',
  server: {
    androidScheme: 'https'
  }
};

export default config;