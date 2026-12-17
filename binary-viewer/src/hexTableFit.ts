/**
 * Hex テーブルの文字の大きさを、列の幅に合わせて小さくする（16px〜9px）
 *
 * セルの幅は使われるフォント（OS ごとに違う）で変わるので、CSS で見積もらず実際に測る。
 * セルの幅は「文字の大きさ × a + 余白と枠」なので、表の幅も文字の大きさにほぼ比例する。
 * 16px と 9px の 2 回測って直線で結び、収まる大きさを求める。9px でも入らないときは 9px のまま横スクロール。
 */

const MAX_FONT_SIZE = 16;
const MIN_FONT_SIZE = 9;

/** 表の文字の大きさを、container の中身の幅に収まるように決める */
export function fitHexTable(container: HTMLElement): void {
    const table = container.querySelector<HTMLTableElement>('table');
    if (!table) return;
    const style = getComputedStyle(container);
    const available = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (available <= 0) return; // 表示されていない

    table.style.fontSize = `${MAX_FONT_SIZE}px`;
    const widthAtMax = table.getBoundingClientRect().width;
    if (widthAtMax <= available) return;

    table.style.fontSize = `${MIN_FONT_SIZE}px`;
    const widthAtMin = table.getBoundingClientRect().width;
    if (widthAtMin >= available) return;

    // 直線で結んだ見積もりから求め、丸めで少しはみ出さないよう 0.1px 小さめにする
    const ratio = (available - widthAtMin) / (widthAtMax - widthAtMin);
    const size = MIN_FONT_SIZE + (MAX_FONT_SIZE - MIN_FONT_SIZE) * ratio - 0.1;
    table.style.fontSize = `${Math.max(MIN_FONT_SIZE, size)}px`;
    // 見積もりがずれてはみ出したら、収まるまで少しずつ小さくする
    for (let current = size; table.getBoundingClientRect().width > available && current > MIN_FONT_SIZE;) {
        current = Math.max(MIN_FONT_SIZE, current - 0.5);
        table.style.fontSize = `${current}px`;
    }
}

/** 表が描き直されたとき・列の幅が変わったときに、文字の大きさを合わせ直す */
export function setupHexTableFit(container: HTMLElement): void {
    let scheduled = false;
    const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            fitHexTable(container);
        });
    };
    // 表は innerHTML で丸ごと入れ替わる（子の追加・削除だけ見る。fontSize の変更では呼ばれない）
    new MutationObserver(schedule).observe(container, { childList: true });
    new ResizeObserver(schedule).observe(container);
}
