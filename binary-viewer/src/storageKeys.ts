/**
 * localStorage のキー名
 *
 * ローカルの HTML ファイル（file://）を Chrome で開くと、file:// のページはすべて同じ保存領域を共有する。
 * ほかのツールのキーとぶつからないよう、このアプリのキーにはすべて「binary-viewer:」を付ける。
 * このモジュールを読み込んだ時点で、接頭辞のない古いキーを新しいキーへ移す（main.ts で最初に import する）。
 */

export const STORAGE_PREFIX = 'binary-viewer:';

/** このアプリで使うキー名（接頭辞なしの部分）に接頭辞を付ける */
export function storageKey(name: string): string {
    return STORAGE_PREFIX + name;
}

/** 接頭辞を付ける前に使っていたキー（完全一致） */
const LEGACY_KEYS = [
    'ksy-order',
    'layout:column-widths',
    'layout:schema-collapsed',
    'layout:ksy-list-width',
    'display:hex-bytes-per-row',
    'display:value-radix',
    'display:string-encoding',
    'display:highlight-colors',
    'display:show-doc',
    'input:mode',
];
/** 接頭辞を付ける前に使っていたキー（前方一致） */
const LEGACY_KEY_PREFIXES = ['ksy:', 'ksy-part:', 'ext-parser:'];

/** 古いキーを新しいキーへ移す（新しいキーが既にあればそちらを残す）。何度呼んでもよい */
function migrateLegacyKeys(): void {
    try {
        const legacyKeys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && (LEGACY_KEYS.includes(key) || LEGACY_KEY_PREFIXES.some(prefix => key.startsWith(prefix)))) {
                legacyKeys.push(key);
            }
        }
        for (const key of legacyKeys) {
            const value = localStorage.getItem(key);
            localStorage.removeItem(key);
            // 組み込みパーサー（zip / text）はなくなったので、それへの拡張子の紐づけは移さない
            if (value === null || (key.startsWith('ext-parser:') && !value.startsWith('ksy:'))) continue;
            if (localStorage.getItem(storageKey(key)) === null) {
                localStorage.setItem(storageKey(key), value);
            }
        }
    } catch {
        // localStorage が使えない環境では何もしない
    }
}

migrateLegacyKeys();
