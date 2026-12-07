import { defineConfig } from 'vite'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { viteSingleFile } from 'vite-plugin-singlefile'

/** git のコマンドの結果（git がない・リポジトリでないときは空文字） */
function git(command: string): string {
  try {
    return execSync(`git ${command}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

// バージョン表記: package.json の version（手で上げる）＋ ビルドしたコミットの短いハッシュと日付（自動）
// 未コミットの変更を含むビルドは、ハッシュの後ろに「+」を付ける
const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version as string
const commit = git('rev-parse --short HEAD')
const dirty = commit && git('status --porcelain') ? '+' : ''
const buildDate = new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD

export default defineConfig({
  // ローカルでHTMLを開く場合やGitHub Pagesでも動くように相対パスにする
  base: './',
  plugins: [viteSingleFile()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_COMMIT__: JSON.stringify(commit + dirty),
    __APP_BUILD_DATE__: JSON.stringify(buildDate),
  },
  build: {
    outDir: 'dist',
    // ソースマップを単一HTMLに埋め込む
    sourcemap: 'inline',
  },
})
