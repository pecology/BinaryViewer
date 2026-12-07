/// <reference types="vite/client" />

/** package.json の version（vite.config.ts の define で埋め込む） */
declare const __APP_VERSION__: string;
/** ビルドしたコミットの短いハッシュ（未コミットの変更を含むときは末尾に「+」。git がなければ空） */
declare const __APP_COMMIT__: string;
/** ビルドした日付（YYYY-MM-DD） */
declare const __APP_BUILD_DATE__: string;
