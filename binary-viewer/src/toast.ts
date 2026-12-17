/**
 * トースト（画面の右下に出て、しばらくすると消える通知）
 * alert() と違って操作を止めないので、保存・エクスポートなどの完了通知やエラーに使う
 */

export type ToastKind = 'success' | 'info' | 'warning' | 'error';

/** 表示しておく時間（ミリ秒）。読む量が多いことがある警告・エラーは長めにする */
const DURATION: Record<ToastKind, number> = {
    success: 3000,
    info: 4000,
    warning: 8000,
    error: 8000,
};

const ICON: Record<ToastKind, string> = {
    success: '✔',
    info: 'ℹ',
    warning: '⚠',
    error: '✖',
};

function getContainer(): HTMLElement {
    let container = document.querySelector<HTMLElement>('#toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.className = 'toast-container';
        document.body.append(container);
    }
    return container;
}

/**
 * トーストを出す
 * 文字列は textContent で入れるので、ファイル名などをそのまま渡してよい（改行はそのまま改行になる）
 * マウスを乗せている間は消えない。✕ で閉じられる
 */
export function showToast(message: string, kind: ToastKind = 'info'): HTMLElement {
    const toast = document.createElement('div');
    toast.className = `toast toast-${kind}`;
    // エラー・警告はすぐ読み上げる。完了通知は読み上げを割り込ませない
    toast.setAttribute('role', kind === 'error' || kind === 'warning' ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.textContent = ICON[kind];
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = message;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.textContent = '✕';
    close.setAttribute('aria-label', '通知を閉じる');
    toast.append(icon, text, close);

    let timer: number | undefined;
    const remove = () => {
        window.clearTimeout(timer);
        toast.remove();
    };
    const schedule = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(remove, DURATION[kind]);
    };
    close.addEventListener('click', remove);
    toast.addEventListener('mouseenter', () => window.clearTimeout(timer));
    toast.addEventListener('mouseleave', schedule);

    getContainer().append(toast);
    schedule();
    return toast;
}
