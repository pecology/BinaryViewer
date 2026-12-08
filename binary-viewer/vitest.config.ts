import { defineConfig } from 'vitest/config'

// 単体テスト（tests/unit）の設定。画面の操作テスト（tests/e2e）は Playwright で動かす
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    environment: 'node',
  },
})
