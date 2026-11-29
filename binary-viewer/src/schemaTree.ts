/**
 * スキーマ名の階層化
 *
 * スキーマ名を「-」で区切り、パーサー選択やスキーマ一覧で階層表示するためのツリーを作る。
 * 例: "通信-機器A-コマンド" → 通信 > 機器A > コマンド
 */

export const SCHEMA_NAME_SEPARATOR = '-';

export interface SchemaTreeNode {
    /** この階層の表示名（区切った末尾の部分） */
    label: string;
    /** スキーマとして存在する場合のフルネーム（途中の階層だけのノードは undefined） */
    name?: string;
    /** この階層までの名前（「-」でつないだもの）。表示順の保存や開閉状態のキーに使う */
    path: string;
    children: SchemaTreeNode[];
}

/** スキーマ名を階層に区切る（空の部分は無視し、何も残らなければ名前全体を1階層とする） */
export function splitSchemaName(name: string): string[] {
    const segments = name.split(SCHEMA_NAME_SEPARATOR).filter(segment => segment !== '');
    return segments.length > 0 ? segments : [name];
}

/** スキーマ名のグループ部分（最後の区切りより前）。グループに属さない名前は null */
export function getSchemaGroup(name: string): string | null {
    const segments = splitSchemaName(name);
    return segments.length > 1 ? segments.slice(0, -1).join(SCHEMA_NAME_SEPARATOR) : null;
}

/**
 * KSY の type に書かれたスキーマ名を、保存済みスキーマのフルネームに解決する
 * 近いものから順に探す（types で定義した型は、これより前に呼び出し側で探す）
 *   1. 自分のサブパーサー（自分の名前 + 「-」 + 書いた名前）
 *   2. 自分のグループからの相対名（グループ名 + 「-」 + 書いた名前）
 *   3. フルネーム
 * 例: "通信-機器A" の中の "ヘッダ" → "通信-機器A-ヘッダ"（サブパーサー）
 *     "通信-機器A-コマンド" の中の "ヘッダ" → "通信-機器A-コマンド-ヘッダ" → "通信-機器A-ヘッダ" → "ヘッダ"
 * @param currentSchemaName 参照元のスキーマ名（不明ならサブパーサー・相対名は使わない）
 * @param exists その名前のスキーマが保存されているか
 * @returns 解決したフルネーム。見つからなければ null
 */
export function resolveSchemaReference(currentSchemaName: string | undefined, typeName: string, exists: (name: string) => boolean): string | null {
    if (currentSchemaName) {
        const subParserName = `${currentSchemaName}${SCHEMA_NAME_SEPARATOR}${typeName}`;
        if (exists(subParserName)) return subParserName;
        const group = getSchemaGroup(currentSchemaName);
        if (group) {
            const relativeName = `${group}${SCHEMA_NAME_SEPARATOR}${typeName}`;
            if (exists(relativeName)) return relativeName;
        }
    }
    return exists(typeName) ? typeName : null;
}

/**
 * 参照元のスキーマの中で、targetName を型として書くときの一番短い名前を返す
 * サブパーサーは参照元の名前を、同じグループのスキーマはグループ名を省略する（省略した名前が targetName に解決される場合だけ）
 * @returns 書く名前。どう書いても別のスキーマに解決されて参照できないときは null
 */
export function getRelativeSchemaName(currentSchemaName: string, targetName: string, exists: (name: string) => boolean): string | null {
    const candidates: string[] = [];
    const stripPrefix = (prefix: string) => {
        if (targetName.startsWith(prefix) && targetName.length > prefix.length) {
            candidates.push(targetName.slice(prefix.length));
        }
    };
    stripPrefix(`${currentSchemaName}${SCHEMA_NAME_SEPARATOR}`);
    const group = getSchemaGroup(currentSchemaName);
    if (group) stripPrefix(`${group}${SCHEMA_NAME_SEPARATOR}`);
    candidates.push(targetName);
    return candidates.find(name => resolveSchemaReference(currentSchemaName, name, exists) === targetName) ?? null;
}

/**
 * スキーマ名の一覧から階層ツリーを作る
 * @param order 保存した表示順（ノードの path の並び）。並びにあるノードはその順、ないノード（新しく作ったものなど）は
 *              同じ階層の後ろに表示名順で置く
 */
export function buildSchemaTree(names: string[], order: string[] = []): SchemaTreeNode[] {
    const root: SchemaTreeNode[] = [];
    for (const name of names) {
        let siblings = root;
        let node: SchemaTreeNode | undefined;
        const segments = splitSchemaName(name);
        segments.forEach((segment, index) => {
            node = siblings.find(child => child.label === segment);
            if (!node) {
                node = { label: segment, path: segments.slice(0, index + 1).join(SCHEMA_NAME_SEPARATOR), children: [] };
                siblings.push(node);
            }
            siblings = node.children;
        });
        node!.name = name;
    }
    sortTree(root, new Map(order.map((path, index) => [path, index])));
    return root;
}

function sortTree(nodes: SchemaTreeNode[], rank: Map<string, number>): void {
    nodes.sort((a, b) => {
        const rankA = rank.get(a.path);
        const rankB = rank.get(b.path);
        if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
        if (rankA !== undefined) return -1;
        if (rankB !== undefined) return 1;
        return a.label.localeCompare(b.label, 'ja', { numeric: true });
    });
    nodes.forEach(node => sortTree(node.children, rank));
}

/** スキーマ名を、ツリーのノードの path（表示順の保存に使うキー）にする */
export function getSchemaTreePath(name: string): string {
    return splitSchemaName(name).join(SCHEMA_NAME_SEPARATOR);
}

/**
 * ノードを同じ階層の中で1つ前（delta = -1）か後ろ（delta = 1）へ動かしたときの、ツリー全体の表示順を返す
 * @returns 新しい表示順（全ノードの path の並び）。端にあって動かせない、またはノードがなければ null
 */
export function moveSchemaTreeNode(tree: SchemaTreeNode[], path: string, delta: -1 | 1): string[] | null {
    const siblings = findSiblings(tree, path);
    if (!siblings) return null;
    const index = siblings.findIndex(node => node.path === path);
    const target = index + delta;
    if (target < 0 || target >= siblings.length) return null;
    [siblings[index], siblings[target]] = [siblings[target], siblings[index]];
    const order: string[] = [];
    walkSchemaTree(tree, node => order.push(node.path));
    return order;
}

function findSiblings(nodes: SchemaTreeNode[], path: string): SchemaTreeNode[] | null {
    if (nodes.some(node => node.path === path)) return nodes;
    for (const node of nodes) {
        const found = findSiblings(node.children, path);
        if (found) return found;
    }
    return null;
}

/**
 * ツリーを表示順（深さ優先）にたどる
 * @param visit ノードとその深さ（最上位は0）を受け取る
 */
export function walkSchemaTree(nodes: SchemaTreeNode[], visit: (node: SchemaTreeNode, depth: number) => void, depth = 0): void {
    for (const node of nodes) {
        visit(node, depth);
        walkSchemaTree(node.children, visit, depth + 1);
    }
}
