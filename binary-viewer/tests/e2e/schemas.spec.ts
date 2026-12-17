/**
 * 画面の操作テスト: パーサーの選択・パーサー管理（保存・GUI ビルダー・エクスポート / インポート）・拡張子の紐付け
 */

import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { SENSOR_LOG_HEX, SENSOR_LOG_KSY, SENSOR_LOG_NAME, expandAll, inputHex, openApp, structureItem } from './helpers';

const HEADER_KSY = `meta:
  id: 通信-機器A-ヘッダ
seq:
  - id: length
    type: u1
`;

/** パーサーの一覧（ツリーのプルダウン）を開く */
async function openPicker(page: Page) {
    await page.locator('#parser-picker-btn').click();
    const list = page.locator('#parser-picker-list');
    await expect(list).toBeVisible();
    return list;
}

/** パーサー管理を開き、一覧からスキーマを選ぶ */
async function openManager(page: Page, label: string) {
    await page.locator('#ksy-manage-btn').click();
    await page.locator('#ksy-schema-list li[data-path]', { hasText: label }).first().click();
    await expect(page.locator('#ksy-save-name')).not.toHaveValue('');
}

/** localStorage の中身（テストの比較用） */
async function storage(page: Page): Promise<Record<string, string>> {
    return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)!])));
}

test('パーサーの一覧: スキーマを階層で並べ、「選択肢に出さない」スキーマは出さず、一番下に「なし」（要望 6・8）', async ({ page }) => {
    await openApp(page, { [SENSOR_LOG_NAME]: SENSOR_LOG_KSY, '通信-機器A-ヘッダ': HEADER_KSY, '通信-機器A': 'meta:\n  id: 通信-機器A\nseq: []\n' });
    await page.evaluate(() => localStorage.setItem('binary-viewer:ksy-part:通信-機器A-ヘッダ', '1'));
    await page.reload();

    const list = await openPicker(page);
    await expect(list).toContainText('サンプル');
    await expect(list).toContainText('通信');
    await expect(list).not.toContainText('ヘッダ');
    await expect(list).not.toContainText('ZIP');
    await expect(list.getByRole('option').last()).toHaveText('（なし: Hex のみ）');
});

test('「なし」を選ぶと、構造を作らずに Hex だけを表示する', async ({ page }) => {
    await openApp(page);
    await inputHex(page, SENSOR_LOG_HEX);
    await expect(structureItem(page, '0.1')).toHaveCount(1);
    const list = await openPicker(page);
    await list.getByRole('option', { name: '（なし: Hex のみ）' }).click();
    await expect(page.locator('#hex-table td[data-offset]')).toHaveCount(44);
    await expect(structureItem(page, '0.1')).toHaveCount(0);
});

test('スキーマを編集して保存すると、すぐにパースし直す', async ({ page }) => {
    await openApp(page);
    await inputHex(page, SENSOR_LOG_HEX);
    await openManager(page, 'センサーログ');
    const editor = page.locator('#ksyText');
    await editor.fill((await editor.inputValue()).replace('id: count', 'id: record-count'));
    await page.locator('#ksy-save-btn').click();
    await page.locator('#ksy-modal-close').click();
    await expandAll(page);
    await expect(structureItem(page, '0.1').locator(':scope > summary')).toContainText('record');
    expect((await storage(page))[`binary-viewer:ksy:${SENSOR_LOG_NAME}`]).toContain('id: record-count');
});

test('保存の完了は、alert ではなくトーストで知らせる（✕ で閉じられる）', async ({ page }) => {
    await openApp(page);
    // 上書きの確認（confirm）は今までどおり。知らせるだけの alert が出ないことを確かめる
    const dialogs: string[] = [];
    page.on('dialog', dialog => { if (dialog.type() === 'alert') dialogs.push(dialog.message()); });
    await openManager(page, 'センサーログ');
    await page.locator('#ksy-save-btn').click();

    const toast = page.locator('.toast-success');
    await expect(toast).toContainText(`"${SENSOR_LOG_NAME}" を保存しました`);
    expect(dialogs).toEqual([]);
    await toast.locator('.toast-close').click();
    await expect(toast).toHaveCount(0);

    // 入力が足りないときは、エラーのトースト
    await page.locator('#ksy-save-name').fill('');
    await page.locator('#ksy-save-btn').click();
    await expect(page.locator('.toast-error')).toContainText('スキーマ名を入力してください');
    expect(dialogs).toEqual([]);
});

test('GUI ビルダーで編集して保存しても、types とスキーマ全体の doc は残る', async ({ page }) => {
    await openApp(page);
    await openManager(page, 'センサーログ');
    await page.locator('#ksy-tab-gui').click();
    const rows = page.locator('#ksy-gui-fields .gui-field-row');
    await expect(rows).toHaveCount(3);
    // count の説明を書き換えて保存
    await rows.nth(1).locator('textarea:not(.field-if)').fill('レコードの件数');
    await page.locator('#ksy-save-btn').click();

    const saved = (await storage(page))[`binary-viewer:ksy:${SENSOR_LOG_NAME}`];
    expect(saved).toContain('レコードの件数');
    expect(saved).toContain('types:');
    expect(saved).toContain('sensor-temperature');
    expect(saved).toContain('doc: 説明書用のセンサーログ形式');
});

test('GUI ビルダーで編集して保存しても、meta の file-extension・encoding は残る', async ({ page }) => {
    await openApp(page, { t: 'meta:\n  id: t\n  endian: le\n  file-extension: [bin, dat]\n  encoding: utf-8\nseq:\n  - id: a\n    type: u1\n' });
    await openManager(page, 't');
    await page.locator('#ksy-tab-gui').click();
    const row = page.locator('#ksy-gui-fields .gui-field-row').first();
    await row.locator('.field-id').fill('b');
    await page.locator('#ksy-save-btn').click();

    const saved = (await storage(page))['binary-viewer:ksy:t'];
    expect(saved).toContain('id: b');
    expect(saved).toContain('file-extension: [bin, dat]');
    expect(saved).toContain('encoding: utf-8');
});

test('「+ 新規作成」は、未保存の編集があれば確認し、キャンセルすると編集を残す', async ({ page }) => {
    await openApp(page);
    await openManager(page, 'センサーログ');
    const editor = page.locator('#ksyText');
    const edited = (await editor.inputValue()).replace('id: count', 'id: edited-count');
    await editor.fill(edited);

    // キャンセル → 編集が残る
    page.removeAllListeners('dialog');
    const messages: string[] = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); void dialog.dismiss(); });
    await page.locator('#ksy-new-btn').click();
    await expect.poll(() => messages.length).toBe(1);
    expect(messages[0]).toContain('変更内容が失われます');
    await expect(editor).toHaveValue(edited);
    await expect(page.locator('#ksy-save-name')).toHaveValue(SENSOR_LOG_NAME);

    // OK → テンプレートに置き換わる。テンプレートのままもう一度押しても確認しない
    page.on('dialog', dialog => { messages.push(dialog.message()); void dialog.accept(); });
    await page.locator('#ksy-new-btn').click();
    await expect(editor).not.toHaveValue(edited);
    await expect(page.locator('#ksy-save-name')).toHaveValue('');
    expect(messages).toHaveLength(2);
    await page.locator('#ksy-new-btn').click();
    expect(messages).toHaveLength(2);
});

test('GUI ビルダーで型を打ち直しても、size は消えない', async ({ page }) => {
    await openApp(page, { t: 'meta:\n  id: t\nseq:\n  - id: name\n    type: str\n    size: 4\n' });
    await openManager(page, 't');
    await page.locator('#ksy-tab-gui').click();
    const row = page.locator('#ksy-gui-fields .gui-field-row').first();
    await expect(row.locator('.field-size')).toHaveValue('4');
    await row.locator('.field-type').fill('strz');
    await expect(row.locator('.field-size')).toHaveValue('4');
});

test('全てエクスポート → 空の環境でインポートすると、スキーマと設定が元に戻る（要望 13）', async ({ page }) => {
    await openApp(page, { [SENSOR_LOG_NAME]: SENSOR_LOG_KSY, '通信-機器A-ヘッダ': HEADER_KSY });
    await page.evaluate(() => {
        localStorage.setItem('binary-viewer:ksy-part:通信-機器A-ヘッダ', '1');
        localStorage.setItem('binary-viewer:ksy-order', JSON.stringify(['通信', 'サンプル']));
        localStorage.setItem('binary-viewer:ext-parser:.slog', 'ksy:サンプル-センサーログ');
    });
    const before = await storage(page);

    await page.locator('#ksy-manage-btn').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#ksy-export-all-btn').click();
    const download = await downloadPromise;
    const bundle = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(bundle).toMatchObject({ format: 'binary-viewer-schemas', version: 2, hiddenFromPicker: ['通信-機器A-ヘッダ'] });

    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator('#ksy-manage-btn').click();
    await page.locator('#ksy-import-file').setInputFiles({
        name: 'schemas.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(bundle)),
    });
    await expect(page.locator('#ksy-schema-list')).toContainText('センサーログ');

    const after = await storage(page);
    for (const [key, value] of Object.entries(before)) {
        if (key.startsWith('binary-viewer:layout:') || key.startsWith('binary-viewer:input:')) continue;
        expect(after[key], key).toBe(value);
    }
});

test('拡張子に紐付けると、次に同じ拡張子のファイルを読み込んだときにそのパーサーを選ぶ', async ({ page }) => {
    await openApp(page, { [SENSOR_LOG_NAME]: SENSOR_LOG_KSY, 'デモ-simple': 'meta:\n  id: デモ-simple\nseq:\n  - id: a\n    type: u1\n' });
    const file = {
        name: 'sensor_0128.slog',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(SENSOR_LOG_HEX.split(' ').map(byte => parseInt(byte, 16))),
    };
    await page.locator('#fileInput').setInputFiles(file);
    const list = await openPicker(page);
    await list.getByRole('option', { name: 'センサーログ' }).click();
    await page.locator('#link-ext-btn').click();
    await expect(page.locator('#ext-mapping-info')).toContainText('.slog');

    // 別のパーサーに変えてから、同じ拡張子のファイルを読み直す
    const list2 = await openPicker(page);
    await list2.getByRole('option', { name: 'simple' }).click();
    await expect(page.locator('#parser-picker-btn')).toContainText('simple');
    await page.reload();
    await page.locator('#fileInput').setInputFiles(file);
    await expect(page.locator('#parser-picker-btn')).toContainText('センサーログ');
    await expect(structureItem(page, '0.1')).toContainText('3 (U2)');
});
