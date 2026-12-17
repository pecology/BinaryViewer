/**
 * KSYスキーマのlocalStorage管理
 */

import { storageKey } from './storageKeys.ts';
import { getSchemaTreePath, splitSchemaName, SCHEMA_NAME_SEPARATOR } from './schemaTree.ts';
import { getAllExtensionMappings, getParserForExtension, saveExtensionMapping, type ParserType } from './extensionMapping.ts';

const KSY_PREFIX = storageKey('ksy:');
/** 「選択肢に出さない」フラグ（他のスキーマから型として使う専用で、パーサー選択に出さない）の保存キー */
const KSY_PART_PREFIX = storageKey('ksy-part:');
/** スキーマ一覧・パーサー選択での表示順（ツリーのノードの path の並び。JSON） */
const KSY_ORDER_KEY = storageKey('ksy-order');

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

/**
 * 表示順から、どのスキーマにも使われていないノード（削除・名前変更で無くなったもの）の path を除く
 * ノードはスキーマそのものか、スキーマ名の途中までの階層（グループ）なので、各スキーマの path の先頭部分を残す
 */
export function pruneSchemaOrder(): void {
    const order = loadSchemaOrder();
    const used = new Set<string>();
    for (const name of listKsyNames()) {
        const segments = splitSchemaName(name);
        for (let i = 1; i <= segments.length; i++) {
            used.add(segments.slice(0, i).join(SCHEMA_NAME_SEPARATOR));
        }
    }
    const pruned = order.filter(path => used.has(path));
    if (pruned.length !== order.length) saveSchemaOrder(pruned);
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
    pruneSchemaOrder();
}

/** スキーマが「選択肢に出さない」か */
export function isKsyPart(name: string): boolean {
    return localStorage.getItem(KSY_PART_PREFIX + name) === '1';
}

/** スキーマの「選択肢に出さない」フラグを設定する */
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
        // 「選択肢に出さない」フラグと表示順も新しい名前に引き継ぐ（deleteKsy で消える・掃除される前に読む）
        const part = isKsyPart(oldName);
        const order = loadSchemaOrder();
        deleteKsy(oldName);
        setKsyPart(newName, part);
        // 同じ階層の中での名前変更なら、元の位置のまま
        const oldPath = getSchemaTreePath(oldName);
        if (order.includes(oldPath)) {
            saveSchemaOrder(order.map(path => path === oldPath ? getSchemaTreePath(newName) : path));
        }
        // 空になったグループ（例: 最後のスキーマを別のグループへ移した元のグループ）の path を除く
        pruneSchemaOrder();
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

/** エクスポートファイルの形式名（version 1 は「スキーマ名 → 中身」だけのオブジェクトで、この欄がない） */
export const SCHEMA_BUNDLE_FORMAT = 'binary-viewer-schemas';
export const SCHEMA_BUNDLE_VERSION = 2;

/**
 * エクスポートファイルの中身（version 2）
 * スキーマの中身に加えて、「選択肢に出さない」の設定・表示順・拡張子の紐づけも持つ
 */
export interface SchemaBundle {
    format: typeof SCHEMA_BUNDLE_FORMAT;
    version: number;
    /** スキーマ名 → スキーマの中身（YAML / CSV / JSON のテキスト） */
    schemas: Record<string, string>;
    /** パーサー選択に出さないスキーマの名前 */
    hiddenFromPicker: string[];
    /** スキーマ一覧の表示順（階層ツリーのノードの path の並び） */
    order: string[];
    /** 拡張子（ドット付き小文字）→ パーサー（"ksy:スキーマ名"） */
    extensionMappings: Record<string, string>;
}

/** スキーマと、その設定（選択肢に出さない・表示順・拡張子の紐づけ）をまとめてエクスポートする */
export function exportSchemaBundle(): SchemaBundle {
    const schemas = exportAllKsy();
    return {
        format: SCHEMA_BUNDLE_FORMAT,
        version: SCHEMA_BUNDLE_VERSION,
        schemas,
        hiddenFromPicker: Object.keys(schemas).filter(isKsyPart),
        order: loadSchemaOrder(),
        extensionMappings: getAllExtensionMappings(),
    };
}

/** インポートするデータの、スキーマの部分（version 1 のファイルはオブジェクト全体がスキーマ） */
export function getBundleSchemas(data: unknown): Record<string, string> {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        throw new Error('JSON の形式が違います（スキーマのエクスポートファイルを選んでください）');
    }
    const record = data as Record<string, unknown>;
    if (record['format'] === SCHEMA_BUNDLE_FORMAT) {
        const schemas = record['schemas'];
        if (typeof schemas !== 'object' || schemas === null || Array.isArray(schemas)) {
            throw new Error('エクスポートファイルに schemas がありません');
        }
        return schemas as Record<string, string>;
    }
    return record as Record<string, string>;
}

/**
 * エクスポートファイルをインポートする（version 1 / 2 のどちらも読める）
 * - スキーマ: 同名があれば overwrite のときだけ上書き
 * - 選択肢に出さない: 取り込んだスキーマについて、ファイルの設定にそろえる
 * - 表示順: 今の並びはそのままに、まだない path をファイルの順で後ろに足す（空の環境なら、そのまま復元される）
 * - 拡張子の紐づけ: まだ紐づけのない拡張子は追加、既にあるものは overwrite のときだけ置き換える
 */
export function importSchemaBundle(data: unknown, overwrite: boolean): { imported: string[]; errors: string[]; mappings: number } {
    const result = importKsy(getBundleSchemas(data), overwrite);
    const record = data as Record<string, unknown>;
    if (record['format'] !== SCHEMA_BUNDLE_FORMAT) {
        return { ...result, mappings: 0 };
    }

    const hidden = Array.isArray(record['hiddenFromPicker']) ? record['hiddenFromPicker'] : [];
    for (const name of result.imported) {
        setKsyPart(name, hidden.includes(name));
    }

    if (Array.isArray(record['order'])) {
        const order = loadSchemaOrder();
        const additions = record['order'].filter((path): path is string => typeof path === 'string' && !order.includes(path));
        if (additions.length > 0) saveSchemaOrder([...order, ...additions]);
    }

    let mappings = 0;
    const mappingData = record['extensionMappings'];
    if (typeof mappingData === 'object' && mappingData !== null) {
        for (const [ext, parser] of Object.entries(mappingData as Record<string, unknown>)) {
            if (typeof parser !== 'string' || !parser.startsWith('ksy:')) continue;
            if (!overwrite && getParserForExtension(ext) !== null) continue;
            saveExtensionMapping(ext, parser as ParserType);
            mappings++;
        }
    }
    return { ...result, mappings };
}
