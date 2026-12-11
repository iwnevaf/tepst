# 10. コーディング規約・命名規約・静的解析

- 状態: **承認**（iwnevaf 決定 / 2026-10-30 / 開発リポジトリ#1）。**決定** と書いた個別の項目は、すべて「iwnevaf 決定 / 2026-10-30 / 会話」。

> 規約は、できるだけ**ツールで機械的に強制する**。人やエージェントが覚えておく必要のある規約を減らすため。§5 の表は、各規約をどのツールで強制するかの対応表でもある。

## 1. 共通

### 1.1 ファイル

- 文字コードは UTF-8（BOM なし）、改行は LF。`.gitattributes` に `* text=auto eol=lf` を書き、Windows でも LF にする。
- `.editorconfig` でインデントを揃える: Rust は 4 スペース、それ以外（TS / JSON / YAML / Markdown / CSS）は 2 スペース。末尾に改行を入れ、行末の空白は消す。

### 1.2 言語

- ドキュメント・コメント・コミットメッセージは日本語、識別子は英語。
- 開発者向けのメッセージ（`TepstError` の `message`・ログ）は日本語。
- UI の文言はコードに直接書かず、必ず i18n のキーを通す。

### 1.3 コメント

- 「何をしているか」ではなく「なぜそうしているか」を書く。
- TODO は `TODO(#<Issue 番号>): 内容` の形にし、必ず Issue を付ける（Issue の無い TODO は lint で落とす）。
- コメントアウトしたコードを残さない。

### 1.4 文章（設計書・コメント・コミットメッセージ）

- 文体は常体（「〜する」「〜である」）にそろえる。Markdown は textlint で検査する。**決定**。
- 日本語と英数字のあいだには半角スペースを入れる（例: 「Rust エンジン」「Phase 0 で」）。textlint で強制する。**決定**。

### 1.5 用語集

エージェントや人によって同じものの呼び名が変わらないように、設計上の用語と識別子を固定する。新しい用語を作るときはこの表に追加する。

| 用語 | 識別子 | 意味 |
|---|---|---|
| 文書 | `Document` / `TepstDocument`（TS） | 保存の単位。独自 AST のルート |
| メタ情報 | `DocumentMeta` | 文書の題名・著者・作成日時など（`meta`） |
| 文書設定 | `DocumentSettings` | ページ・文字・見出し・テンプレート・プラグインの設定（`settings`）。アプリの設定とは別のもの |
| ブロック | `Block` / `BlockNode` | 段落・見出し・表などの縦に並ぶ要素。必ず `id` を持つ |
| リスト項目 | `ListItem` | 箇条書き・番号付きリストの 1 項目。ブロックを並べて持つ。`BlockNode` ではないが `id` を持つ |
| インライン | `Inline` / `InlineNode` | テキスト・インライン数式・リンクなど |
| マーク | `Mark` / `TextMark` | 太字・斜体など、テキストに付く装飾 |
| アセット | `Asset` | 文書が参照する画像などのファイル |
| `id` の生成器 | `IdSource` | ブロックの `id` を作るための時刻と乱数を渡すトレイト。実装は環境ごとに置く（05 §4.3） |
| 外部ツールの印 | `ExternalToolSigns` | ファイルを開いたときに見つけた、Tepst 以外のツールが書いた可能性の手がかり（05 §4.4） |
| セッション | `Session` / `EngineSession` | 文書を開いている間保持するコンパイル状態 |
| 世代番号 | `generation` | プレビューと裏の組版の要求の通し番号。古い結果を見分けるために使う |
| 数式の描画 | `MathEngine` / `MathRenderer`（TS） | 数式を 1 つ SVG にする。`MathRenderer` は差し替えられる契約（04 §3.2）、`MathEngine` は Rust の実装（03 §3.6） |
| 診断 | `Diagnostic` | コンパイルの警告・エラー |
| ソースマップ | `SourceMap` | Typst ソースの範囲 ↔ ノード ID |
| レイアウトマップ | `LayoutMap` | 組版結果の座標 ↔ ノード ID と位置（Phase 6） |
| Platform | `PlatformApi` | ファイル・ダイアログ・設定など、実行環境の差を隠す層 |
| エンジン | `EngineApi` | 変換とコンパイル |
| Action | `Action` / `ActionId` | アプリ全体の操作の単位。UI の部品は `AppApi.run(actionId)` で操作を依頼する（ADR-0007） |
| コマンド（Tiptap） | Tiptap の `commands` | エディタ内の編集操作。Action と区別する |
| AppApi | `AppApi` | UI の部品からロジックへの唯一の窓口（状態と Action） |
| ユーザー | — | Tepst を使って文書を作る人。画面・機能・設定の説明ではこの語を使う（経緯は §6）。OS の文脈では「OS のユーザー名」などの用語も使う |
| iwnevaf | — | このリポジトリの開発者の識別名。運用規則と決定の記録で使う（`iwnevaf 決定 / 日付 / 根拠`。経緯は §6） |
| 実行者 | — | 検証コマンドを実行する人。コマンドの引数や環境変数を指定する人にも使う（08 §5） |
| 開発リポジトリ | — | 開発に使う非公開のリポジトリ。Issue・PR・設計書の正本がある。公開する文書では、その Issue・PR を「（開発リポジトリ#N）」と書く（ADR-0013） |
| 公開リポジトリ | — | ソースのスナップショットと配布物を置く公開のリポジトリ（`iwnevaf/tepst`）。開発リポジトリから公開ツリーを写して作る（ADR-0013） |
| 公開ツリー | — | 開発リポジトリから、公開するファイルだけを選んで作った形（07 §4.4）。書き方の規約は §6 |
| 試作（S1〜S9） | — | 設計を決める前に、危ない点を確かめるために本体とは別に作る使い捨てのコード（開発リポジトリの `prototypes/`。公開しない）。番号は確かめる内容ごとに付ける（S1〜S4・S6 は 09 の Phase 0、S7〜S9 は ADR-0011）。S5 は WYSIWYG と本文の数式の描画で、エンジンをどこで動かすか（Q-10）を比べる試作で、未着手（09 の Phase 6） |
| エージェント向けの指示書 | — | AI のエージェントが作業の手順・運用として読む、公開しないファイル。公開する文書からは、ファイル名を書かずにこの語で触れる（§6） |

## 2. Rust

### 2.1 書式・構成

- edition 2024。`rustfmt.toml` は stable で使える設定だけにする（`max_width = 100`, `newline_style = "Unix"`, `use_field_init_shorthand = true`）。
- モジュールは `foo.rs` ＋ `foo/` の形にし、`mod.rs` は使わない。
- 単体テストは同じファイルの `#[cfg(test)] mod tests` に書く。crate をまたぐテストは `tests/` に置く。スナップショットは `insta` の既定の場所（`snapshots/`）に置く。
- `TepstError` は `tepst-model` に置き、他の crate はそれを使う（crate ごとに別のエラー型を作らない）。
- `use` は「std / core / alloc」「外部 crate」「自 crate（`crate::` / `super::`）」の 3 グループに分け、グループ間に空行を入れる（stable の rustfmt では強制できないので規約として守る）。**決定**。
- 公開範囲は、既定を非公開または `pub(crate)` にし、`pub` は crate の外から使うものだけにする。**決定**。
- テスト関数の名前は英語（識別子の規約どおり）。何を確かめるテストかは必要に応じて日本語のコメントで補う。**決定**。

### 2.2 命名

Rust の標準（RFC 430）に従う。そのうえで次を決める。

| 対象 | 規則 | 例 |
|---|---|---|
| 型・トレイト・enum のバリアント | UpperCamelCase。略語も 1 語として扱う | `PdfOptions`, `SvgPage`（`PDFOptions` にしない） |
| 関数・変数・モジュール・ファイル | snake_case | `export_pdf`, `source_map.rs` |
| 定数 | SCREAMING_SNAKE_CASE | `CURRENT_SCHEMA_VERSION` |
| コンストラクタ | `new`、引数違いは `with_*` / `from_*` | `Session::new` |
| 変換 | `as_*`（安い参照）/ `to_*`（コピー）/ `into_*`（所有権を移す） | `to_utf16_range` |
| getter | `get_` を付けない | `fn book(&self)` |
| 真偽値 | `is_*` / `has_*` / `can_*` | `is_display` |

### 2.3 禁止事項（clippy で強制）

- テスト以外での `unwrap()` / `expect()`（`clippy::unwrap_used`, `clippy::expect_used` を deny。テストでは許可）
- `dbg!` / `todo!` / `unimplemented!` / ライブラリ crate での `println!`
- `unsafe`（`tepst-model` / `tepst-convert` / `tepst-render` / `tepst-native` では `forbid`。napi / wasm-bindgen のマクロが生成するものは除く）
- 公開 API にドキュメントコメントが無いもの（ライブラリ crate で `missing_docs` を warn）
- `clippy::pedantic` を有効にする。合わないルールだけ `[workspace.lints.clippy]` で個別に無効にし、無効にした理由を設定ファイルのコメントに書く。**決定**。

### 2.4 serde

- 構造体は `#[serde(rename_all = "camelCase")]`。文書の型には `#[serde(deny_unknown_fields)]` を付け、知らないフィールドはエラーにする（知らない**ノード**は `Unknown` で保持する。05 §2.1）。
- enum は `#[serde(tag = "type", rename_all = "camelCase")]`。複数語のフィールドを持つバリアントがあるときは `rename_all_fields = "camelCase"` も付ける。`ErrorDetail` は例外で `#[serde(untagged)]` にする（[03 §4](03_rust_engine.md)）。データを持たない値だけの enum（`MathSyntax` など）は `tag` を付けない。
- `Option` のフィールドを TS の `?:` にするときは、`skip_serializing_if = "Option::is_none"` と `ts(optional)` の両方を付ける。
- エラーコードは SCREAMING_SNAKE_CASE（`INVALID_DOCUMENT`）。

## 3. TypeScript

### 3.1 書式・設定

- Prettier: シングルクォート（`singleQuote: true`）、セミコロンなし（`semi: false`）、末尾カンマあり（`trailingComma: "all"`）。**決定**（iwnevaf の好み。旧版と同じ）。
- 1 行の文字数は 120（`printWidth: 120`）。**決定**。
- アロー関数の引数は常に括弧で囲む（`(x) => …`。Prettier の `arrowParens: "always"`、既定値）。**決定**。
- tsconfig: `strict` に加えて `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax` を有効にする。ESM のみ。
- **default export は使わず**、名前付き export だけにする（UI フレームワークやツールの設定ファイルがどうしても要求する場合だけ、理由を書いて例外にする）。**決定**。パッケージの入口（`index.ts`）以外で re-export 用のファイルを作らない。

### 3.1.1 関数の書き方

関数は**アロー関数で書く**。**決定**。

```ts
export const toUtf16Range = (text: string, range: ByteRange): Utf16Range => {
  // ...
}
```

- `function` 宣言は使わない（ESLint の `func-style: ["error", "expression"]` と `prefer-arrow-callback` で強制する）。
- 例外: ジェネレーター関数（アロー関数では書けない）、関数のオーバーロード宣言、クラスのメソッド。
  - ジェネレーター関数も `function` 宣言にはせず、`const gen = function* () {}` の形の関数式で書く（`func-style: ["error", "expression"]` に合わせる）。
- アロー関数は巻き上げ（hoisting）されないので、使う前に定義する。
- export する関数は戻り値の型を必ず書く（`@typescript-eslint/explicit-module-boundary-types`）。内部の関数は推論に任せてよい。**決定**。

### 3.1.2 書き方の決まり

いずれも **決定**。

| 項目 | 規則 | 強制 |
|---|---|---|
| 非同期 | `async` / `await` に統一し、`.then()` の連鎖は書かない | ESLint（`promise/prefer-await-to-then`） |
| クラス | 状態を持つもの（`EngineSession` の実装など）だけクラスにする。それ以外は関数とオブジェクトで書く | レビュー |
| 繰り返し | 変換は `map` / `filter` など、副作用のある繰り返しは `for…of`。`forEach` は使わない | ESLint（`unicorn/no-for-each`。eslint-plugin-unicorn v79 で `no-array-for-each` から改名された） |
| 不変性 | 変数は `const` を基本にする。公開する型のプロパティは `readonly` にする | ESLint（`prefer-const`）・レビュー |
| 等値比較 | `===` を使う。`null` と `undefined` をまとめて判定する `== null` だけは許す | ESLint（`eqeqeq: ["error", "smart"]`） |
| 三項演算子 | 入れ子にしない。分岐が増えるときは早期 return で書く | ESLint（`no-nested-ternary`） |
| import の並び | 自動で整列する。型だけの import は `import type`（`verbatimModuleSyntax` で強制） | ESLint（`import-x/order`） |
| パッケージ内の import | 相対パスで書く（`@/…` などのエイリアスは作らない）。パッケージをまたぐときはパッケージ名（`@tepst/platform`） | レビュー |
| エラー処理 | 内部でも `throw` で統一する。Result 型のライブラリは入れない。境界では `{ code, message, detail? }` で reject する（§3.3） | レビュー |
| テスト名 | `it('…')` / `describe('…')` の説明は日本語で書く | レビュー |

### 3.2 命名

| 対象 | 規則 | 例 |
|---|---|---|
| 型・interface・クラス | PascalCase。`I` 接頭辞は付けない。略語は 1 語として扱う | `PreviewResult`, `PdfOptions` |
| 関数・変数・プロパティ | camelCase。略語も 1 語として扱う | `exportPdf`, `nodeId`（`nodeID` にしない） |
| 定数 | モジュールの最上位で変わらない値だけ UPPER_SNAKE_CASE | `DEFAULT_ZOOM` |
| 真偽値 | `is` / `has` / `can` / `should` で始める | `isComposing` |
| イベント | コールバックを受け取る側は `onXxx`、処理する関数は `handleXxx` | `onBeforeClose` |
| 非同期関数 | `Async` などの接尾辞を付けない | `openDocument()` |
| モジュールのファイル | kebab-case | `platform-api.ts`, `tiptap-adapter.ts` |
| コンポーネントのファイル | Vue の単一ファイルコンポーネントは PascalCase（Vue 公式スタイルガイドに従う）。`packages/ui` の部品は `Tepst` を頭に付ける（部品ライブラリの部品・HTML の要素と区別するため。`TButton` のような 1 文字の接頭辞は型の名前が StrictPascalCase に合わない） | `ExportDialog.vue`, `BoldButton.vue`, `TepstButton.vue`（packages/ui） |
| テスト | 対象と同じ場所に `*.test.ts` | `escape.test.ts` |
| パッケージ名 | `@tepst/<ディレクトリ名>` | `@tepst/editor-core`, `@tepst/app-tauri` |

### 3.3 型の書き方

- TS の `enum` は使わず、文字列リテラルの union にする（ts-rs が生成する型と揃えるため）。
- 公開 API のオブジェクトの形は `interface`、union や関数型は `type` で書く。**決定**。
- 省略できる値は `undefined`（`?:`）で表す。`null` は「キャンセルされた」「見つからない」を表す戻り値にだけ使う（例: `openDocument(): Promise<OpenedFile | null>`）。
- エラーは `{ code, message, detail? }` の形で reject し、受け取る側は型ガード `isTepstError()` で判定する。

## 4. 境界・その他の命名

| 対象 | 規則 | 例 |
|---|---|---|
| JSON のフィールド・enum の値 | camelCase。例外は数式の `syntax` の値で、`latex-gui` はハイフンを使う（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#4） | `schemaVersion`, `"bulletList"` |
| エラーコード | SCREAMING_SNAKE_CASE | `UNSUPPORTED_SCHEMA` |
| Tauri command | snake_case（`<対象>_<操作>`） | `engine_export_pdf` |
| Action の ID（メニュー・コマンドパレット・ショートカット・ボタン。ADR-0007） | `<分類>.<操作>`（camelCase） | `file.save`, `insert.inlineMath`, `view.zoomIn` |
| プラグイン ID | kebab-case | `theorem-box` |
| プラグインの Action の ID | `ext.<プラグイン ID>.<操作>` | `ext.theorem-box.insert` |
| i18n のキー | `<分類>.<名前>`（camelCase）。エラーは `error.<エラーコード>`（未定義のエラーコードは `error.INTERNAL` にフォールバックする。エージェント決定 / 2026-10-30 / PR 開発リポジトリ#54） | `menu.file.save`, `error.INVALID_DOCUMENT` |
| CSS 変数 | `--tepst-<分類>-<名前>`。デザイントークンは MD3 の system token に合わせて `--tepst-sys-<分類>-<名前>`（ADR-0007） | `--tepst-sys-color-surface`, `--tepst-sys-shape-corner-small` |
| 設計書 | `NN_snake_case.md` / ADR は `NNNN-kebab-case.md` | `10_conventions.md` |

## 5. 静的解析・自動チェック

### 5.1 ツール

| ツール | 対象 | 強制する規約 |
|---|---|---|
| rustfmt | Rust | 書式（§2.1） |
| clippy（`[workspace.lints]` で一括設定。`pedantic` 有効） | Rust | 禁止事項（§2.3）。`-D warnings` |
| cargo-deny（設定は `deny.toml`） | Rust の依存 | ライセンスの許可リスト（MIT / Apache-2.0 / BSD / 0BSD / ISC / Zlib / Unicode。MPL-2.0 は tauri の依存の crate だけ個別に許す。iwnevaf 決定 / 2026-11-01 / 会話）・脆弱性（影響しないものは理由を書いて `ignore` に足す。今の `ignore` は iwnevaf 決定 / 2026-11-01 / 会話）・取得元（crates.io のみ）。同じ crate の重複は、typst・tauri の依存で避けられないので警告に留める。保守されていない crate は直接の依存だけを失敗にする（推移的な依存の勧告は表示もされない） |
| cargo-machete | Rust の依存 | 使っていない依存 |
| `cargo build --target wasm32-unknown-unknown` | エンジン crates | WASM 互換（02 §8 の 1） |
| Prettier | TS / JSON / YAML / CSS | 書式（§3.1）。Markdown は対象にしない（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#38） |
| ESLint（flat config ＋ typescript-eslint の `strict-type-checked`） | TS | `any` 禁止・型安全・命名（`@typescript-eslint/naming-convention`）・TODO の形（§1.3）・アロー関数（§3.1.1）・default export 禁止（`import-x/no-default-export`）・§3.1.2 の各ルール |
| ESLint の `no-restricted-imports`（パッケージごとの設定） | TS | `packages/app` から `@tauri-apps/*`・`electron`・WASM・`@tepst/editor-core`・`@tepst/platform`・Tiptap・部品ライブラリを import しない（02 §8 の 3・ADR-0007）、`packages/editor-core`・`packages/app-core` から React / Vue・部品ライブラリを import しない（02 §8 の 4）、`packages/ui` から `@tepst/app-core` などのロジックを import しない |
| ESLint の `vue/no-restricted-html-elements` と `tepst/vue-no-raw-control-variants`（`packages/ui`・`packages/app` の `.vue` のテンプレート。開発リポジトリ#368） | Vue | テンプレートに生の `<input>` `<textarea>` `<select>` `<button>` `<dialog>` を書かない（操作できる要素は部品ライブラリの部品で作る。ADR-0007）。大文字を混ぜたタグ（`<bUtToN>`）と、`is` が文字列の定数の `<component>`（`:is="'button'"`）も止める（import した部品・`components` に登録した部品に当たる名前の `<Button>` などは、部品として描画されるので止めない）。`<script>` や `.ts` の描画関数（`h('button')`）は対象外。例外は理由つきの disable コメント |
| pnpm の厳格な依存解決 | TS | `package.json` に書いていないパッケージは import できない。レイヤの依存の向き（02 §2）は各パッケージの `dependencies` で制御する |
| `tsc --noEmit`（`.vue` を持つ `packages/ui`・`packages/app` は `vue-tsc --noEmit`） | TS | 型検査（パッケージごと） |
| knip（設定は `knip.jsonc`。試作は対象外） | TS | 使っていないファイル・export・依存 |
| markdownlint-cli2（設定は `.markdownlint-cli2.jsonc`） | リポジトリの Markdown | Markdown の書式。行の長さ（MD013）・HTML（MD033）・表の桁揃え（MD060）・続けて書いたアラートのあいだの空行（MD028）は見ない。同じ見出しは兄弟のあいだだけを禁じる（MD024） |
| textlint（`no-mix-dearu-desumasu`・`ja-space-between-half-and-full-width`。設定は `.textlintrc.yml`、`pnpm lint:docs`） | リポジトリの Markdown（設計書・README など。除外は `.textlintignore`。ディレクトリは末尾を `/**` で書く。`/` だけでは node-glob の ignore がディレクトリの中を除外しない。OS によらない。開発リポジトリ#481） | 文体の統一・日本語と英数字のあいだの空白（§1.4）。文体は引用（`>`）の中を検査できない |
| lychee（オフラインモード。設定は `lychee.toml`） | リポジトリの Markdown | リンク切れ（相対リンク・アンカー） |
| typos（設定は `_typos.toml`） | 全体 | 英語の綴りの誤り（識別子・コメント中の英語）。誤りではない語は理由を書いて `extend-words` に足す |
| commitlint（`@commitlint/config-conventional`。設定は `.commitlintrc.yml`） | コミット | Conventional Commits の形式。件名は日本語なので大文字・小文字（subject-case）は見ない。本文・トレーラーの行の長さは見ない |
| gitleaks（既定の規則） | 全体 | 秘密情報（トークン・署名鍵）の混入 |
| Renovate（設定は `renovate.json5`） | 依存 | 依存の更新 PR を自動で作る（マージは iwnevaf）。メジャー以外はまとめて週 1 回。07 §1 の表に版を書いているツール（typos・lychee・cargo-deny・cargo-machete・wasm-pack・gitleaks）は追わないので、手で上げる |

### 5.2 いつ実行するか

| タイミング | 内容 |
|---|---|
| コミット前（lefthook。設定は `lefthook.yml`。`pnpm install` の `prepare` で Git のフックに入る。Windows では Git for Windows の sh で動き、`pnpm` が PATH に要る（07 §1）。2026-11-01 に確認。typos・gitleaks が入っているときの検査と rustfmt は Windows で未確認） | ステージしたファイルの書式・lint（Prettier・ESLint・markdownlint・textlint・typos）、gitleaks、コミットメッセージの commitlint。`.rs` を変えたときは rustfmt でワークスペース全体を検査する。検査するのはステージした内容ではなく作業ツリーのファイル（gitleaks を除く）。検査だけで、ファイルは書き換えない。typos・gitleaks が入っていなければ省略する（CI で検査する） |
| `pnpm lint` | npm で入るもの（ESLint・Prettier・textlint・markdownlint・knip）。エージェントは PR の前に実行する |
| `pnpm lint:extra` | npm に無いもの（typos・lychee・cargo-deny・cargo-machete）。事前に入れておく（07 §1）。エージェントは PR の前に実行する |
| `pnpm verify:local` | CI の必須チェックと同じ一式（`lint:extra` の lychee は追跡している Markdown に絞る。08 §5）。エージェントは PR の前に実行し、結果を PR 本文に貼る。範囲は変更範囲に応じて選ぶ（`--changed`・`pnpm verify:<範囲>`。08 §5.3） |
| CI | 停止中（2026-11-10。07 §3）。検証は `pnpm verify:local` が正本。PR では変更範囲の工程を、`main` では全部（`pnpm verify:full`）を実行する（08 §5.3。ADR-0012。提案中）。PR の検証で 1 つでも失敗した PR はマージしない |

### 5.3 ルールの例外

- lint のルールを無効にするときは、その行に理由を書く（Rust: `#[allow(clippy::xxx, reason = "...")]`、TS: `// eslint-disable-next-line xxx -- 理由`、Vue のテンプレート: `<!-- eslint-disable-next-line xxx -- 理由 -->`）。理由の無い無効化（区切りの `--` の後ろが空のものを含む）と、使われていない無効化は lint で落とす（テンプレートと、`.vue` の最上位の HTML のコメントは、`tepst/vue-template-disable-description` と `vue/comment-directive` の `reportUnusedDisableDirectives` で検査する。理由の無い一括の disable がその報告まで抑止しないよう、`eslint.config.js` で eslint-plugin-vue のプロセッサーを包んでいる。テストは `scripts/eslint-config.test.ts`。開発リポジトリ#368）。
- 設定ファイルでルールそのものを緩めるときは、iwnevaf の確認を取る。

## 6. 公開する文書の書き方

公開リポジトリには、開発リポジトリのファイルの一部を、公開ツリー（07 §4.4）として写して出す（[ADR-0013](adr/0013-public-release-repository.md)）。公開ツリーに入るファイルには、個人の情報と、開発リポジトリだけで通じる情報を書かない（iwnevaf 決定 / 2026-12-05 / 会話、開発リポジトリ#565）。

- **過去の用語:** 従来は Tepst を使う人を「利用者」と呼んでいた（iwnevaf の指示 / 2026-11-22 / 会話、開発リポジトリ#354）。用語整理で「ユーザー」に改め、開発者は運用規則と決定の記録で iwnevaf と呼ぶことにした（iwnevaf 決定 / 2026-12-10 / 会話、開発リポジトリ#608）。この用語整理より前の Issue・PR・コミットでは、「ユーザー」が iwnevaf を、「利用者」が Tepst を使う人を指すことがある。
- **対象:** 公開する範囲（公開の許可リストに当たるファイル）のすべて。設計書・ADR だけでなく、ソースのコメント・設定ファイル・テストのデータも含む。どのファイルが公開されるかは、`pnpm publish:tree` で作った公開ツリーで確かめる。
- **書かないもの:**
  - ローカルのパス・OS のユーザー名（例: Windows のユーザーのフォルダ）。テストのデータのパスは、`/repo/...` のような架空のものにする。
  - 本名・メールアドレス。名義は `iwnevaf` にする（07 §5）。
  - 公開しないファイルへの参照。エージェント向けの指示書・エージェントへの依頼文・エージェントの導入記録・試作（`prototypes/`）など。エージェント向けの指示書・依頼文・導入記録は、ファイル名・節番号・リンクを書かず、「エージェント向けの指示書」のように一般的な言い方にする。試作は、リンクにせず「開発リポジトリの `prototypes/s2-ime/`」のように、開発リポジトリにあると分かる形でパスを示してよい。コードのコメントから設計の規則を参照するときは、公開する設計書（例: 02 §8 の守るルール）を指す。
  - 開発リポジトリの、Issue・PR 以外の URL（`/blob/…`・`/tree/…`・`/pull/N/files` など）。公開のときに変換されず、公開リポジトリの読者には開けない。
  - 旧版のリポジトリ・旧版のソースの場所・旧版の保存形式（ADR-0013 の D5）。決定の記録として旧版に触れている記述は残してよいが、旧版への言及を新しく足さない。
  - エージェントの運用の詳細（ラベルの使い分け・モデルごとの担当・作業ツリーの置き場所などの手順）と、個人を特定できるローカルの環境（パス・マシン名・アカウント名）。これらは公開しないファイル（エージェント向けの指示書など）に書く。設計書から触れるときは「エージェントは〜する」のように一般的に書き、ツールやモデルの名前を出さない（ファイルの先頭の `初版:` の行と、決定の記録の書式は除く）。確認に使った OS・ディストリビューション・ソフトの版の記録（例: 「CachyOS / KDE / Wayland で確認した」）は、個人を特定しないので書いてよい。
- **書いてよいもの:** 開発リポジトリの Issue・PR の `#N` と、その URL（`/issues/N`・`/pull/N`）。Markdown（`fixtures/` を除く）では、素の `#N` と URL の両方が、公開のときに「（開発リポジトリ#N）」に変わる（07 §4.4。ADR-0013 の D6・D13）。Markdown 以外のファイル（ソースのコメント・設定）では URL だけが変わり、素の `#N` はそのまま残る（公開リポジトリでは、開発リポジトリの番号だと分からない）。コメントの `#N` は、開発の記録として残してよい。ただし、リンクの文字は `#N` か URL だけにする（`[Issue #N](…)` のように文字を足すと、`#N` が残る）。ほかのリポジトリの Issue は `typst#3206` のようにリポジトリ名を付けて書く。
- **検査:** 機械的な検査は `pnpm check:privacy`（`privacy` の工程。08 §5.2）で、公開ツリーを NG ワードの一覧で調べる。一覧に無い語（新しい種類の個人の情報・運用の記述など）は、この規約とレビューで止める。一覧の `allow:`（数えない文字列）はすべてのファイルに効くので、`allow:` に当たる形で書いた文も、レビューで確かめる。
