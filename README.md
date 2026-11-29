# Binary Viewer

ブラウザ上でバイナリファイルの構造を可視化するツールです。

## 🌐 デモ

**[https://pecology.github.io/BinaryViewer/](https://pecology.github.io/BinaryViewer/)**

## 📖 説明書

画面の各項目の説明と使い方は **[説明書（docs/manual.md）](docs/manual.md)** を参照してください。

## 機能

- バイナリファイルの16進数表示
- 構造のツリー表示（アコーディオン形式）
- 繰り返し項目（配列）の表形式表示（構造ビューの「▦ 表で表示」から。全行のコピーや CSV 保存もできる）。配列でない構造も「▦ 表」で1行の表として見られる
- 構造ビューでの値の表示切り替え（整数・バイト列の 10進 / 16進、文字列の文字コード）
- KSY形式によるカスタムパーサー定義
- Hex編集機能
- ファイルダウンロード
- 拡張子とパーサーの自動紐付け

## KSYファイルの作り方

KSYは[Kaitai Struct](https://kaitai.io/)のスキーマ形式をベースにした、バイナリ構造を定義するためのYAML形式ファイルです。

### 基本構造

```yaml
meta:
  id: my_format        # スキーマの識別子
  endian: le           # エンディアン（le: リトルエンディアン, be: ビッグエンディアン）

seq:                   # フィールドの並び（上から順に読み込まれる）
  - id: magic          # フィールド名
    type: u4           # 型
  - id: version
    type: u2
```

### JSON形式での記述

KSYスキーマはJSON形式でも記述できます：

```json
{
  "meta": {
    "id": "my_format",
    "endian": "le"
  },
  "seq": [
    { "id": "magic", "type": "u4" },
    { "id": "version", "type": "u2" }
  ]
}
```

### 対応している型

| 型名 | 説明 |
|------|------|
| `u1` | 符号なし1バイト整数 |
| `u2`, `u2le`, `u2be` | 符号なし2バイト整数（エンディアン指定可） |
| `u4`, `u4le`, `u4be` | 符号なし4バイト整数 |
| `s1` | 符号あり1バイト整数 |
| `s2`, `s2le`, `s2be` | 符号あり2バイト整数 |
| `s4`, `s4le`, `s4be` | 符号あり4バイト整数 |
| `str` | 固定長文字列（`size`必須） |
| `strz` | NULL終端文字列 |

### 配列（繰り返し）

```yaml
seq:
  - id: entries
    type: entry
    repeat: expr
    repeat-expr: 10    # 10回繰り返し（数値またはフィールド参照）
```

### ユーザー定義型

```yaml
meta:
  id: my_format
  endian: le

seq:
  - id: header
    type: file_header
  - id: records
    type: record
    repeat: expr
    repeat-expr: header.count

types:
  file_header:
    seq:
      - id: magic
        type: u4
      - id: count
        type: u2

  record:
    seq:
      - id: name
        type: str
        size: 32
        encoding: UTF-8
      - id: value
        type: u4
```

### 固定値の検証（contents）

マジックナンバーなど、特定のバイト列を期待する場合：

```yaml
seq:
  - id: magic
    type: u4
    contents: [0x50, 0x4B, 0x03, 0x04]  # "PK\x03\x04" (ZIP形式)
```

### 完全な例：シンプルなファイル形式

```yaml
meta:
  id: simple_format
  endian: le
  file-extension: dat

seq:
  - id: signature
    type: u4
    contents: [0x44, 0x41, 0x54, 0x41]  # "DATA"
  - id: version
    type: u2
  - id: record_count
    type: u2
  - id: records
    type: data_record
    repeat: expr
    repeat-expr: record_count

types:
  data_record:
    seq:
      - id: id
        type: u4
      - id: name
        type: str
        size: 16
        encoding: ASCII
      - id: value
        type: s4
```

### スキーマ名による階層表示

保存するスキーマ名を `-` で区切ると、パーサー選択とパーサー管理の一覧で階層表示されます。

```
通信-機器A-コマンド
通信-機器A-応答
通信-機器B-状態
画像-png
```

上の4つは「通信 > 機器A > コマンド」のように表示されます。各階層は ▾ / ▸ で開閉でき（クリック、または ← → キー）、開閉の状態はパーサー選択とパーサー管理で共通です。選択中のパーサーは末尾の名前（例：「コマンド」）だけで表示され、マウスを乗せるとフルネームが出ます。

並び順は、パーサー管理の一覧で項目を選んで ▲ ▼ ボタン（または Alt+↑ / Alt+↓）を押すと、同じ階層の中で入れ替えられます。並び順は保存され、パーサー選択にも反映されます。並び順を決めていない項目（新しく作ったものなど）は、その階層の後ろに名前順で並びます。

スキーマ名は、構造ビューの一番上の名前（パーサーの id）としても使われます。保存するとき、`meta.id` は保存名に書き換えられます。

他のスキーマから型として使うだけのスキーマ（ヘッダなどの部品）は、パーサー管理でスキーマ名の横の「部品」にチェックを入れると、パーサー選択に出なくなります。型としては今までどおり使えます。

スキーマ名は、パーサー管理の一覧で項目をダブルクリックするか、項目を選んで F2 を押すと変更できます（Enter で確定、Esc で取り消し）。`-` の前の部分を書き換えれば、別の階層へ移せます。拡張子の紐付けも新しい名前に付け替わります。

### 保存済みスキーマを型として使う

`type` には、`types` で定義した型のほかに、保存済みの別のスキーマの名前も書けます。自分のサブパーサー（自分の名前に `-` を付けて始まるスキーマ）は自分の名前を、同じグループのスキーマはグループ名を省略して書けます。

```yaml
# スキーマ「通信-機器A-コマンド」の中で、「通信-機器A-ヘッダ」を使う
seq:
  - id: header
    type: ヘッダ              # 通信-機器A-ヘッダ と書いても同じ
  - id: status
    type: 詳細-ステータス     # 通信-機器A-詳細-ステータス（サブグループも省略できる）
  - id: image
    type: 画像-png           # 別グループのスキーマはフルネームで書く
```

スキーマ「通信-機器A」のように、グループと同じ名前のスキーマからは、そのグループの中のスキーマ（サブパーサー）を、名前を省略して書けます。

```yaml
# スキーマ「通信-機器A」の中で、「通信-機器A-ヘッダ」を使う
seq:
  - id: header
    type: ヘッダ              # 通信-機器A-ヘッダ と書いても同じ
```

名前は次の順に探します。

1. そのスキーマの `types` で定義した型
2. 自分のサブパーサー（自分の名前に `-` を付けた名前。「通信-機器A」の中の `ヘッダ` なら `通信-機器A-ヘッダ`）
3. 自分のグループからの相対名（「通信-機器A-コマンド」の中の `ヘッダ` なら `通信-機器A-ヘッダ`）
4. フルネーム

参照先のスキーマの中の省略名は、参照先のスキーマ自身のグループを基準に解決します。親グループまではさかのぼりません。

## オフラインで使う

アプリは1つの HTML ファイルでできているので、保存すればネットにつながっていなくても使えます。

1. [デモページ](https://pecology.github.io/BinaryViewer/) を開く
2. ページの何もない所を右クリックして「名前を付けて保存」（Ctrl+S）を選ぶ
3. 保存した HTML ファイルをブラウザで開く

保存したファイルと Web 版では、保存済みのパーサーや設定（localStorage）は共有されません。必要ならパーサー管理のエクスポート / インポートで移してください。

## ローカル開発

```bash
cd binary-viewer
npm install
npm run dev
```

## ビルド

```bash
npm run build
```

## ライセンス

MIT
