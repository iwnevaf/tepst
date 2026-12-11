# ADR-0007: UI とロジックの分離（AppApi と UI 部品層）

- 状態: **承認**（方針は iwnevaf 決定 / 2026-10-30 / 会話。パッケージ構成と API の形はこの ADR の提案で、Phase 0 の雛形づくりで見直してよい）
- 日付: 2026-10-30

## 背景

- 将来、UI の部品ライブラリ（コンポーネントライブラリ）を替えたくなる可能性がある。部品ライブラリへの依存が画面のあちこちに散らばっていると、差し替えが大きな作業になる。
- UI は当面 Material Design に準拠して作るが、書き方の自由度は高く保ちたい。
- 将来モバイル版を作るときは UI を作り直すが、ロジックは流用したい（[02 §7](../02_architecture.md)）。
- フロントエンドの中だけで完結する操作（ズーム・パネルの開閉・ダイアログの表示など）も、ロジックが画面の部品の中に書かれていると、部品を替えるたびに書き直しになる。

## 決定

フロントエンドを 3 層に分け、**画面の部品は API（`AppApi`）を通してだけロジックとやり取りする**。

```mermaid
graph TD
    Screens["packages/app<br/>画面（部品を組み合わせる）"]
    UiKit["packages/ui<br/>UI 部品（Material Design 準拠）<br/>部品ライブラリを使うのはここだけ"]
    AppCore["packages/app-core<br/>AppApi（状態とコマンド）<br/>UI フレームワーク・部品ライブラリに依存しない"]
    EditorCore["packages/editor-core"]
    Platform["packages/platform"]

    Screens --> UiKit
    Screens -->|"AppApi だけ"| AppCore
    AppCore --> EditorCore
    AppCore --> Platform
```

| 層 | パッケージ | 内容 | 依存してよい先 |
|---|---|---|---|
| ロジック | `packages/app-core` | アプリ全体の状態（`AppState`）・Action・`AppApi` の実装。フロントで完結する操作も含めて、すべての操作をここに書く | editor-core, platform |
| UI 部品 | `packages/ui` | ボタン・ダイアログ・メニュー・入力欄などの部品。**自前の props の型**を定義し、中身を部品ライブラリで実装する | UI フレームワーク, 部品ライブラリ |
| 画面 | `packages/app` | `@tepst/ui` の部品を組み合わせて画面を作り、`AppApi` を呼ぶ | app-core（`AppApi` と型）, ui, UI フレームワーク |

### AppApi の形（案）

```ts
/** UI から見えるアプリの状態と操作。UI フレームワークに依存しない */
export interface AppApi {
  /** 状態。UI フレームワーク側のアダプタ（React の useSyncExternalStore、Vue の shallowRef など）から購読する */
  readonly state: ReadableStore<AppState>
  /** 操作はすべて Action の ID で実行する（ボタン・メニュー・ショートカット・コマンドパレットが共通で使う） */
  run: <K extends ActionId>(id: K, ...args: ActionArgs<K>) => Promise<void>
  /** Action の表示名（i18n キー）・ショートカット・いま実行できるか */
  describe: (id: ActionId) => ActionInfo
  /** エディタ本体（Tiptap の DOM）を画面の要素に取り付ける */
  mountEditor: (element: HTMLElement) => Unsubscribe
}

export interface ReadableStore<T> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => Unsubscribe
}
```

- `mountEditor` は （開発リポジトリ#111） で実装した（[04 §1.1](../04_frontend.md)）。
- `AppApi` は `apps/*` が `createAppApi(platform, engine)` で作り、`packages/app` の `bootstrap(app, target)` に渡す。`packages/app` は `PlatformApi`・`EngineApi` を受け取らない（エージェント決定 / 2026-10-31 / PR 開発リポジトリ#58）。Phase 0 の実装の範囲は [04 §1.1](../04_frontend.md)。
- ダイアログを開いているか、ズーム倍率、パネルの開閉なども `AppState` に持つ。部品は状態を表示し、操作を `run` で依頼するだけにする（例: 「ズーム」ボタンは `run('view.zoomIn')` を呼ぶ）。
- Action の ID は 10 §4 の規則（`<分類>.<操作>`）に従う。プラグインの Action（`ext.<plugin-id>.<操作>`）も同じ仕組みに載せる。

### 命名: Action

アプリ全体の操作の単位を **Action** と呼ぶ（旧版と同じ呼び名）。「Command」にしないのは、`packages/editor-core` が使う Tiptap に `editor.commands`（エディタ内の編集操作）があり、取り違えやすいため。Tiptap の command はエディタ内の編集操作だけに使い、Action はその Tiptap command を呼ぶこともある（例: `edit.toggleBold` → Tiptap の `toggleBold()`）。

- UI フレームワークとのつなぎ（React のフック、Vue の composable）は `packages/app` に小さく置く。

### UI 部品と Material Design

- `packages/ui` の部品は、部品ライブラリの props をそのまま公開せず、Tepst で必要な分だけの props を自前で定義する。部品ライブラリを替えるときは `packages/ui` の中身だけを書き直す。
- 見た目は Material Design 3 の考え方（色の役割・タイポグラフィ・形・高さ）に沿ったデザイントークンを CSS 変数で定義する（`--tepst-sys-color-primary` など）。部品ライブラリのテーマ機能は、このトークンから設定する。
- **書き方の自由度を残す**: 部品ライブラリに無い部品や、Material Design から外れた表現が必要なときは、トークンを使って `packages/ui` に自前の部品を作ってよい。部品ライブラリは「実装の手段」であって、使える部品をそれだけに限らない。
- 部品ライブラリの具体名は、UI フレームワーク（ADR-0002 / Q-01）が決まってから選ぶ。保守状況（更新が続いているか）・Material Design 3 への対応度・アクセシビリティ・テーマの柔軟さを比べる。

### 操作できる要素は部品ライブラリの部品で作る

アプリ内の見た目と操作の統一感のため、UI は部品ライブラリ（Vuetify）の部品の集合体として作る（方針はエージェント案 / 2026-11-23 / 開発リポジトリ#363。マージで確定）。

1. **操作できる要素は、部品ライブラリの部品で作る。** 対象は、テキスト入力・複数行入力・選択・スイッチ・チェック・ラジオ・ボタン・メニュー・リスト（選択肢の列）・ダイアログ・ツールチップ・スナックバーである。生の `<input>` `<textarea>` `<select>` `<button>` `<dialog>` を、`packages/app` にも `packages/ui` の部品の中にも書かない。
2. **許す生の HTML**: 意味づけ・配置の要素（`section` `header` `footer` `form` `h1`〜`h6` `p` `div` `span`）、読むだけの静的な文言の並び（`ul` / `li`。通知のように読むだけの列は `ul` でよく、選択・実行の対象になる列は 1 のとおり `VList` で作る）、画像として表示するもの（プレビューの SVG の `<img>`。ページ内部の ID をページごとに隔離するため）、エディタの本文（Tiptap の contenteditable）、表示だけの `kbd`。見た目はデザイントークンで整える。
3. **部品ライブラリに当たる部品が無い、または必要な挙動を満たせない場合**は、上の「書き方の自由度」に従って `packages/ui` に自前の部品を作ってよい。生の要素を使う理由をコメントに書く。今の例は、`TepstToolbarGroup`（`role="group"` の `div`。当たる部品が無い）と `TepstToast`（`VSnackbar` を使わない。aria-live の読み上げと F8 のフォーカス移動が独自の仕様のため。`div` / `ul` / `li` だけで作り、閉じるボタンは `TepstButton`）である。どちらも、1 の禁止の要素は使っておらず、この例外の理由は「当たる部品を使わない」ことにある。
4. 部品ライブラリの内側の入力要素に、フォーカスの固定や IME の処理が要るときは、`TepstTextField` が （開発リポジトリ#325）（PR 開発リポジトリ#362）で行ったように、Vuetify の部品の `inputAttrs` と、内側の要素を公開する口（`inputElement`）で扱う。生の要素には戻さない。

### 強制のしかた

- ESLint の `no-restricted-imports` で、部品ライブラリの import を `packages/ui` の中だけに限る。
- ESLint の `vue/no-restricted-html-elements`（と、大文字を混ぜたタグ・`is` が文字列の定数の `<component>` を見る `tepst/vue-no-raw-control-variants`）で、生の入力要素（上の 1）を `packages/ui`・`packages/app` のテンプレートで禁止する（開発リポジトリ#368）。例外は、理由つきの disable コメントにする（理由の無いものは lint で落とす。10 §5.3）。
- `packages/app` から `@tepst/editor-core`・`@tepst/platform`・Tiptap を直接 import しない（`AppApi` を通す）。
- 各パッケージの `package.json` の `dependencies` にも、許可した依存だけを書く（pnpm の厳格な依存解決で、書いていないものは import できない）。

## 理由

- 部品ライブラリへの依存を `packages/ui` に閉じ込めれば、差し替えの範囲がそこだけになる。
- 操作をすべて `AppApi` の Action にすると、ボタン・メニュー・ショートカット・コマンドパレット・プラグインが同じ操作を共有でき、UI を作り直すモバイル版でも `app-core` を流用できる。
- ロジックが DOM や部品から離れるので、`app-core` を UI なしで単体テストできる。

## 結果として生じること

- パッケージが 2 つ増える（`packages/app-core`・`packages/ui`）。小さな操作でも、Action の定義 → 部品からの呼び出し、という手順が必要になる。
- 部品ライブラリの便利な機能（props）を、自前の props として定義し直す手間がかかる。
- 02・04・08・10 とエージェント向けの指示書のディレクトリ構成・依存のルールを、この ADR に合わせて更新する。
