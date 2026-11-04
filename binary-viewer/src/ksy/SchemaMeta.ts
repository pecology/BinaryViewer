/**
 * スキーマのテキスト（YAML / JSON）の meta を書き換える
 *
 * パーサーの id は保存名にそろえるため、保存・名前変更のときに meta.id を保存名に書き換える。
 */

import { isCsvSchemaText } from './CsvSchema';

/**
 * YAML のスカラー値として書ける形にする
 * 普通の文字列はそのまま、YAML で特別な意味を持つ文字を含むものや数値・真偽値に見えるものは引用符で囲む
 * （簡易YAMLパーサーは # 以降をコメントとして扱うため、# を含む名前は正しく表せない）
 */
export function toYamlScalar(value: string): string {
    const looksSpecial = /^[\s\-?:,[\]{}#&*!|>'"%@`]|[:#]\s|\s$|^(?:true|false|null|~|-?\d+(?:\.\d+)?|0x[0-9a-fA-F]+)$/.test(value)
        || value.includes(': ') || value.includes(',') || value === '';
    if (!looksSpecial) return value;
    return value.includes('"') ? `'${value}'` : `"${value}"`;
}

/**
 * スキーマのテキストの meta.id を書き換える（YAML と JSON に対応。CSV や読めないものはそのまま返す）
 */
export function setSchemaMetaId(text: string, id: string): string {
    const trimmed = text.trim();
    if (!trimmed || isCsvSchemaText(trimmed)) return text;

    if (trimmed.startsWith('{')) {
        try {
            const schema = JSON.parse(trimmed) as { meta?: Record<string, unknown> };
            schema.meta = { ...(schema.meta ?? {}), id };
            return JSON.stringify(schema, null, 2);
        } catch {
            return text;
        }
    }

    const lines = text.split(/\r?\n/);
    const metaIndex = lines.findIndex(line => /^meta:\s*(#.*)?$/.test(line));
    const idLine = (indent: string) => `${indent}id: ${toYamlScalar(id)}`;
    if (metaIndex < 0) {
        return [`meta:`, idLine('  '), ...lines].join('\n');
    }
    // meta ブロック（次の行頭から始まる行まで）の中の id を探す
    let end = metaIndex + 1;
    while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) end++;
    const childIndent = lines.slice(metaIndex + 1, end).find(line => line.trim() !== '')?.match(/^\s+/)?.[0] ?? '  ';
    const idIndex = lines.findIndex((line, index) => index > metaIndex && index < end && new RegExp(`^${childIndent}id:`).test(line));
    if (idIndex >= 0) {
        lines[idIndex] = idLine(childIndent);
    } else {
        lines.splice(metaIndex + 1, 0, idLine(childIndent));
    }
    return lines.join('\n');
}
