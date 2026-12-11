# ADR-0002: UI フレームワークの選定

- 状態: **承認**（B. Vue 3 + TypeScript、UI 部品ライブラリは Vuetify 4。iwnevaf 決定 / 2026-10-30 / 会話、開発リポジトリ#2）
- 日付: 2026-10-30

## 背景

旧版は Vue 3 + PrimeVue + Tiptap を使っていた。作り直しなので乗り換えに追加のコストはかからない。今後の機能（数式 GUI・プラグイン・Git 差分表示・WYSIWYG）も含めて選びたい。

## 選択肢

| 観点 | A. React + TypeScript | B. Vue 3 + TypeScript |
|---|---|---|
| Tiptap との相性 | ◎ 公式の React 対応が最も充実。Tiptap の新しい UI コンポーネントやテンプレートは React 向けが先に出る | ○ 公式の Vue 3 対応があり、基本機能は十分 |
| 複雑なエディタ UI の実績 | ◎ 大規模エディタ（Notion 系・Lexical・BlockNote など）のノウハウが多い | ○ 実績はあるが情報は少なめ |
| プラグイン作者にとっての扱いやすさ | ◎ 利用している開発者が多く、外部の開発者が参加しやすい | ○ |
| UI 部品 | ◎ Radix / shadcn/ui / React Aria など、アクセシビリティに配慮した部品が豊富 | ○ PrimeVue（旧版で使用済み）, Reka UI |
| 差分表示・仮想スクロール | ◎ ライブラリの選択肢が多い | ○ |
| 学習・移行コスト | △ 旧版の知見はそのまま使えない | ◎ 旧版の知見がそのまま使える |
| 書きやすさ・状態管理 | ○ フックの規約に注意が必要 | ◎ リアクティブで直感的に書ける |
| 実行時の軽さ | ○ | ◎ わずかに軽い（実用上の差は小さい） |

## 再検討（状態管理と Material Design 3）

当初は A を推奨していたが、次の 2 点を比べ直した結果、B を採ることにした。

1. **A の利点の多くが、この設計では効かない。**
   - NodeView は DOM を直接扱う（[04 §4.3](../04_frontend.md)）、UI は自前の `packages/ui` を使うので、Tiptap の React 向け UI 部品・テンプレートはほとんど使わない。
   - プラグインの UI は隔離して動かし、`plugin-api` の限られた API だけを渡す（[06 §3](../06_extensibility.md)）。プラグイン作者は React も Vue も書かない。
   - 差分表示・仮想スクロールの主な候補（TanStack Virtual・CodeMirror の merge view など）は、UI フレームワークに依存しないか Vue にも対応している。
   - 残る利点は、外部の開発者や AI によるコード生成で React の事例がやや多いことくらいである。
2. **状態管理と Material Design 3 は B が有利。**
   - 状態の購読は `computed` で書け、依存の追跡も自動で行われる。React のように selector の分け方や比較関数に気を配る必要がほとんど無い。旧版でも「文書の状態を読み取り専用で受け取り、`computed` で表示する」形が書きやすかった（iwnevaf の証言）。
   - 部品ライブラリを比べると、MD3 に正式に対応しているのは Vuetify 4 だけである（下表）。

| FW | 部品ライブラリ | Material Design への対応（2026-10 時点） |
|---|---|---|
| Vue | **Vuetify 4** | MD3 を採用している（v4 で全面的に移行） |
| Vue | PrimeVue 4（旧版で使用） | Material プリセットは MD2 準拠。デザイントークンの仕組みは柔軟 |
| React | MUI（Material UI） | 部品は MD2。MD3 は v9 以降の予定で、まだ出ていない |
| 両方 | Reka UI / Base UI / React Aria（ヘッドレス） | 見た目は持たない。MD3 の見た目はすべて自前で作る |

## 決定

- **UI フレームワーク: B. Vue 3 + TypeScript**（確定）。
- **UI 部品ライブラリ: Vuetify 4**（決定。ただし後から差し替える可能性がある）。差し替えの範囲を `packages/ui` の中だけに抑える仕組みは [ADR-0007](0007-ui-logic-separation.md) のとおり。

### 状態管理の方針

- アプリ全体の状態は `packages/app-core` の `AppApi.state` だけが持つ（[ADR-0007](0007-ui-logic-separation.md)）。**Pinia などの状態管理ライブラリは使わない**（状態が二重になるため）。
- `packages/app` に、`AppApi.state` を購読して `shallowRef` に写す composable（`useAppState()`）を 1 つだけ置く。アプリ全体で 1 つの `shallowRef` を `provide` し、部品はそれを `inject` する。
- 部品は `computed` で必要な部分を取り出して表示し、操作は `AppApi.run()` だけで依頼する。状態を直接書き換えない。`AppState` を `reactive()` で包み直さない（型を `Readonly` にし、lint でも止める）。
- 入力途中の文字列やホバーなど、部品の中だけで完結する一時的な状態は、部品の中の `ref` に持ってよい。

```ts
// packages/app（つなぎの例）
const useAppState = (): Readonly<ShallowRef<AppState>> => {
  const app = useAppApi()
  const state = shallowRef(app.state.getSnapshot())
  const off = app.state.subscribe(() => { state.value = app.state.getSnapshot() })
  onScopeDispose(off)
  return state
}
```

### テーマ

- デザイントークン（`--tepst-sys-*`、[ADR-0007](0007-ui-logic-separation.md)）を正とし、Vuetify の theme の設定はトークンの定義から作る。トークンの色は Material Theme Builder / `material-color-utilities` で基調色から作れる。
- Vuetify 4 は 2026 年に出たメジャー版で、v3 からクラス名などが破壊的に変わっている。調べるときは v3 の情報と混ざらないように注意する。

## 結果

- 旧版（Vue 3 + PrimeVue + Tiptap）の知見をそのまま使える。
- React 向けの部品・事例は使えない。必要になった部品は、トークンを使って `packages/ui` に自作する。
- i18n ライブラリは vue-i18n を使う（エージェント決定 / 2026-10-31 / PR 開発リポジトリ#58。[04 §7](../04_frontend.md)）。
