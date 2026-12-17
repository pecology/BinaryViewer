/**
 * スキーマのテキスト処理（簡易 YAML パーサー・CSV ⇔ YAML 変換・meta.id の書き換え）のテスト
 */

import { describe, expect, it } from 'vitest';
import { parseYaml } from '../../src/ksy/YamlParser';
import {
    convertSchemaTextToCsv,
    convertSchemaTextToYaml,
    csvToSchemaObject,
    extractNonGuiMetaYaml,
    extractNonGuiSchemaYaml,
    isCsvSchemaText,
    parseCsv,
} from '../../src/ksy/CsvSchema';
import { setSchemaMetaId } from '../../src/ksy/SchemaMeta';
import { parseBinary, parseKsySchema } from '../../src/ksy/DynamicParser';
import { SENSOR_LOG_HEX, SENSOR_LOG_KSY, hexToBuffer } from '../fixtures/data';

describe('簡易 YAML パーサー', () => {
    it('入れ子のマップ・リスト・数値・16 進・インラインの配列を読む', () => {
        const obj = parseYaml(SENSOR_LOG_KSY);
        expect(obj['meta']).toEqual({ id: 'サンプル-センサーログ', endian: 'le', encoding: 'ascii' });
        const seq = obj['seq'] as Record<string, unknown>[];
        expect(seq.map(field => field['id'])).toEqual(['header', 'count', 'records']);
        expect(seq[2]['repeat-expr']).toBe('count');
        const types = obj['types'] as Record<string, Record<string, unknown>>;
        const magic = (types['header']['seq'] as Record<string, unknown>[])[0];
        expect(magic['contents']).toEqual([0x53, 0x4c, 0x4f, 0x47]);
        expect((types['record']['seq'] as Record<string, unknown>[])[2]['size']).toBe(8);
    });

    it('# 以降はコメントとして無視する', () => {
        expect(parseYaml('a: 1 # コメント\n# 行全体のコメント\nb: x')).toEqual({ a: 1, b: 'x' });
    });

    it('引用符で囲んだ文字列は文字列のまま', () => {
        expect(parseYaml('a: "12"\nb: \'x: y\'')).toEqual({ a: '12', b: 'x: y' });
    });

    it('空のテキストは空のオブジェクト', () => {
        expect(parseYaml('')).toEqual({});
    });
});

describe('CSV 形式のスキーマ', () => {
    it('見出しが scope で始まるテキストを CSV と判定する', () => {
        expect(isCsvSchemaText('scope,id,type\n')).toBe(true);
        expect(isCsvSchemaText('﻿scope,id,type\n')).toBe(true);
        expect(isCsvSchemaText('meta:\n  id: t')).toBe(false);
    });

    it('引用符の中のカンマ・改行・"" を読める', () => {
        expect(parseCsv('a,"b,c","d\ne","f""g"\n1,2,3,4')).toEqual([
            ['a', 'b,c', 'd\ne', 'f"g'],
            ['1', '2', '3', '4'],
        ]);
    });

    it('YAML → CSV → YAML と変換しても、同じスキーマとしてパースできる', () => {
        const csv = convertSchemaTextToCsv(SENSOR_LOG_KSY);
        expect(isCsvSchemaText(csv)).toBe(true);
        const yaml = convertSchemaTextToYaml(csv);
        expect(parseYaml(yaml)).toEqual(parseYaml(SENSOR_LOG_KSY));
    });

    it('CSV のままでもパースでき、YAML と同じ結果になる', () => {
        const csv = convertSchemaTextToCsv(SENSOR_LOG_KSY);
        const data = hexToBuffer(SENSOR_LOG_HEX);
        const fromCsv = parseBinary(data, parseKsySchema(csv));
        const fromYaml = parseBinary(data, parseKsySchema(SENSOR_LOG_KSY));
        expect(fromCsv.error).toBeUndefined();
        expect(fromCsv.root.subRanges.map(range => range.interpret())).toEqual(fromYaml.root.subRanges.map(range => range.interpret()));
    });

    it('scope・id・type の列が無い CSV はエラーにする', () => {
        expect(() => csvToSchemaObject('scope,name\n,a')).toThrow('scope, id, type');
    });
});

describe('GUI ビルダーで扱わない部分の抜き出し', () => {
    it('トップレベルの doc と types を残す（meta と seq は含めない）', () => {
        const extra = extractNonGuiSchemaYaml(SENSOR_LOG_KSY);
        const obj = parseYaml(extra);
        expect(obj['doc']).toBe('説明書用のセンサーログ形式');
        expect(Object.keys(obj['types'] as object)).toEqual(['header', 'record']);
        expect(obj['meta']).toBeUndefined();
        expect(obj['seq']).toBeUndefined();
    });

    it('doc も types も無ければ空文字', () => {
        expect(extractNonGuiSchemaYaml('meta:\n  id: t\nseq:\n  - id: a\n    type: u1\n')).toBe('');
    });

    it('meta は id・endian 以外（encoding・file-extension など）を残す', () => {
        const text = 'meta:\n  id: t\n  endian: be\n  file-extension: [bin, dat]\n  encoding: utf-8\nseq:\n  - id: a\n    type: u1\n';
        const extra = extractNonGuiMetaYaml(text);
        expect(parseYaml(`meta:\n${extra}`)['meta']).toEqual({ 'file-extension': ['bin', 'dat'], encoding: 'utf-8' });
        expect(extractNonGuiMetaYaml('meta:\n  id: t\n  endian: le\nseq: []\n')).toBe('');
    });
});

describe('meta.id の書き換え', () => {
    it('YAML の meta.id を書き換え、ほかの行はそのまま', () => {
        const replaced = setSchemaMetaId(SENSOR_LOG_KSY, '新しい-名前');
        expect(parseYaml(replaced)['meta']).toEqual({ id: '新しい-名前', endian: 'le', encoding: 'ascii' });
        expect(replaced.split('\n').slice(2)).toEqual(SENSOR_LOG_KSY.split('\n').slice(2));
    });

    it('meta が無ければ先頭に足す', () => {
        expect(parseYaml(setSchemaMetaId('seq: []', 'x'))['meta']).toEqual({ id: 'x' });
    });

    it('数値に見える名前は引用符で囲み、文字列のまま読めるようにする', () => {
        expect(parseYaml(setSchemaMetaId('meta:\n  id: a\n', '123'))['meta']).toEqual({ id: '123' });
    });

    it('JSON の meta.id も書き換える', () => {
        const json = setSchemaMetaId('{"meta":{"id":"a","endian":"le"},"seq":[]}', 'b');
        expect(JSON.parse(json).meta).toEqual({ id: 'b', endian: 'le' });
    });

    it('CSV はそのまま返す', () => {
        const csv = 'scope,id,type\n@meta,id,a\n';
        expect(setSchemaMetaId(csv, 'b')).toBe(csv);
    });
});
