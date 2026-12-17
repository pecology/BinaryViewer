# CLAUDE.md

ブラウザ上でバイナリファイルの構造を可視化するツール。TypeScript + Vite 製で、ランタイム依存ライブラリはゼロ（YAMLパーサー等もすべて自前実装）。ビルド成果物は単一HTMLファイル。

## ディレクトリ構成

- アプリ本体は `binary-viewer/` 配下。npm コマンドはすべてこのディレクトリで実行する
- `.github/workflows/deploy.yml` — `main` への push で型チェック＋ビルドし GitHub Pages に公開
- `TODO.txt` — 未着手の改善案リスト
- `binary-viewer/docs/ksy-implementation-spec.md` — KSYパーサーの仕様と設計判断。KSY関連を変更する前に読むこと
- `docs/schema-spec.md` — 利用者向けのパーサー定義仕様書（AI にスキーマを書かせるときに渡す想定）。`docs/manual.md` は画面の説明書
- `binary-viewer/public/samples/*.ksy` — サンプルスキーマ
- `binary-viewer/tests/` — 単体テスト（unit）と画面の操作テスト（e2e）

## コマンド

```bash
cd binary-viewer
npm run dev      # 開発サーバー
npm run build    # tsc による型チェック + vite build（dist/index.html に単一HTMLを出力）
npm test         # 単体テスト（Vitest。tests/unit）
npm run test:e2e # 画面の操作テスト（Playwright。tests/e2e。ポート 5180 で開発サーバーを自動で立ち上げる）
npm run test:all # 両方
```

linter は無い。変更後は `npm run build` と `npm run test:all` が通ることを必ず確認する（CI も build・単体テスト・画面の操作テストを実行し、落ちたら Pages に公開しない）。

tsconfig は `strict` + `noUnusedLocals` / `noUnusedParameters` / `erasableSyntaxOnly` なので、未使用の変数・import や `enum` 等はビルドエラーになる。

## テスト

- `tests/unit/` — Vitest の単体テスト。Node で動かし、localStorage は `tests/unit/setup.ts` のメモリ上の簡易版（テストごとに空にする）
- `tests/e2e/` — Playwright の画面操作テスト（Chromium）。`helpers.ts` の `openApp` で保存済みスキーマを入れてから開く。構造ツリーの項目は `data-path`、Hex のセルは `data-offset` で指す
- `tests/fixtures/` — 共通のスキーマ（説明書のサンプルと同じセンサーログ）とデータ
- 不具合を直したら、その不具合で落ちるテストを足す（直す前に落ちること、直した後に通ることを確かめる）。機能を足したら、その使い方のテストを足す
- テストの道具は devDependencies だけで、ビルド結果（単一HTML）には入らない（「外部ライブラリは追加しない」はアプリ本体の話）

## アーキテクチャ

- `src/BinaryRange.ts` — 中心となるデータモデル。バイト範囲（`Uint8Array` のサブビュー）・名前・解釈型・子範囲を持つツリー。全パーサーはこれを返す
- `src/BinaryInterpretType.ts` — バイト列の解釈・表示方法（整数、文字列など）
- 組み込みパーサーは無い（パーサーはすべてユーザーが保存した KSY スキーマ。パーサー選択の「なし」は Hex だけ表示する）
- `src/ksy/` — KSY（Kaitai Struct 風）エンジン
  - `YamlParser.ts` 簡易YAMLパーサー / `KsySchema.ts` 型定義 / `DynamicParser.ts` スキーマ→`BinaryRange` ツリー変換（repeat, if 条件, 式評価, ユーザー定義型）/ `CsvSchema.ts` CSV⇔YAML 変換 / `primitives.ts` 基本型
- `src/storageKeys.ts` — localStorage のキー名（すべて `binary-viewer:` を付ける）と、古いキーからの移行。新しいキーは `storageKey()` で作る
- `src/ksyStorage.ts`, `src/extensionMapping.ts` — ユーザー定義スキーマと拡張子紐付けを localStorage に保存。エクスポートファイル（version 2）は設定も含む
- `src/columnResizer.ts` — 各列の幅をドラッグで変更する（`data-column` 属性のパネルが対象。幅は localStorage に保存）
- `src/schemaTree.ts` — スキーマ名を「-」で区切った階層ツリー（パーサー選択とパーサー管理の一覧で使う）
- `src/tooltip.ts` — 独自ツールチップ（標準の title より早く出す。構造ツリーと Hex テーブルの説明表示に使う）
- `src/toast.ts` — トースト（完了・エラーの通知。alert の代わりに使う。答えが必要な確認は confirm のまま）
- `src/hexTableFit.ts` — 列が狭いとき Hex テーブルの文字を小さくする（フォントで幅が変わるので CSS で見積もらず実測する）
- `src/arrayTable.ts` — 配列（`BinaryRange.isArray`）を表形式で見るモーダル。見えている行だけ描画する
- `src/main.ts` — UI 全体（約2300行）。`#app` に HTML テンプレートを innerHTML で流し込み、モジュールスコープの変数で状態を持つ。ファイル読込、Hexテーブル（ページング）、構造ツリー（`<details>` アコーディオン）、Hex編集→再パース、KSY管理モーダル、ダンプログ表示（仮想スクロール）を含む

処理の流れ: ファイル読込 → パーサー決定（組み込み / KSY / 拡張子紐付け）→ `BinaryRange` ツリー生成 → Hexテーブルと構造ツリーを描画 → 双方向ハイライト

## Git 運用

- **ユーザーに明示的に頼まれない限り、コミットしない。** タスクの最後の手順としても勝手にコミットせず、変更は未コミットのまま残して確認する
- コミットを頼まれたら `main` に直接コミットする（ブランチは作らない）
- push は頼まれたときだけ行う（`main` への push で GitHub Pages に自動デプロイされるため）

## コード修正後の報告

コードを修正したら、作業の最後に必ず次の3つを示す。

- **修正内容の説明**: 変更したファイルごとに、何を・なぜ変えたかを簡潔に説明する
- **diff の表示**: Claude デスクトップアプリでは差分ペイン（`show_pane` の `diff`、未コミット分は `diff_scope: "uncommitted"`）を開く。差分ペインが使えない環境では、`git diff` の該当部分を回答に載せる
- **ブラウザでの確認表示**: 内蔵ブラウザで開発サーバーを開き、改修ができたことが見て分かる状態にして表示する（該当のダイアログや画面を開く、改修した機能を使ったサンプルデータを表示する、など）。確認用に作ったスキーマやデータがあれば、それも伝える

## 改善案のメモ

作業中に気づいた改善案・バグの疑い・気になる挙動は、その場で直さないものでも `TODO.txt` の「Claude の気づき」セクションに `[ ] 内容` の形式で追記する（ファイルは CRLF）。既にある項目と重複しないか確認し、対応済みになったら `[x]` にする。

## 規約

- コメント・ドキュメントは日本語
- インデントは4スペース
- ファイル名・ログ等の外部由来文字列を HTML に埋め込むときは `escapeHtml` を通す
- 外部ライブラリは追加しない（単一HTML・依存ゼロの方針。テスト用の devDependencies は除く）
- KSY の機能を追加・変更したら `README.md` の KSY 説明と `docs/ksy-implementation-spec.md`、`docs/schema-spec.md` も更新する
- バージョンは `binary-viewer/package.json` の `version`（SemVer。リリース時に手で上げる）。コミットのハッシュと日付は `vite.config.ts` がビルド時に埋め込む
