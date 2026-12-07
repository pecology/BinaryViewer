import type { BinaryInterpretType, InterpretOptions } from "./BinaryInterpretType";

export class BinaryRange {
    data: Uint8Array;
    name: string;
    binaryInterpretType: BinaryInterpretType | null;
    subRanges: BinaryRange[];
    doc?: string;
    /** 繰り返し（配列）フィールドのまとまりか。true のとき subRanges が各要素（構造ビューで表形式表示できる） */
    isArray?: boolean;
    /** パースに失敗した項目のとき、その原因（構造ビューで赤く表示する） */
    error?: string;

    constructor(data: Uint8Array, name: string, binaryInterpretType: BinaryInterpretType | null, subRanges: BinaryRange[] = [], doc?: string) {
        this.data = data;
        this.name = name;
        this.binaryInterpretType = binaryInterpretType;
        this.subRanges = subRanges;
        this.doc = doc;
    }

    interpret(options?: InterpretOptions) {
        if (this.binaryInterpretType === null)
        {
            return "";
        } else
        {
            const type = this.binaryInterpretType.describe?.(options) ?? this.binaryInterpretType.toString();
            return `${this.binaryInterpretType.interpret(this.data, options)} (${type})`;
        }
    }

    contains(offset: number): boolean;
    contains(offset: number, length: number): boolean;

    contains(offset: number, length: number = 1): boolean {
        if (length < 1) {
            return false;
        }

        if (this.data.length === 0) {
            return false;
        }

        return offset >= this.data.byteOffset && 
               offset + length <= this.data.byteOffset + this.data.length;
    }
}

