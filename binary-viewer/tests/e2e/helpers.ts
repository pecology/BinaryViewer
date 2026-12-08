/**
 * 画面の操作テストの共通処理
 */

import { expect, type Locator, type Page } from '@playwright/test';
import { SENSOR_LOG_HEX, SENSOR_LOG_KSY } from '../fixtures/data';

export { SENSOR_LOG_HEX, SENSOR_LOG_KSY };

export const SENSOR_LOG_NAME = 'サンプル-センサーログ';

/**
 * 保存済みスキーマ（localStorage）を用意してからアプリを開く
 * スキーマは最初の読み込みのときだけ入れる（テストの中で再読み込みしても、変えた内容が残るように）
 */
export async function openApp(page: Page, schemas: Record<string, string> = { [SENSOR_LOG_NAME]: SENSOR_LOG_KSY }): Promise<void> {
    await page.addInitScript((initial) => {
        if (sessionStorage.getItem('e2e-seeded')) return;
        sessionStorage.setItem('e2e-seeded', '1');
        for (const [name, content] of Object.entries(initial)) {
            localStorage.setItem(`binary-viewer:ksy:${name}`, content);
        }
    }, schemas);
    // alert / confirm は、テストで個別に扱わない限り OK で閉じる
    page.on('dialog', dialog => dialog.accept());
    await page.goto('/');
}

/** テキスト入力に切り替えて、16 進ダンプを入れる（入れると自動でパースされる） */
export async function inputHex(page: Page, hex: string): Promise<void> {
    await page.getByRole('radio', { name: 'テキスト' }).check();
    await page.locator('#hex-text-input').fill(hex);
    // 入力のあとのパースは非同期なので、Hex が描かれるまで待つ
    const byteCount = hex.trim().split(/\s+/).length;
    await expect(page.locator(`#hex-table td[data-offset="${byteCount - 1}"]`)).toHaveCount(1);
}

/** 構造ツリーの項目（details）を data-path で取る（ルートは "0"、子は "0.2.1" のように番号をつなぐ） */
export function structureItem(page: Page, path: string): Locator {
    return page.locator(`.details-wrapper details[data-path="${path}"]`);
}

/** Hex テーブルのセル */
export function hexCell(page: Page, offset: number): Locator {
    return page.locator(`#hex-table td[data-offset="${offset}"]`);
}

/** フォーカスのある構造ツリーの項目の data-path（項目名の行 summary にフォーカスがある前提） */
export async function focusedStructurePath(page: Page): Promise<string | null> {
    return page.evaluate(() => document.activeElement?.closest<HTMLElement>('details[data-path]')?.dataset.path ?? null);
}

/** 構造ツリーをすべて開き、センサーログのルートが出るまで待つ */
export async function expandAll(page: Page): Promise<void> {
    await expect(structureItem(page, '0')).toHaveCount(1);
    await page.locator('#expand-all-btn').click();
    await expect(page.locator('.details-wrapper details:not([open])')).toHaveCount(0);
}

/**
 * 構造ツリーの項目の値（項目名の行 summary の外にある文字）の上をクリックする
 * locator の click は要素の中央を押すので、details 全体の中央（summary の上になることがある）ではなく、値の文字の位置を押す
 */
export async function clickValueText(page: Page, path: string): Promise<void> {
    const point = await structureItem(page, path).evaluate((details) => {
        const text = [...details.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== '');
        if (!text) throw new Error('値の文字がありません');
        const range = document.createRange();
        range.selectNodeContents(text);
        const rect = [...range.getClientRects()].find(r => r.width > 0)!;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(point.x, point.y);
}
