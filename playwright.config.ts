import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://127.0.0.1:4173', locale: 'es-SV', timezoneId: 'America/El_Salvador', reducedMotion: 'reduce', permissions: ['geolocation'], geolocation: { latitude: 13.3406, longitude: -88.4426 }, trace: 'retain-on-failure', video: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 4173', url: 'http://127.0.0.1:4173', reuseExistingServer: !process.env.CI },
  projects: [ { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }, { name: 'iphone-webkit', use: { ...devices['iPhone 15'] } } ],
})
