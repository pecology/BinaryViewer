/**
 * スキーマ名の階層（パーサー選択・パーサー管理の一覧）のテスト
 */

import { describe, expect, it } from 'vitest';
import {
    buildSchemaTree,
    getRelativeSchemaName,
    moveSchemaTreeNode,
    resolveSchemaReference,
    walkSchemaTree,
    type SchemaTreeNode,
} from '../../src/schemaTree';

/** ツリーを「深さ:表示名」の並びにする */
function flatten(tree: SchemaTreeNode[]): string[] {
    const lines: string[] = [];
    walkSchemaTree(tree, (node, depth) => lines.push(`${depth}:${node.label}${node.name ? '' : '/'}`));
    return lines;
}

const names = ['通信-機器A', '通信-機器A-コマンド', '通信-機器A-ヘッダ', '通信-機器B-状態', '画像-png'];

describe('階層ツリー', () => {
    it('「-」で区切って階層にし、途中の階層だけのノードは name を持たない', () => {
        expect(flatten(buildSchemaTree(names))).toEqual([
            '0:画像/', '1:png',
            '0:通信/', '1:機器A', '2:コマンド', '2:ヘッダ', '1:機器B/', '2:状態',
        ]);
    });

    it('保存した表示順があればその順、無いノードは後ろに名前順で置く', () => {
        const tree = buildSchemaTree(names, ['通信', '画像', '通信-機器A-ヘッダ']);
        expect(flatten(tree)).toEqual([
            '0:通信/', '1:機器A', '2:ヘッダ', '2:コマンド', '1:機器B/', '2:状態',
            '0:画像/', '1:png',
        ]);
    });

    it('同じ階層の中で上下に動かした後の表示順を返す（端では null）', () => {
        const tree = buildSchemaTree(names);
        const order = moveSchemaTreeNode(tree, '通信-機器A-ヘッダ', -1);
        expect(order).not.toBeNull();
        expect(flatten(buildSchemaTree(names, order!))).toEqual([
            '0:画像/', '1:png',
            '0:通信/', '1:機器A', '2:ヘッダ', '2:コマンド', '1:機器B/', '2:状態',
        ]);
        expect(moveSchemaTreeNode(buildSchemaTree(names), '画像', -1)).toBeNull();
    });
});

describe('型に書いたスキーマ名の解決', () => {
    const exists = (name: string) => names.includes(name);

    it('サブパーサー → 同じグループ → フルネームの順に探す', () => {
        expect(resolveSchemaReference('通信-機器A', 'ヘッダ', exists)).toBe('通信-機器A-ヘッダ');
        expect(resolveSchemaReference('通信-機器A-コマンド', 'ヘッダ', exists)).toBe('通信-機器A-ヘッダ');
        expect(resolveSchemaReference('通信-機器B-状態', '画像-png', exists)).toBe('画像-png');
        expect(resolveSchemaReference('通信-機器B-状態', 'ヘッダ', exists)).toBeNull();
    });

    it('参照元から見た一番短い書き方を返す', () => {
        expect(getRelativeSchemaName('通信-機器A-コマンド', '通信-機器A-ヘッダ', exists)).toBe('ヘッダ');
        expect(getRelativeSchemaName('通信-機器B-状態', '通信-機器A-ヘッダ', exists)).toBe('通信-機器A-ヘッダ');
    });
});
