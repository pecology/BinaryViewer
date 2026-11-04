import './style.css'
import { parseKsySchema, parseBinary } from './ksy/DynamicParser.ts'
import { convertSchemaTextToCsv, convertSchemaTextToYaml } from './ksy/CsvSchema.ts'
import { saveKsy, loadKsy, deleteKsy, listKsyNames, hasKsy, exportAllKsy, importKsy, renameKsy, isKsyPart, setKsyPart } from './ksyStorage.ts'
import { saveExtensionMapping, getParserForExtension, getExtensionFromFileName, getAllExtensionMappings, removeExtensionMapping, replaceParserInMappings, type ParserType } from './extensionMapping.ts'
import { getBuiltinParsers, getBuiltinParser } from './parserRegistry.ts'
import { setupColumnResizers, applyColumnLayout } from './columnResizer.ts'
import { buildSchemaTree, walkSchemaTree, getRelativeSchemaName, resolveSchemaReference, type SchemaTreeNode } from './schemaTree.ts'
import { attachTooltip } from './tooltip.ts'
import { setSchemaMetaId, toYamlScalar } from './ksy/SchemaMeta.ts'
import { openArrayTable } from './arrayTable.ts'
import type { BinaryRange } from './BinaryRange.ts'
import type { DisplayRadix, InterpretOptions } from './BinaryInterpretType.ts'

// 現在読み込んでいるバイナリデータ（編集可能）
// パース時は editableData.buffer でArrayBufferとして渡す
let editableData: Uint8Array | null = null;
let currentFileName: string = '';
let sourceFile: File | null = null;
let sourceText: string | null = null;
let dumpLogMode = false;
let dumpLogRecords: DumpLogRecord[] = [];
let selectedDumpLogRecord = -1;
let dumpLogFilter = '';
let dumpLogFilteredIndicesCache: number[] | null = null;
const dumpLogRowHeight = 52;
const dumpLogOverscan = 8;
let dumpLogVirtualSpacer: HTMLDivElement | null = null;
let dumpLogVirtualRows: HTMLDivElement | null = null;
// 現在のパース結果（イベントリスナーから参照）
let currentParseResult: BinaryRange | null = null;
// 1ページ当たりの表示バイト数（16の倍数推奨）
let bytesPerPage = 1024;
let structureSearchMatches: HTMLDetailsElement[] = [];
let activeStructureSearchIndex = -1;
// 構造ツリーでの整数・バイト列の表示基数（localStorage に保存）
const VALUE_RADIX_STORAGE_KEY = 'display:value-radix';
let valueRadix: DisplayRadix = loadValueRadix();

function loadValueRadix(): DisplayRadix {
    try {
        const saved = localStorage.getItem(VALUE_RADIX_STORAGE_KEY);
        return saved === '10' ? 10 : saved === '16' ? 16 : 'auto';
    } catch {
        return 'auto';
    }
}

// 構造ツリーでの文字列の表示に使う文字コード（空なら各スキーマの encoding どおり。localStorage に保存）
const STRING_ENCODING_STORAGE_KEY = 'display:string-encoding';
let stringEncoding = (() => {
    try {
        return localStorage.getItem(STRING_ENCODING_STORAGE_KEY) ?? '';
    } catch {
        return '';
    }
})();

/** 構造ツリー・Hex のツールチップ・表で値を表示するときの表示オプション */
function getInterpretOptions(): InterpretOptions {
    return { radix: valueRadix, encoding: stringEncoding || undefined };
}

interface DumpLogRecord {
    // 区切りに一致した文字列（先頭の区切り前の部分は null）
    label: string | null;
    message: string | null;
    lineNumber: number;
    // sourceText 内の16進数ダンプ部分の範囲
    bodyStart: number;
    bodyEnd: number;
    // 選択されるまでデコード・パースしない（undefined = 未デコード、null = デコード失敗）
    data?: Uint8Array | null;
    result?: BinaryRange;
    error?: string;
}

const defaultDumpLogSplitPattern = String.raw`\[\d{4}/\d{1,2}/\d{1,2} \d{1,2}:\d{2}:\d{2}(?:\.\d{1,3})?\]`;

function selectStructureSearchResult(index: number): void {
    if (structureSearchMatches.length === 0) return;

    activeStructureSearchIndex = index % structureSearchMatches.length;
    const selected = structureSearchMatches[activeStructureSearchIndex];
    structureSearchMatches.forEach(item => item.classList.remove('search-selected'));
    selected.classList.add('search-selected');

    let ancestor: HTMLElement | null = selected;
    while (ancestor) {
        if (ancestor instanceof HTMLDetailsElement) {
            ancestor.open = true;
        }
        ancestor = ancestor.parentElement;
    }

    selected.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function updateStructureSearch(): void {
    const input = document.querySelector<HTMLInputElement>('#structure-search-input');
    const query = input?.value.trim().toLocaleLowerCase() ?? '';
    const details = [...document.querySelectorAll<HTMLDetailsElement>('.details-wrapper details')];

    details.forEach(item => item.classList.remove('search-selected'));
    structureSearchMatches = query
        ? details.filter(item => decodeURIComponent(item.dataset.name ?? '').toLocaleLowerCase().includes(query))
        : [];
    activeStructureSearchIndex = -1;

    if (structureSearchMatches.length > 0) {
        selectStructureSearchResult(0);
    }
}

function chunk<T>(source: Iterable<T>, chunkSize: number): T[][] {
    const result: T[][] = [];
    let temp: T[] = [];
    for (const item of source) {
        temp.push(item);
        if (temp.length === chunkSize) {
            result.push(temp);
            temp = [];
        }
    }
    if (temp.length > 0) {
        result.push(temp);
    }
    return result;
}

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="three-column-layout">
    <div class="panel input-panel" data-column="input">
      <h3>入力</h3>
        ${import.meta.env.PROD && window.location.protocol !== 'file:' ? '<a class="standalone-download" href="./BinaryViewer.html" download="BinaryViewer.html">単一HTMLをダウンロード</a>' : ''}
      <div id="drop-zone" class="drop-zone" tabindex="0">
          <span class="drop-zone-text">ファイルをドラッグ＆ドロップ<br/>またはクリックで選択<br/>または Ctrl+V</span>
          <input type="file" id="fileInput" />
      </div>
      <div class="text-input-section" style="margin: 0 10px 10px; padding: 10px; background: #fff; border: 1px solid #ddd; border-radius: 4px;">
          <textarea id="hex-text-input" placeholder="Hexテキスト入力 (例: 01 02 0A... 入力すると自動パースされます)" style="width: 100%; height: 60px; resize: vertical; margin-bottom: 0px; box-sizing: border-box; font-family: monospace;"></textarea>
      </div>
      <div class="dump-log-options">
          <label class="dump-log-toggle"><input id="dump-log-mode" type="checkbox"> ダンプログとして解析</label>
          <div id="dump-log-settings" hidden>
              <label for="dump-log-split-pattern">区切り（正規表現）</label>
              <input id="dump-log-split-pattern" type="text" spellcheck="false">
              <small>一致した箇所ごとにレコードを分割します。一致した行の残りはメッセージ、次の行以降は16進数ダンプとして扱います</small>
          </div>
      </div>
      <div id="current-file-name" class="current-file-name"></div>
      <div class="parser-section">
          <label>パーサー:</label>
          <select id="parser-select">
              <!-- 動的に生成 -->
          </select>
          <button id="ksy-manage-btn" title="パーサー管理">📝 パーサー管理</button>
          <button id="link-ext-btn" title="この拡張子に紐づける">🔗 拡張子に紐づけ</button>
          <div id="ext-mapping-info" class="ext-mapping-info"></div>
          <details class="ext-mapping-list">
              <summary>拡張子マッピング一覧</summary>
              <div id="ext-mapping-list-content"></div>
          </details>
      </div>
      <div id="error-message" class="error-message"></div>
    </div>
        <div id="dump-log-panel" class="panel dump-log-panel" data-column="dump-log" hidden>
            <h3>ダンプレコード</h3>
            <div class="dump-log-list-tools">
                    <div id="dump-log-summary" aria-live="polite"></div>
                    <input id="dump-log-filter" type="search" placeholder="日時・行番号・状態を検索" aria-label="ダンプレコードを検索">
            </div>
            <div id="dump-log-records" aria-label="ダンプレコード一覧"></div>
        </div>
    <div class="panel hex-panel" data-column="hex">
      <h3>Hex <span id="edit-hint" class="edit-hint">(ダブルクリックで編集)</span></h3>
      <div id="hex-table-control"></div>
      <div id="hex-table"></div>
      <div class="download-section">
          <button id="download-btn" disabled>💾 編集したデータをダウンロード</button>
      </div>
    </div>
    <div class="panel structure-panel" data-column="structure">
            <h3>構造 <span class="structure-controls"><input id="structure-search-input" type="search" placeholder="構造を検索" aria-label="構造を検索"><label class="structure-doc-toggle" title="各項目の説明を項目名の下に表示"><input type="checkbox" id="show-doc-checkbox"> 説明</label><select id="value-radix-select" title="整数・バイト列の表示形式" aria-label="値の表示形式"><option value="auto">既定</option><option value="10">10進</option><option value="16">16進</option></select><select id="string-encoding-select" title="文字列の表示に使う文字コード（既定: 各スキーマの encoding どおり）" aria-label="文字列の文字コード"><option value="">文字: 既定</option><option value="UTF-8">UTF-8</option><option value="SJIS">Shift_JIS</option><option value="EUC-JP">EUC-JP</option><option value="ASCII">ASCII</option><option value="UTF-16LE">UTF-16LE</option><option value="UTF-16BE">UTF-16BE</option><option value="ISO-8859-1">Latin-1</option></select><button id="expand-all-btn" title="全て開く">▼ 全開</button><button id="collapse-all-btn" title="全て閉じる">▶ 全閉</button></span></h3>
      <div class="details-wrapper"></div>
    </div>
  </div>
  
  <!-- パーサー管理モーダル -->
  <div id="ksy-modal" class="modal-overlay" style="display: none;">
    <div class="modal-content">
      <div class="modal-header">
        <h3>📝 パーサー管理</h3>
        <button id="ksy-modal-close" class="modal-close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="ksy-modal-layout">
          <div class="ksy-list-panel">
            <h4>保存済みスキーマ</h4>
            <ul id="ksy-schema-list" class="ksy-schema-list"></ul>
                        <button id="ksy-new-btn" class="ksy-new-btn" type="button">+ 新規作成</button>
          </div>
          <div id="ksy-list-resizer" class="ksy-list-resizer" title="ドラッグで幅を変更（ダブルクリックで元に戻す）"></div>
          <div class="ksy-edit-panel">
            <div class="ksy-edit-header">
              <input type="text" id="ksy-save-name" placeholder="スキーマ名" />
              <label class="ksy-part-toggle" title="他のスキーマから型として使う部品にする（パーサー選択に出さない）"><input type="checkbox" id="ksy-part-checkbox"> 部品</label>
              <div class="ksy-edit-buttons">
                <button id="ksy-save-btn" title="保存">💾 保存</button>
                <button id="ksy-delete-btn" title="削除">🗑️ 削除</button>
              </div>
            </div>
            
            <div class="ksy-editor-tabs" style="display: flex; gap: 8px; margin-bottom: 8px;">
                <button id="ksy-tab-raw" class="active" style="flex: 1; padding: 4px; border: 1px solid #1a73e8; background: #1a73e8; color: white; cursor: pointer; border-radius: 4px;">YAMLエディタ</button>
                <button id="ksy-tab-gui" style="flex: 1; padding: 4px; border: 1px solid #ccc; background: #f5f5f5; cursor: pointer; border-radius: 4px;">GUIビルダー</button>
            </div>
            
            <div id="ksy-raw-editor" style="display: flex; flex-direction: column; flex: 1;">
              <div class="ksy-file-row">
                <label>ファイルから読み込み:</label>
                <input type="file" id="ksyFileInput"                 accept=".ksy,.yaml,.yml,.csv" />
                                <button id="ksy-to-csv-btn" type="button" title="エディタの内容をCSV形式に変換">→ CSV</button>
                                <button id="ksy-to-yaml-btn" type="button" title="エディタの内容をYAML形式に変換">→ YAML</button>
                              </div>
              <textarea id="ksyText" placeholder="meta:\n  id: my_format\n  endian: le\nseq:\n  - id: magic\n    type: u4"></textarea>
            </div>
            
            <div id="ksy-gui-editor" style="display: none; flex-direction: column; flex: 1; overflow-y: auto; padding: 10px; border: 1px solid #ccc; border-radius: 4px; background: #fafafa;">
                <div style="display: flex; gap: 8px; margin-bottom: 10px; align-items: center;">
                    <label style="font-weight: bold; font-size: 13px;">Endian:</label>
                    <select id="ksy-gui-endian" style="padding: 4px;">
                        <option value="le">Little Endian (le)</option>
                        <option value="be">Big Endian (be)</option>
                    </select>
                </div>
                <h4 style="margin: 0 0 8px 0; font-size: 13px; color: #333;">Fields (seq)</h4>
                <div id="ksy-gui-fields" style="display: flex; flex-direction: column; gap: 8px;"></div>
                <button id="ksy-gui-add-field-btn" style="margin-top: 10px; padding: 6px; border: 1px dashed #999; background: #fff; cursor: pointer; border-radius: 4px;">+ フィールド追加</button>
            </div>

            <button id="ksy-apply-btn" class="ksy-apply-btn" style="display: none;">▶ 適用（保存せずにパース）</button>
          </div>
        </div>
        <div class="ksy-export-import-row">
          <button id="ksy-export-all-btn">📤 全てエクスポート</button>
          <button id="ksy-import-btn">📥 インポート</button>
          <input type="file" id="ksy-import-file" accept=".json" style="display: none;" />
        </div>
      </div>
    </div>
  </div>
`;

/**
 * パーサー選択ドロップダウンの内容を再構築する関数
 * 
 * 組み込みパーサーとlocalStorageに保存されたKSYスキーマを
 * optgroup付きで一覧表示する。
 * 
 * @param selectedValue - 選択状態にしたいパーサーの値（例: "zip", "ksy:myschema"）
 *                        指定した場合: そのパーサーを選択状態にする
 *                        省略した場合: 現在選択中のパーサーを維持する
 *                        （ただし、該当するoptionが存在しない場合は先頭が選択される）
 * 
 * @example
 * // KSYスキーマを保存した後に呼び出し（新しいスキーマを選択状態に）
 * updateParserSelect('ksy:newSchema');
 * 
 * @example
 * // KSYスキーマを削除した後に呼び出し（現在の選択を維持、なければ先頭）
 * updateParserSelect();
 */
function updateParserSelect(selectedValue?: string): void {
    const select = document.querySelector<HTMLSelectElement>('#parser-select')!;
    const currentValue = selectedValue ?? select.value;
    
    // 組み込みパーサー（レジストリから動的に生成）
    const builtinParsers = getBuiltinParsers();
    let html = `
        <optgroup label="組み込みパーサー">
            ${builtinParsers.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}
        </optgroup>
    `;
    
    select.innerHTML = html;

    // 保存済みKSYスキーマを、名前の「-」区切りで階層表示する。
    // <optgroup> は入れ子にできないため、最上位の階層を <optgroup> にし、それより下はインデントで表す
    // 「部品」のスキーマ（他のスキーマから型として使う専用）はパーサー選択に出さない
    const tree = buildSchemaTree(listKsyNames().filter(name => !isKsyPart(name)));
    const ungrouped = tree.filter(node => node.children.length === 0);
    if (ungrouped.length > 0) {
        select.append(createSchemaOptgroup('KSYスキーマ', ungrouped));
    }
    for (const node of tree.filter(node => node.children.length > 0)) {
        // 最上位の名前自体もスキーマの場合は、グループ内の先頭に選択肢として置く
        const groupNodes = node.name !== undefined ? [{ label: node.label, name: node.name, children: [] }, ...node.children] : node.children;
        select.append(createSchemaOptgroup(node.label, groupNodes));
    }

    // 値を復元（存在する場合）
    if (currentValue) {
        const option = [...select.options].find(o => o.value === currentValue);
        if (option) {
            select.value = currentValue;
        }
    }
    syncParserOptionLabels();
}

/** 階層ツリーを <optgroup> 内の選択肢にする（途中の階層は選べない見出し行にする） */
function createSchemaOptgroup(label: string, nodes: SchemaTreeNode[]): HTMLOptGroupElement {
    const group = document.createElement('optgroup');
    group.label = label;
    walkSchemaTree(nodes, (node, depth) => {
        const option = document.createElement('option');
        const indent = '   '.repeat(depth);
        if (node.name !== undefined) {
            option.value = `ksy:${node.name}`;
            option.title = node.name;
            option.dataset.treeLabel = `${indent}📄 ${node.label}`;
            option.dataset.shortLabel = `📄 ${node.label}`;
            option.textContent = option.dataset.treeLabel;
        } else {
            option.value = '';
            option.disabled = true;
            option.textContent = `${indent}${node.label}`;
        }
        group.append(option);
    });
    return group;
}

/**
 * 選択中のスキーマは、インデントを外した末尾の名前だけで表示する（閉じたプルダウンにそのまま出るため）
 * どの階層のものかは、プルダウンにマウスを乗せるとフルネームで分かるようにする
 */
function syncParserOptionLabels(): void {
    const select = document.querySelector<HTMLSelectElement>('#parser-select')!;
    for (const option of select.options) {
        if (option.dataset.treeLabel === undefined) continue;
        option.textContent = option.selected ? option.dataset.shortLabel! : option.dataset.treeLabel;
    }
    const selected = select.selectedOptions[0];
    select.title = selected?.dataset.treeLabel !== undefined ? selected.title : '';
}

// 初期化時にパーサーセレクトを更新
updateParserSelect();

// KSYモーダル関連
const ksyModal = document.querySelector<HTMLDivElement>('#ksy-modal')!;

// パーサー管理の「保存済みスキーマ」列の幅をドラッグで変更する（幅は localStorage に保存、ダブルクリックで既定に戻す）
const KSY_LIST_WIDTH_STORAGE_KEY = 'layout:ksy-list-width';
const KSY_LIST_MIN_WIDTH = 120;
/** 右側のエディタ欄に最低限残す幅（px） */
const KSY_EDITOR_MIN_WIDTH = 320;
(() => {
    const layout = ksyModal.querySelector<HTMLDivElement>('.ksy-modal-layout')!;
    const listPanel = layout.querySelector<HTMLDivElement>('.ksy-list-panel')!;
    const handle = layout.querySelector<HTMLDivElement>('#ksy-list-resizer')!;
    const applyWidth = (width: number | null) => {
        if (width === null) {
            layout.style.removeProperty('--ksy-list-width');
        } else {
            layout.style.setProperty('--ksy-list-width', `${width}px`);
        }
    };
    try {
        const saved = Number(localStorage.getItem(KSY_LIST_WIDTH_STORAGE_KEY));
        if (saved > 0) applyWidth(saved);
    } catch {
        // 保存値が読めなければ既定の幅のまま
    }
    const saveWidth = (width: number | null) => {
        try {
            if (width === null) {
                localStorage.removeItem(KSY_LIST_WIDTH_STORAGE_KEY);
            } else {
                localStorage.setItem(KSY_LIST_WIDTH_STORAGE_KEY, String(width));
            }
        } catch {
            // 保存できなくても、このページを開いている間の幅変更は有効
        }
    };

    handle.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = listPanel.getBoundingClientRect().width;
        const maxWidth = Math.max(KSY_LIST_MIN_WIDTH, layout.getBoundingClientRect().width - KSY_EDITOR_MIN_WIDTH);
        let width = startWidth;
        handle.setPointerCapture(event.pointerId);
        handle.classList.add('active');
        document.body.classList.add('column-resizing');
        const onMove = (moveEvent: PointerEvent) => {
            width = Math.round(Math.min(maxWidth, Math.max(KSY_LIST_MIN_WIDTH, startWidth + moveEvent.clientX - startX)));
            applyWidth(width);
        };
        const onEnd = () => {
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', onEnd);
            handle.removeEventListener('pointercancel', onEnd);
            handle.classList.remove('active');
            document.body.classList.remove('column-resizing');
            saveWidth(width);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onEnd);
        handle.addEventListener('pointercancel', onEnd);
    });
    handle.addEventListener('dblclick', () => {
        applyWidth(null);
        saveWidth(null);
    });
})();
const NEW_KSY_TEMPLATE = `meta:
    id: new_format
    endian: le
seq: []
`;

/** KSYスキーマ一覧を更新 */
function updateKsySchemaList(): void {
    const list = document.querySelector<HTMLUListElement>('#ksy-schema-list')!;
    const names = listKsyNames();
    
    if (names.length === 0) {
        list.innerHTML = '<li class="ksy-list-empty">保存済みスキーマはありません</li>';
        return;
    }
    
    // 名前の「-」区切りで階層表示する（途中の階層は選べない見出し行）
    const rows: HTMLLIElement[] = [];
    walkSchemaTree(buildSchemaTree(names), (node, depth) => {
        const row = document.createElement('li');
        row.textContent = node.label;
        row.style.paddingLeft = `${12 + depth * 14}px`;
        if (node.name !== undefined) {
            row.className = 'ksy-list-item';
            row.dataset.name = node.name;
            if (isKsyPart(node.name)) {
                const badge = document.createElement('span');
                badge.className = 'ksy-part-badge';
                badge.textContent = '部品';
                row.append(' ', badge);
            }
            row.title = `${node.name}（ダブルクリックまたは F2 で名前を変更）`;
            // クリックでフォーカスを受け取れるようにし、F2 で名前変更できるようにする
            row.tabIndex = 0;
            const editingName = document.querySelector<HTMLInputElement>('#ksy-save-name')!.value.trim();
            row.classList.toggle('selected', node.name === editingName);
            row.addEventListener('dblclick', () => startSchemaRename(row));
            row.addEventListener('keydown', (e) => {
                if (e.key === 'F2') {
                    e.preventDefault();
                    startSchemaRename(row);
                }
            });
        } else {
            row.className = 'ksy-list-group';
        }
        rows.push(row);
    });
    list.replaceChildren(...rows);

    // クリックでスキーマをロード
    list.querySelectorAll<HTMLLIElement>('.ksy-list-item').forEach(item => {
        item.addEventListener('click', () => {
            const name = item.dataset.name!;
            const content = loadKsy(name);
            if (!content) return;

            const textArea = document.querySelector<HTMLTextAreaElement>('#ksyText')!;
            const saveNameInput = document.querySelector<HTMLInputElement>('#ksy-save-name')!;
            
            // 現在編集中のスキーマ名と内容を取得
            const currentName = saveNameInput.value.trim();
            const currentContent = textArea.value;
            
            // 別のスキーマをクリックした場合、編集中の内容があるか確認
            if (currentName !== name && currentContent.trim() !== '') {
                const originalContent = currentName ? loadKsy(currentName) : null;
                // GUIビルダーでの編集はテキストエリアに出ないので、GUI側の変更も確認する
                // 保存時は前後の空白を除いて保存するため、比較も前後の空白を除いて行う
                const hasChanges = originalContent?.trim() !== currentContent.trim()
                    || (typeof (window as any).hasUnsavedGuiChanges === 'function' && (window as any).hasUnsavedGuiChanges());
                
                if (hasChanges) {
                    if (!confirm(`「${currentName || '新規スキーマ'}」の変更内容が失われます。破棄してよろしいですか？`)) {
                        return;
                    }
                }
            }

            textArea.value = content;
            saveNameInput.value = name;
            document.querySelector<HTMLInputElement>('#ksy-part-checkbox')!.checked = isKsyPart(name);
            // 選択状態を表示
            list.querySelectorAll('.ksy-list-item').forEach(i => i.classList.remove('selected'));
            item.classList.add('selected');
            
            // もしGUIビルダーが表示中であれば、GUIのフィールドも最新の内容で同期する
            const tabGui = document.querySelector<HTMLButtonElement>('#ksy-tab-gui');
            if (tabGui && tabGui.classList.contains('active')) {
                if (typeof (window as any).syncYamlToGui === 'function') {
                    (window as any).syncYamlToGui();
                }
            }
        });
    });
}

/**
 * スキーマ一覧の行をその場で名前変更できる入力欄にする
 * Enter またはフォーカスが外れたときに確定、Esc で取り消し。入力欄には「-」区切りのフルネームを出す
 */
function startSchemaRename(row: HTMLLIElement): void {
    const oldName = row.dataset.name!;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ksy-list-rename-input';
    input.value = oldName;
    input.setAttribute('aria-label', 'スキーマの新しい名前');
    row.replaceChildren(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        const newName = input.value.trim();
        const renamed = commit && newName !== oldName && renameSchema(oldName, newName);
        updateKsySchemaList();
        // 続けて F2 などのキー操作ができるよう、編集していた行にフォーカスを戻す
        const name = renamed ? newName : oldName;
        [...document.querySelectorAll<HTMLLIElement>('#ksy-schema-list .ksy-list-item')]
            .find(item => item.dataset.name === name)
            ?.focus();
    };

    input.addEventListener('keydown', (e) => {
        // モーダルを閉じる Esc などに伝わらないようにする
        e.stopPropagation();
        if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
        } else if (e.key === 'Escape') {
            finish(false);
        }
    });
    input.addEventListener('blur', () => finish(true));
    // 入力欄のクリックで行のクリック（スキーマの読み込み）が起きないようにする
    input.addEventListener('click', e => e.stopPropagation());
    input.addEventListener('dblclick', e => e.stopPropagation());
}

/**
 * スキーマ名を変更し、拡張子の紐付け・エディタ・パーサー選択も新しい名前に合わせる
 * @returns 変更できたかどうか
 */
function renameSchema(oldName: string, newName: string): boolean {
    const result = renameKsy(oldName, newName);
    if (!result.success) {
        alert(`名前を変更できませんでした: ${result.error}`);
        return false;
    }
    // パーサーの id は保存名にそろえる
    const renamedContent = loadKsy(newName);
    if (renamedContent !== null) {
        saveKsy(newName, setSchemaMetaId(renamedContent, newName));
    }

    replaceParserInMappings(`ksy:${oldName}`, `ksy:${newName}`);
    updateExtMappingInfo();
    updateExtMappingList();

    const saveNameInput = document.querySelector<HTMLInputElement>('#ksy-save-name')!;
    if (saveNameInput.value.trim() === oldName) {
        saveNameInput.value = newName;
    }

    const parserSelect = document.querySelector<HTMLSelectElement>('#parser-select')!;
    updateParserSelect(parserSelect.value === `ksy:${oldName}` ? `ksy:${newName}` : undefined);

    // 名前の変更で切れる型の参照を知らせる（自動では書き換えない）
    // type はグループ名を省略した相対名でも書けるので、名前変更の前後でそれぞれ解決して比べる
    const existsBefore = (name: string) => name === oldName || (name !== newName && hasKsy(name));
    const typeValues = (content: string) =>
        [...content.matchAll(/^\s*(?:-\s*)?type:\s*["']?([^"'\s#]+)["']?\s*$/gm)].map(match => match[1]);

    // 1. 他のスキーマが、変更前の名前（フルネームまたは相対名）を型として参照している
    const referencingNames = listKsyNames().filter(name => name !== newName && typeValues(loadKsy(name) ?? '')
        .some(type => resolveSchemaReference(name, type, existsBefore) === oldName));
    // 2. 変更したスキーマ自身が相対名で参照していた型が、グループが変わって別のもの（または見つからない）になった
    const brokenOwnTypes = typeValues(loadKsy(newName) ?? '').filter(type => {
        const before = resolveSchemaReference(oldName, type, existsBefore);
        return before !== null && before !== resolveSchemaReference(newName, type, hasKsy);
    });

    const messages: string[] = [];
    if (referencingNames.length > 0) {
        messages.push(`次のスキーマが "${oldName}" を型として参照しています。必要に応じて型の名前を "${newName}" に合わせて書き換えてください。\n${referencingNames.join('\n')}`);
    }
    if (brokenOwnTypes.length > 0) {
        messages.push(`"${newName}" の中の次の型は、グループが変わったため、変更前と同じスキーマを指さなくなりました。\n${[...new Set(brokenOwnTypes)].join('\n')}`);
    }
    if (messages.length > 0) {
        alert(messages.join('\n\n'));
    }
    return true;
}

// 「部品」チェック: 保存済みのスキーマならすぐ反映する（未保存なら保存したときに反映）
document.querySelector<HTMLInputElement>('#ksy-part-checkbox')!.addEventListener('change', (e) => {
    const name = document.querySelector<HTMLInputElement>('#ksy-save-name')!.value.trim();
    if (!name || !hasKsy(name)) return;
    setKsyPart(name, (e.target as HTMLInputElement).checked);
    updateParserSelect();
    updateKsySchemaList();
});

/** モーダルを開く */
function openKsyModal(): void {
    const editingName = document.querySelector<HTMLInputElement>('#ksy-save-name')!.value.trim();
    document.querySelector<HTMLInputElement>('#ksy-part-checkbox')!.checked = !!editingName && isKsyPart(editingName);
    updateKsySchemaList();
    ksyModal.style.display = 'flex';
}

/** モーダルを閉じる */
function closeKsyModal(): void {
    ksyModal.style.display = 'none';
}

// モーダル開くボタン
document.querySelector<HTMLButtonElement>('#ksy-manage-btn')!.addEventListener('click', openKsyModal);

// モーダル閉じるボタン
document.querySelector<HTMLButtonElement>('#ksy-modal-close')!.addEventListener('click', closeKsyModal);

// モーダル背景クリックで閉じる
ksyModal.addEventListener('click', (e) => {
    if (e.target === ksyModal) {
        closeKsyModal();
    }
});

// Escキーでモーダルを閉じる
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ksyModal.style.display === 'flex') {
        closeKsyModal();
    }
});

document.querySelector<HTMLButtonElement>('#ksy-new-btn')!.addEventListener('click', () => {
    document.querySelector<HTMLInputElement>('#ksy-save-name')!.value = '';
    document.querySelector<HTMLInputElement>('#ksy-part-checkbox')!.checked = false;
    document.querySelector<HTMLTextAreaElement>('#ksyText')!.value = NEW_KSY_TEMPLATE;
    const tabGui = document.querySelector<HTMLButtonElement>('#ksy-tab-gui');
    if (tabGui && tabGui.classList.contains('active') && typeof (window as any).syncYamlToGui === 'function') {
        (window as any).syncYamlToGui();
        document.querySelector<HTMLInputElement>('#ksy-save-name')!.value = '';
    }
    document.querySelectorAll<HTMLLIElement>('.ksy-list-item').forEach(item => item.classList.remove('selected'));
    document.querySelector<HTMLInputElement>('#ksy-save-name')!.focus();
});

// パーサー選択時に再パース
document.querySelector<HTMLSelectElement>('#parser-select')!.addEventListener('change', (e) => {
    const select = e.target as HTMLSelectElement;
    const value = select.value;
    syncParserOptionLabels();

    // KSYスキーマが選択された場合、エディタにロード
    if (value.startsWith('ksy:')) {
        const ksyName = value.substring(4);
        const content = loadKsy(ksyName);
        if (content) {
            document.querySelector<HTMLTextAreaElement>('#ksyText')!.value = content;
            document.querySelector<HTMLInputElement>('#ksy-save-name')!.value = ksyName;
        }
    }
    
    // データがあれば再パース
    if (editableData || dumpLogMode) {
        parseAndDisplay();
    }
});

const structureSearchInput = document.querySelector<HTMLInputElement>('#structure-search-input')!;
structureSearchInput.addEventListener('input', updateStructureSearch);
structureSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && structureSearchMatches.length > 0) {
        e.preventDefault();
        selectStructureSearchResult(activeStructureSearchIndex + 1);
        structureSearchMatches[activeStructureSearchIndex]
            .querySelector<HTMLElement>(':scope > summary .cancel-toggle')
            ?.click();
    }
});

// 構造ツリーで説明（doc）を項目名の下に表示するか。CSS のクラスで切り替えるだけなので描き直しは不要
const SHOW_DOC_STORAGE_KEY = 'display:show-doc';
const structureWrapper = document.querySelector<HTMLDivElement>('.details-wrapper')!;
const showDocCheckbox = document.querySelector<HTMLInputElement>('#show-doc-checkbox')!;
showDocCheckbox.checked = (() => {
    try {
        return localStorage.getItem(SHOW_DOC_STORAGE_KEY) !== 'false';
    } catch {
        return true;
    }
})();
structureWrapper.classList.toggle('hide-structure-doc', !showDocCheckbox.checked);
showDocCheckbox.addEventListener('change', () => {
    structureWrapper.classList.toggle('hide-structure-doc', !showDocCheckbox.checked);
    scheduleStickySummaryOffsets();
    try {
        localStorage.setItem(SHOW_DOC_STORAGE_KEY, String(showDocCheckbox.checked));
    } catch {
        // 保存できなくても、このページを開いている間は切り替えが有効
    }
});

// 構造ツリーのツールチップ: 説明を非表示にしているときだけ、項目名の行に説明を出す
attachTooltip(structureWrapper, (target) => {
    if (showDocCheckbox.checked) return null;
    const summary = target.closest('summary');
    const doc = summary?.querySelector('.structure-doc')?.textContent;
    const details = summary?.parentElement;
    if (!summary || !doc || !details?.dataset.name) return null;
    return { anchor: summary, content: { title: decodeURIComponent(details.dataset.name), body: doc } };
});

// Hexテーブルのツールチップ: セルに乗せると、そのバイトを含む一番内側の項目の名前・値・説明を出す
attachTooltip(document.querySelector<HTMLElement>('#hex-table')!, (target) => {
    const cell = target.closest<HTMLTableCellElement>('td[data-offset]');
    if (!cell || !currentParseResult || cell.querySelector('input')) return null;
    const ranges = getRangeContainsList(currentParseResult, parseInt(cell.dataset.offset!));
    // 先頭はファイル全体なので除く
    const deepest = ranges.length > 1 ? ranges[ranges.length - 1] : null;
    if (!deepest) return null;
    const value = deepest.interpret(getInterpretOptions());
    const body = [value && `値: ${value}`, deepest.doc].filter(Boolean).join('\n\n');
    return { anchor: cell, content: { title: deepest.name, body } };
});

/** 表示オプションを変えたとき、再パースはせず構造ツリーだけ描き直す（開閉とスクロール位置は保つ） */
function redrawStructureTree(): void {
    if (!currentParseResult) return;

    const wrapper = document.querySelector<HTMLDivElement>('.details-wrapper')!;
    const accordionState = saveAccordionState();
    const scrollTop = wrapper.scrollTop;
    wrapper.innerHTML = toStructureHtmlString(currentParseResult);
    scheduleStickySummaryOffsets();
    restoreAccordionState(accordionState);
    wrapper.scrollTop = scrollTop;
    updateStructureSearch();
}

// 値の表示形式（既定 / 10進 / 16進）の切り替え
const valueRadixSelect = document.querySelector<HTMLSelectElement>('#value-radix-select')!;
valueRadixSelect.value = String(valueRadix);
valueRadixSelect.addEventListener('change', () => {
    valueRadix = valueRadixSelect.value === '10' ? 10 : valueRadixSelect.value === '16' ? 16 : 'auto';
    try {
        localStorage.setItem(VALUE_RADIX_STORAGE_KEY, String(valueRadix));
    } catch {
        // 保存できなくても、このページを開いている間は切り替えが有効
    }
    redrawStructureTree();
});

// 文字列の文字コードの切り替え（「既定」は各スキーマの encoding どおり）
const stringEncodingSelect = document.querySelector<HTMLSelectElement>('#string-encoding-select')!;
if (stringEncoding && ![...stringEncodingSelect.options].some(option => option.value === stringEncoding)) {
    stringEncodingSelect.add(new Option(stringEncoding, stringEncoding));
}
stringEncodingSelect.value = stringEncoding;
stringEncodingSelect.addEventListener('change', () => {
    stringEncoding = stringEncodingSelect.value;
    try {
        localStorage.setItem(STRING_ENCODING_STORAGE_KEY, stringEncoding);
    } catch {
        // 保存できなくても、このページを開いている間は切り替えが有効
    }
    redrawStructureTree();
});

// アコーディオン全開ボタン
document.querySelector<HTMLButtonElement>('#expand-all-btn')!.addEventListener('click', () => {
    document.querySelectorAll<HTMLDetailsElement>('.details-wrapper details').forEach(details => {
        details.open = true;
    });
});

// アコーディオン全閉ボタン
document.querySelector<HTMLButtonElement>('#collapse-all-btn')!.addEventListener('click', () => {
    document.querySelectorAll<HTMLDetailsElement>('.details-wrapper details').forEach(details => {
        details.open = false;
    });
});

// ファイル選択時に自動パース
document.querySelector<HTMLInputElement>('#fileInput')!.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
        await loadFile(input.files[0]);
    }
});

const dumpLogModeInput = document.querySelector<HTMLInputElement>('#dump-log-mode')!;
const dumpLogSettings = document.querySelector<HTMLDivElement>('#dump-log-settings')!;
const dumpLogPanel = document.querySelector<HTMLDivElement>('#dump-log-panel')!;
const dumpLogLayout = document.querySelector<HTMLDivElement>('.three-column-layout')!;
const dumpLogSplitPattern = document.querySelector<HTMLInputElement>('#dump-log-split-pattern')!;
dumpLogSplitPattern.value = defaultDumpLogSplitPattern;
const dumpLogRecordsElement = document.querySelector<HTMLDivElement>('#dump-log-records')!;
const dumpLogFilterInput = document.querySelector<HTMLInputElement>('#dump-log-filter')!;
const hexTextInput = document.querySelector<HTMLTextAreaElement>('#hex-text-input')!;

// 狭い画面のダンプログ表示は2x2のグリッドになるため、列幅のドラッグ変更は無効にする（style.css と同じ条件）
const narrowLayoutQuery = window.matchMedia('(max-width: 900px)');
setupColumnResizers(dumpLogLayout, () => dumpLogMode && narrowLayoutQuery.matches);
narrowLayoutQuery.addEventListener('change', applyColumnLayout);

dumpLogModeInput.addEventListener('change', async () => {
    dumpLogMode = dumpLogModeInput.checked;
    dumpLogSettings.hidden = !dumpLogMode;
    dumpLogPanel.hidden = !dumpLogMode;
    dumpLogLayout.classList.toggle('dump-log-layout', dumpLogMode);
    applyColumnLayout();
    hexTextInput.placeholder = dumpLogMode
        ? 'ダンプログを貼り付け (区切りの正規表現でレコードに分割)'
        : 'Hexテキスト入力 (例: 01 02 0A... 入力すると自動パースされます)';
    hexTextInput.style.height = dumpLogMode ? '180px' : '60px';

    if (sourceFile) {
        await loadFile(sourceFile);
    } else {
        hexTextInput.dispatchEvent(new Event('input'));
    }
});

dumpLogSplitPattern.addEventListener('change', () => {
    if (dumpLogMode && sourceText !== null) {
        processDumpLog(sourceText);
    }
});

dumpLogRecordsElement.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-record-index]');
    if (target) {
        selectDumpLogRecord(Number(target.dataset.recordIndex));
    }
});
dumpLogRecordsElement.addEventListener('scroll', renderDumpLogRecords);

dumpLogFilterInput.addEventListener('input', () => {
    dumpLogFilter = dumpLogFilterInput.value.trim().toLocaleLowerCase();
    dumpLogFilteredIndicesCache = null;
    dumpLogRecordsElement.scrollTop = 0;
    const filteredIndices = getFilteredDumpLogIndices();
    if (filteredIndices.length === 0) {
        selectedDumpLogRecord = -1;
        editableData = null;
        document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent = `📄 ${currentFileName}`;
        clearError();
        clearDisplayedParseResult();
        renderDumpLogRecords();
    } else if (!filteredIndices.includes(selectedDumpLogRecord)) {
        selectDumpLogRecord(filteredIndices[0]);
    } else {
        renderDumpLogRecords();
    }
});

// ドロップゾーンのクリックでファイル選択
document.querySelector<HTMLDivElement>('#drop-zone')!.addEventListener('click', () => {
    document.querySelector<HTMLInputElement>('#fileInput')!.click();
});

// ドラッグ＆ドロップ対応
const dropZone = document.querySelector<HTMLDivElement>('#drop-zone')!;

dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
});

dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('drag-over');
});

dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        await loadFile(e.dataTransfer.files[0]);
    }
});

// クリップボードからのペースト対応
document.addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    
    for (const item of items) {
        if (item.kind === 'file') {
            const file = item.getAsFile();
            if (file) {
                await loadFile(file);
                return;
            }
        }
    }
});

// 現在のパーサー設定値を取得
function getCurrentParserValue(): ParserType {
    const parserSelect = document.querySelector<HTMLSelectElement>('#parser-select')!;
    return parserSelect.value as ParserType;
}

// パーサーを設定する（拡張子マッピングからの自動選択時に使用）
function setParser(parser: ParserType): void {
    const parserSelect = document.querySelector<HTMLSelectElement>('#parser-select')!;
    
    // まずセレクトを更新（KSYスキーマが追加されている可能性があるため）
    updateParserSelect(parser);
    
    // 値が存在する場合は設定
    const option = [...parserSelect.options].find(o => o.value === parser);
    if (option) {
        parserSelect.value = parser;
        syncParserOptionLabels();

        // KSYスキーマの場合はエディタにロード
        if (parser.startsWith('ksy:')) {
            const ksyName = parser.substring(4);
            const content = loadKsy(ksyName);
            if (content) {
                document.querySelector<HTMLTextAreaElement>('#ksyText')!.value = content;
                document.querySelector<HTMLInputElement>('#ksy-save-name')!.value = ksyName;
            }
        }
    }
}

// 拡張子マッピング情報を更新
function updateExtMappingInfo(): void {
    const infoDiv = document.querySelector<HTMLDivElement>('#ext-mapping-info')!;
    if (!currentFileName) {
        infoDiv.textContent = '';
        return;
    }
    const ext = getExtensionFromFileName(currentFileName);
    if (!ext) {
        infoDiv.textContent = '';
        return;
    }
    const mapped = getParserForExtension(ext);
    if (mapped) {
        infoDiv.textContent = `${ext} → ${mapped}`;
    } else {
        infoDiv.textContent = `${ext}: 未設定`;
    }
}

// ファイルを読み込む共通関数
async function loadFile(file: File): Promise<void> {
    clearError();
    if (textParseTimeout) {
        clearTimeout(textParseTimeout);
        textParseTimeout = null;
    }
    try {
        sourceFile = file;
        currentFileName = file.name;
        if (dumpLogMode) {
            sourceText = await file.text();
            editableData = null;
            document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent = `📄 ${file.name}`;
            document.querySelector<HTMLButtonElement>('#download-btn')!.disabled = true;
            updateExtMappingInfo();
            processDumpLog(sourceText);
            return;
        }

        sourceText = null;
        const arrayBuffer = await file.arrayBuffer();
        // 編集可能なUint8Arrayを作成
        editableData = new Uint8Array(arrayBuffer);
        
        document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent = `📄 ${file.name}`;
        document.querySelector<HTMLButtonElement>('#download-btn')!.disabled = false;
        
        // 拡張子に基づいてパーサーを自動選択
        const ext = getExtensionFromFileName(file.name);
        const mappedParser = getParserForExtension(ext);
        if (mappedParser) {
            setParser(mappedParser);
        }
        updateExtMappingInfo();
        
        await parseAndDisplay();
    } catch (e) {
        showError(`ファイル読み込みエラー: ${e instanceof Error ? e.message : String(e)}`);
    }
}

// 拡張子に紐づけボタン
document.querySelector<HTMLButtonElement>('#link-ext-btn')!.addEventListener('click', () => {
    if (!currentFileName) {
        alert('ファイルを選択してください');
        return;
    }
    const ext = getExtensionFromFileName(currentFileName);
    if (!ext) {
        alert('ファイルに拡張子がありません');
        return;
    }
    const parserValue = getCurrentParserValue();
    saveExtensionMapping(ext, parserValue);
    updateExtMappingInfo();
    updateExtMappingList();
    alert(`拡張子 "${ext}" を "${parserValue}" に紐づけました`);
});

// 拡張子マッピング一覧を更新
function updateExtMappingList(): void {
    const container = document.querySelector<HTMLDivElement>('#ext-mapping-list-content')!;
    const mappings = getAllExtensionMappings();
    const entries = Object.entries(mappings);
    
    if (entries.length === 0) {
        container.innerHTML = '<div class="ext-mapping-empty">マッピングなし</div>';
        return;
    }
    
    container.innerHTML = entries.map(([ext, parser]) => `
        <div class="ext-mapping-item">
            <span class="ext-mapping-ext">${ext}</span>
            <span class="ext-mapping-arrow">→</span>
            <span class="ext-mapping-parser">${parser}</span>
            <button class="ext-mapping-delete" data-ext="${ext}" title="削除">✕</button>
        </div>
    `).join('');
    
    // 削除ボタンのイベントハンドラ
    container.querySelectorAll<HTMLButtonElement>('.ext-mapping-delete').forEach(btn => {
        btn.addEventListener('click', () => {
            const ext = btn.dataset.ext!;
            if (confirm(`"${ext}" のマッピングを削除しますか？`)) {
                removeExtensionMapping(ext);
                updateExtMappingList();
                updateExtMappingInfo();
            }
        });
    });
}

// 初期化時にマッピング一覧を更新
updateExtMappingList();

// ダウンロードボタン
document.querySelector<HTMLButtonElement>('#download-btn')!.addEventListener('click', () => {
    if (!editableData || !currentFileName) {
        alert('ファイルが読み込まれていません');
        return;
    }
    
    const blob = new Blob([new Uint8Array(editableData)], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentFileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
});

// KSYファイル読み込み時にテキストエリアに反映
document.querySelector<HTMLInputElement>('#ksyFileInput')!.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
        const text = await input.files[0].text();
        document.querySelector<HTMLTextAreaElement>('#ksyText')!.value = text;
        // ファイル名からスキーマ名を設定
        const fileName = input.files[0].name.        replace(/\.(ksy|yaml|yml|csv)$/i, '');
        document.querySelector<HTMLInputElement>('#ksy-save-name')!.value = fileName;
    }
});

        // エディタ内容のYAML⇔CSV変換
        for (const [id, convert, label] of [
            ['#ksy-to-csv-btn', convertSchemaTextToCsv, 'CSV'],
            ['#ksy-to-yaml-btn', convertSchemaTextToYaml, 'YAML'],
        ] as const) {
            document.querySelector<HTMLButtonElement>(id)!.addEventListener('click', () => {
                const textArea = document.querySelector<HTMLTextAreaElement>('#ksyText')!;
                if (!textArea.value.trim()) return;
                try {
                    textArea.value = convert(textArea.value);
                } catch (err) {
                    alert(`${label}への変換に失敗しました: ${err instanceof Error ? err.message : err}`);
                }
            });
        }

// KSYを保存
document.querySelector<HTMLButtonElement>('#ksy-save-btn')!.addEventListener('click', () => {
    const nameInput = document.querySelector<HTMLInputElement>('#ksy-save-name')!;
    const textArea = document.querySelector<HTMLTextAreaElement>('#ksyText')!;
    const name = nameInput.value.trim();
    
    // もしGUIタブが開かれていたら、先にYAMLに変換する
    const tabGui = document.querySelector<HTMLButtonElement>('#ksy-tab-gui');
    // GUIビルダーで変更したときだけGUIからYAMLを作り直す（変更がなければ元のYAMLをそのまま保存する）
    if (tabGui && tabGui.classList.contains('active') && typeof (window as any).generateYamlFromGui === 'function'
        && (window as any).hasUnsavedGuiChanges()) {
        const yaml = (window as any).generateYamlFromGui();
        if (yaml === null) return; // エラー時は中断
        textArea.value = yaml;
    }

    if (!name) {
        alert('スキーマ名を入力してください');
        return;
    }
    if (!textArea.value.trim()) {
        alert('スキーマ定義を入力してください');
        return;
    }
    // パーサーの id は保存名にそろえる（YAML / JSON の meta.id を保存名に書き換える）
    const content = setSchemaMetaId(textArea.value.trim(), name);
    textArea.value = content;
    
    if (hasKsy(name) && !confirm(`"${name}" は既に存在します。上書きしますか？`)) {
        return;
    }
    
    const result = saveKsy(name, content);
    if (result.success) {
        setKsyPart(name, document.querySelector<HTMLInputElement>('#ksy-part-checkbox')!.checked);
        // GUIビルダー表示中なら、保存した内容をGUIの基準にし直す（保存後は未変更として扱う）
        if (tabGui && tabGui.classList.contains('active') && typeof (window as any).syncYamlToGui === 'function') {
            (window as any).syncYamlToGui();
        }
        updateParserSelect(`ksy:${name}`);
        updateKsySchemaList();
        // 保存したスキーマを選択状態に
        document.querySelectorAll<HTMLLIElement>('.ksy-list-item').forEach(item => {
            item.classList.toggle('selected', item.dataset.name === name);
        });
        
        // ファイルが読み込まれていれば自動でパースを実行
        if (editableData || dumpLogMode) {
            parseAndDisplay();
        }
        
        alert(`"${name}" を保存しました`);
    } else {
        alert(`保存エラー: ${result.error}`);
    }
});

// 保存済みKSYを削除
document.querySelector<HTMLButtonElement>('#ksy-delete-btn')!.addEventListener('click', () => {
    const nameInput = document.querySelector<HTMLInputElement>('#ksy-save-name')!;
    const name = nameInput.value.trim();
    if (!name) {
        alert('削除するスキーマ名を入力してください');
        return;
    }
    if (!hasKsy(name)) {
        alert(`"${name}" は保存されていません`);
        return;
    }
    if (confirm(`"${name}" を削除しますか？`)) {
        deleteKsy(name);
        updateParserSelect();
        updateKsySchemaList();
        nameInput.value = '';
        document.querySelector<HTMLTextAreaElement>('#ksyText')!.value = '';
        alert(`"${name}" を削除しました`);
    }
});

// KSYを適用（保存せずにパース）
document.querySelector<HTMLButtonElement>('#ksy-apply-btn')!.addEventListener('click', () => {
    const textArea = document.querySelector<HTMLTextAreaElement>('#ksyText')!;
    const content = textArea.value.trim();
    
    if (!content) {
        alert('スキーマ定義を入力してください');
        return;
    }
    
    if (editableData) {
        // 一時的なパース用にパーサー選択を変更せずにパース
        clearError();
        try {
            const schema = parseKsySchema(content);
            // 編集中のスキーマ名を渡し、type のグループ名を省略した参照も解決できるようにする
            const editingName = document.querySelector<HTMLInputElement>('#ksy-save-name')!.value.trim() || undefined;
            const result = parseBinary(editableData.buffer as ArrayBuffer, schema, editingName);
            if (result.warnings.length > 0) {
                console.warn('Parse warnings:', result.warnings);
            }
            if (editingName) result.root.name = editingName;
            currentParseResult = result.root;
            displayParseResult(result.root);
        } catch (e) {
            showError(`パースエラー: ${e instanceof Error ? e.message : String(e)}`);
        }
    } else {
        alert('ファイルを読み込んでください');
    }
});

// KSY全エクスポート
document.querySelector<HTMLButtonElement>('#ksy-export-all-btn')!.addEventListener('click', () => {
    const data = exportAllKsy();
    const names = Object.keys(data);
    
    if (names.length === 0) {
        alert('エクスポートするKSYスキーマがありません');
        return;
    }
    
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ksy-schemas.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    
    alert(`${names.length} 件のKSYスキーマをエクスポートしました`);
});

// KSYインポートボタン
document.querySelector<HTMLButtonElement>('#ksy-import-btn')!.addEventListener('click', () => {
    document.querySelector<HTMLInputElement>('#ksy-import-file')!.click();
});

// KSYインポートファイル選択
document.querySelector<HTMLInputElement>('#ksy-import-file')!.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    
    try {
        const text = await input.files[0].text();
        const data = JSON.parse(text);
        
        if (typeof data !== 'object' || data === null) {
            throw new Error('無効なJSONフォーマット');
        }
        
        const existingNames = listKsyNames();
        const newNames = Object.keys(data);
        const conflicts = newNames.filter(name => existingNames.includes(name));
        
        let overwrite = false;
        if (conflicts.length > 0) {
            overwrite = confirm(
                `以下のスキーマが既に存在します:\n${conflicts.join(', ')}\n\n上書きしますか？`
            );
        }
        
        const { imported, errors } = importKsy(data, overwrite);
        updateParserSelect();
        updateKsySchemaList();
        
        if (imported.length > 0) {
            let message = `${imported.length} 件のKSYスキーマをインポートしました:\n${imported.join(', ')}`;
            if (errors.length > 0) {
                message += `\n\nエラー:\n${errors.join('\n')}`;
            }
            alert(message);
        } else if (errors.length > 0) {
            alert(`インポートエラー:\n${errors.join('\n')}`);
        } else {
            alert('インポートされたスキーマはありません');
        }
    } catch (err) {
        alert(`インポートエラー: ${err instanceof Error ? err.message : String(err)}`);
    }
    
    // ファイル選択をリセット
    input.value = '';
});

// エラーメッセージを表示する関数
function showError(message: string): void {
    const errorDiv = document.querySelector<HTMLDivElement>('#error-message');
    if (errorDiv) {
        errorDiv.textContent = message;
        errorDiv.style.display = 'block';
    }
}

// エラーメッセージをクリアする関数
function clearError(): void {
    const errorDiv = document.querySelector<HTMLDivElement>('#error-message');
    if (errorDiv) {
        errorDiv.textContent = '';
        errorDiv.style.display = 'none';
    }
}

// パースして表示する関数
async function parseAndDisplay(): Promise<void> {
    clearError();

    if (dumpLogMode) {
        // パーサーが変わったので分割はそのままにパース結果だけ破棄し、選択中のレコードを再パースする
        for (const record of dumpLogRecords) {
            record.result = undefined;
            if (record.data) record.error = undefined;
        }
        dumpLogFilteredIndicesCache = null;
        if (dumpLogRecords[selectedDumpLogRecord]) {
            selectDumpLogRecord(selectedDumpLogRecord);
        } else {
            renderDumpLogRecords();
            updateDumpLogSummary();
        }
        return;
    }
    
    if (!editableData) {
        return;
    }
    
    const parserType = getCurrentParserValue();
    
    try {
        const parseResult = parseData(editableData, parserType);
        currentParseResult = parseResult;
        displayParseResult(parseResult);
    } catch (e) {
        showError(`パースエラー: ${e instanceof Error ? e.message : String(e)}`);
    }
}

function parseData(data: Uint8Array, parserType: ParserType): BinaryRange {
    const builtinParser = getBuiltinParser(parserType);
    if (builtinParser) {
        return builtinParser.parse(data);
    }

    if (parserType.startsWith('ksy:')) {
        const ksyName = parserType.substring(4);
        const ksyContent = loadKsy(ksyName);
        if (!ksyContent) {
            throw new Error(`KSYスキーマ "${ksyName}" が見つかりません`);
        }
        const schema = parseKsySchema(ksyContent);
        const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        const result = parseBinary(buffer, schema, ksyName);
        if (result.warnings.length > 0) {
            console.warn('Parse warnings:', result.warnings);
        }
        // パーサーの id は保存名にそろえる（構造ツリーの一番上に保存名を出す）
        result.root.name = ksyName;
        return result.root;
    }

    throw new Error('不明なパーサータイプ');
}

function processDumpLog(text: string): void {
    sourceText = text;
    currentFileName = sourceFile?.name ?? '[Text Input]';
    document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent = `📄 ${currentFileName}`;
    editableData = null;
    document.querySelector<HTMLButtonElement>('#download-btn')!.disabled = true;
    clearError();
    dumpLogRecords = [];
    selectedDumpLogRecord = -1;
    dumpLogFilteredIndicesCache = null;
    dumpLogRecordsElement.scrollTop = 0;

    let splitter: RegExp;
    try {
        if (!dumpLogSplitPattern.value) {
            throw new Error('区切りの正規表現を入力してください');
        }
        splitter = new RegExp(dumpLogSplitPattern.value, 'gm');
    } catch (error) {
        showError(error instanceof SyntaxError
            ? `区切りの正規表現が不正です: ${error.message}`
            : error instanceof Error ? error.message : String(error));
        renderDumpLogRecords();
        updateDumpLogSummary();
        clearDisplayedParseResult();
        return;
    }

    // 区切りの一致位置で分割するだけで、この時点ではデコード・パースしない
    const matches = [...text.matchAll(splitter)];
    const firstMatchIndex = matches[0]?.index ?? text.length;
    if (text.slice(0, firstMatchIndex).trim()) {
        dumpLogRecords.push({ label: null, message: null, lineNumber: 1, bodyStart: 0, bodyEnd: firstMatchIndex });
    }

    let lineNumber = 1;
    let countedUntil = 0;
    matches.forEach((match, matchIndex) => {
        for (let i = countedUntil; i < match.index; i++) {
            if (text.charCodeAt(i) === 10) lineNumber++;
        }
        countedUntil = match.index;

        const labelEnd = match.index + match[0].length;
        const segmentEnd = matches[matchIndex + 1]?.index ?? text.length;
        const lineEnd = text.indexOf('\n', labelEnd);
        const bodyStart = lineEnd === -1 || lineEnd >= segmentEnd ? segmentEnd : lineEnd + 1;
        dumpLogRecords.push({
            label: match[0],
            message: text.slice(labelEnd, bodyStart).trim() || null,
            lineNumber,
            bodyStart,
            bodyEnd: segmentEnd,
        });
    });

    renderDumpLogRecords();
    updateDumpLogSummary();

    if (dumpLogRecords.length > 0) {
        selectDumpLogRecord(0);
    } else {
        clearDisplayedParseResult();
    }
}

// 16進数ダンプ部分をバイト列に変換する（失敗時はエラーメッセージを投げる）
function decodeDumpLogBody(body: string, firstLineNumber: number): Uint8Array {
    const bytes: number[] = [];
    body.split(/\r?\n/).forEach((line, lineIndex) => {
        const trimmed = line.trim();
        if (!trimmed || /^(?:\.{3,}|…+)$/.test(trimmed)) return;

        const tokens = trimmed.split(/[\s-]+/).filter(Boolean);
        if (!tokens.every(token => /^(?:[0-9a-f]{2})+$/i.test(token))) {
            throw new Error(`${firstLineNumber + lineIndex} 行目: 16進数バイト列として読めないトークンがあります`);
        }
        for (const token of tokens) {
            for (let index = 0; index < token.length; index += 2) {
                bytes.push(parseInt(token.slice(index, index + 2), 16));
            }
        }
    });
    if (bytes.length === 0) {
        throw new Error('16進数ダンプがありません');
    }
    return Uint8Array.from(bytes);
}

// 未パースのレコードをデコード・パースする（結果はレコードにキャッシュ）
function ensureDumpLogRecordParsed(record: DumpLogRecord): void {
    if (record.result || record.error) return;

    if (record.data === undefined) {
        try {
            const body = sourceText?.slice(record.bodyStart, record.bodyEnd) ?? '';
            const bodyLineNumber = record.label === null ? record.lineNumber : record.lineNumber + 1;
            record.data = decodeDumpLogBody(body, bodyLineNumber);
        } catch (error) {
            record.data = null;
            record.error = error instanceof Error ? error.message : String(error);
            return;
        }
    }
    if (!record.data) return;

    try {
        record.result = parseData(record.data, getCurrentParserValue());
    } catch (error) {
        record.error = error instanceof Error ? error.message : String(error);
    }
}

function renderDumpLogRecords(): void {
    const filteredIndices = getFilteredDumpLogIndices();
    const scrollTop = dumpLogRecordsElement.scrollTop;
    const firstVisible = Math.floor(scrollTop / dumpLogRowHeight);
    const startIndex = Math.max(0, firstVisible - dumpLogOverscan);
    const endIndex = Math.min(
        filteredIndices.length,
        Math.ceil((scrollTop + dumpLogRecordsElement.clientHeight) / dumpLogRowHeight) + dumpLogOverscan,
    );

    if (filteredIndices.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'dump-log-empty';
        empty.textContent = dumpLogFilter ? '一致するレコードがありません' : 'レコードがありません';
        dumpLogRecordsElement.replaceChildren(empty);
        dumpLogVirtualSpacer = null;
        dumpLogVirtualRows = null;
        return;
    }

    if (!dumpLogVirtualSpacer?.isConnected || !dumpLogVirtualRows?.isConnected) {
        dumpLogVirtualSpacer = document.createElement('div');
        dumpLogVirtualSpacer.className = 'dump-log-virtual-spacer';
        dumpLogVirtualRows = document.createElement('div');
        dumpLogVirtualRows.className = 'dump-log-virtual-rows';
        dumpLogVirtualSpacer.append(dumpLogVirtualRows);
        dumpLogRecordsElement.replaceChildren(dumpLogVirtualSpacer);
    }
    dumpLogVirtualSpacer.style.height = `${filteredIndices.length * dumpLogRowHeight}px`;
    dumpLogVirtualRows.style.top = `${startIndex * dumpLogRowHeight}px`;
    const visibleRowElements: HTMLButtonElement[] = [];

    filteredIndices.slice(startIndex, endIndex).forEach(index => {
        const record = dumpLogRecords[index];
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.recordIndex = String(index);
        button.className = `dump-log-record${index === selectedDumpLogRecord ? ' selected' : ''}`;
        const heading = document.createElement('span');
        heading.className = 'dump-log-record-heading';
        const label = document.createElement('span');
        label.className = 'dump-log-record-time';
        label.textContent = getDumpLogRecordLabel(record);
        const message = document.createElement('span');
        message.className = 'dump-log-record-message';
        message.textContent = record.message ?? '';
        heading.append(label, message);
        const meta = document.createElement('span');
        meta.className = 'dump-log-record-meta';
        meta.textContent = getDumpLogRecordMeta(record);
        const status = document.createElement('span');
        status.className = `dump-log-record-status${record.error ? ' error' : record.result ? '' : ' pending'}`;
        status.textContent = getDumpLogRecordStatus(record);
        button.append(heading, meta, status);
        button.title = [record.label, record.message, record.error ?? `ログ ${record.lineNumber} 行目`]
            .filter(Boolean)
            .join(' · ');
        visibleRowElements.push(button);
    });

    dumpLogVirtualRows.replaceChildren(...visibleRowElements);
}

function getDumpLogRecordLabel(record: DumpLogRecord): string {
    return record.label === null ? '(区切り前)' : record.label || '(空の一致)';
}

function getDumpLogRecordMeta(record: DumpLogRecord): string {
    return record.data ? `行 ${record.lineNumber} · ${record.data.length} B` : `行 ${record.lineNumber}`;
}

function getDumpLogRecordStatus(record: DumpLogRecord): string {
    return record.error ? 'エラー' : record.result ? '成功' : '未解析';
}

function getFilteredDumpLogIndices(): number[] {
    if (dumpLogFilteredIndicesCache === null) {
        dumpLogFilteredIndicesCache = dumpLogRecords.flatMap((record, index) => {
            if (!dumpLogFilter) return [index];
            const searchableText = [
                getDumpLogRecordLabel(record),
                record.message ?? '',
                getDumpLogRecordMeta(record),
                getDumpLogRecordStatus(record),
                record.error ?? '',
            ].join(' ').toLocaleLowerCase();
            return searchableText.includes(dumpLogFilter) ? [index] : [];
        });
    }
    return dumpLogFilteredIndicesCache;
}

function updateDumpLogSummary(): void {
    const successCount = dumpLogRecords.filter(record => record.result).length;
    const errorCount = dumpLogRecords.filter(record => record.error).length;
    document.querySelector<HTMLDivElement>('#dump-log-summary')!.textContent =
        `${dumpLogRecords.length} レコード / 成功 ${successCount} / エラー ${errorCount}`;
}

function selectDumpLogRecord(index: number): void {
    const record = dumpLogRecords[index];
    if (!record) return;

    selectedDumpLogRecord = index;
    // 選択した時点で初めてデコード・パースする
    ensureDumpLogRecordParsed(record);
    renderDumpLogRecords();
    updateDumpLogSummary();
    editableData = record.data ?? null;
    document.querySelector<HTMLButtonElement>('#download-btn')!.disabled = true;
    document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent =
        `${currentFileName || '[Text Input]'} · ${getDumpLogRecordLabel(record)} · 行 ${record.lineNumber}`;

    if (record.result) {
        currentParseResult = record.result;
        clearError();
        displayParseResult(record.result);
    } else {
        clearDisplayedParseResult();
        showError(`レコード (行 ${record.lineNumber}): ${record.error ?? '解析できません'}`);
    }
}

function clearDisplayedParseResult(): void {
    currentParseResult = null;
    document.querySelector<HTMLDivElement>('#hex-table-control')!.replaceChildren();
    document.querySelector<HTMLDivElement>('#hex-table')!.replaceChildren();
    document.querySelector<HTMLDivElement>('.details-wrapper')!.replaceChildren();
}

// アコーディオン（details）の開閉状態を保存
function saveAccordionState(): Set<string> {
    const openOffsets = new Set<string>();
    document.querySelectorAll<HTMLDetailsElement>('.details-wrapper details[open]').forEach(details => {
        const offset = details.dataset.offset;
        const length = details.dataset.length;
        if (offset !== undefined && length !== undefined) {
            openOffsets.add(`${offset}-${length}`);
        }
    });
    return openOffsets;
}

// アコーディオン（details）の開閉状態を復元
function restoreAccordionState(openOffsets: Set<string>): void {
    document.querySelectorAll<HTMLDetailsElement>('.details-wrapper details').forEach(details => {
        const offset = details.dataset.offset;
        const length = details.dataset.length;
        if (offset !== undefined && length !== undefined) {
            const key = `${offset}-${length}`;
            if (openOffsets.has(key)) {
                details.open = true;
            }
        }
    });
}

// 編集後の再パース（アコーディオン状態を保持）
async function reparseAfterEdit(): Promise<void> {
    if (!editableData) return;

    if (dumpLogMode) {
        const record = dumpLogRecords[selectedDumpLogRecord];
        if (!record) return;
        record.data = new Uint8Array(editableData);
        record.error = undefined;
        try {
            record.result = parseData(record.data, getCurrentParserValue());
        } catch (error) {
            record.result = undefined;
            record.error = error instanceof Error ? error.message : String(error);
        }
        dumpLogFilteredIndicesCache = null;
        renderDumpLogRecords();
        updateDumpLogSummary();
        if (record.result) {
            currentParseResult = record.result;
            displayParseResult(record.result);
        } else {
            clearDisplayedParseResult();
            showError(`レコード (行 ${record.lineNumber}): ${record.error}`);
        }
        return;
    }
    
    // アコーディオン状態を保存
    const accordionState = saveAccordionState();
    
    // 現在のページインデックスを保存
    const pagingInput = document.querySelector<HTMLInputElement>('#paging-index-input');
    const currentPageIndex = pagingInput ? parseInt(pagingInput.value) || 0 : 0;
    
    // 再パース（editableDataはすでに更新済み）
    await parseAndDisplay();
    
    // ページインデックスを復元
    const newPagingInput = document.querySelector<HTMLInputElement>('#paging-index-input');
    if (newPagingInput && currentPageIndex > 0) {
        newPagingInput.value = currentPageIndex.toString();
        newPagingInput.dispatchEvent(new Event('input'));
    }
    
    // アコーディオン状態を復元
    restoreAccordionState(accordionState);
}

// パース結果を表示する関数
function displayParseResult(parseResult: BinaryRange): void {
    const maxPage = Math.ceil(parseResult.data.byteLength / bytesPerPage) - 1;
    const pagingControl = 
    `
    <label for="paging-index-input">Page</label>
    <input type="number" id="paging-index-input" value="0" min="0" max="${maxPage}"></input>
    <span id="display-range-text">(0 ~ ${bytesPerPage - 1}byte)</span>
    <label for="bytes-per-page-select" style="margin-left: 16px;">表示:</label>
    <select id="bytes-per-page-select">
        <option value="256" ${bytesPerPage === 256 ? 'selected' : ''}>256B</option>
        <option value="512" ${bytesPerPage === 512 ? 'selected' : ''}>512B</option>
        <option value="1024" ${bytesPerPage === 1024 ? 'selected' : ''}>1KB</option>
        <option value="2048" ${bytesPerPage === 2048 ? 'selected' : ''}>2KB</option>
        <option value="4096" ${bytesPerPage === 4096 ? 'selected' : ''}>4KB</option>
    </select>
    `
    document.querySelector<HTMLDivElement>('#hex-table-control')!.innerHTML = pagingControl;
    document.querySelector<HTMLDivElement>('#hex-table')!.innerHTML = toHexTableHtmlString(parseResult);

    document.querySelector<HTMLDivElement>('.details-wrapper')!.innerHTML = toStructureHtmlString(parseResult);
    scheduleStickySummaryOffsets();
    updateStructureSearch();

    document.querySelector<HTMLElement>('#paging-index-input')!.addEventListener('input', (e) => {
        const pagingIndex = parseInt((e.target as HTMLInputElement).value);
        if (isNaN(pagingIndex))
        {
            return;
        }

        document.querySelector<HTMLDivElement>('#hex-table')!.innerHTML = toHexTableHtmlString(parseResult, pagingIndex);

        document.querySelector<HTMLDivElement>('#display-range-text')!.innerHTML = `(${pagingIndex * bytesPerPage} ~ ${(pagingIndex + 1) * bytesPerPage - 1}byte)`
    });

    // 表示バイト数変更
    document.querySelector<HTMLSelectElement>('#bytes-per-page-select')!.addEventListener('change', (e) => {
        const pagingInput = document.querySelector<HTMLInputElement>('#paging-index-input')!;
        const currentPage = parseInt(pagingInput.value) || 0;
        // 現在の表示開始オフセットを維持して新しいページを計算
        const currentOffset = currentPage * bytesPerPage;
        const newBytesPerPage = parseInt((e.target as HTMLSelectElement).value);
        bytesPerPage = newBytesPerPage;
        const newPage = Math.floor(currentOffset / bytesPerPage);
        const maxPage = Math.ceil(parseResult.data.byteLength / bytesPerPage) - 1;
        const adjustedPage = Math.min(newPage, maxPage);
        pagingInput.max = maxPage.toString();
        pagingInput.value = adjustedPage.toString();
        document.querySelector<HTMLDivElement>('#hex-table')!.innerHTML = toHexTableHtmlString(parseResult, adjustedPage);
        document.querySelector<HTMLDivElement>('#display-range-text')!.innerHTML = `(${adjustedPage * bytesPerPage} ~ ${(adjustedPage + 1) * bytesPerPage - 1}byte)`;
    });
}

/**
 * 指定した範囲を選択状態にする（Hex の該当ページへ移動し、Hex と構造ツリーをハイライトして Hex をスクロール）
 */
function selectRangeInViews(offset: number, length: number): void {
    if (!currentParseResult) return;

    const nowPagingIndex = parseInt((document.querySelector("#paging-index-input") as HTMLInputElement).value);
    const clickedElementIndex = Math.floor(offset / bytesPerPage);
    if (nowPagingIndex !== clickedElementIndex)
    {
        document.querySelector<HTMLDivElement>('#hex-table')!.innerHTML = toHexTableHtmlString(currentParseResult, clickedElementIndex);
        document.querySelector<HTMLDivElement>('#display-range-text')!.innerHTML = `(${clickedElementIndex * bytesPerPage} ~ ${(clickedElementIndex + 1) * bytesPerPage - 1}byte)`
        document.querySelector<HTMLInputElement>('#paging-index-input')!.value = clickedElementIndex.toString();
    }

    // ハイライト対象のRangeを取得
    const highlightRangeList: BinaryRange[] = getRangeContainsList(currentParseResult, offset, length);
    highlightRangeList.shift(); // 最初の要素は全体なので削除

    // 色付け処理
    [...document.querySelectorAll<HTMLTableCellElement>('#hex-table td'),
    ...document.querySelectorAll<HTMLElement>('.details-wrapper details')
    ].forEach(e => highlight(e, highlightRangeList));

    // 選択した構造に対応する箇所に、テーブルのスクロールを合わせる
    [...document.querySelectorAll<HTMLTableCellElement>('#hex-table td')]
        .find(td => parseInt(td.dataset.offset!) === offset)?.scrollIntoView(
            {
                behavior: 'smooth', 
                block: 'center'
            }
        );
}

/** 構造ツリーの details 要素に対応する BinaryRange を探す（範囲と名前が一致する一番内側のもの） */
function findRangeOfDetails(details: HTMLElement | null): BinaryRange | undefined {
    if (!details || !currentParseResult) return undefined;
    const offset = parseInt(details.dataset.offset!);
    const length = parseInt(details.dataset.length!);
    const name = decodeURIComponent(details.dataset.name ?? '');
    return getRangeContainsList(currentParseResult, offset, length)
        .filter(range => range.name === name && range.data.byteOffset === offset && range.data.byteLength === length)
        .pop();
}

/** 範囲を構造ツリーで開いてフォーカスし、Hex と構造ツリーで選択状態にする（表のモーダルからの移動に使う） */
function revealRangeInStructure(range: BinaryRange): void {
    const offset = range.data.byteOffset;
    const length = range.data.byteLength;
    const details = [...document.querySelectorAll<HTMLDetailsElement>(`.details-wrapper details[data-offset="${offset}"][data-length="${length}"]`)]
        .filter(d => d.dataset.name === encodeURIComponent(range.name))
        .pop();
    if (details) {
        for (let element: HTMLElement | null = details; element; element = element.parentElement) {
            if (element instanceof HTMLDetailsElement) element.open = true;
        }
        const summary = details.querySelector<HTMLElement>(':scope > summary');
        summary?.focus();
        summary?.scrollIntoView({ block: 'center' });
    }
    selectRangeInViews(offset, length);
}

/** 構造ツリーで、スクロールしても上に固定表示する親の段数 */
const STICKY_SUMMARY_LEVELS = 4;
let stickySummaryTimer: number | null = null;

/**
 * 固定表示（position: sticky）する項目名の行の top を、親の行の実際の高さから計算して設定する
 * 行の高さは説明の有無や折り返しで変わるため、CSS の固定値ではなく実測で積み上げる
 */
function updateStickySummaryOffsets(): void {
    const place = (details: HTMLDetailsElement, depth: number, top: number): void => {
        const summary = details.querySelector<HTMLElement>(':scope > summary');
        if (!summary) return;
        summary.style.top = `${top}px`;
        if (!details.open || depth + 1 >= STICKY_SUMMARY_LEVELS) return;
        const childTop = top + summary.offsetHeight;
        details.querySelectorAll<HTMLDetailsElement>(':scope > details').forEach(child => place(child, depth + 1, childTop));
    };
    const wrapper = document.querySelector<HTMLElement>('.details-wrapper')!;
    // sticky の top は余白（padding）の内側から測られるので、余白の分だけ上にずらして表示領域の上端にぴったり付ける
    // （ずらさないと、上端の余白に下の行が透けて見える）
    const baseTop = -parseFloat(getComputedStyle(wrapper).paddingTop) || 0;
    wrapper.querySelectorAll<HTMLDetailsElement>(':scope > details').forEach(details => place(details, 0, baseTop));
}

/**
 * 固定表示の位置の再計算を、少し後に1回だけ行う（全開などで開閉が大量に起きても1回にまとめる）
 * requestAnimationFrame は画面が描画されない間は止まるため、setTimeout を使う
 */
function scheduleStickySummaryOffsets(): void {
    if (stickySummaryTimer !== null) return;
    stickySummaryTimer = window.setTimeout(() => {
        stickySummaryTimer = null;
        updateStickySummaryOffsets();
    }, 0);
}

// 構造ツリーのクリック・キー操作・ダブルクリックのイベントハンドラ（初期化時に一度だけ登録）
// 構造ツリーは表示形式の切り替えなどで描き直すため、ツリー自体ではなく外側の .details-wrapper に登録する
function setupStructureEventListeners(): void {
    const structureWrapper = document.querySelector<HTMLElement>('.details-wrapper')!;
    // 開閉（toggle はバブリングしないのでキャプチャで受ける）や幅の変化で行の位置・高さが変わるので再計算する
    structureWrapper.addEventListener('toggle', scheduleStickySummaryOffsets, true);
    new ResizeObserver(scheduleStickySummaryOffsets).observe(structureWrapper);

    structureWrapper.addEventListener('click', (e) => {
        // 配列の「表で表示」ボタン: details の開閉はせず、表のモーダルを開く
        const tableButton = (e.target as HTMLElement).closest<HTMLButtonElement>('.array-table-btn');
        if (tableButton) {
            e.preventDefault();
            const array = findRangeOfDetails(tableButton.closest<HTMLElement>('details[data-offset]'));
            if (array?.isArray) {
                openArrayTable(array, { interpret: getInterpretOptions(), onJump: revealRangeInStructure });
            }
            return;
        }

        if ((e.target as HTMLElement).classList.contains("cancel-toggle")) {
            // detailsの開閉の動作をキャンセルしたい
            e.preventDefault();
        }

        // クリックしたRangeに対応するTableの方の色付けをしたい
        const detailsElement = (e.target as HTMLElement).closest<HTMLElement>('[data-offset]');
        if (!detailsElement) return;
        selectRangeInViews(parseInt(detailsElement.dataset.offset!), parseInt(detailsElement.dataset.length!));
    });

    structureWrapper.addEventListener('keydown', (e) => {
        // キーボードの矢印キーで、detailsの開閉や移動を行う
        const detailsElement = (e.target as HTMLElement).closest<HTMLDetailsElement>('details[data-offset]');
        if (!detailsElement) return;
        if (e.key === "ArrowRight" )
        {
            detailsElement.open = true;
        }
        else if (e.key === "ArrowLeft")
        {
            if (detailsElement.open)
            {
                detailsElement.open = false;
            } else {
                const parentDetails = detailsElement.parentElement as HTMLDetailsElement;
                if (parentDetails && parentDetails.tagName === "DETAILS") {
                    parentDetails.querySelector("summary")?.focus();
                    parentDetails.click();
                }
            }
        }
        else if (e.key === "ArrowDown")
        {
            e.preventDefault();

            let next = detailsElement.open && detailsElement.querySelector<HTMLDetailsElement>('details')
                ? detailsElement.querySelector<HTMLDetailsElement>('details')
                : detailsElement.nextElementSibling as HTMLDetailsElement;

            if (next === null) {
                // 次の要素がない場合は、親の次の要素を探す
                next = detailsElement.parentElement?.nextElementSibling as HTMLDetailsElement;
            }

            if (next !== null) {
                next.querySelector("summary")?.focus();
                next.click();
            }
        }
        else if (e.key === "ArrowUp")
        {
            e.preventDefault();

            let prev = detailsElement.previousElementSibling as HTMLDetailsElement;

            if (prev === null || prev.tagName !== "DETAILS") {
                // 前の要素がない場合は、親の次の要素を探す
                prev = detailsElement.parentElement as HTMLDetailsElement;
            }

            if (prev !== null) {
                prev.querySelector("summary")?.focus();
                prev.click();
            }
        }

        // TODO同じように各矢印のキーイベントを自然に実装する
    });

    // 構造パネルのダブルクリック編集機能
    structureWrapper.addEventListener('dblclick', (e) => {
        const target = e.target as HTMLElement;
        
        // details要素（またはその中のsummary）をダブルクリックした場合
        const detailsElement = target.closest("[data-offset]") as HTMLElement;
        if (!detailsElement || !currentParseResult) return;
        
        const offset = parseInt(detailsElement.dataset.offset!);
        
        // Hexテーブルの該当ページに移動
        const nowPagingIndex = parseInt((document.querySelector("#paging-index-input") as HTMLInputElement).value);
        const targetPageIndex = Math.floor(offset / bytesPerPage);
        if (nowPagingIndex !== targetPageIndex) {
            document.querySelector<HTMLDivElement>('#hex-table')!.innerHTML = toHexTableHtmlString(currentParseResult, targetPageIndex);
            document.querySelector<HTMLDivElement>('#display-range-text')!.innerHTML = `(${targetPageIndex * bytesPerPage} ~ ${(targetPageIndex + 1) * bytesPerPage - 1}byte)`;
            document.querySelector<HTMLInputElement>('#paging-index-input')!.value = targetPageIndex.toString();
        }
        
        // 少し遅延させてからHexテーブルの該当セルの編集を開始
        setTimeout(() => {
            const targetTd = document.querySelector<HTMLTableCellElement>(`#hex-table td[data-offset="${offset}"]`);
            if (targetTd) {
                targetTd.scrollIntoView({ behavior: 'smooth', block: 'center' });
                // さらに少し遅延させてから編集開始
                setTimeout(() => {
                    targetTd.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                }, 100);
            }
        }, 50);
    });
}

// Hexテーブルのクリックイベントハンドラ（初期化時に一度だけ登録）
function setupHexTableEventListeners(): void {
    document.querySelector<HTMLElement>('#hex-table')!.addEventListener('click', (e) => {
        // テーブルをクリックしたときも同様に色付けする
        const target = e.target as HTMLElement;
        
        // td以外（th等）をクリックした場合は無視、編集中のinputも無視
        if (target.tagName !== 'TD' || !target.dataset.offset || target.querySelector('input')) {
            return;
        }
        
        // currentParseResultがない場合は何もしない
        if (!currentParseResult) {
            return;
        }
        
        const offset = parseInt(target.dataset.offset);

        // ハイライト対象のRangeを取得（全階層）
        const allRangeList: BinaryRange[] = getRangeContainsList(currentParseResult, offset);
        
        // 対応するアコーディオンを開く（親から子まで全階層）
        allRangeList.forEach(range => {
            const detailsElement = document.querySelector<HTMLDetailsElement>(
                `.details-wrapper details[data-offset="${range.data.byteOffset}"][data-length="${range.data.byteLength}"]`
            );
            if (detailsElement) {
                detailsElement.open = true;
            }
        });

        // ハイライト用のリストは最上層を除く
        const highlightRangeList = allRangeList.slice(1);

        // 色付け処理
        [...document.querySelectorAll<HTMLTableCellElement>('#hex-table td'),
        ...document.querySelectorAll<HTMLElement>('.details-wrapper details')
        ].forEach(e => highlight(e, highlightRangeList));

        // クリックした構造に対応する箇所にスクロール
        const deepestDetails = [...document.querySelectorAll<HTMLElement>('.details-wrapper details')]
            .filter(d => parseInt(d.dataset.highlight!) > 0)
            .reduce((acc, details) => 
                parseInt(details.dataset.highlight!) >= parseInt(acc.dataset.highlight!) ? details : acc
            , document.querySelector<HTMLElement>('.details-wrapper details')!);
        
        if (deepestDetails) {
            deepestDetails.scrollIntoView({
                behavior: 'smooth', 
                block: 'center'
            });
        }
    });

    // Hexテーブルのダブルクリック編集機能
    document.querySelector<HTMLElement>('#hex-table')!.addEventListener('dblclick', (e) => {
        const target = e.target as HTMLElement;
        
        // td以外（th等）をダブルクリックした場合は無視
        if (target.tagName !== 'TD' || !target.dataset.offset) {
            return;
        }
        
        // 既に編集中の場合は無視
        if (target.querySelector('input')) {
            return;
        }
        
        const offset = parseInt(target.dataset.offset);
        const originalValue = target.textContent?.trim() || '00';
        
        // インライン入力フィールドを作成
        const input = document.createElement('input');
        input.type = 'text';
        input.value = originalValue;
        input.maxLength = 2;
        input.className = 'hex-edit-input';
        input.style.width = '2ch';
        input.style.textAlign = 'center';
        input.style.fontFamily = 'monospace';
        input.style.border = '1px solid #1a73e8';
        input.style.borderRadius = '2px';
        input.style.padding = '0';
        input.style.margin = '0';
        input.style.fontSize = 'inherit';
        input.style.textTransform = 'uppercase';
        
        target.textContent = '';
        target.appendChild(input);
        input.focus();
        input.select();
        
        const commitEdit = (newValue: string) => {
            const hex = newValue.toUpperCase().padStart(2, '0');
            // 16進数として有効かチェック
            if (!/^[0-9A-F]{1,2}$/i.test(newValue)) {
                // 無効な値の場合は元に戻す
                target.textContent = originalValue;
                return;
            }
            
            const byteValue = parseInt(hex, 16);
            if (byteValue < 0 || byteValue > 255) {
                target.textContent = originalValue;
                return;
            }
            
            // editableDataを更新
            if (editableData) {
                editableData[offset] = byteValue;
            }
            
            target.textContent = hex;
            
            // 値が変更された場合は再パースをスケジュール（連続編集中は遅延）
            if (hex !== originalValue) {
                return true; // 変更あり
            }
            return false; // 変更なし
        };
        
        const cancelEdit = () => {
            target.textContent = originalValue;
        };
        
        // 編集終了時に再パースを実行するフラグ
        let shouldReparse = false;
        let isMovingToNext = false;
        
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const changed = commitEdit(input.value);
                if (changed) shouldReparse = true;
                
                // Tab/Enterで次のセルに移動して編集
                isMovingToNext = true;
                const nextOffset = offset + 1;
                const nextTd = document.querySelector<HTMLTableCellElement>(`#hex-table td[data-offset="${nextOffset}"]`);
                if (nextTd) {
                    // 次のセルをダブルクリックしたように編集を開始
                    nextTd.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                } else {
                    // 次のセルがない場合は再パース実行
                    if (shouldReparse) {
                        reparseAfterEdit();
                    }
                }
            } else if (e.key === 'Escape') {
                cancelEdit();
                // Escapeで編集終了時は再パース実行
                if (shouldReparse) {
                    reparseAfterEdit();
                }
            }
        });
        
        input.addEventListener('blur', () => {
            // blurで確定（他の場所をクリックした場合）
            if (target.contains(input)) {
                const changed = commitEdit(input.value);
                if (changed) shouldReparse = true;
                
                // 次のセルへの移動ではない場合のみ再パース
                if (!isMovingToNext && shouldReparse) {
                    reparseAfterEdit();
                }
            }
        });
        
        // 2文字入力されたら自動的に次へ
        input.addEventListener('input', () => {
            if (input.value.length >= 2 && /^[0-9A-Fa-f]{2}$/.test(input.value)) {
                const changed = commitEdit(input.value);
                if (changed) shouldReparse = true;
                
                isMovingToNext = true;
                const nextOffset = offset + 1;
                const nextTd = document.querySelector<HTMLTableCellElement>(`#hex-table td[data-offset="${nextOffset}"]`);
                if (nextTd) {
                    nextTd.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                } else {
                    // 次のセルがない場合は再パース実行
                    if (shouldReparse) {
                        reparseAfterEdit();
                    }
                }
            }
        });
    });
}

const getRangeContainsList = (range: BinaryRange, offset: number, length: number = 1): BinaryRange[] =>
    range.contains(offset, length)
        ? range.subRanges.reduce(
            (acc, child) => [...acc, ...getRangeContainsList(child, offset, length)]
            , [range]
        )
        : [];

// 初期化時にHexテーブルと構造ツリーのイベントリスナーを登録
setupHexTableEventListeners();
setupStructureEventListeners();


const highlight = (element: HTMLElement, highlightRangeList: BinaryRange[]) => {
    if (element.dataset.offset === undefined)
        return;
    const offset = parseInt(element.dataset.offset!);

    const length = element.dataset.length !== undefined
        ? parseInt(element.dataset.length!)
        : 1;

    const matchingRanges = highlightRangeList.filter(range => range.contains(offset, length));
    element.dataset.highlight = matchingRanges.length.toString();
}

// XSS対策: HTMLエスケープ関数
const escapeHtml = (text: string): string => {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

const byteToString = (byte: number) => byte.toString(16).padStart(2, '0').toUpperCase();
const toHexTableHtmlString = (hexRange: BinaryRange, pageIndex: number = 0): string => {
    const displayArray = hexRange.data.subarray(pageIndex * bytesPerPage, (pageIndex + 1) * bytesPerPage);
    const offset = hexRange.data.byteOffset + (pageIndex * bytesPerPage);
    return `
            <div class="table-wrapper">
            <table class="table table-sm table-bordered">
                <thead>
                    <tr>
                        <th>Pos</th>
                        ${[...Array(16)].map((_, i) => i).reduce((acc, b) => acc + `<th>${b.toString(16).toUpperCase()}</th>`, "")}
                    </tr>
                </thead>
                    ${
                        chunk(displayArray, 16)
                            .reduce((acc, r, rowIndex) =>
                                acc + `<tr>
                                            <th>
                                                ${(rowIndex + (pageIndex * bytesPerPage / 16)).toString(16).toUpperCase()}
                                            </th>
                                                ${r.reduce((acc2, b, colIndex) => 
                                                    acc2 + `<td data-offset="${rowIndex * 16 + colIndex + offset}" 
                                                                data-highlight="0">
                                                                ${byteToString(b)}
                                                            </td>`, "")}
                                        </tr>`,
                                "")
                    }
            </table>
            </div>
        `;
}

const toStructureHtmlString = (segment: BinaryRange): string => {
    // 説明は <summary> の中に置き、折りたたんでいても見えるようにする（表示/非表示は CSS のクラスで切り替える）
    const docHtml = segment.doc ? `<span class="structure-doc">${escapeHtml(segment.doc)}</span>` : '';
    const arrayHtml = !segment.isArray ? ''
        : segment.subRanges.length > 0
            ? `<button type="button" class="array-table-btn" title="この配列を表形式で表示">▦ 表で表示（${segment.subRanges.length}件）</button>`
            : '<span class="array-table-empty">（0件）</span>';
    return `
<details data-name="${encodeURIComponent(segment.name)}" data-offset="${segment.data.byteOffset}" data-length="${segment.data.byteLength}" data-highlight="0">
  <summary><span class="cancel-toggle"> ${escapeHtml(segment.name)} (${rangeToString(segment)})</span>${arrayHtml}${docHtml}</summary>
    ${escapeHtml(segment.interpret(getInterpretOptions()))}
    ${segment.subRanges.reduce((acc, child) => acc + toStructureHtmlString(child), "")}
</details>
`;
}

const rangeToString = (range: BinaryRange): string => {
    if (range.data.byteLength === 0) {
        return "-"
    }

    const startIndex = range.data.byteOffset;
    const endIndex = startIndex + range.data.byteLength;
    return `${byteToString(startIndex)} ～ ${byteToString(endIndex - 1)}`;
}

// ==========================================
// テキスト入力からのパース処理
// ==========================================
let textParseTimeout: number | null = null;
document.querySelector<HTMLTextAreaElement>('#hex-text-input')?.addEventListener('input', async (e) => {
    const textarea = e.target as HTMLTextAreaElement;
    const text = textarea.value;
    sourceFile = null;
    sourceText = text;
    
    if (textParseTimeout) clearTimeout(textParseTimeout);
    
    // 連続入力を防ぐため、300msデバウンスしてパース実行
    textParseTimeout = window.setTimeout(async () => {
        if (!text.trim()) {
            if (dumpLogMode) {
                processDumpLog(text);
            } else {
                clearError();
            }
            return;
        }

        if (dumpLogMode) {
            processDumpLog(text);
            return;
        }

        // 区切り文字（スペース、タブ、改行、ハイフン等）を削除
        const cleanedText = text.replace(/[\s-]+/g, '');

        // 16進数として有効かチェック（0-9, a-f, A-F のみ、かつ偶数長）
        if (!/^[0-9A-Fa-f]+$/.test(cleanedText)) {
            showError('無効な文字が含まれています。16進数（0-9, A-F）と区切り文字（スペース/ハイフン）のみ入力してください');
            return;
        }
        if (cleanedText.length % 2 !== 0) {
            showError('文字数は偶数になるように入力してください（例: "01 02" は4文字なのでOK、"01 2" は3文字なのでNG）');
            return;
        }

        clearError();
        try {
            const byteLength = cleanedText.length / 2;
            const arrayBuffer = new ArrayBuffer(byteLength);
            const view = new Uint8Array(arrayBuffer);

            for (let i = 0; i < byteLength; i++) {
                view[i] = parseInt(cleanedText.substring(i * 2, i * 2 + 2), 16);
            }

            currentFileName = '[Text Input]';
            editableData = view;
            
            document.querySelector<HTMLSpanElement>('#current-file-name')!.textContent = `📄 ${currentFileName}`;
            document.querySelector<HTMLButtonElement>('#download-btn')!.disabled = false;
            
            updateExtMappingInfo();
            
            await parseAndDisplay();
        } catch (e) {
            showError(`テキストパースエラー: ${e instanceof Error ? e.message : String(e)}`);
        }
    }, 300);
});

// ==========================================
// KSY GUIビルダーのロジック
// ==========================================
const tabRaw = document.querySelector<HTMLButtonElement>('#ksy-tab-raw');
const tabGui = document.querySelector<HTMLButtonElement>('#ksy-tab-gui');
const rawEditor = document.querySelector<HTMLDivElement>('#ksy-raw-editor');
const guiEditor = document.querySelector<HTMLDivElement>('#ksy-gui-editor');
const guiFieldsContainer = document.querySelector<HTMLDivElement>('#ksy-gui-fields');
const guiAddFieldBtn = document.querySelector<HTMLButtonElement>('#ksy-gui-add-field-btn');
const guiEndianSelect = document.querySelector<HTMLSelectElement>('#ksy-gui-endian');
const ksySaveNameInput = document.querySelector<HTMLInputElement>('#ksy-save-name');
const ksyTextArea = document.querySelector<HTMLTextAreaElement>('#ksyText');

if (tabRaw && tabGui && rawEditor && guiEditor && guiFieldsContainer && guiAddFieldBtn) {
    // タブ切り替え
    tabRaw.addEventListener('click', () => {
        if (tabRaw.classList.contains('active')) return;
        // GUIからYAMLへ同期（GUIで変更したときだけ。見ただけなら元のYAMLの書式や meta をそのまま残す）
        if (typeof (window as any).generateYamlFromGui === 'function' && (window as any).hasUnsavedGuiChanges()) {
            const yaml = (window as any).generateYamlFromGui(true); // silent = true
            if (yaml !== null) {
                ksyTextArea!.value = yaml;
            }
        }

        tabRaw.classList.add('active');
        tabGui.classList.remove('active');
        tabRaw.style.background = '#1a73e8';
        tabRaw.style.color = 'white';
        tabRaw.style.border = '1px solid #1a73e8';
        tabGui.style.background = '#f5f5f5';
        tabGui.style.color = 'black';
        tabGui.style.border = '1px solid #ccc';
        rawEditor.style.display = 'flex';
        guiEditor.style.display = 'none';
    });

    // GUIビルダーには meta.id の入力欄がないため、YAMLの meta.id を覚えておき、YAMLへ戻すときにそのまま書き出す
    // （スキーマ名の欄は保存先の名前なので、meta.id で上書きしない）
    let guiMetaId: string | null = null;
    // 文字コードは構造ビューで切り替えるので GUI には欄を置かない。YAML の meta.encoding はそのまま書き戻す
    let guiMetaEncoding: string | null = null;
    // GUIビルダーでの編集はYAMLのテキストエリアに反映されないため、
    // YAMLからGUIを作った時点の「GUIから生成したYAML」を覚えておき、未保存の変更があるかの判定に使う
    let guiBaselineYaml: string | null = null;

    /** GUIビルダー表示中に、YAMLから同期した時点から変更があるか */
    (window as any).hasUnsavedGuiChanges = (): boolean =>
        tabGui.classList.contains('active') && (window as any).generateYamlFromGui(true) !== guiBaselineYaml;

    (window as any).syncYamlToGui = () => {
        // YAMLからGUIへ同期
        guiMetaId = null;
        guiMetaEncoding = null;
        try {
            const yamlText = ksyTextArea!.value.trim();
            if (yamlText) {
                const schema = parseKsySchema(yamlText);

                // メタ情報の同期
                guiMetaId = schema.meta.id || null;
                if (guiEndianSelect && schema.meta.endian) {
                    guiEndianSelect.value = schema.meta.endian;
                }
                guiMetaEncoding = schema.meta.encoding ?? null;

                // フィールドの同期
                if (schema.seq && Array.isArray(schema.seq)) {
                    guiFieldsContainer!.innerHTML = '';
                    schema.seq.forEach((field: any) => {
                        const row = createGuiFieldRow();
                        
                        const idInput = row.querySelector<HTMLInputElement>('.field-id');
                        const typeInput = row.querySelector<HTMLInputElement>('.field-type');
                        const sizeInput = row.querySelector<HTMLInputElement>('.field-size');
                        const repeatInput = row.querySelector<HTMLInputElement>('.field-repeat');
                        const ifInput = row.querySelector<HTMLTextAreaElement>('.field-if');
                        const consumeInput = row.querySelector<HTMLInputElement>('.field-consume');
                        const docInput = row.querySelector<HTMLTextAreaElement>('.field-doc');
                        
                        if (idInput && field.id) idInput.value = field.id;
                        if (typeInput && field.type) {
                            typeInput.value = field.type;
                        }
                        if (sizeInput) {
                            if (field.type === 'str' || field.type === 'strz' || field.type === 'bytes') {
                                sizeInput.disabled = false;
                                sizeInput.value = field.size !== undefined ? String(field.size) : '';
                            } else {
                                sizeInput.disabled = true;
                                sizeInput.value = '';
                            }
                        }
                        if (repeatInput && field.repeat === 'expr' && field.repeatExpr !== undefined) {
                            repeatInput.value = String(field.repeatExpr);
                        }
                        if (ifInput && field.if !== undefined) {
                            ifInput.value = String(field.if);
                        }
                        if (consumeInput) {
                            consumeInput.checked = field.consume !== false;
                        }
                        if (docInput && field.doc) {
                            docInput.value = field.doc;
                        }
                        // フィールド個別の encoding は GUI に欄がないので、行に覚えておいて YAML へ戻すときにそのまま書き出す
                        if (typeof field.encoding === 'string') {
                            row.dataset.encoding = field.encoding;
                        }

                        guiFieldsContainer!.appendChild(row);
                    });
                }
                
                // フィールドが空の場合は1行追加
                if (guiFieldsContainer!.children.length === 0) {
                    guiFieldsContainer!.appendChild(createGuiFieldRow());
                }
                
                // 初回バリデーションを実行
                validateGuiFields();
            }
            
            // datalist（オートコンプリート）の更新
            let dataList = document.getElementById('type-options');
            if (!dataList) {
                dataList = document.createElement('datalist');
                dataList.id = 'type-options';
                document.body.appendChild(dataList);
            }
            dataList.innerHTML = `
                <option value="u1">符号なし1byte</option>
                <option value="u2">符号なし2byte</option>
                <option value="u4">符号なし4byte</option>
                <option value="s1">符号あり1byte</option>
                <option value="s2">符号あり2byte</option>
                <option value="s4">符号あり4byte</option>
                <option value="str">文字列</option>
                <option value="strz">NULL終端文字列</option>
                <option value="bytes">バイト配列</option>
            `;
            // 保存済みスキーマ: 編集中のスキーマと同じグループのものはグループ名を省略した名前で候補に出す
            // （自分自身を型にすると無限に再帰するので候補から外す）
            const editingName = ksySaveNameInput?.value.trim() ?? '';
            const candidates = listKsyNames()
                .filter(name => name !== editingName)
                .map(name => ({ name, value: editingName ? getRelativeSchemaName(editingName, name) : name }));
            // 同じグループのスキーマと同じ名前になるフルネームのスキーマは、相対名が優先されてこのスキーマからは参照できないので出さない
            const relativeValues = new Set(candidates.filter(c => c.value !== c.name).map(c => c.value));
            candidates
                .filter(c => c.value !== c.name || !relativeValues.has(c.value))
                .forEach(({ name, value }) => {
                    const label = value === name ? '保存済みスキーマ' : `保存済みスキーマ（${name}）`;
                    dataList!.append(new Option(label, value));
                });

            guiBaselineYaml = (window as any).generateYamlFromGui(true);
        } catch (e) {
            if (!confirm('YAMLのパースエラーがあるため、GUIに正しく同期できません。このままGUIを開きますか？\\nエラー: ' + (e instanceof Error ? e.message : String(e)))) {
                return;
            }
        }
    };

    tabGui.addEventListener('click', () => {
        if (typeof (window as any).syncYamlToGui === 'function') {
            (window as any).syncYamlToGui();
        }
        tabGui.classList.add('active');
        tabRaw.classList.remove('active');
        tabGui.style.background = '#1a73e8';
        tabGui.style.color = 'white';
        tabGui.style.border = '1px solid #1a73e8';
        tabRaw.style.background = '#f5f5f5';
        tabRaw.style.color = 'black';
        tabRaw.style.border = '1px solid #ccc';
        guiEditor.style.display = 'flex';
        rawEditor.style.display = 'none';
    });

    // フィールド行のHTMLを生成
    // GUIのバリデーションをリアルタイムに行う関数
    const validateGuiFields = () => {
        if (!guiFieldsContainer) return;
        
        const rows = Array.from(guiFieldsContainer.children);
        const allFieldIds = rows.map(rowElement => {
            const input = (rowElement as HTMLElement).querySelector<HTMLInputElement>('.field-id');
            return input ? input.value.trim() : '';
        }).filter(id => id !== '');

        rows.forEach(rowElement => {
            const row = rowElement as HTMLElement;
            const repeatInput = row.querySelector<HTMLInputElement>('.field-repeat');
            if (repeatInput) {
                const val = repeatInput.value.trim();
                if (val !== '') {
                    // 数値か、または他のフィールド名に存在するかチェック
                    const isNumber = /^\d+$/.test(val);
                    if (!isNumber && !allFieldIds.includes(val)) {
                        repeatInput.style.borderColor = '#d32f2f';
                        repeatInput.style.backgroundColor = '#ffebee';
                        repeatInput.title = 'エラー: 数値または存在する他のフィールド名を入力してください';
                    } else {
                        repeatInput.style.borderColor = '#ccc';
                        repeatInput.style.backgroundColor = '#fff';
                        repeatInput.title = '配列にする場合の繰り返し回数（固定値またはフィールド名）';
                    }
                } else {
                    repeatInput.style.borderColor = '#ccc';
                    repeatInput.style.backgroundColor = '#fff';
                    repeatInput.title = '配列にする場合の繰り返し回数（固定値またはフィールド名）';
                }
            }
        });
    };

    const openExpandedTextEditor = (
        source: HTMLInputElement | HTMLTextAreaElement,
        expandButton: HTMLButtonElement,
        title: string
    ): void => {
        const overlay = document.createElement('div');
        overlay.className = 'field-doc-overlay';
        overlay.innerHTML = `
            <div class="field-doc-dialog" role="dialog" aria-modal="true" aria-labelledby="field-doc-title">
                <div class="field-doc-dialog-header">
                    <h3 id="field-doc-title"></h3>
                    <button type="button" class="field-doc-close" aria-label="閉じる">&times;</button>
                </div>
                <textarea class="field-doc-expanded"></textarea>
            </div>
        `;

        const dialogTextarea = overlay.querySelector<HTMLTextAreaElement>('.field-doc-expanded')!;
        const closeButton = overlay.querySelector<HTMLButtonElement>('.field-doc-close')!;
        overlay.querySelector<HTMLHeadingElement>('#field-doc-title')!.textContent = title;
        dialogTextarea.setAttribute('aria-label', title);
        dialogTextarea.value = source.value;
        const syncFromSource = (): void => {
            dialogTextarea.value = source.value;
        };

        const close = (): void => {
            source.removeEventListener('input', syncFromSource);
            overlay.remove();
            if (expandButton.isConnected) expandButton.focus();
        };

        dialogTextarea.addEventListener('input', () => {
            source.value = dialogTextarea.value;
        });
        source.addEventListener('input', syncFromSource);
        closeButton.addEventListener('click', close);
        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) close();
        });
        dialogTextarea.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                close();
            }
        });

        document.body.appendChild(overlay);
        dialogTextarea.focus();
    };

    if (guiFieldsContainer) {
        guiFieldsContainer.addEventListener('input', validateGuiFields);
    }

    const createGuiFieldRow = (): HTMLDivElement => {
        const row = document.createElement('div');
        row.classList.add('gui-field-row');
        row.style.display = 'flex';
        row.style.gap = '6px';
        row.style.alignItems = 'center';
        row.style.background = '#fff';
        row.style.padding = '6px';
        row.style.border = '1px solid #e0e0e0';
        row.style.borderRadius = '4px';

        row.innerHTML = `
            <div style="display: flex; flex-direction: column; flex: 1; gap: 4px;">
                <div style="display: flex; gap: 6px; align-items: center;">
                    <input type="text" class="field-id" placeholder="id (例: magic)" style="flex: 2; min-width: 80px; padding: 4px; border: 1px solid #ccc; border-radius: 4px;" />
                    <input type="text" list="type-options" class="field-type" placeholder="type (例: u1, png)" style="flex: 2; min-width: 80px; padding: 4px; border: 1px solid #ccc; border-radius: 4px;" />
                    <input type="text" class="field-size" placeholder="size" disabled style="flex: 1; min-width: 40px; padding: 4px; border: 1px solid #ccc; border-radius: 4px;" title="文字列等のサイズ指定(数値または式)" />
                    <input type="text" class="field-repeat" placeholder="回数 (任意)" style="flex: 1; min-width: 40px; padding: 4px; border: 1px solid #ccc; border-radius: 4px;" title="配列にする場合の繰り返し回数（固定値またはフィールド名）" />
                    <div class="field-if-control">
                        <textarea class="field-if" rows="1" placeholder="if (条件)" title="条件付きパース (例: field == 1)"></textarea>
                        <button type="button" class="field-if-expand" title="if条件を拡大して編集" aria-label="if条件を拡大して編集">⤢</button>
                    </div>
                    <label style="display:flex; align-items:center; gap:4px; white-space:nowrap; font-size:12px;">
                        <input type="checkbox" class="field-consume" checked />
                        consume
                    </label>
                    <button type="button" class="field-move-btn field-move-up" title="上へ移動 (Alt+↑)" aria-label="フィールドを上へ移動">▲</button>
                    <button type="button" class="field-move-btn field-move-down" title="下へ移動 (Alt+↓)" aria-label="フィールドを下へ移動">▼</button>
                    <button class="field-delete-btn" style="padding: 4px 8px; background: #ffebee; color: #d32f2f; border: 1px solid #ffcdd2; border-radius: 4px; cursor: pointer;">✕</button>
                </div>
                <div class="field-doc-control">
                    <textarea class="field-doc" placeholder="説明 (改行可能)" rows="2" style="min-height: 0 !important; padding: 4px; border: 1px solid #ccc; border-radius: 4px; box-sizing: border-box; font-size: 11px; font-family: sans-serif; line-height: 1.3;"></textarea>
                    <button type="button" class="field-doc-expand" title="説明を拡大して編集" aria-label="説明を拡大して編集">⤢</button>
                </div>
            </div>
        `;

        const docInput = row.querySelector<HTMLTextAreaElement>('.field-doc')!;
        const docExpandButton = row.querySelector<HTMLButtonElement>('.field-doc-expand')!;
        docExpandButton.addEventListener('click', () => openExpandedTextEditor(docInput, docExpandButton, 'フィールドの説明'));
        const ifInput = row.querySelector<HTMLTextAreaElement>('.field-if')!;
        const ifExpandButton = row.querySelector<HTMLButtonElement>('.field-if-expand')!;
        ifExpandButton.addEventListener('click', () => openExpandedTextEditor(ifInput, ifExpandButton, 'if条件'));

        // 型がstr/strz/bytesの場合はsizeを有効化
        const typeInput = row.querySelector<HTMLInputElement>('.field-type')!;
        const sizeInput = row.querySelector<HTMLInputElement>('.field-size')!;
        typeInput.addEventListener('input', () => {
            if (typeInput.value === 'str' || typeInput.value === 'strz' || typeInput.value === 'bytes') {
                sizeInput.disabled = false;
            } else {
                sizeInput.disabled = true;
                sizeInput.value = '';
            }
        });

        // 削除ボタン
        row.querySelector('.field-delete-btn')!.addEventListener('click', () => {
            row.remove();
        });

        // 上下移動（▲▼ボタン、または行内で Alt+↑ / Alt+↓）
        row.querySelector('.field-move-up')!.addEventListener('click', () => moveGuiFieldRow(row, -1));
        row.querySelector('.field-move-down')!.addEventListener('click', () => moveGuiFieldRow(row, 1));
        row.addEventListener('keydown', (e) => {
            if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
            // 型の入力欄で Alt+↓ が候補一覧を開くなど、既定の動作を止める
            e.preventDefault();
            moveGuiFieldRow(row, e.key === 'ArrowUp' ? -1 : 1);
        });

        return row;
    };

    /**
     * フィールドの行を1つ上（-1）または下（1）と入れ替える
     * 要素を移動するとフォーカスが外れるので、移動前にフォーカスしていた入力欄（とカーソル位置）に戻す
     */
    const moveGuiFieldRow = (row: HTMLDivElement, direction: -1 | 1): void => {
        const sibling = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
        if (!sibling) return;

        const focused = document.activeElement;
        const focusedInRow = focused instanceof HTMLElement && row.contains(focused) ? focused : null;
        const selection = focusedInRow instanceof HTMLInputElement || focusedInRow instanceof HTMLTextAreaElement
            ? [focusedInRow.selectionStart, focusedInRow.selectionEnd] as const
            : null;

        if (direction < 0) {
            sibling.before(row);
        } else {
            sibling.after(row);
        }

        if (focusedInRow) {
            focusedInRow.focus();
            if (selection && (focusedInRow instanceof HTMLInputElement || focusedInRow instanceof HTMLTextAreaElement)) {
                try {
                    focusedInRow.setSelectionRange(selection[0], selection[1]);
                } catch {
                    // checkbox など選択範囲を持たない入力欄は無視する
                }
            }
        }
    };

    // 初期フィールドを1つ追加
    guiFieldsContainer.appendChild(createGuiFieldRow());

    // フィールド追加ボタン
    guiAddFieldBtn.addEventListener('click', () => {
        guiFieldsContainer.appendChild(createGuiFieldRow());
    });

    // GUIからYAMLを生成する関数（グローバルにエクスポートして保存ボタンからも呼べるようにする）
    (window as any).generateYamlFromGui = (silent: boolean = false): string | null => {
        // パーサーの id は保存名にそろえる（保存名が未入力のときだけ、YAML にあった meta.id を使う）
        const id = ksySaveNameInput?.value.trim() || guiMetaId || 'my_format';
        const endian = guiEndianSelect?.value || 'le';

        let yaml = `meta:
  id: ${toYamlScalar(id)}
  endian: ${endian}`;
        if (guiMetaEncoding) {
            yaml += `\n  encoding: ${guiMetaEncoding}`;
        }
        yaml += `\nseq:\n`;

        const rows = Array.from(guiFieldsContainer.children);
        if (rows.length === 0) {
            if (!silent) alert('フィールドがありません');
            return null;
        }

        // 事前にすべてのフィールドIDを収集
        const allFieldIds = rows.map(rowElement => {
            const input = (rowElement as HTMLElement).querySelector<HTMLInputElement>('.field-id');
            return input ? input.value.trim() : '';
        }).filter(id => id !== '');

        let hasError = false;
        rows.forEach(rowElement => {
            const row = rowElement as HTMLElement;
            const fieldIdInput = row.querySelector<HTMLInputElement>('.field-id');
            const fieldTypeInput = row.querySelector<HTMLInputElement>('.field-type');
            const fieldSizeInput = row.querySelector<HTMLInputElement>('.field-size');
            const fieldRepeatInput = row.querySelector<HTMLInputElement>('.field-repeat');
            const fieldIfInput = row.querySelector<HTMLTextAreaElement>('.field-if');
            const fieldConsumeInput = row.querySelector<HTMLInputElement>('.field-consume');
            const fieldDocInput = row.querySelector<HTMLTextAreaElement>('.field-doc');
            
            if (!fieldIdInput || !fieldTypeInput) return;

            const fieldId = fieldIdInput.value.trim();
            const fieldType = fieldTypeInput.value.trim();
            const fieldSize = fieldSizeInput ? fieldSizeInput.value.trim() : '';
            const fieldRepeat = fieldRepeatInput ? fieldRepeatInput.value.trim() : '';
            const fieldIf = fieldIfInput ? fieldIfInput.value.trim() : '';
            const fieldConsume = fieldConsumeInput ? fieldConsumeInput.checked : true;
            const fieldDoc = fieldDocInput ? fieldDocInput.value.trim() : '';

            if (!fieldId) {
                if (!silent) hasError = true;
                return; // サイレント同期時は空の行を無視する
            }

            yaml += `  - id: ${fieldId}\n    type: ${fieldType}\n`;
            
            if (fieldRepeat) {
                const isNumber = /^\d+$/.test(fieldRepeat);
                if (!isNumber && !allFieldIds.includes(fieldRepeat)) {
                    if (!silent) {
                        alert(`フィールド "${fieldId}" の回数指定 "${fieldRepeat}" が不正です。\n数値、または存在する他のフィールド名を入力してください。`);
                        hasError = true;
                    }
                }
                yaml += `    repeat: expr\n    repeat-expr: ${fieldRepeat}\n`;
            }
            
            if (fieldIf) {
                if (fieldIf.includes('\n')) {
                    const indentedIf = fieldIf.split('\n').map(line => `      ${line}`).join('\n');
                    yaml += `    if: |\n${indentedIf}\n`;
                } else {
                    yaml += `    if: ${fieldIf}\n`;
                }
            }
            if (!fieldConsume) {
                yaml += `    consume: false\n`;
            }
            
            if (fieldDoc) {
                const indentedDoc = fieldDoc.split('\n').map(line => `      ${line}`).join('\n');
                yaml += `    doc: |\n${indentedDoc}\n`;
            }

            if (fieldType === 'str' || fieldType === 'bytes') {
                if (!fieldSize) {
                    if (!silent) {
                        alert(`フィールド "${fieldId}" (${fieldType}) にはサイズ(数値またはフィールド参照)が必要です。`);
                        hasError = true;
                    }
                } else {
                    yaml += `    size: ${fieldSize}\n`;
                    // 文字コードは meta.encoding（上部の選択欄）を使う。YAML でフィールド個別に指定されていた場合だけ書き戻す
                    if (fieldType === 'str' && row.dataset.encoding) {
                        yaml += `    encoding: ${row.dataset.encoding}\n`;
                    }
                }
            } else if (fieldType === 'strz') {
                if (fieldSize) {
                    yaml += `    size: ${fieldSize}\n`;
                }
                if (row.dataset.encoding) {
                    yaml += `    encoding: ${row.dataset.encoding}\n`;
                }
            }
        });

        if (hasError && !silent) {
            if (!confirm('一部のフィールド名が空、またはエラーがあります。このままYAMLに変換しますか？')) {
                return null;
            }
        }

        return yaml;
    };
}