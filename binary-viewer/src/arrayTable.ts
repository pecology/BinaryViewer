/**
 * 配列（繰り返しフィールド）の表形式表示
 *
 * 構造ビューの配列ノードの「表で表示」から開くモーダル。
 * 行 = 配列の各要素、列 = 要素の直下のフィールド（要素が基本型なら「値」の1列）。
 * 入れ子の構造の列は、見出しの「▶ 名前」をクリックすると子の項目の列に展開できる（見出しは入れ子の深さぶんの段になる）。
 * 入れ子の配列は「…」で省略する。件数が多くても軽いように、見えている行だけ描画する。
 */

import type { BinaryRange } from './BinaryRange';
import type { InterpretOptions } from './BinaryInterpretType';
import { attachTooltip } from './tooltip';

/** 1行の高さ（px）。style.css の .array-table td の高さと合わせる */
const ROW_HEIGHT = 26;
/** 表示範囲の外に余分に描画する行数 */
const OVERSCAN = 10;

export interface ArrayTableOptions {
    /** 値の表示オプション（構造ビューの表示形式・文字コードに合わせる） */
    interpret: InterpretOptions;
    /** 行をダブルクリック / Enter したとき（その要素をツリーと Hex に表示する） */
    onJump: (element: BinaryRange) => void;
}

/** 列（入れ子の構造は子の列を持つ木になる） */
interface Column {
    name: string;
    /** 要素から列の項目までの名前の並び（例: ['header', 'size']） */
    path: string[];
    /** 列を識別するキー（path をつないだもの。展開状態の保存に使う） */
    key: string;
    /** 型の表示名（例: U4、構造、配列(3)） */
    type: string;
    doc?: string;
    /** 入れ子の構造の子の列（展開できる列だけ持つ） */
    children: Column[];
}

interface TableState {
    array: BinaryRange;
    /** 一番上の段の列 */
    columns: Column[];
    /** 要素が基本型（フィールドを持たない）か */
    primitive: boolean;
    options: ArrayTableOptions;
    selected: number;
    /** 展開している列のキー */
    expanded: Set<string>;
    /** 今の展開状態で、値を出す列（見出しの一番下の段）の並び */
    leaves: Column[];
}

let modal: HTMLDivElement | null = null;
let state: TableState | null = null;

const KEY_SEPARATOR = '\u0000';

/** 構造（子を持つ、配列ではない項目）か。構造の列は展開できる */
function isStruct(range: BinaryRange): boolean {
    return range.subRanges.length > 0 && !range.isArray;
}

/**
 * 項目の並び（各要素の直下の項目など）から列を作る。要素ごとに if で有無が違う場合もあるので、出てきた順にまとめる
 * 構造の項目は、全要素のその項目の子をまとめて子の列にする
 */
function buildColumnTree(groups: BinaryRange[][], parentPath: string[], options: InterpretOptions): Column[] {
    const columns: Column[] = [];
    const childGroups = new Map<string, BinaryRange[][]>();
    for (const ranges of groups) {
        for (const child of ranges) {
            let column = columns.find(c => c.name === child.name);
            if (!column) {
                const path = [...parentPath, child.name];
                const type = child.isArray ? `配列(${child.subRanges.length})` : child.subRanges.length > 0 ? '構造' : typeLabel(child, options);
                column = { name: child.name, path, key: path.join(KEY_SEPARATOR), type, doc: child.doc, children: [] };
                columns.push(column);
            }
            if (isStruct(child)) {
                const list = childGroups.get(child.name) ?? [];
                list.push(child.subRanges);
                childGroups.set(child.name, list);
            }
        }
    }
    for (const column of columns) {
        const list = childGroups.get(column.name);
        if (list) column.children = buildColumnTree(list, column.path, options);
    }
    return columns;
}

function buildColumns(array: BinaryRange, options: InterpretOptions): { columns: Column[]; primitive: boolean } {
    const primitive = array.subRanges.every(element => element.subRanges.length === 0);
    if (primitive) {
        const first = array.subRanges[0];
        return { primitive, columns: [{ name: '値', path: [], key: '', type: typeLabel(first, options), doc: first?.doc, children: [] }] };
    }
    return { primitive, columns: buildColumnTree(array.subRanges.map(element => element.subRanges), [], options) };
}

/** 展開している列は子の列に、それ以外はその列のまま、値を出す列の並びにする */
function getLeafColumns(columns: Column[], expanded: Set<string>): Column[] {
    return columns.flatMap(column =>
        column.children.length > 0 && expanded.has(column.key) ? getLeafColumns(column.children, expanded) : [column]);
}

/** 見出しの段数（展開している列の深さ） */
function getHeaderDepth(columns: Column[], expanded: Set<string>): number {
    return Math.max(1, ...columns.map(column =>
        column.children.length > 0 && expanded.has(column.key) ? 1 + getHeaderDepth(column.children, expanded) : 1));
}

/** 展開できる列のキーを全部集める（全展開用） */
function collectExpandableKeys(columns: Column[], keys: string[] = []): string[] {
    for (const column of columns) {
        if (column.children.length > 0) {
            keys.push(column.key);
            collectExpandableKeys(column.children, keys);
        }
    }
    return keys;
}

/** 列見出しに出す型の表示名（文字コードを切り替えた文字列などは、表示オプションを反映した名前） */
function typeLabel(range: BinaryRange | undefined, options: InterpretOptions): string {
    const type = range?.binaryInterpretType;
    return type ? type.describe?.(options) ?? type.toString() : '';
}

/** 要素から、列の path をたどって項目を探す */
function findCellRange(element: BinaryRange, column: Column, primitive: boolean): BinaryRange | undefined {
    if (primitive) return element;
    let range: BinaryRange | undefined = element;
    for (const name of column.path) {
        range = range?.subRanges.find(child => child.name === name);
    }
    return range;
}

/** セルに出す文字列（展開していない構造や配列は「…」） */
function cellText(range: BinaryRange | undefined, options: InterpretOptions): { text: string; nested: boolean } {
    if (!range) return { text: '', nested: false };
    if (range.subRanges.length > 0) return { text: '…', nested: true };
    if (!range.binaryInterpretType) return { text: '', nested: false };
    try {
        return { text: range.binaryInterpretType.interpret(range.data, options), nested: false };
    } catch {
        return { text: '?', nested: false };
    }
}

function hex(value: number): string {
    return value.toString(16).toUpperCase().padStart(2, '0');
}

function getModal(): HTMLDivElement {
    if (modal) return modal;

    modal = document.createElement('div');
    modal.className = 'modal-overlay array-table-modal';
    modal.style.display = 'none';
    modal.innerHTML = `
        <div class="modal-content array-table-content" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3 class="array-table-title"></h3>
            <button type="button" class="modal-close array-table-close" aria-label="閉じる">&times;</button>
          </div>
          <div class="array-table-toolbar">
            <span class="array-table-hint">クリックで選択、ダブルクリックまたは Enter でその要素をツリーと Hex に表示（↑↓ で移動、Esc で閉じる）。見出しの ▶ で入れ子を展開</span>
            <button type="button" class="array-table-expand-all" title="入れ子の構造の列をすべて展開する">▼ 全展開</button>
            <button type="button" class="array-table-collapse-all" title="展開した列をすべて折りたたむ">▶ 全折りたたみ</button>
            <button type="button" class="array-table-copy" title="全行をタブ区切りでコピー（Excel などに貼り付けられます）">📋 コピー</button>
            <button type="button" class="array-table-csv" title="全行を CSV ファイルで保存">💾 CSV で保存</button>
          </div>
          <div class="array-table-scroll" tabindex="0">
            <table class="array-table">
              <thead></thead>
              <tbody></tbody>
            </table>
          </div>
        </div>`;
    document.body.append(modal);

    const scroll = modal.querySelector<HTMLDivElement>('.array-table-scroll')!;
    const tbody = modal.querySelector<HTMLTableSectionElement>('tbody')!;
    const thead = modal.querySelector<HTMLTableSectionElement>('thead')!;

    modal.querySelector('.array-table-close')!.addEventListener('click', closeArrayTable);
    const copyButton = modal.querySelector<HTMLButtonElement>('.array-table-copy')!;
    copyButton.addEventListener('click', () => copyTable(copyButton));
    modal.querySelector('.array-table-csv')!.addEventListener('click', downloadCsv);
    modal.querySelector('.array-table-expand-all')!.addEventListener('click', () => {
        if (!state) return;
        setExpanded(new Set(collectExpandableKeys(state.columns)));
    });
    modal.querySelector('.array-table-collapse-all')!.addEventListener('click', () => setExpanded(new Set()));
    // 見出しの「▶ / ▼ 名前」のクリックで、その列を展開・折りたたみする
    thead.addEventListener('click', (e) => {
        const th = (e.target as HTMLElement).closest<HTMLTableCellElement>('th[data-toggle]');
        if (!th || !state) return;
        const expanded = new Set(state.expanded);
        const key = th.dataset.toggle!;
        if (expanded.has(key)) {
            // 折りたたむときは、その中で展開していた列も一緒に折りたたむ
            for (const other of [...expanded]) {
                if (other === key || other.startsWith(key + KEY_SEPARATOR)) expanded.delete(other);
            }
        } else {
            expanded.add(key);
        }
        setExpanded(expanded);
    });
    // 背景（表の外側）のクリックで閉じる
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeArrayTable();
    });
    scroll.addEventListener('scroll', renderRows);
    tbody.addEventListener('click', (e) => {
        const row = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-index]');
        if (row) selectRow(Number(row.dataset.index));
    });
    tbody.addEventListener('dblclick', (e) => {
        const row = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-index]');
        if (row) jumpToRow(Number(row.dataset.index));
    });
    modal.addEventListener('keydown', (e) => {
        if (!state) return;
        if (e.key === 'Escape') {
            e.stopPropagation();
            closeArrayTable();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = Math.min(state.array.subRanges.length - 1, Math.max(0, state.selected + (e.key === 'ArrowDown' ? 1 : -1)));
            selectRow(next, true);
        } else if (e.key === 'Enter' && state.selected >= 0) {
            e.preventDefault();
            jumpToRow(state.selected);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
            // 文字を選択していなければ、全行をコピーする（表は見えている行しか描画していないため、画面の選択では全行を取れない）
            e.preventDefault();
            copyTable(modal!.querySelector<HTMLButtonElement>('.array-table-copy')!);
        }
    });

    // 列見出しに乗せると、そのフィールドの説明を出す
    attachTooltip(thead, (target) => {
        const th = target.closest<HTMLTableCellElement>('th[data-key]');
        const column = th && state ? findColumn(state.columns, th.dataset.key!) : undefined;
        if (!th || !column?.doc) return null;
        return { anchor: th, content: { title: column.path.join(' › ') || column.name, body: column.doc } };
    });

    return modal;
}

function findColumn(columns: Column[], key: string): Column | undefined {
    for (const column of columns) {
        if (column.key === key) return column;
        const found = findColumn(column.children, key);
        if (found) return found;
    }
    return undefined;
}

/** 展開状態を変えて、見出しと行を描き直す */
function setExpanded(expanded: Set<string>): void {
    if (!state) return;
    state.expanded = expanded;
    state.leaves = getLeafColumns(state.columns, expanded);
    renderHeader();
    renderRows();
}

/**
 * 見出しを描く。展開した列は子の列の上にまたがる見出しになり、段数は展開している深さぶん増える
 * （#・オフセットと、展開していない列は、下の段まで縦にまたがる）
 */
function renderHeader(): void {
    if (!modal || !state) return;
    const depth = getHeaderDepth(state.columns, state.expanded);
    const headerRows = Array.from({ length: depth }, () => document.createElement('tr'));
    const createHeader = (label: string, sub?: string) => {
        const th = document.createElement('th');
        th.textContent = label;
        if (sub) {
            const small = document.createElement('small');
            small.textContent = sub;
            th.append(small);
        }
        return th;
    };
    const indexHeader = createHeader('#');
    indexHeader.rowSpan = depth;
    headerRows[0].append(indexHeader);

    const addColumns = (columns: Column[], level: number) => {
        for (const column of columns) {
            const expandable = column.children.length > 0;
            const expanded = expandable && state!.expanded.has(column.key);
            const th = createHeader(expandable ? `${expanded ? '▼' : '▶'} ${column.name}` : column.name, expanded ? undefined : column.type);
            th.dataset.key = column.key;
            if (expandable) {
                th.dataset.toggle = column.key;
                th.classList.add('array-table-group');
                th.title = expanded ? 'クリックで折りたたむ' : 'クリックで子の項目の列に展開する';
            }
            if (expanded) {
                th.colSpan = getLeafColumns(column.children, state!.expanded).length;
                headerRows[level].append(th);
                addColumns(column.children, level + 1);
            } else {
                th.rowSpan = depth - level;
                headerRows[level].append(th);
            }
        }
    };
    addColumns(state.columns, 0);

    const offsetHeader = createHeader('オフセット');
    offsetHeader.rowSpan = depth;
    headerRows[0].append(offsetHeader);
    modal.querySelector('thead')!.replaceChildren(...headerRows);
}

/** 見えている範囲の行だけ描画する（上下は空の行で高さを確保する） */
function renderRows(): void {
    if (!modal || !state) return;
    const scroll = modal.querySelector<HTMLDivElement>('.array-table-scroll')!;
    const tbody = modal.querySelector<HTMLTableSectionElement>('tbody')!;
    const total = state.array.subRanges.length;
    const columnCount = state.leaves.length + 2;

    // 前回の表のスクロール位置が残っていても範囲外にならないよう、件数で上限をかける
    const first = Math.min(total, Math.max(0, Math.floor(scroll.scrollTop / ROW_HEIGHT) - OVERSCAN));
    const last = Math.min(total, Math.max(first, Math.ceil((scroll.scrollTop + scroll.clientHeight) / ROW_HEIGHT) + OVERSCAN));

    const spacer = (rows: number) => {
        const tr = document.createElement('tr');
        tr.className = 'array-table-spacer';
        const td = document.createElement('td');
        td.colSpan = columnCount;
        td.style.height = `${rows * ROW_HEIGHT}px`;
        tr.append(td);
        return tr;
    };

    const rows: HTMLTableRowElement[] = [];
    if (first > 0) rows.push(spacer(first));
    for (let index = first; index < last; index++) {
        const element = state.array.subRanges[index];
        const tr = document.createElement('tr');
        tr.dataset.index = String(index);
        if (index === state.selected) tr.classList.add('selected');

        const addCell = (text: string, className?: string, title?: string) => {
            const td = document.createElement('td');
            td.textContent = text;
            if (className) td.className = className;
            if (title) td.title = title;
            tr.append(td);
        };
        addCell(String(index), 'array-table-index');
        for (const column of state.leaves) {
            const { text, nested } = cellText(findCellRange(element, column, state.primitive), state.options.interpret);
            const hint = column.children.length > 0 ? '入れ子の構造（見出しをクリックすると展開できます）' : '入れ子の項目（ダブルクリックしてツリーで確認）';
            addCell(text, nested ? 'array-table-nested' : undefined, nested ? hint : undefined);
        }
        addCell(hex(element.data.byteOffset), 'array-table-offset');
        rows.push(tr);
    }
    if (last < total) rows.push(spacer(total - last));
    tbody.replaceChildren(...rows);
}

/**
 * 行を選択する
 * 行を作り直すと、ダブルクリックの1回目と2回目が別の要素になってブラウザが dblclick を出さないため、
 * 選択は今ある行のクラスの付け替えだけで行う（行の作り直しはスクロールで表示範囲が変わったときだけ）
 */
function selectRow(index: number, scrollIntoView = false): void {
    if (!modal || !state || index < 0) return;
    state.selected = index;
    modal.querySelectorAll<HTMLTableRowElement>('tbody tr[data-index]').forEach(row => {
        row.classList.toggle('selected', Number(row.dataset.index) === index);
    });
    if (scrollIntoView) {
        const scroll = modal.querySelector<HTMLDivElement>('.array-table-scroll')!;
        const headerHeight = modal.querySelector('thead')!.getBoundingClientRect().height;
        const top = index * ROW_HEIGHT;
        if (top < scroll.scrollTop) {
            scroll.scrollTop = top;
        } else if (top + ROW_HEIGHT > scroll.scrollTop + scroll.clientHeight - headerHeight) {
            scroll.scrollTop = top + ROW_HEIGHT - scroll.clientHeight + headerHeight;
        }
        // スクロールしたときは scroll イベントで行が作り直される。選択した行がまだ描画範囲外なら、ここで描き直す
        if (!modal.querySelector(`tbody tr[data-index="${index}"]`)) renderRows();
    }
}

/**
 * 表の全行を、見出し行つきの文字列の2次元配列にする（コピー・CSV 用。描画していない行も含む）
 * 展開した列の見出しは「header.size」のように親の名前を「.」でつなぐ
 */
function buildMatrix(): string[][] {
    if (!state) return [];
    const header = ['#', ...state.leaves.map(column => column.path.join('.') || column.name), 'オフセット'];
    const rows = state.array.subRanges.map((element, index) => [
        String(index),
        ...state!.leaves.map(column => cellText(findCellRange(element, column, state!.primitive), state!.options.interpret).text),
        hex(element.data.byteOffset),
    ]);
    return [header, ...rows];
}

/** 全行をタブ区切りでクリップボードにコピーする */
async function copyTable(button: HTMLButtonElement): Promise<void> {
    // タブと改行は区切りと見分けがつかなくなるので空白にする
    const tsv = buildMatrix().map(row => row.map(cell => cell.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\r\n');
    try {
        await navigator.clipboard.writeText(tsv);
    } catch {
        // Clipboard API が使えない環境（file:// で開いた場合など）向け
        const textarea = document.createElement('textarea');
        textarea.value = tsv;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.append(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
    }
    const label = button.textContent;
    button.textContent = '✔ コピーしました';
    setTimeout(() => { button.textContent = label; }, 1500);
    modal?.querySelector<HTMLDivElement>('.array-table-scroll')?.focus();
}

/** 全行を CSV ファイルとして保存する（Excel で文字化けしないよう BOM 付き UTF-8） */
function downloadCsv(): void {
    if (!state) return;
    const quote = (cell: string) => /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
    const csv = buildMatrix().map(row => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.array.name.replace(/[\\/:*?"<>|]/g, '_')}.csv`;
    link.click();
    URL.revokeObjectURL(url);
}

function jumpToRow(index: number): void {
    if (!state) return;
    const element = state.array.subRanges[index];
    const { onJump } = state.options;
    closeArrayTable();
    if (element) onJump(element);
}

/** 配列を表形式でモーダル表示する */
export function openArrayTable(array: BinaryRange, options: ArrayTableOptions): void {
    const dialog = getModal();
    const { columns, primitive } = buildColumns(array, options.interpret);
    const expanded = new Set<string>();
    state = { array, columns, primitive, options, selected: -1, expanded, leaves: getLeafColumns(columns, expanded) };
    // 件数が少ない表（1件の構造など）は、モーダルを中身の高さに縮める（OVERSCAN 件以下ならスクロール位置 0 で全行が描画される）
    dialog.classList.toggle('array-table-compact', array.subRanges.length <= OVERSCAN);
    // 展開できる列がなければ、全展開・全折りたたみのボタンは出さない
    const hasExpandable = collectExpandableKeys(columns).length > 0;
    dialog.querySelector<HTMLButtonElement>('.array-table-expand-all')!.hidden = !hasExpandable;
    dialog.querySelector<HTMLButtonElement>('.array-table-collapse-all')!.hidden = !hasExpandable;

    dialog.querySelector('.array-table-title')!.textContent = `${array.name}（${array.subRanges.length}件）`;
    renderHeader();
    const scroll = dialog.querySelector<HTMLDivElement>('.array-table-scroll')!;
    // 非表示（display: none）の要素ではスクロール位置を変えられないので、表示してから先頭に戻す
    dialog.style.display = 'flex';
    scroll.scrollTop = 0;
    renderRows();
    scroll.focus();
}

export function closeArrayTable(): void {
    if (modal) modal.style.display = 'none';
    state = null;
}
