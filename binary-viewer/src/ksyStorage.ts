/**
 * KSYスキーマのlocalStorage管理
 */

import { getSchemaTreePath } from './schemaTree.ts';

const KSY_PREFIX = 'ksy:';
/** 「部品」フラグ（他のスキーマから型として使う専用で、パーサー選択に出さない）の保存キー */
const KSY_PART_PREFIX = 'ksy-part:';
/** スキーマ一覧・パーサー選択での表示順（ツリーのノードの path の並び。JSON） */
const KSY_ORDER_KEY = 'ksy-order';

/** 保存した表示順を読む（なければ空。空なら各階層は名前順になる） */
export function loadSchemaOrder(): string[] {
    try {
        const order = JSON.parse(localStorage.getItem(KSY_ORDER_KEY) ?? '[]');
        return Array.isArray(order) ? order.filter(path => typeof path === 'string') : [];
    } catch {
        return [];
    }
}

/** 表示順を保存する */
export function saveSchemaOrder(order: string[]): void {
    try {
        localStorage.setItem(KSY_ORDER_KEY, JSON.stringify(order));
    } catch {
        // 保存できなくても、表示はこのまま
    }
}

/** 保存結果 */
export interface SaveResult {
    success: boolean;
    error?: string;
}

export interface SavedKsy {
    name: string;
    content: string;
}

/**
 * KSYスキーマを保存
 * @returns 保存結果（成功/失敗とエラーメッセージ）
 */
export function saveKsy(name: string, content: string): SaveResult {
    try {
        localStorage.setItem(KSY_PREFIX + name, content);
        return { success: true };
    } catch (e) {
        if (e instanceof DOMException && e.name === 'QuotaExceededError') {
            return { 
                success: false, 
                error: 'localStorageの容量が上限に達しました。不要なスキーマを削除してください。' 
            };
        }
        return { 
            success: false, 
            error: `保存に失敗しました: ${e instanceof Error ? e.message : String(e)}` 
        };
    }
}

/**
 * KSYスキーマを読み込み
 */
export function loadKsy(name: string): string | null {
    return localStorage.getItem(KSY_PREFIX + name);
}

/**
 * KSYスキーマを削除
 */
export function deleteKsy(name: string): void {
    localStorage.removeItem(KSY_PREFIX + name);
    localStorage.removeItem(KSY_PART_PREFIX + name);
}

/** スキーマが「部品」か */
export function isKsyPart(name: string): boolean {
    return localStorage.getItem(KSY_PART_PREFIX + name) === '1';
}

/** スキーマの「部品」フラグを設定する */
export function setKsyPart(name: string, part: boolean): void {
    if (part) {
        localStorage.setItem(KSY_PART_PREFIX + name, '1');
    } else {
        localStorage.removeItem(KSY_PART_PREFIX + name);
    }
}

/**
 * 保存済みのKSYスキーマ一覧を取得
 */
export function listKsyNames(): string[] {
    const names: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(KSY_PREFIX)) {
            names.push(key.substring(KSY_PREFIX.length));
        }
    }
    return names.sort();
}

/**
 * KSYスキーマの名前を変更（変更先に同名のスキーマがある場合は上書きせずエラーにする）
 */
export function renameKsy(oldName: string, newName: string): SaveResult {
    if (!newName) {
        return { success: false, error: 'スキーマ名を入力してください' };
    }
    const content = loadKsy(oldName);
    if (content === null) {
        return { success: false, error: `"${oldName}" は保存されていません` };
    }
    if (hasKsy(newName)) {
        return { success: false, error: `"${newName}" は既に存在します` };
    }
    const result = saveKsy(newName, content);
    if (result.success) {
        // 「部品」フラグも新しい名前に引き継ぐ（deleteKsy で消える前に読む）
        const part = isKsyPart(oldName);
        deleteKsy(oldName);
        setKsyPart(newName, part);
        // 表示順も引き継ぐ（同じ階層の中での名前変更なら、元の位置のまま）
        const oldPath = getSchemaTreePath(oldName);
        const order = loadSchemaOrder();
        if (order.includes(oldPath)) {
            saveSchemaOrder(order.map(path => path === oldPath ? getSchemaTreePath(newName) : path));
        }
    }
    return result;
}

/**
 * KSYスキーマが存在するか確認
 */
export function hasKsy(name: string): boolean {
    return localStorage.getItem(KSY_PREFIX + name) !== null;
}

/**
 * 全てのKSYスキーマをエクスポート
 */
export function exportAllKsy(): Record<string, string> {
    const result: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(KSY_PREFIX)) {
            const name = key.substring(KSY_PREFIX.length);
            const content = localStorage.getItem(key);
            if (content) {
                result[name] = content;
            }
        }
    }
    return result;
}

/**
 * KSYスキーマをインポート
 * @param data インポートするデータ
 * @param overwrite 上書きするかどうか
 * @returns インポート結果（成功したスキーマ名の配列とエラー情報）
 */
export function importKsy(data: Record<string, string>, overwrite: boolean = false): { imported: string[], errors: string[] } {
    const imported: string[] = [];
    const errors: string[] = [];
    for (const [name, content] of Object.entries(data)) {
        if (typeof content === 'string') {
            if (overwrite || !hasKsy(name)) {
                const result = saveKsy(name, content);
                if (result.success) {
                    imported.push(name);
                } else {
                    errors.push(`${name}: ${result.error}`);
                }
            }
        }
    }
    return { imported, errors };
}
