/**
 * テストで使う共通のデータ
 * センサーログ（説明書のサンプルと同じ）のスキーマと、3 件分のデータ
 */

import { readFileSync } from 'node:fs';

/** 説明書のサンプルと同じセンサーログのスキーマ（YAML） */
export const SENSOR_LOG_KSY = readFileSync(new URL('./sensor-log.ksy', import.meta.url), 'utf8');

/** センサーログ 3 件分のデータ（16 進ダンプ。ROOM-A 23.1℃ / ROOM-B 28.2℃ / OUTSIDE -1.0℃） */
export const SENSOR_LOG_HEX =
    '53 4C 4F 47 01 00 03 00 01 00 E7 00 52 4F 4F 4D 2D 41 00 00 '
    + '02 00 1A 01 52 4F 4F 4D 2D 42 00 00 03 00 F6 FF 4F 55 54 53 '
    + '49 44 45 00';

/** 16 進ダンプの文字列を ArrayBuffer にする */
export function hexToBuffer(hex: string): ArrayBuffer {
    const bytes = hex.trim().split(/\s+/).filter(Boolean).map(byte => parseInt(byte, 16));
    return new Uint8Array(bytes).buffer;
}
