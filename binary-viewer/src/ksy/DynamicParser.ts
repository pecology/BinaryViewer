/**
 * 動的バイナリパーサー
 * Ksyスキーマに基づいてバイナリデータを解析し、BinaryRangeツリーを生成する
 */

import { BinaryRange } from '../BinaryRange';
import { loadKsy, hasKsy } from '../ksyStorage';
import { resolveSchemaReference } from '../schemaTree';
import type { BinaryInterpretType, InterpretOptions } from '../BinaryInterpretType';
import { BytesHexEncoding, formatInteger } from '../BinaryInterpretType';
import { evaluateExpression, isTruthy, ExpressionError, type ExpressionValue } from './ExpressionEvaluator';
import type {
    KsySchema,
    KsyField,
    KsyType,
    Endian,
} from './KsySchema';
import {
    parsePrimitiveType,
    isUserDefinedType,
    isStringField,
    isBytesField,
    isContentsField,
    isArrayField,
    getRepeatExpr,
} from './KsySchema';
import { parseYaml } from './YamlParser';
import { isCsvSchemaText, csvToSchemaObject } from './CsvSchema';
import type { YamlObject, YamlValue } from './YamlParser';
import {
    readPrimitive,
    readString,
    readStringZ,
    getTextDecoderEncoding,
} from './primitives';

/**
 * パース結果
 */
export interface ParseResult {
    /** ルートのBinaryRange（失敗したときは、失敗した所までの結果） */
    root: BinaryRange;
    /** パースしたバイト数 */
    bytesRead: number;
    /** パース中のエラー（致命的でないもの） */
    warnings: string[];
    /** パースが途中で失敗したときの内容（root には失敗した所までの結果が入る） */
    error?: ParseFailure;
}

/** パースが途中で失敗したときの内容 */
export interface ParseFailure {
    /** 原因（日本語） */
    message: string;
    /** 失敗した項目の位置（外側からの項目名。例: ['header', 'items[3]', 'name']） */
    path: string[];
    /** 失敗した項目の開始オフセット */
    offset: number;
}

/**
 * パース中のエラー。失敗した項目の位置と、そこまでに読めた範囲（partial）を持って外側へ伝わる
 * 各階層で、自分の名前を path の先頭に足し、partial を自分の範囲で包み直す
 */
class KsyParseError extends Error {
    path: string[];
    offset: number;
    partial: BinaryRange;

    constructor(message: string, path: string[], offset: number, partial: BinaryRange) {
        super(message);
        this.path = path;
        this.offset = offset;
        this.partial = partial;
    }
}

/** 名前の「-」区切りで、連続する項目をまとめるノードか（パース結果の入れ子用） */
const GROUP_SEPARATOR = '-';

/**
 * 同じ階層の項目のうち、名前の「-」の左が同じで連続しているものを、その名前のノードにまとめる
 * 例: header-size, header-count, body → header（size, count）, body
 * まとめた子の名前は「-」の左を取ったもの。子の名前にまだ「-」があれば、さらにまとめる（a-b-c → a › b › c）
 */
function groupRangesByName(ranges: BinaryRange[], buffer: ArrayBuffer): BinaryRange[] {
    const result: BinaryRange[] = [];
    let index = 0;
    while (index < ranges.length) {
        const range = ranges[index];
        const separatorIndex = range.name.indexOf(GROUP_SEPARATOR);
        // 先頭や末尾の「-」（「-x」「x-」）はまとめない
        if (separatorIndex <= 0 || separatorIndex === range.name.length - 1) {
            result.push(range);
            index++;
            continue;
        }
        const prefix = range.name.substring(0, separatorIndex);
        const members: BinaryRange[] = [];
        while (index < ranges.length && ranges[index].name.startsWith(prefix + GROUP_SEPARATOR)
            && ranges[index].name.length > prefix.length + 1) {
            const member = ranges[index];
            member.name = member.name.substring(prefix.length + 1);
            members.push(member);
            index++;
        }
        const start = Math.min(...members.map(member => member.data.byteOffset));
        const end = Math.max(...members.map(member => member.data.byteOffset + member.data.byteLength));
        const group = new BinaryRange(new Uint8Array(buffer, start, end - start), prefix, null, groupRangesByName(members, buffer));
        result.push(group);
    }
    return result;
}

/** 失敗した項目を表す、長さ 0 の範囲（構造ビューで赤く表示する） */
function createErrorRange(buffer: ArrayBuffer, offset: number, name: string, message: string): BinaryRange {
    const range = new BinaryRange(new Uint8Array(buffer, Math.min(offset, buffer.byteLength), 0), name, null);
    range.error = message;
    return range;
}

/** 範囲のリストが占める最後の位置（なければ start） */
function getRangesEnd(ranges: BinaryRange[], start: number): number {
    return ranges.reduce((end, range) => Math.max(end, range.data.byteOffset + range.data.byteLength), start);
}

/** 読もうとしているバイト数が残っているか確かめる（足りなければ分かりやすいメッセージで失敗させる） */
function ensureAvailable(context: ParseContext, size: number): void {
    if (!Number.isFinite(size) || size < 0) {
        throw new Error(`サイズ ${size} は使えません（0 以上の整数にしてください）`);
    }
    const remaining = context.buffer.byteLength - context.offset;
    if (size > remaining) {
        throw new Error(`データが足りません（${size} バイト必要ですが、残りは ${Math.max(0, remaining)} バイトです）`);
    }
}

/**
 * パースコンテキスト
 */
interface ParseContext {
    /** データビュー */
    dataView: DataView;
    /** 現在のオフセット */
    offset: number;
    /** デフォルトエンディアン */
    defaultEndian?: Endian;
    /** デフォルトエンコーディング */
    defaultEncoding: string;
    /** スキーマ（ユーザー定義型参照用） */
    schema: KsySchema;
    /** 
     * 現在のスコープで解析済みのフィールド値
     * 
     * 後続フィールドの式（size, repeat-expr等）で前のフィールドの値を参照するために使用。
     * 例: `size: name_length` → values['name_length'] から値を取得
     * 
     * ユーザー定義型をパースする際は新しいスコープを作成し、
     * パース完了後に親スコープに復元する。
     */
    values: Record<string, number | string | Uint8Array | unknown[]>;
    /** 警告メッセージ */
    warnings: string[];
    /** 元のArrayBuffer */
    buffer: ArrayBuffer;
    /**
     * パース中のスキーマの保存名（type に書いた保存済みスキーマ名を、このスキーマのグループからの相対名で解決するのに使う）
     * 外部スキーマをパースしている間は、そのスキーマの名前になる
     */
    schemaName?: string;
}

/**
 * テキスト（YAML・JSON・CSV）からKsyスキーマをパース
 * JSONの場合は先にパースを試み、失敗したらYAMLとしてパース
 */
export function parseKsySchema(text: string): KsySchema {
    const trimmed = text.trim();

    if (isCsvSchemaText(trimmed)) {
        return convertToKsySchema(csvToSchemaObject(trimmed));
    }

    // JSONかどうかを判定（{で始まる場合）
    if (trimmed.startsWith('{')) {
        try {
            const obj = JSON.parse(trimmed);
            return convertToKsySchema(obj);
        } catch {
            // JSONパースに失敗した場合はYAMLとして試行
        }
    }
    
    // YAMLとしてパース
    const obj = parseYaml(text) as YamlObject;
    return convertToKsySchema(obj);
}

/**
 * YamlObjectをKsySchemaに変換
 */
function convertToKsySchema(obj: YamlObject): KsySchema {
    const meta = obj['meta'] as YamlObject | undefined;
    if (!meta || typeof meta !== 'object') {
        throw new Error('meta: がありません（スキーマの先頭に meta: と id: を書いてください）');
    }

    const metaId = meta['id'];
    if (typeof metaId !== 'string') {
        throw new Error('meta の id がありません（meta: の下に id: 名前 を書いてください）');
    }

    const seq = obj['seq'];
    if (seq !== null && !Array.isArray(seq)) {
        throw new Error('seq: は「- id: …」の並び（リスト）で書いてください');
    }
    const fields = seq ?? [];

    const schema: KsySchema = {
        meta: {
            id: metaId,
            endian: parseEndian(meta['endian']),
            encoding: typeof meta['encoding'] === 'string' ? meta['encoding'] : undefined,
            fileExtension: meta['file-extension'] as string | string[] | undefined,
        },
        seq: fields.map(convertToKsyField),
        doc: typeof obj['doc'] === 'string' ? obj['doc'] : undefined,
    };

    // ユーザー定義型
    const types = obj['types'];
    if (types && typeof types === 'object') {
        schema.types = {};
        for (const [name, typeDef] of Object.entries(types as YamlObject)) {
            schema.types[name] = convertToKsyType(typeDef as YamlObject);
        }
    }

    return schema;
}

function parseEndian(value: YamlValue): Endian | undefined {
    if (value === 'le' || value === 'be') {
        return value;
    }
    return undefined;
}

function convertToKsyField(obj: YamlValue): KsyField {
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        throw new Error('seq の各項目は「- id: 名前」の形で書いてください');
    }

    const fieldObj = obj as YamlObject;
    const id = fieldObj['id'];
    const type = fieldObj['type'];

    if (typeof id !== 'string') {
        throw new Error('id のない項目があります（各項目に id: を書いてください）');
    }
    if (typeof type !== 'string') {
        throw new Error(`項目 "${id}" に type がありません`);
    }

    // 共通フィールド
    const doc = typeof fieldObj['doc'] === 'string' ? fieldObj['doc'] : undefined;
    
    // 繰り返し設定
    const repeat = fieldObj['repeat'];
    const repeatExpr = fieldObj['repeat-expr'];
    const hasRepeat = repeat === 'expr' && (typeof repeatExpr === 'number' || typeof repeatExpr === 'string');
    
    // contents設定
    const contents = fieldObj['contents'];
    const hasContents = Array.isArray(contents);
    
    // 文字列型判定
    const isStr = type === 'str' || type === 'strz';
    const isBytes = type === 'bytes';
    
    // size, encoding
    const size = fieldObj['size'];
    const encoding = fieldObj['encoding'];

    // 条件式（if）
    const ifExpr = fieldObj['if'] !== undefined ? String(fieldObj['if']) : undefined;
    const consume = fieldObj['consume'];

    let result: KsyField;

    // 適切な型を構築して返す
    if (hasContents) {
        // ContentsField
        const contentsArray = contents.filter((v): v is number => typeof v === 'number');
        if (hasRepeat) {
            result = {
                id,
                type,
                contents: contentsArray,
                repeat: 'expr' as const,
                repeatExpr: repeatExpr as number | string,
                doc,
            };
        } else {
            result = { id, type, contents: contentsArray, doc };
        }
    } else if (isStr) {
        // StringField
        if (hasRepeat) {
            result = {
                id,
                type: type as 'str' | 'strz',
                size: typeof size === 'number' || typeof size === 'string' ? size : undefined,
                encoding: typeof encoding === 'string' ? encoding : undefined,
                repeat: 'expr' as const,
                repeatExpr: repeatExpr as number | string,
                doc,
            };
        } else {
            result = {
                id,
                type: type as 'str' | 'strz',
                size: typeof size === 'number' || typeof size === 'string' ? size : undefined,
                encoding: typeof encoding === 'string' ? encoding : undefined,
                doc,
            };
        }
    } else if (isBytes) {
        if (typeof size !== 'number' && typeof size !== 'string') {
            throw new Error(`項目 "${id}": bytes 型には size（バイト数）が必要です`);
        }
        if (hasRepeat) {
            result = {
                id,
                type: 'bytes',
                size,
                repeat: 'expr' as const,
                repeatExpr: repeatExpr as number | string,
                doc,
            };
        } else {
            result = { id, type: 'bytes', size, doc };
        }
    } else {
        // PrimitiveField または UserTypeField
        if (hasRepeat) {
            result = {
                id,
                type,
                repeat: 'expr' as const,
                repeatExpr: repeatExpr as number | string,
                doc,
            };
        } else {
            result = { id, type, doc };
        }
    }

    if (ifExpr !== undefined) {
        (result as any).if = ifExpr;
    }
    if (consume !== undefined) {
        (result as any).consume = Boolean(consume);
    }

    return result;
}

function convertToKsyType(obj: YamlObject): KsyType {
    const seq = obj['seq'];
    if (!Array.isArray(seq)) {
        throw new Error('types の各型には seq: （「- id: …」の並び）が必要です');
    }

    return {
        seq: seq.map(convertToKsyField),
        doc: typeof obj['doc'] === 'string' ? obj['doc'] : undefined,
    };
}

/**
 * バイナリデータをKsyスキーマに基づいてパース
 */
/**
 * @param schemaName スキーマの保存名。指定すると、type に書いた保存済みスキーマ名をこのスキーマのグループからの相対名でも解決する
 */
export function parseBinary(data: ArrayBuffer, schema: KsySchema, schemaName?: string): ParseResult {
    const dataView = new DataView(data);
    const context: ParseContext = {
        dataView,
        offset: 0,
        defaultEndian: schema.meta.endian,
        defaultEncoding: schema.meta.encoding ?? 'utf-8',
        schema,
        values: {},
        warnings: [],
        buffer: data,
        schemaName,
    };

    const rootRanges: BinaryRange[] = [];
    let error: ParseFailure | undefined;

    try {
        for (const field of schema.seq) {
            const fieldRanges = parseField(context, field);
            for (const range of fieldRanges) {
                rootRanges.push(range);
            }
        }
    } catch (e) {
        // 失敗した所までの結果を残し、失敗した項目を赤く出す
        const parseError = toKsyParseError(e, context, '(不明な項目)');
        rootRanges.push(parseError.partial);
        error = { message: parseError.message, path: parseError.path, offset: parseError.offset };
    }

    // 未解析データは、読めた所の後ろから（失敗したときも、失敗した項目より後ろ）
    const parsedEnd = error ? getRangesEnd(rootRanges, 0) : context.offset;
    if (parsedEnd < data.byteLength) {
        const remainingData = new Uint8Array(data, parsedEnd);
        rootRanges.push(new BinaryRange(remainingData, '未解析データ', new BytesHexEncoding()));
    }

    // ルートノードは入力全体を包含する
    const rootData = new Uint8Array(data);
    const root = new BinaryRange(rootData, schema.meta.id, null, groupRangesByName(rootRanges, data), schema.doc);

    return {
        root,
        bytesRead: context.offset,
        warnings: context.warnings,
        error,
    };
}

/**
 * 起きたエラーを KsyParseError にそろえる（既に KsyParseError ならそのまま）
 * @param name 失敗した項目の名前（エラーがこの項目で起きたとき、path と赤い項目の名前に使う）
 */
function toKsyParseError(e: unknown, context: ParseContext, name: string, offset = context.offset): KsyParseError {
    if (e instanceof KsyParseError) return e;
    const message = e instanceof Error ? e.message : String(e);
    return new KsyParseError(message, [name], offset, createErrorRange(context.buffer, offset, name, message));
}

/**
 * フィールドをパースしてBinaryRangeを返す
 */
function parseField(context: ParseContext, field: KsyField & { if?: string }): BinaryRange[] {
    if (field.if && !evaluateCondition(context, field.if, field.id)) {
        return [];
    }

    // 繰り返し処理（配列フィールド）
    if (isArrayField(field)) {
        const startOffset = context.offset;
        let count: number;
        try {
            const repeatExpr = getRepeatExpr(field);
            if (repeatExpr === undefined) {
                throw new Error('繰り返し回数（repeat-expr）が書かれていません');
            }
            count = resolveExpr(context, repeatExpr, 'repeat-expr');
        } catch (e) {
            throw toKsyParseError(e, context, field.id, startOffset);
        }
        const ranges: BinaryRange[] = [];
        const arrayValues: unknown[] = [];

        for (let i = 0; i < count; i++) {
            try {
                const [range, value] = parseSingleField(context, field, `${field.id}[${i}]`);
                ranges.push(range);
                arrayValues.push(value);
            } catch (e) {
                // 読めた要素までを配列ノードにまとめて、外側へ伝える（path は要素名 items[3] から始まる）
                const parseError = toKsyParseError(e, context, `${field.id}[${i}]`);
                ranges.push(parseError.partial);
                const end = getRangesEnd(ranges, startOffset);
                const partialArray = new BinaryRange(new Uint8Array(context.buffer, startOffset, end - startOffset), field.id, null, ranges, field.doc);
                partialArray.isArray = true;
                parseError.partial = partialArray;
                throw parseError;
            }
        }

        context.values[field.id] = arrayValues;
        if (field.consume === false) return [];

        // 要素をまとめる配列ノード（構造ビューで「表で表示」の対象になる）
        const arrayData = new Uint8Array(context.buffer, startOffset, context.offset - startOffset);
        const arrayRange = new BinaryRange(arrayData, field.id, null, ranges, field.doc);
        arrayRange.isArray = true;
        return [arrayRange];
    }

    // 単一フィールド
    let range: BinaryRange;
    let value: unknown;
    try {
        [range, value] = parseSingleField(context, field, field.id);
    } catch (e) {
        throw toKsyParseError(e, context, field.id);
    }
    context.values[field.id] = value as number | string | Uint8Array;
    return field.consume === false ? [] : [range];
}

/**
 * 単一のフィールドをパース
 * @returns [BinaryRange, 解析した値]
 */
function parseSingleField(
    context: ParseContext,
    field: KsyField,
    displayName: string
): [BinaryRange, unknown] {
    const startOffset = context.offset;
    const typeName = field.type;
    const shouldConsume = field.consume !== false;

    // プリミティブ型チェック
    const primitiveInfo = parsePrimitiveType(typeName, context.defaultEndian);
    if (primitiveInfo) {
        ensureAvailable(context, primitiveInfo.size);
        const value = readPrimitive(context.dataView, context.offset, primitiveInfo);
        if (shouldConsume) {
            context.offset += primitiveInfo.size;
        }

        const data = new Uint8Array(context.buffer, startOffset, primitiveInfo.size);
        const interpretType = createInterpretType(typeName, primitiveInfo.size, primitiveInfo.signed, primitiveInfo.endian);
        const range = new BinaryRange(data, displayName, interpretType, [], field.doc);
        
        // contents検証（型ガードを使用）
        if (isContentsField(field)) {
            if (!arraysEqual(data, new Uint8Array(field.contents))) {
                const toHex = (bytes: Iterable<number>) => Array.from(bytes, b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
                context.warnings.push(
                    `項目 "${displayName}"（オフセット 0x${startOffset.toString(16).toUpperCase()}）の値が contents と違います（期待: ${toHex(field.contents)}、実際: ${toHex(data)}）`
                );
            }
        }

        return [range, value];
    }

    // 文字列型（型ガードを使用）
    if (isStringField(field)) {
        const encoding = field.encoding ?? context.defaultEncoding;

        if (field.type === 'strz') {
            // strz の size は上限なので、データが足りなくても末尾までで止める（足りないことを失敗にしない）
            const maxSize = field.size !== undefined ? resolveExpr(context, field.size, 'size') : undefined;
            const [value, bytesRead] = readStringZ(context.dataView, context.offset, maxSize, encoding);
            if (shouldConsume) {
                context.offset += bytesRead;
            }

            const data = new Uint8Array(context.buffer, startOffset, bytesRead);
            const interpretType = createStringInterpretType(encoding);
            const range = new BinaryRange(data, displayName, interpretType, [], field.doc);
            return [range, value];
        } else {
            // str
            if (field.size === undefined) {
                throw new Error('str 型には size（バイト数）が必要です');
            }
            const size = resolveExpr(context, field.size, 'size');
            ensureAvailable(context, size);
            const value = readString(context.dataView, context.offset, size, encoding);
            if (shouldConsume) {
                context.offset += size;
            }

            const data = new Uint8Array(context.buffer, startOffset, size);
            const interpretType = createStringInterpretType(encoding);
            const range = new BinaryRange(data, displayName, interpretType, [], field.doc);
            return [range, value];
        }
    }

    if (isBytesField(field)) {
        const size = resolveExpr(context, field.size, 'size');
        ensureAvailable(context, size);
        const value = new Uint8Array(context.buffer, startOffset, size);
        if (shouldConsume) {
            context.offset += size;
        }

        const range = new BinaryRange(value, displayName, new BytesHexEncoding(), [], field.doc);
        return [range, value];
    }

    // ユーザー定義型
    if (isUserDefinedType(typeName, context.schema)) {
        const userType = context.schema.types![typeName];
        return parseUserType(context, userType, displayName, field.doc);
    }

    // 外部スキーマ（保存済みスキーマ）を試す。自分のサブパーサー → 自分のグループからの相対名 → フルネームの順に探す
    const externalName = resolveSchemaReference(context.schemaName, typeName, hasKsy);
    const externalKsyText = externalName ? loadKsy(externalName) : null;
    if (externalName && externalKsyText) {
        try {
            const externalSchema = parseKsySchema(externalKsyText);
            
            // 外部スキーマのコンテキストを一時的に設定（エンディアン・文字コードは参照先の meta に切り替える）
            const originalEndian = context.defaultEndian;
            const originalEncoding = context.defaultEncoding;
            const originalSchema = context.schema;
            const originalSchemaName = context.schemaName;

            if (externalSchema.meta?.endian) {
                context.defaultEndian = externalSchema.meta.endian;
            }
            if (externalSchema.meta?.encoding) {
                context.defaultEncoding = externalSchema.meta.encoding;
            }
            context.schema = externalSchema;
            // 外部スキーマの中の相対名は、外部スキーマ自身のグループを基準にする
            context.schemaName = externalName;

            try {
                // externalSchema は seq を持つため、KsyType と互換がある
                return parseUserType(context, externalSchema as unknown as KsyType, displayName, field.doc);
            } finally {
                // コンテキストを元に戻す
                context.defaultEndian = originalEndian;
                context.defaultEncoding = originalEncoding;
                context.schema = originalSchema;
                context.schemaName = originalSchemaName;
            }
        } catch (e) {
            // 外部スキーマの中で起きたパースの失敗は、場所と途中結果を持っているのでそのまま伝える
            if (e instanceof KsyParseError) throw e;
            throw new Error(`保存済みスキーマ "${externalName}" を読めません: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    throw new Error(`型 "${typeName}" が見つかりません（基本型・このスキーマの types・保存済みスキーマのどれにもありません）`);
}

/**
 * ユーザー定義型（または保存済みスキーマ）の項目を読む
 * @param fieldDoc 型を使う側のフィールドに書いた doc。あれば型側の doc より優先する
 */
function parseUserType(
    context: ParseContext,
    userType: KsyType,
    displayName: string,
    fieldDoc?: string
): [BinaryRange, Record<string, unknown>] {
    const doc = fieldDoc ?? userType.doc;
    const startOffset = context.offset;
    
    // ユーザー定義型用のローカルスコープを作成
    const savedValues = context.values;
    context.values = {};
    
    const result: Record<string, unknown> = {};
    const subRanges: BinaryRange[] = [];

    for (const field of userType.seq) {
        try {
            const fieldRanges = parseField(context, field);
            for (const r of fieldRanges) {
                subRanges.push(r);
            }
        } catch (e) {
            // 読めた所までをこの型のノードにまとめ、自分の名前を path の先頭に足して外側へ伝える
            const parseError = toKsyParseError(e, context, field.id);
            subRanges.push(parseError.partial);
            const end = getRangesEnd(subRanges, startOffset);
            const partial = new BinaryRange(new Uint8Array(context.buffer, startOffset, end - startOffset), displayName, null, groupRangesByName(subRanges, context.buffer), doc);
            parseError.partial = partial;
            parseError.path.unshift(displayName);
            context.values = savedValues;
            throw parseError;
        }
        result[field.id] = context.values[field.id];
    }

    const length = context.offset - startOffset;
    const data = new Uint8Array(context.buffer, startOffset, length);
    const range = new BinaryRange(data, displayName, null, groupRangesByName(subRanges, context.buffer), doc);
    
    // スコープを復元
    context.values = savedValues;

    return [range, result];
}

/**
 * size・repeat-expr の式を評価する（数値、項目名、または `length - 2` のような計算式）
 * 結果は 0 以上の整数でなければならない
 */
function resolveExpr(context: ParseContext, expr: number | string, label = '式'): number {
    if (typeof expr === 'number') {
        return expr;
    }

    const trimmed = expr.trim();
    // 項目名だけを書いて、その項目が数値でないとき
    const plain = Object.prototype.hasOwnProperty.call(context.values, trimmed) ? context.values[trimmed] : undefined;
    if (plain !== undefined && typeof plain !== 'number') {
        throw new Error(`${label} に書いた "${expr}" は数値ではありません（${Array.isArray(plain) ? '配列' : typeof plain === 'string' ? '文字列' : 'バイト列や構造'}です）`);
    }

    let value: ExpressionValue;
    try {
        value = evaluateExpression(trimmed, context.values);
    } catch (e) {
        if (e instanceof ExpressionError) throw new Error(`${label} の式 "${expr}" を計算できません（${e.message}）`);
        throw e;
    }
    if (typeof value === 'boolean') value = value ? 1 : 0;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new Error(`${label} の式 "${expr}" の結果が 0 以上の整数になりません（結果: ${typeof value === 'number' ? value : '数値でない値'}）`);
    }
    return value;
}

/**
 * 条件式（if）を評価
 * 自前の評価器（ExpressionEvaluator）で評価し、JavaScript としては実行しない。
 * 評価できない式は「成り立たない」として扱い、警告に理由を残す。
 */
function evaluateCondition(context: ParseContext, expr: string, fieldId: string): boolean {
    if (!expr) return true;
    try {
        return isTruthy(evaluateExpression(expr, context.values));
    } catch (e) {
        const reason = e instanceof ExpressionError ? e.message : String(e);
        context.warnings.push(`項目 "${fieldId}" の if: ${expr} を評価できないため、読みませんでした（${reason}）`);
        return false;
    }
}

/**
 * 配列が等しいかチェック
 */
function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

/**
 * プリミティブ型のInterpretTypeを作成
 */
function createInterpretType(typeName: string, size: number, signed: boolean, endian?: Endian): BinaryInterpretType {
    // 型名から表示用の名前を生成
    const displayName = typeName.toUpperCase();
    
    return {
        toString: () => displayName,
        interpret: (bytes: Uint8Array, options?: InterpretOptions) =>
            formatInteger(bytes, size, signed, endian === 'le', options?.radix),
    };
}

/**
 * 文字列型のInterpretTypeを作成
 */
function createStringInterpretType(encoding: string): BinaryInterpretType {
    return {
        toString: () => `String(${encoding})`,
        // 構造ビューで文字コードを選んでいるときは、その文字コードを表示名にも出す
        describe: (options?: InterpretOptions) => `String(${options?.encoding || encoding})`,
        interpret: (bytes: Uint8Array, options?: InterpretOptions) => {
            // null終端を除去
            let endIndex = bytes.length;
            for (let i = 0; i < bytes.length; i++) {
                if (bytes[i] === 0) {
                    endIndex = i;
                    break;
                }
            }
            const actualBytes = bytes.subarray(0, endIndex);
            
            try {
                // 表記ゆれ（sjis / shiftjis など）は読み取り側と同じ変換を通してから TextDecoder に渡す
                const decoder = new TextDecoder(getTextDecoderEncoding(options?.encoding || encoding));
                return `"${decoder.decode(actualBytes)}"`;
            } catch {
                return `[${Array.from(actualBytes).join(', ')}]`;
            }
        },
    };
}
