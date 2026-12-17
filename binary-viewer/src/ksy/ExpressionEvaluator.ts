/**
 * KSY の式（if の条件式など）の評価器
 *
 * 以前は JavaScript の式として new Function で評価していたため、共有・インポートしたスキーマから
 * 任意の JS が実行できた。ここでは式を自前で字句解析・構文解析し、決まった演算だけを行う。
 *
 * 使える書き方（docs/schema-spec.md の 6.3 と同じ）:
 * - 比較 `==` `!=` `<` `<=` `>` `>=`、論理 `and` `or` `not`（`&&` `||` `!` も可）
 * - 算術 `+ - * / %`、ビット演算 `& | ^ ~ << >>`、括弧
 * - 数値（10 進・`0x` の 16 進・`0b` の 2 進）、文字列（`"abc"` / `'abc'`）、`true` / `false`
 * - 項目名（同じ階層の前にある項目）。`-` を含む項目名（`header-version`）もそのまま書ける
 * 優先順位と、真偽の扱い（0 や空文字は偽）は JavaScript と同じ。
 */

/** 式の中で使える値 */
export type ExpressionValue = number | string | boolean | Uint8Array | unknown[] | Record<string, unknown>;

/** 式を評価できなかったとき（書き方の誤り、知らない項目名、数値でない値の計算など） */
export class ExpressionError extends Error {}

type Token =
    | { kind: 'number'; value: number }
    | { kind: 'string'; value: string }
    | { kind: 'name'; value: string }
    | { kind: 'op'; value: string }
    | { kind: 'end' };

/** 記号の演算子（長いものから順に試す） */
const OPERATORS = ['<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '<', '>', '!', '~', '&', '|', '^', '(', ')'];

/** 単語の演算子 → 記号の演算子 */
const WORD_OPERATORS: Record<string, string> = { and: '&&', or: '||', not: '!' };

const NAME_START = /[\p{L}_$]/u;
const NAME_PART = /[\p{L}\p{N}_$]/u;

/**
 * 字句解析
 * @param isName その名前の項目があるか（`a-b` を項目名 1 つとして読むか、a 引く b として読むかの判断に使う）
 */
function tokenize(expr: string, isName: (name: string) => boolean): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }

        // 数値
        if (/[0-9]/.test(ch)) {
            const match = /^(0x[0-9a-fA-F_]+|0b[01_]+|[0-9][0-9_]*(?:\.[0-9]+)?)/.exec(expr.slice(i))!;
            const text = match[0].replace(/_/g, '');
            const value = text.startsWith('0b') ? parseInt(text.slice(2), 2) : Number(text);
            if (!Number.isFinite(value)) throw new ExpressionError(`数値 "${match[0]}" を読めません`);
            tokens.push({ kind: 'number', value });
            i += match[0].length;
            if (i < expr.length && NAME_PART.test(expr[i])) {
                throw new ExpressionError(`数値の後ろに文字があります（"${expr.slice(i - match[0].length, i + 1)}"）`);
            }
            continue;
        }

        // 文字列
        if (ch === '"' || ch === "'") {
            let value = '';
            let j = i + 1;
            while (j < expr.length && expr[j] !== ch) {
                if (expr[j] === '\\' && j + 1 < expr.length) {
                    const escaped = expr[j + 1];
                    value += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped === '0' ? '\0' : escaped;
                    j += 2;
                } else {
                    value += expr[j];
                    j++;
                }
            }
            if (j >= expr.length) throw new ExpressionError('文字列の終わりの引用符がありません');
            tokens.push({ kind: 'string', value });
            i = j + 1;
            continue;
        }

        // 名前（項目名・and / or / not / true / false）
        if (NAME_START.test(ch)) {
            // 「-」でつながった一続きを取り、項目名として存在する一番長いもの（「-」の区切りまで）を採る
            let end = i;
            const segmentEnds: number[] = [];
            while (end < expr.length) {
                while (end < expr.length && NAME_PART.test(expr[end])) end++;
                segmentEnds.push(end);
                if (expr[end] === '-' && end + 1 < expr.length && NAME_START.test(expr[end + 1])) {
                    end++;
                } else {
                    break;
                }
            }
            const nameEnd = [...segmentEnds].reverse().find(e => isName(expr.slice(i, e))) ?? segmentEnds[0];
            const name = expr.slice(i, nameEnd);
            if (WORD_OPERATORS[name]) {
                tokens.push({ kind: 'op', value: WORD_OPERATORS[name] });
            } else if (name === 'true' || name === 'false') {
                tokens.push({ kind: 'number', value: name === 'true' ? 1 : 0 });
            } else {
                tokens.push({ kind: 'name', value: name });
            }
            i = nameEnd;
            continue;
        }

        const op = OPERATORS.find(candidate => expr.startsWith(candidate, i));
        if (!op) throw new ExpressionError(`使えない文字 "${ch}" があります`);
        tokens.push({ kind: 'op', value: op });
        i += op.length;
    }
    tokens.push({ kind: 'end' });
    return tokens;
}

/** 二項演算子の優先順位（大きいほど強く結び付く。JavaScript と同じ順） */
const BINARY_PRECEDENCE: Record<string, number> = {
    '||': 1,
    '&&': 2,
    '|': 3,
    '^': 4,
    '&': 5,
    '==': 6, '!=': 6,
    '<': 7, '<=': 7, '>': 7, '>=': 7,
    '<<': 8, '>>': 8,
    '+': 9, '-': 9,
    '*': 10, '/': 10, '%': 10,
};

/** 構文木 */
type Node =
    | { kind: 'literal'; value: ExpressionValue }
    | { kind: 'name'; name: string }
    | { kind: 'unary'; op: string; operand: Node }
    | { kind: 'binary'; op: string; left: Node; right: Node };

/** 構文解析（優先順位つきの再帰下降） */
function parse(tokens: Token[]): Node {
    let pos = 0;
    const peek = () => tokens[pos];

    const parsePrimary = (): Node => {
        const token = tokens[pos++];
        switch (token.kind) {
            case 'number':
            case 'string':
                return { kind: 'literal', value: token.value };
            case 'name':
                return { kind: 'name', name: token.value };
            case 'op':
                if (token.value === '(') {
                    const inner = parseBinary(0);
                    const close = tokens[pos++];
                    if (close.kind !== 'op' || close.value !== ')') throw new ExpressionError('閉じ括弧 ")" がありません');
                    return inner;
                }
                if (token.value === '!' || token.value === '-' || token.value === '+' || token.value === '~') {
                    return { kind: 'unary', op: token.value, operand: parsePrimary() };
                }
                throw new ExpressionError(`"${token.value}" の位置がおかしいです`);
            case 'end':
                throw new ExpressionError('式が途中で終わっています');
        }
    };

    const parseBinary = (minPrecedence: number): Node => {
        let left = parsePrimary();
        for (;;) {
            const token = peek();
            if (token.kind !== 'op') break;
            const precedence = BINARY_PRECEDENCE[token.value];
            if (precedence === undefined || precedence <= minPrecedence) break;
            pos++;
            const right = parseBinary(precedence);
            left = { kind: 'binary', op: token.value, left, right };
        }
        return left;
    };

    const node = parseBinary(0);
    const rest = peek();
    if (rest.kind !== 'end') {
        throw new ExpressionError(`"${rest.kind === 'name' || rest.kind === 'op' ? rest.value : String((rest as { value: unknown }).value)}" の前で式が終わっています（演算子が抜けていませんか）`);
    }
    return node;
}

/** JavaScript と同じ真偽の判定（0・空文字・false は偽） */
export function isTruthy(value: ExpressionValue): boolean {
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'string') return value !== '';
    if (typeof value === 'boolean') return value;
    return true;
}

function toNumber(value: ExpressionValue, op: string): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    throw new ExpressionError(`"${op}" は数値にしか使えません（${describe(value)}が来ました）`);
}

function describe(value: ExpressionValue): string {
    if (typeof value === 'string') return `文字列 "${value}"`;
    if (value instanceof Uint8Array) return 'バイト列';
    if (Array.isArray(value)) return '配列';
    return '構造';
}

/** == の比較（数値どうし・文字列どうしはそのまま、数値と真偽は数値として比べる。バイト列は中身で比べる） */
function looseEquals(a: ExpressionValue, b: ExpressionValue): boolean {
    if (typeof a === 'boolean') a = a ? 1 : 0;
    if (typeof b === 'boolean') b = b ? 1 : 0;
    if (typeof a === typeof b && (typeof a === 'number' || typeof a === 'string')) return a === b;
    if (typeof a === 'number' && typeof b === 'string') return b.trim() !== '' && a === Number(b);
    if (typeof a === 'string' && typeof b === 'number') return a.trim() !== '' && Number(a) === b;
    if (a instanceof Uint8Array && b instanceof Uint8Array) {
        return a.length === b.length && a.every((byte, index) => byte === b[index]);
    }
    return a === b;
}

function compare(op: string, a: ExpressionValue, b: ExpressionValue): boolean {
    if (typeof a === 'string' && typeof b === 'string') {
        return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
    }
    const x = toNumber(a, op);
    const y = toNumber(b, op);
    return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y;
}

function evaluateNode(node: Node, lookup: (name: string) => ExpressionValue | undefined): ExpressionValue {
    switch (node.kind) {
        case 'literal':
            return node.value;
        case 'name': {
            const value = lookup(node.name);
            if (value === undefined) {
                throw new ExpressionError(`"${node.name}" が見つかりません（この項目より前・同じ階層の項目名を書いてください）`);
            }
            return value;
        }
        case 'unary': {
            const operand = evaluateNode(node.operand, lookup);
            if (node.op === '!') return !isTruthy(operand);
            const n = toNumber(operand, node.op);
            return node.op === '-' ? -n : node.op === '~' ? ~n : n;
        }
        case 'binary': {
            // and / or は左だけで決まるときは右を評価しない（右に、条件付きの項目名を書けるように）
            if (node.op === '&&' || node.op === '||') {
                const left = isTruthy(evaluateNode(node.left, lookup));
                if (node.op === '&&' ? !left : left) return left;
                return isTruthy(evaluateNode(node.right, lookup));
            }
            const left = evaluateNode(node.left, lookup);
            const right = evaluateNode(node.right, lookup);
            switch (node.op) {
                case '==': return looseEquals(left, right);
                case '!=': return !looseEquals(left, right);
                case '<': case '<=': case '>': case '>=': return compare(node.op, left, right);
                case '+':
                    if (typeof left === 'string' && typeof right === 'string') return left + right;
                    return toNumber(left, '+') + toNumber(right, '+');
            }
            const x = toNumber(left, node.op);
            const y = toNumber(right, node.op);
            switch (node.op) {
                case '-': return x - y;
                case '*': return x * y;
                case '/':
                    if (y === 0) throw new ExpressionError('0 で割っています');
                    return x / y;
                case '%':
                    if (y === 0) throw new ExpressionError('0 で割った余りを求めています');
                    return x % y;
                case '&': return x & y;
                case '|': return x | y;
                case '^': return x ^ y;
                case '<<': return x << y;
                case '>>': return x >> y;
            }
            throw new ExpressionError(`演算子 "${node.op}" は使えません`);
        }
    }
}

/**
 * 式を評価する
 * @param values 式から参照できる項目名 → 値
 * @throws ExpressionError 書き方の誤り・知らない項目名・数値でない値の計算など
 */
export function evaluateExpression(expr: string, values: Record<string, unknown>): ExpressionValue {
    const has = (name: string) => Object.prototype.hasOwnProperty.call(values, name);
    const tokens = tokenize(expr, has);
    const tree = parse(tokens);
    return evaluateNode(tree, name => (has(name) ? values[name] as ExpressionValue : undefined));
}
