/**
 * KSY スキーマ → BinaryRange ツリーのパース（DynamicParser）のテスト
 */

import { describe, expect, it } from 'vitest';
import { parseBinary, parseKsySchema } from '../../src/ksy/DynamicParser';
import type { BinaryRange } from '../../src/BinaryRange';
import { saveKsy } from '../../src/ksyStorage';
import { SENSOR_LOG_HEX, SENSOR_LOG_KSY, hexToBuffer } from '../fixtures/data';

/** 名前をたどって子の範囲を取り出す（見つからなければテストを失敗させる） */
function child(range: BinaryRange, ...names: string[]): BinaryRange {
    let current = range;
    for (const name of names) {
        const next = current.subRanges.find(sub => sub.name === name);
        if (!next) {
            throw new Error(`"${name}" がありません（あるのは ${current.subRanges.map(sub => sub.name).join(', ')}）`);
        }
        current = next;
    }
    return current;
}

/** 範囲のオフセットと長さ */
function span(range: BinaryRange): [number, number] {
    return [range.data.byteOffset, range.data.byteLength];
}

/** スキーマの YAML とデータの 16 進ダンプからパースする */
function parse(yaml: string, hex: string, schemaName?: string) {
    return parseBinary(hexToBuffer(hex), parseKsySchema(yaml), schemaName);
}

describe('センサーログ（説明書のサンプル）', () => {
    const result = parse(SENSOR_LOG_KSY, SENSOR_LOG_HEX);

    it('最後までエラーなく読める', () => {
        expect(result.error).toBeUndefined();
        expect(result.warnings).toEqual([]);
        expect(result.bytesRead).toBe(44);
    });

    it('ルートは meta.id の名前で、データ全体を包む', () => {
        expect(result.root.name).toBe('サンプル-センサーログ');
        expect(span(result.root)).toEqual([0, 44]);
        expect(result.root.doc).toBe('説明書用のセンサーログ形式');
    });

    it('整数を読み、型名を付けて表示する', () => {
        expect(child(result.root, 'header', 'version').interpret()).toBe('1 (U2)');
        expect(child(result.root, 'count').interpret()).toBe('3 (U2)');
    });

    it('repeat-expr にフィールド名を書くと、その値の回数だけ繰り返して配列にする', () => {
        const records = child(result.root, 'records');
        expect(records.isArray).toBe(true);
        expect(records.subRanges.map(sub => sub.name)).toEqual(['records[0]', 'records[1]', 'records[2]']);
        expect(span(records)).toEqual([8, 36]);
    });

    it('項目名の「-」の左が同じで連続する項目は、その名前のノードにまとめる', () => {
        const record = child(result.root, 'records', 'records[1]');
        expect(record.subRanges.map(sub => sub.name)).toEqual(['sensor', 'label']);
        const sensor = child(record, 'sensor');
        expect(sensor.subRanges.map(sub => sub.name)).toEqual(['id', 'temperature']);
        expect(span(sensor)).toEqual([20, 4]);
        expect(child(sensor, 'temperature').interpret()).toBe('282 (S2)');
    });

    it('符号付き整数の負の値と、size 指定の文字列（NUL は表示しない）', () => {
        const record = child(result.root, 'records', 'records[2]');
        expect(child(record, 'sensor', 'temperature').interpret()).toBe('-10 (S2)');
        expect(child(record, 'label').interpret()).toBe('"OUTSIDE" (String(ascii))');
    });

    it('16 進表示にすると、符号付きでもバイト列そのままの値を出す', () => {
        const temperature = child(result.root, 'records', 'records[2]', 'sensor', 'temperature');
        expect(temperature.interpret({ radix: 16 })).toBe('0xFFF6 (S2)');
    });

    it('doc を各項目の説明として持つ', () => {
        expect(child(result.root, 'header').doc).toBe('ファイルヘッダ');
        expect(child(result.root, 'records', 'records[0]', 'sensor', 'id').doc).toBe('センサー番号');
    });
});

describe('基本型', () => {
    it('エンディアンは meta.endian に従い、型名の末尾（be / le）で個別に変えられる', () => {
        const yaml = `
meta:
  id: t
  endian: be
seq:
  - id: a
    type: u2
  - id: b
    type: u2le
  - id: c
    type: u4
`;
        const result = parse(yaml, '01 02 01 02 00 00 01 00');
        expect(child(result.root, 'a').interpret()).toBe('258 (U2)');
        expect(child(result.root, 'b').interpret()).toBe('513 (U2LE)');
        expect(child(result.root, 'c').interpret()).toBe('256 (U4)');
    });

    it('strz は NUL までを読み、NUL も含めて進む', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: name
    type: strz
    encoding: ascii
  - id: next
    type: u1
`;
        const result = parse(yaml, '41 42 00 07');
        expect(child(result.root, 'name').interpret()).toBe('"AB" (String(ascii))');
        expect(span(child(result.root, 'next'))).toEqual([3, 1]);
        expect(child(result.root, 'next').interpret()).toBe('7 (U1)');
    });

    it('bytes は size のバイト数を 16 進で表示する', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: len
    type: u1
  - id: body
    type: bytes
    size: len
`;
        const result = parse(yaml, '03 AA BB CC DD');
        expect(child(result.root, 'body').interpret()).toBe('0xAABBCC (Bytes)');
        expect(child(result.root, '未解析データ').interpret()).toBe('0xDD (Bytes)');
    });

    it('bytes に size と繰り返しを両方指定できる（要望 15 の確認）', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: blocks
    type: bytes
    size: 2
    repeat: expr
    repeat-expr: 3
`;
        const result = parse(yaml, '01 02 03 04 05 06');
        expect(result.error).toBeUndefined();
        const blocks = child(result.root, 'blocks');
        expect(blocks.isArray).toBe(true);
        expect(blocks.subRanges.map(sub => sub.interpret())).toEqual(['0x0102 (Bytes)', '0x0304 (Bytes)', '0x0506 (Bytes)']);
    });

    it('読み残したバイトは「未解析データ」にする', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: a
    type: u1
`;
        const result = parse(yaml, '01 02 03');
        expect(span(child(result.root, '未解析データ'))).toEqual([1, 2]);
    });
});

describe('if・consume', () => {
    const yaml = `
meta:
  id: t
seq:
  - id: kind
    type: u1
  - id: as-u2
    type: u2le
    if: kind == 1
  - id: as-u1
    type: u1
    if: kind != 1 and not (kind == 9)
`;

    it('if が真の項目だけ読む', () => {
        const one = parse(yaml, '01 34 12');
        expect(child(one.root, 'as').subRanges.map(sub => sub.name)).toEqual(['u2']);
        const two = parse(yaml, '02 05');
        expect(child(two.root, 'as').subRanges.map(sub => sub.name)).toEqual(['u1']);
    });

    it('and / not を使った条件も評価できる', () => {
        const nine = parse(yaml, '09 05');
        expect(nine.root.subRanges.map(sub => sub.name)).toEqual(['kind', '未解析データ']);
    });

    it('if に JavaScript を書いても実行せず、読まずに警告を出す', () => {
        const evil = `
meta:
  id: t
seq:
  - id: kind
    type: u1
  - id: body
    type: u1
    if: kind.constructor.constructor("globalThis.__pwned = 1")()
`;
        const result = parse(evil, '01 02');
        expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
        expect(result.root.subRanges.map(sub => sub.name)).toEqual(['kind', '未解析データ']);
        expect(result.warnings.some(w => w.includes('body') && w.includes('if'))).toBe(true);
    });

    it('if の中で算術・ビット演算を使える', () => {
        const flags = `
meta:
  id: t
seq:
  - id: flags
    type: u1
  - id: extra
    type: u1
    if: (flags & 0x04) != 0 and flags * 2 > 4
`;
        expect(parse(flags, '04 09').root.subRanges.map(sub => sub.name)).toEqual(['flags', 'extra']);
        expect(parse(flags, '02 09').root.subRanges.map(sub => sub.name)).toEqual(['flags', '未解析データ']);
    });

    it('consume: false の項目は位置を進めず、構造にも出さない（値は後ろの式から使える）', () => {
        const peek = `
meta:
  id: t
seq:
  - id: peek
    type: u1
    consume: false
  - id: body
    type: bytes
    size: peek
`;
        const result = parse(peek, '02 AA BB');
        expect(result.root.subRanges.map(sub => sub.name)).toEqual(['body', '未解析データ']);
        expect(child(result.root, 'body').interpret()).toBe('0x02AA (Bytes)');
    });
});

describe('「-」による入れ子', () => {
    const parseNames = (names: string[]) => {
        const yaml = ['meta:', '  id: t', 'seq:', ...names.flatMap(name => [`  - id: ${name}`, '    type: u1'])].join('\n');
        return parse(yaml, names.map(() => '00').join(' ')).root;
    };
    const shape = (range: BinaryRange): unknown =>
        range.subRanges.length === 0 ? range.name : { [range.name]: range.subRanges.map(shape) };

    it('a-b-c は a › b › c に入れ子にする', () => {
        expect(parseNames(['a-b-c', 'a-b-d', 'a-e']).subRanges.map(shape)).toEqual([{ a: [{ b: ['c', 'd'] }, 'e'] }]);
    });

    it('連続していない同じ接頭辞は、別々のまとまりにする', () => {
        expect(parseNames(['x-a', 'y', 'x-b']).subRanges.map(shape)).toEqual([{ x: ['a'] }, 'y', { x: ['b'] }]);
    });

    it('先頭・末尾の「-」はまとめない', () => {
        expect(parseNames(['-a', 'b-']).subRanges.map(shape)).toEqual(['-a', 'b-']);
    });
});

describe('パースの失敗', () => {
    it('データが足りないと、失敗した項目の位置・オフセット・原因を返す', () => {
        // 3 件のはずが、2 件目のラベルの途中で切れている
        const truncated = SENSOR_LOG_HEX.split(' ').slice(0, 26).join(' ');
        const result = parse(SENSOR_LOG_KSY, truncated);
        expect(result.error).toEqual({
            message: 'データが足りません（8 バイト必要ですが、残りは 2 バイトです）',
            path: ['records[1]', 'label'],
            offset: 24,
        });
    });

    it('失敗したときも、失敗した所までの結果と、失敗した項目（error 付き）を構造に残す', () => {
        const truncated = SENSOR_LOG_HEX.split(' ').slice(0, 26).join(' ');
        const { root } = parse(SENSOR_LOG_KSY, truncated);
        expect(child(root, 'count').interpret()).toBe('3 (U2)');
        const records = child(root, 'records');
        expect(records.subRanges.map(sub => sub.name)).toEqual(['records[0]', 'records[1]']);
        const failed = child(records, 'records[1]', 'label');
        expect(failed.error).toContain('データが足りません');
        expect(child(records, 'records[1]', 'sensor', 'temperature').interpret()).toBe('282 (S2)');
        // 失敗した項目より後ろの、読めなかったバイト
        expect(span(child(root, '未解析データ'))).toEqual([24, 2]);
    });

    it('存在しない型は、型名を含むメッセージで失敗する', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: a
    type: nothing
`;
        const result = parse(yaml, '00');
        expect(result.error?.path).toEqual(['a']);
        expect(result.error?.message).toContain('"nothing" が見つかりません');
    });

    it('repeat-expr の名前が無いと、その項目の名前で失敗する', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: items
    type: u1
    repeat: expr
    repeat-expr: missing
`;
        const result = parse(yaml, '00');
        expect(result.error?.path).toEqual(['items']);
        expect(result.error?.message).toContain('"missing" が見つかりません');
    });

    it('size・repeat-expr の計算式が負の数や小数になると、その項目で失敗する', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: len
    type: u1
  - id: body
    type: bytes
    size: len - 5
`;
        const result = parse(yaml, '02 AA BB');
        expect(result.error?.path).toEqual(['body']);
        expect(result.error?.message).toContain('0 以上の整数');
    });

    it('contents が違うときは警告にして、読み進める', () => {
        const wrong = 'FF' + SENSOR_LOG_HEX.slice(2);
        const result = parse(SENSOR_LOG_KSY, wrong);
        expect(result.error).toBeUndefined();
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toContain('magic');
        expect(result.warnings[0]).toContain('期待: 53 4C 4F 47、実際: FF 4C 4F 47');
    });
});

describe('size・repeat-expr の計算式', () => {
    it('size に計算式を書ける（length - 2 など）', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: length
    type: u1
  - id: body
    type: bytes
    size: length - 2
  - id: tail
    type: u1
`;
        const result = parse(yaml, '04 AA BB CC');
        expect(span(child(result.root, 'body'))).toEqual([1, 2]);
        expect(span(child(result.root, 'tail'))).toEqual([3, 1]);
    });

    it('repeat-expr に計算式を書ける（括弧・掛け算・ビット演算）', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: rows
    type: u1
  - id: flags
    type: u1
  - id: cells
    type: u1
    repeat: expr
    repeat-expr: (rows * 2) + (flags & 0x01)
`;
        const result = parse(yaml, '02 01 0A 0B 0C 0D 0E');
        expect(child(result.root, 'cells').subRanges).toHaveLength(5);
        expect(result.error).toBeUndefined();
    });

    it('- を含む項目名も、そのまま size に書ける', () => {
        const yaml = `
meta:
  id: t
seq:
  - id: name-len
    type: u1
  - id: label
    type: str
    size: name-len
`;
        expect(span(child(parse(yaml, '02 41 42').root, 'label'))).toEqual([1, 2]);
    });
});

describe('保存済みスキーマを型として使う', () => {
    const header = `
meta:
  id: 通信-機器A-ヘッダ
  endian: be
seq:
  - id: length
    type: u2
`;

    it('同じグループのスキーマは、グループ名を省いて書ける（エンディアンは参照先に従う）', () => {
        saveKsy('通信-機器A-ヘッダ', header);
        const command = `
meta:
  id: 通信-機器A-コマンド
  endian: le
seq:
  - id: head
    type: ヘッダ
  - id: code
    type: u2
`;
        const result = parse(command, '00 01 02 00', '通信-機器A-コマンド');
        expect(result.error).toBeUndefined();
        expect(child(result.root, 'head', 'length').interpret()).toBe('1 (U2)');
        expect(child(result.root, 'code').interpret()).toBe('2 (U2)');
    });

    it('自分のサブパーサー（自分の名前-型名）を先に探す', () => {
        saveKsy('通信-機器A-ヘッダ', header);
        const result = parse('meta:\n  id: 通信-機器A\nseq:\n  - id: head\n    type: ヘッダ\n', '00 05', '通信-機器A');
        expect(child(result.root, 'head', 'length').interpret()).toBe('5 (U2)');
    });

    it('文字コードも参照先の meta.encoding に従い、参照元に戻ると元の文字コードになる', () => {
        saveKsy('名前', 'meta:\n  id: 名前\n  encoding: shift_jis\nseq:\n  - id: text\n    type: str\n    size: 2\n');
        const yaml = 'meta:\n  id: t\n  encoding: utf-8\nseq:\n  - id: sjis\n    type: 名前\n  - id: utf8\n    type: str\n    size: 3\n';
        // 82 A0 = Shift_JIS の「あ」、E3 81 82 = UTF-8 の「あ」
        const result = parse(yaml, '82 A0 E3 81 82');
        expect(child(result.root, 'sjis', 'text').interpret()).toContain('あ');
        expect(child(result.root, 'utf8').interpret()).toContain('あ');
    });

    it('型を使うフィールドに doc があれば、型側の doc より優先する（なければ型側の doc）', () => {
        saveKsy('通信-機器A-ヘッダ', 'meta:\n  id: 通信-機器A-ヘッダ\ndoc: ヘッダの説明\nseq:\n  - id: length\n    type: u1\n');
        const yaml = `
meta:
  id: 通信-機器A
seq:
  - id: first
    type: ヘッダ
    doc: 1 つ目のヘッダ
  - id: second
    type: ヘッダ
  - id: inner
    type: box
    doc: フィールドの説明
  - id: plain
    type: box
types:
  box:
    doc: 型の説明
    seq:
      - id: v
        type: u1
`;
        const result = parse(yaml, '01 02 03 04', '通信-機器A');
        expect(child(result.root, 'first').doc).toBe('1 つ目のヘッダ');
        expect(child(result.root, 'second').doc).toBe('ヘッダの説明');
        expect(child(result.root, 'inner').doc).toBe('フィールドの説明');
        expect(child(result.root, 'plain').doc).toBe('型の説明');
    });

    it('参照先の中で失敗すると、参照元からの位置で返す', () => {
        saveKsy('通信-機器A-ヘッダ', header);
        const result = parse('meta:\n  id: 通信-機器A\nseq:\n  - id: head\n    type: ヘッダ\n', '00', '通信-機器A');
        expect(result.error?.path).toEqual(['head', 'length']);
    });
});

describe('スキーマのテキスト形式', () => {
    it('JSON でも YAML と同じスキーマになる', () => {
        const json = JSON.stringify({ meta: { id: 't', endian: 'le' }, seq: [{ id: 'a', type: 'u2' }] });
        const result = parse(json, '01 02');
        expect(child(result.root, 'a').interpret()).toBe('513 (U2)');
    });
});
