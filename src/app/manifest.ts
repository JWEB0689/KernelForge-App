import type { MetadataRoute } from 'next'

export const dynamic = 'force-static';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'KernelForge',
    short_name: 'KernelForge',
    description: 'Per-device Motorola Android kernel & LineageOS builder via GitHub Actions',
    start_url: '/',
    display: 'standalone',
    background_color: '#0a0f0b',
    theme_color: '#00ff55',
  }
}
