/**
 * KSY の式の評価器（ExpressionEvaluator）のテスト
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ExpressionError, evaluateExpression, isTruthy } from '../../src/ksy/ExpressionEvaluator';

const evaluate = (expr: string, values: Record<string, unknown> = {}) => evaluateExpression(expr, values);

describe('演算', () => {
    it('算術・ビット演算の優先順位は JavaScript と同じ', () => {
        expect(evaluate('1 + 2 * 3')).toBe(7);
        expect(evaluate('(1 + 2) * 3')).toBe(9);
        expect(evaluate('10 - 4 - 3')).toBe(3);
        expect(evaluate('7 % 4')).toBe(3);
        expect(evaluate('0x0F & 0b0110 | 1 << 4')).toBe(0x16);
        expect(evaluate('0xF0 >> 4 ^ 1')).toBe(14);
        expect(evaluate('-3 + ~0')).toBe(-4);
    });

    it('比較と論理（and / or / not と && / || / !）', () => {
        expect(evaluate('1 < 2 and 2 <= 2 and 3 > 2 and 3 >= 3')).toBe(true);
        expect(evaluate('1 == 2 or not (1 != 1)')).toBe(true);
        expect(evaluate('1 == 1 && !(2 == 2) || false')).toBe(false);
        expect(evaluate('true')).toBe(1);
    });

    it('項目名を変数として使える（- を含む名前・予約語の名前も）', () => {
        const values = { 'header-version': 3, if: 1, flags: 0, kind: 'ABCD' };
        expect(evaluate('header-version >= 2 and flags == 0', values)).toBe(true);
        expect(evaluate('if == 1', values)).toBe(true);
        expect(evaluate('kind == "ABCD"', values)).toBe(true);
        expect(evaluate("kind != 'ABCE'", values)).toBe(true);
    });

    it('- でつながった名前は、項目があればその名前、なければ引き算として読む', () => {
        expect(evaluate('a-b', { a: 5, b: 2 })).toBe(3);
        expect(evaluate('a-b', { a: 5, b: 2, 'a-b': 100 })).toBe(100);
        expect(evaluate('a-b-c', { 'a-b': 10, c: 1 })).toBe(9);
    });

    it('バイト列どうしの == は中身で比べる', () => {
        const values = { x: new Uint8Array([1, 2]), y: new Uint8Array([1, 2]), z: new Uint8Array([1, 3]) };
        expect(evaluate('x == y', values)).toBe(true);
        expect(evaluate('x == z', values)).toBe(false);
    });

    it('and / or は左だけで決まれば右を評価しない', () => {
        expect(evaluate('has > 0 and missing == 1', { has: 0 })).toBe(false);
        expect(evaluate('has == 0 or missing == 1', { has: 0 })).toBe(true);
    });

    it('真偽の判定: 0・空文字は偽', () => {
        expect(isTruthy(0)).toBe(false);
        expect(isTruthy('')).toBe(false);
        expect(isTruthy(2)).toBe(true);
        expect(isTruthy('a')).toBe(true);
    });
});

describe('評価できない式', () => {
    it.each([
        ['知らない項目名', 'missing == 1'],
        ['書き方の誤り', '1 +'],
        ['閉じ括弧がない', '(1 + 2'],
        ['演算子が抜けている', '1 2'],
        ['使えない文字', 'a; b'],
        ['文字列の計算', 'kind * 2'],
        ['0 で割る', '1 / 0'],
    ])('%s はエラーになる', (_label, expr) => {
        expect(() => evaluate(expr, { a: 1, b: 2, kind: 'x' })).toThrow(ExpressionError);
    });
});

describe('JavaScript を実行しない', () => {
    afterEach(() => {
        delete (globalThis as Record<string, unknown>).__pwned;
    });

    it.each([
        'constructor.constructor("globalThis.__pwned = 1")()',
        'globalThis.__pwned = 1',
        '(() => { globalThis.__pwned = 1 })()',
        'x["constructor"]',
        'x.constructor',
        '`${1}`',
        'toString',
        '__proto__',
    ])('%s は評価できず、何も実行されない', expr => {
        expect(() => evaluate(expr, { x: 1 })).toThrow(ExpressionError);
        expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
    });
});
