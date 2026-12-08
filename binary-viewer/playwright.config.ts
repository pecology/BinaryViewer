import { defineConfig, devices } from '@playwright/test'

// 画面の操作テスト（tests/e2e）の設定。開発サーバーを別のポートで立ち上げ、Chromium で操作する
// （普段の開発サーバー 5173 と同時に動かせるよう、5180 を使う）
const PORT = 5180

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/`,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
    // 操作を目で追うとき用: SLOWMO=500 npm run test:e2e -- --headed のように、1操作ごとに待つミリ秒を指定する
    launchOptions: { slowMo: Number(process.env.SLOWMO ?? 0) },
  },
  // PW_CHANNEL=msedge のように指定すると、PC に入っている Edge / Chrome で動かす（付属の Chromium が起動できない環境向け）
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, channel: process.env.PW_CHANNEL || undefined } }],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
