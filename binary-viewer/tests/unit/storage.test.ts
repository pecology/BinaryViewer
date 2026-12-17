/**
 * localStorage への保存（スキーマ・設定・拡張子の紐付け・エクスポート / インポート・古いキーの移行）のテスト
 */

import { describe, expect, it, vi } from 'vitest';
import {
    deleteKsy,
    exportSchemaBundle,
    importSchemaBundle,
    isKsyPart,
    listKsyNames,
    loadKsy,
    loadSchemaOrder,
    renameKsy,
    saveKsy,
    saveSchemaOrder,
    setKsyPart,
} from '../../src/ksyStorage';
import { getAllExtensionMappings, getExtensionFromFileName, getParserForExtension, saveExtensionMapping } from '../../src/extensionMapping';
import { STORAGE_PREFIX } from '../../src/storageKeys';

describe('スキーマの保存', () => {
    it('保存した名前の一覧を名前順で返す', () => {
        saveKsy('b', 'x');
        saveKsy('a', 'y');
        expect(listKsyNames()).toEqual(['a', 'b']);
        expect(loadKsy('a')).toBe('y');
    });

    it('キーにはすべて binary-viewer: を付ける', () => {
        saveKsy('a', 'x');
        setKsyPart('a', true);
        saveSchemaOrder(['a']);
        saveExtensionMapping('.bin', 'ksy:a');
        for (let i = 0; i < localStorage.length; i++) {
            expect(localStorage.key(i)).toMatch(new RegExp(`^${STORAGE_PREFIX}`));
        }
    });

    it('名前の変更先に同名があれば上書きしない', () => {
        saveKsy('a', '1');
        saveKsy('b', '2');
        expect(renameKsy('a', 'b').success).toBe(false);
        expect(loadKsy('b')).toBe('2');
        expect(loadKsy('a')).toBe('1');
    });

    it('削除すると、使われなくなったノード（スキーマ・空になったグループ）を表示順から除く', () => {
        saveKsy('通信-機器A-ヘッダ', 'x');
        saveKsy('通信-機器B', 'y');
        saveKsy('サンプル', 'z');
        saveSchemaOrder(['サンプル', '通信', '通信-機器B', '通信-機器A', '通信-機器A-ヘッダ']);
        deleteKsy('通信-機器A-ヘッダ');
        expect(loadSchemaOrder()).toEqual(['サンプル', '通信', '通信-機器B']);
    });

    it('名前を変更すると、表示順の位置は引き継ぎ、空になった元のグループは除く', () => {
        saveKsy('旧-a', 'x');
        saveKsy('b', 'y');
        saveSchemaOrder(['旧', '旧-a', 'b']);
        expect(renameKsy('旧-a', '旧-c').success).toBe(true);
        expect(loadSchemaOrder()).toEqual(['旧', '旧-c', 'b']);
        // 別のグループへ移すと、元のグループ「旧」は無くなる（移したスキーマの位置は残る）
        expect(renameKsy('旧-c', '新-c').success).toBe(true);
        expect(loadSchemaOrder()).toEqual(['新-c', 'b']);
    });
});

describe('拡張子の紐付け', () => {
    it('拡張子は小文字にそろえる', () => {
        expect(getExtensionFromFileName('Sensor_0128.SLOG')).toBe('.slog');
        saveExtensionMapping('.slog', 'ksy:センサーログ');
        expect(getParserForExtension('.slog')).toBe('ksy:センサーログ');
    });
});

describe('エクスポート / インポート（version 2）', () => {
    function prepareSource() {
        saveKsy('通信-機器A', 'meta:\n  id: 通信-機器A\n');
        saveKsy('通信-機器A-ヘッダ', 'meta:\n  id: 通信-機器A-ヘッダ\n');
        setKsyPart('通信-機器A-ヘッダ', true);
        saveSchemaOrder(['通信', '通信-機器A', '通信-機器A-ヘッダ']);
        saveExtensionMapping('.dat', 'ksy:通信-機器A');
    }

    it('スキーマに加えて、選択肢に出さない・並び順・拡張子の紐付けを書き出す', () => {
        prepareSource();
        const bundle = exportSchemaBundle();
        expect(bundle.format).toBe('binary-viewer-schemas');
        expect(bundle.version).toBe(2);
        expect(Object.keys(bundle.schemas).sort()).toEqual(['通信-機器A', '通信-機器A-ヘッダ']);
        expect(bundle.hiddenFromPicker).toEqual(['通信-機器A-ヘッダ']);
        expect(bundle.order).toEqual(['通信', '通信-機器A', '通信-機器A-ヘッダ']);
        expect(bundle.extensionMappings).toEqual({ '.dat': 'ksy:通信-機器A' });
    });

    it('書き出したものを空の環境に読み込むと、同じ状態に戻る', () => {
        prepareSource();
        const bundle = JSON.parse(JSON.stringify(exportSchemaBundle()));
        localStorage.clear();
        const result = importSchemaBundle(bundle, false);
        expect(result.errors).toEqual([]);
        expect(result.mappings).toBe(1);
        expect(exportSchemaBundle()).toEqual(bundle);
        expect(isKsyPart('通信-機器A-ヘッダ')).toBe(true);
    });

    it('上書きしないときは、既にある拡張子の紐付けと並び順を残す', () => {
        prepareSource();
        const bundle = exportSchemaBundle();
        localStorage.clear();
        saveExtensionMapping('.dat', 'ksy:別のスキーマ');
        saveSchemaOrder(['別']);
        importSchemaBundle(bundle, false);
        expect(getParserForExtension('.dat')).toBe('ksy:別のスキーマ');
        expect(loadSchemaOrder()).toEqual(['別', '通信', '通信-機器A', '通信-機器A-ヘッダ']);
    });

    it('上書きするときは、拡張子の紐付けを置き換える', () => {
        prepareSource();
        const bundle = exportSchemaBundle();
        saveExtensionMapping('.dat', 'ksy:別のスキーマ');
        importSchemaBundle(bundle, true);
        expect(getParserForExtension('.dat')).toBe('ksy:通信-機器A');
    });

    it('version 1（スキーマ名 → 中身だけ）のファイルも読める', () => {
        const result = importSchemaBundle({ a: 'meta:\n  id: a\n' }, false);
        expect(result.imported).toEqual(['a']);
        expect(result.mappings).toBe(0);
        expect(loadKsy('a')).toBe('meta:\n  id: a\n');
    });

    it('スキーマのファイルでない JSON はエラーにする', () => {
        expect(() => importSchemaBundle([1, 2], false)).toThrow();
    });
});

describe('古いキー（接頭辞なし）の移行', () => {
    /** 移行はモジュールを読み込んだときに走るので、読み込み直して確かめる */
    async function reloadStorageKeys() {
        vi.resetModules();
        await import('../../src/storageKeys');
    }

    it('接頭辞なしのキーを binary-viewer: 付きに移す', async () => {
        localStorage.setItem('ksy:a', 'schema');
        localStorage.setItem('ksy-part:a', '1');
        localStorage.setItem('ksy-order', '["a"]');
        localStorage.setItem('display:value-radix', '16');
        await reloadStorageKeys();
        expect(localStorage.getItem('ksy:a')).toBeNull();
        expect(localStorage.getItem('binary-viewer:ksy:a')).toBe('schema');
        expect(localStorage.getItem('binary-viewer:ksy-part:a')).toBe('1');
        expect(localStorage.getItem('binary-viewer:ksy-order')).toBe('["a"]');
        expect(localStorage.getItem('binary-viewer:display:value-radix')).toBe('16');
    });

    it('組み込みパーサー（zip / text）への拡張子の紐付けは移さない', async () => {
        localStorage.setItem('ext-parser:.zip', 'zip');
        localStorage.setItem('ext-parser:.slog', 'ksy:センサーログ');
        await reloadStorageKeys();
        expect(getAllExtensionMappings()).toEqual({ '.slog': 'ksy:センサーログ' });
        expect(localStorage.getItem('ext-parser:.zip')).toBeNull();
    });

    it('新しいキーが既にあれば、そちらを残す', async () => {
        localStorage.setItem('binary-viewer:ksy:a', 'new');
        localStorage.setItem('ksy:a', 'old');
        await reloadStorageKeys();
        expect(localStorage.getItem('binary-viewer:ksy:a')).toBe('new');
    });

    it('ほかのツールのキーには触らない', async () => {
        localStorage.setItem('other-tool:setting', 'x');
        await reloadStorageKeys();
        expect(localStorage.getItem('other-tool:setting')).toBe('x');
    });
});
