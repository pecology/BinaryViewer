/**
 * 画面の操作テスト: 読み込み → 構造と Hex の表示 → クリック・キー操作・検索・表・エラー表示
 *
 * センサーログ（説明書のサンプル）の構造ツリーの data-path:
 *   0 ルート / 0.0 header / 0.1 count / 0.2 records
 *   0.2.N records[N] / 0.2.N.0 sensor（0.2.N.0.0 id, 0.2.N.0.1 temperature）/ 0.2.N.1 label
 */

import { expect, test } from '@playwright/test';
import { SENSOR_LOG_HEX, clickValueText, expandAll, focusedStructurePath, hexCell, inputHex, openApp, structureItem } from './helpers';

test.beforeEach(async ({ page }) => {
    await openApp(page);
});

test('起動するとバージョンと、保存済みのスキーマが選ばれた状態で出る', async ({ page }) => {
    await expect(page.locator('#app-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
    await expect(page.locator('#parser-picker-btn')).toContainText('センサーログ');
});

test('テキストで入れた 16 進ダンプを、Hex と構造に表示する', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expect(page.locator('#hex-table td[data-offset]')).toHaveCount(44);
    await expect(structureItem(page, '0').locator(':scope > summary')).toContainText('サンプル-センサーログ');
    await expandAll(page);
    await expect(structureItem(page, '0.1')).toContainText('3 (U2)');
    await expect(structureItem(page, '0.2.2.1')).toContainText('"OUTSIDE"');
});

test('項目名の「-」でまとめた項目は、入れ子で表示する', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    await expect(structureItem(page, '0.2.1.0').locator(':scope > summary')).toContainText('sensor (14 ～ 17)');
    await expect(structureItem(page, '0.2.1.0.0').locator(':scope > summary')).toContainText('id');
    await expect(structureItem(page, '0.2.1.0.1')).toContainText('282 (S2)');
});

test('構造の項目をクリックすると、Hex の同じ範囲に深さに応じた色を付ける', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    // records › records[0] › sensor › temperature（オフセット 10〜11）
    await structureItem(page, '0.2.0.0.1').locator(':scope > summary').click();
    await expect(hexCell(page, 10)).toHaveAttribute('data-highlight', '4');
    await expect(hexCell(page, 11)).toHaveAttribute('data-highlight', '4');
    // 同じ sensor の id は 3 段（records・records[0]・sensor）
    await expect(hexCell(page, 8)).toHaveAttribute('data-highlight', '3');
    // records の外（count）は色なし
    await expect(hexCell(page, 6)).toHaveAttribute('data-highlight', '0');
});

test('Hex のページを切り替えても、戻ったときに Hex のハイライトが残る', async ({ page }) => {
    // 1 ページを 256 バイトにして、収まらないよう後ろに 0 を足す（足した分は未解析データになる）
    await inputHex(page, `${SENSOR_LOG_HEX} ${Array(300).fill('00').join(' ')}`);
    await page.locator('#bytes-per-page-select').selectOption('256');
    await expect(hexCell(page, 256)).toHaveCount(0);
    await expandAll(page);
    await structureItem(page, '0.2.0.0.1').locator(':scope > summary').click();
    await expect(hexCell(page, 10)).toHaveAttribute('data-highlight', '4');

    const pageInput = page.locator('#paging-index-input');
    await pageInput.fill('1');
    await expect(hexCell(page, 256)).toHaveCount(1);
    await pageInput.fill('0');
    await expect(hexCell(page, 10)).toHaveAttribute('data-highlight', '4');
    await expect(hexCell(page, 8)).toHaveAttribute('data-highlight', '3');

    // 1 ページのバイト数を変えても残る
    await page.locator('#bytes-per-page-select').selectOption('512');
    await expect(hexCell(page, 300)).toHaveCount(1);
    await expect(hexCell(page, 10)).toHaveAttribute('data-highlight', '4');
});

test('値の表示形式を切り替えても、構造と Hex のハイライトが残る', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    await structureItem(page, '0.2.0.0.1').locator(':scope > summary').click();
    await expect(structureItem(page, '0.2.0.0.1')).toHaveAttribute('data-highlight', '4');

    await page.locator('#value-radix-select').selectOption('16');
    await expect(structureItem(page, '0.2.0.0.1')).toContainText('0x');
    await expect(structureItem(page, '0.2.0.0.1')).toHaveAttribute('data-highlight', '4');
    await expect(structureItem(page, '0.2.0')).toHaveAttribute('data-highlight', '2');
    await expect(structureItem(page, '0.1')).toHaveAttribute('data-highlight', '0');
    await expect(hexCell(page, 10)).toHaveAttribute('data-highlight', '4');
});

test('Hex をクリックすると、同じ範囲の一番内側の項目まで開いてフォーカスし、↓ で次の項目へ移れる（要望 10）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    // 何も開いていない状態から、2 件目の temperature（オフセット 22）をクリック
    await page.locator('#collapse-all-btn').click();
    await hexCell(page, 22).click();
    expect(await focusedStructurePath(page)).toBe('0.2.1.0.1');
    for (const path of ['0', '0.2', '0.2.1', '0.2.1.0']) {
        await expect(structureItem(page, path)).toHaveAttribute('open', '');
    }
    await page.keyboard.press('ArrowDown');
    expect(await focusedStructurePath(page)).toBe('0.2.1.1');
    await expect(hexCell(page, 24)).toHaveAttribute('data-highlight', '3');
});

test('↑↓ は見えている 1 つ上 / 下の行へ移る（開いている前の項目の中の最後の行へも入る）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    await structureItem(page, '0.2.1').locator(':scope > summary').click();

    // records[1] の 1 つ上は、開いている records[0] の最後の行（label）
    await page.keyboard.press('ArrowUp');
    expect(await focusedStructurePath(page)).toBe('0.2.0.1');
    await page.keyboard.press('ArrowUp');
    expect(await focusedStructurePath(page)).toBe('0.2.0.0.1');
    // ↓ で同じ道を戻る
    await page.keyboard.press('ArrowDown');
    expect(await focusedStructurePath(page)).toBe('0.2.0.1');
    await page.keyboard.press('ArrowDown');
    expect(await focusedStructurePath(page)).toBe('0.2.1');

    // records[0] を閉じると、その中は飛ばす
    await structureItem(page, '0.2.0').evaluate(details => { (details as HTMLDetailsElement).open = false; });
    await structureItem(page, '0.2.1').locator(':scope > summary').focus();
    await page.keyboard.press('ArrowUp');
    expect(await focusedStructurePath(page)).toBe('0.2.0');
    await page.keyboard.press('ArrowDown');
    expect(await focusedStructurePath(page)).toBe('0.2.1');
});

test('値（項目名の外）をクリックしたあとも、↑↓ で項目を移れる（要望 11）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    await clickValueText(page, '0.1');
    expect(await focusedStructurePath(page)).toBe('0.1');
    await page.keyboard.press('ArrowDown');
    expect(await focusedStructurePath(page)).toBe('0.2');
    await page.keyboard.press('ArrowUp');
    expect(await focusedStructurePath(page)).toBe('0.1');
});

test('構造の検索: 名前で探す・値で探す（10 進でも 16 進でも見つかる）（要望 5）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    const search = page.locator('#structure-search-input');
    const selected = page.locator('.details-wrapper details.search-selected');

    await search.fill('label');
    await expect(selected).toHaveAttribute('data-path', '0.2.0.1');
    await search.press('Enter');
    await expect(selected).toHaveAttribute('data-path', '0.2.1.1');

    await page.locator('#structure-search-mode').selectOption('value');
    await search.fill('282');
    await expect(selected).toHaveAttribute('data-path', '0.2.1.0.1');
    await search.fill('0xfff6');
    await expect(selected).toHaveAttribute('data-path', '0.2.2.0.1');
    await search.fill('outside');
    await expect(selected).toHaveAttribute('data-path', '0.2.2.1');
});

test('パースに失敗すると、場所・オフセット・原因と、失敗した所までの結果を出す（要望 4）', async ({ page }) => {
    // 2 件目のラベルの途中で切れたデータ
    await inputHex(page, SENSOR_LOG_HEX.split(' ').slice(0, 26).join(' '));
    const error = page.locator('#error-message');
    await expect(error).toContainText('records[1] › label');
    await expect(error).toContainText('データが足りません');
    await expect(page.locator('.details-wrapper details.structure-error')).toHaveCount(1);
    await expandAll(page);
    await expect(structureItem(page, '0.2.0.1')).toContainText('"ROOM-A"');
});

test('contents が違うと、パースは続けたうえで画面に警告を出す（直すと消える）', async ({ page }) => {
    const warning = page.locator('#parse-warning');
    await inputHex(page, `FF${SENSOR_LOG_HEX.slice(2)}`);
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('magic');
    await expect(warning).toContainText('期待: 53 4C 4F 47、実際: FF 4C 4F 47');
    await expect(structureItem(page, '0.2')).toHaveCount(1);

    await inputHex(page, SENSOR_LOG_HEX);
    await expect(warning).toBeHidden();
});

test('構造の列が 360px でも、見出しの検索欄・ボタンがはみ出さない', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    const panel = page.locator('[data-column="structure"]');
    await panel.evaluate(element => {
        element.style.flex = '0 0 360px';
        element.style.width = '360px';
    });
    const overflow = await panel.evaluate(element => {
        const header = element.querySelector('h3')!.getBoundingClientRect();
        return [...element.querySelectorAll<HTMLElement>('.structure-controls > *')]
            .map(control => ({ control, rect: control.getBoundingClientRect() }))
            .filter(({ control, rect }) => rect.left < header.left || rect.right > header.right
                // ボタンの文字は 1 行に収める
                || (control.tagName === 'BUTTON' && control.scrollHeight > 30))
            .map(({ control }) => control.id || control.className);
    });
    expect(overflow).toEqual([]);
});

test('Hex の列が狭くても、文字を小さくして 1 行が横スクロールなしで収まる（フォントによらず）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    const hexTable = page.locator('#hex-table');
    const setPanelWidth = (width: number) => hexTable.evaluate((table, panelWidth) => {
        const panel = table.closest<HTMLElement>('.panel')!;
        panel.style.flex = `0 0 ${panelWidth}px`;
        panel.style.width = `${panelWidth}px`;
    }, width);
    const measure = () => hexTable.evaluate(table => {
        const inner = table.querySelector('table')!;
        return {
            overflow: inner.getBoundingClientRect().width > table.clientWidth - 20 + 0.5,
            fontSize: parseFloat(inner.style.fontSize || getComputedStyle(inner).fontSize),
        };
    });

    // OS によってフォント（数字の幅）が違うので、幅の広い等幅フォントでも確かめる
    for (const font of ['', '"Courier New", monospace']) {
        await page.evaluate(family => { document.body.style.fontFamily = family; }, font);
        await setPanelWidth(700);
        await expect.poll(async () => (await measure()).fontSize).toBe(16);
        await setPanelWidth(360);
        await expect.poll(measure).toMatchObject({ overflow: false });
        expect((await measure()).fontSize).toBeLessThan(16);
    }

    // 表を描き直しても（1 行のバイト数を変えても）合わせ直す
    await page.locator('#hex-bytes-per-row-select').selectOption('32');
    await setPanelWidth(600);
    await expect.poll(measure).toMatchObject({ overflow: false });
});

test('直したデータを入れ直すと、エラー表示は消える', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX.split(' ').slice(0, 26).join(' '));
    await expect(page.locator('#error-message')).toContainText('データが足りません');
    await page.locator('#hex-text-input').fill(SENSOR_LOG_HEX);
    await expect(page.locator('#error-message')).toBeEmpty();
    await expect(page.locator('.details-wrapper details.structure-error')).toHaveCount(0);
});

test('Hex のセルを書き換えると、構造を作り直す', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    // count（オフセット 6）を 3 → 2 に
    await hexCell(page, 6).dblclick();
    await page.locator('#hex-table input.hex-edit-input').fill('02');
    await page.keyboard.press('Escape');
    await expandAll(page);
    await expect(structureItem(page, '0.1')).toContainText('2 (U2)');
    await expect(structureItem(page, '0.2').locator(':scope > summary')).toContainText('表で表示（2件）');
});

test('表で表示: 入れ子の列を展開でき、行のダブルクリックで構造へ移る（要望 9）', async ({ page }) => {
    await inputHex(page, SENSOR_LOG_HEX);
    await expandAll(page);
    await page.locator('.array-table-btn', { hasText: '3件' }).click();
    const table = page.locator('.array-table');
    await expect(page.locator('.array-table-title')).toContainText('records（3件）');
    // 緑の見出しは Hex テーブルだけ（表のモーダルの見出しには当たらない）
    const green = 'rgb(76, 175, 80)';
    await expect(page.locator('#hex-table thead th').first()).toHaveCSS('background-color', green);
    await expect(table.locator('thead th').first()).not.toHaveCSS('background-color', green);

    // sensor は折りたたまれた 1 列
    const sensorHeader = table.locator('th[data-toggle]');
    await expect(sensorHeader).toContainText('sensor');
    await expect(table.locator('thead th', { hasText: 'temperature' })).toHaveCount(0);

    // 列の見出しをクリックすると、子の項目の列に展開する
    await sensorHeader.click();
    await expect(table.locator('thead th', { hasText: 'temperature' })).toHaveCount(1);
    await expect(table.locator('tbody tr[data-index="2"]')).toContainText('-10');

    // 全折りたたみ → 全展開
    await page.locator('.array-table-collapse-all').click();
    await expect(table.locator('thead th', { hasText: 'temperature' })).toHaveCount(0);
    await page.locator('.array-table-expand-all').click();
    await expect(table.locator('thead th', { hasText: 'temperature' })).toHaveCount(1);

    // 行をダブルクリックすると閉じて、その要素を構造で選ぶ
    await table.locator('tbody tr[data-index="1"]').dblclick();
    await expect(table).toBeHidden();
    expect(await focusedStructurePath(page)).toBe('0.2.1');
    await expect(hexCell(page, 20)).toHaveAttribute('data-highlight', '2');
});

test('表で表示: 長さ 0 の要素も、行のダブルクリックで構造へ移れる', async ({ page }) => {
    // beforeEach のスキーマの代わりに、長さ 0 の文字列の配列を持つスキーマで開き直す
    await page.evaluate(() => {
        localStorage.clear();
        localStorage.setItem('binary-viewer:ksy:空', 'meta:\n  id: 空\nseq:\n  - id: count\n    type: u1\n  - id: names\n    type: str\n    size: 0\n    repeat: expr\n    repeat-expr: count\n  - id: tail\n    type: u1\n');
    });
    await page.reload();
    await inputHex(page, '02 FF');
    await expandAll(page);
    await page.locator('.array-table-btn', { hasText: '2件' }).click();
    const table = page.locator('.array-table');
    await table.locator('tbody tr[data-index="1"]').dblclick();
    await expect(table).toBeHidden();
    expect(await focusedStructurePath(page)).toBe('0.1.1');
});

test('複数データ解析: 状態で絞り込んだあと、レコードを開いて状態が変わると一覧も更新する', async ({ page }) => {
    await page.locator('#dump-log-mode').check();
    await page.getByRole('radio', { name: 'テキスト' }).check();
    const log = [1, 2, 3].map(n => `[2026/12/17 10:00:0${n}] 受信 ${n}\n${SENSOR_LOG_HEX}`).join('\n');
    await page.locator('#hex-text-input').fill(log);
    const rows = page.locator('#dump-log-records .dump-log-record');
    await expect(rows).toHaveCount(3);
    // 1 件目は自動で開くので成功、残りは未解析
    await expect(page.locator('#dump-log-summary')).toHaveText('3 レコード / 成功 1 / エラー 0');

    // 「未解析」で絞り込むと 2 件目が自動で開いて成功になるので、一覧に残るのは 3 件目だけ
    await page.locator('#dump-log-filter').fill('未解析');
    await expect(page.locator('#dump-log-summary')).toHaveText('3 レコード / 成功 2 / エラー 0');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('受信 3');
    await expect(rows.first()).toContainText('未解析');
});

test('拡張子の紐付けは、ファイル入力のときだけ表示する（要望 3）', async ({ page }) => {
    const section = page.locator('#ext-mapping-section');
    await expect(section).toBeVisible();
    await page.getByRole('radio', { name: 'テキスト' }).check();
    await expect(section).toBeHidden();
    await page.getByRole('radio', { name: 'ファイル' }).check();
    await expect(section).toBeVisible();
});
