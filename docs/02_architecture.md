# 02. アーキテクチャ

## 1. 全体像

```mermaid
graph TD
    subgraph UI["packages/app（UI フレームワーク: ADR-0002）"]
        Shell["画面シェル<br/>メニュー・ツールバー・ダイアログ"]
        ModeSwitch["エディタモード切替"]
        StructuredEditor["構造化エディタ（Tiptap/LyXライク）"]
        WysiwygEditor["WYSIWYGキャンバス（組版結果重畳・Phase 6）"]
        PreviewView["プレビュービュー（任意の 2 ペイン）"]
        Shell --> ModeSwitch
        ModeSwitch --> StructuredEditor & WysiwygEditor
    end

    AppCore["packages/app-core<br/>AppApi（状態と Action）"]

    subgraph EditorCore["packages/editor-core（UI 非依存）"]
        DocStore["ドキュメント状態（Tepst AST 正本）"]
        TiptapAdapter["Tiptap ⇄ Tepst AST アダプタ"]
        WysiwygController["WYSIWYG 重畳入力コントローラ（Phase 6）"]
        DocStore <--> TiptapAdapter
        DocStore <--> WysiwygController
    end

    subgraph Platform["packages/platform（インターフェース）"]
        PlatformApi["PlatformApi<br/>ファイル・ダイアログ・設定"]
        EngineApi["EngineApi<br/>プレビュー・検査・PDF 出力・数式の描画（レイアウト抽出は Phase 6）"]
        MathRenderer["MathRenderer<br/>本文の数式の SVG（実装を差し替えられる）"]
    end

    subgraph EngineInstances["エンジン実行体"]
        DesktopEngine["ネイティブエンジン<br/>デスクトップ版 (Tauri / napi-rs)"]
        WasmWorker["WASM エンジン<br/>Web 版 (Web Worker)"]
    end

    Shell & StructuredEditor & WysiwygEditor & PreviewView -->|AppApi| AppCore
    AppCore --> EditorCore
    AppCore --> PlatformApi & EngineApi & MathRenderer
    TiptapAdapter -->|NodeView| MathRenderer
    EngineApi -->|openMathRenderer| MathRenderer

    EngineApi -.実装.- DesktopEngine & WasmWorker
```

> [!NOTE]
> デスクトップ版の WYSIWYG モードと本文の数式の描画で、ネイティブエンジンを都度呼ぶか、WASM エンジンも常駐させるかは未決（Q-10 / [ADR-0006](adr/0006-wysiwyg-dual-mode.md)）。試作 S5（[09](09_roadmap.md) の Phase 6。試作の番号は 10 §1.5）で Web 版とデスクトップ版の遅延を比べて決める。

## 2. レイヤと責務

| レイヤ | 場所 | 責務 | 依存してよい先 |
|---|---|---|---|
| UI（画面） | `packages/app` | 画面・レイアウト・デュアルモード切替。操作は `AppApi` を通して依頼する（ADR-0007） | app-core（`AppApi`）, ui |
| UI 部品 | `packages/ui` | Material Design 準拠の部品とデザイントークン。部品ライブラリを使うのはここだけ | UI フレームワーク, 部品ライブラリ |
| アプリのロジック | `packages/app-core` | `AppApi` の実装（`AppState` と Action）。フロントで完結する操作も含む | editor-core, platform |
| エディタコア | `packages/editor-core` | `TepstDocument` 状態管理・Tiptap アダプタ・WYSIWYG 重畳制御（Phase 6） | platform（型のみ）, Tiptap（アダプタのみ） |
| Platform インターフェース | `packages/platform` | 環境差を隠す TS インターフェースと型（EngineApi、`tepst-model` から生成した型を含む） | なし |
| Platform 実装 | `apps/*` | 各環境での API 実装（Tauri / Electron / Web Worker WASM） | platform, 各ランタイム API |
| バインディング | `crates/tepst-napi`, `tepst-wasm`, `apps/tauri/src-tauri` | 型変換・スレッド切り替え | エンジン crates, tepst-native |
| エンジン | `crates/tepst-{model,convert,render}` | 文書 AST モデル・Typst 生成・増分コンパイル（BBox 抽出は Phase 6） | typst 系 crate（WASM 互換） |
| ネイティブ補助 | `crates/tepst-native` | ファイル I/O・同梱フォントの読み込み・パッケージキャッシュ・Git（Phase 5） | std, Git ライブラリ（§7.2）, tepst-render（`Clock` の実装 `SystemClock`。03 §3） 等 |

**依存の向きは上から下の一方向のみ。** 逆向きの依存（エンジンが UI を知る、など）は禁止。

## 3. ランタイムごとの構成

```mermaid
graph LR
    subgraph Win["Windows (Tauri)"]
        W_UI["WebView2<br/>SPA"] -->|invoke| W_Cmd["src-tauri<br/>commands"]
        W_Cmd -->|spawn_blocking| W_Eng["engine + native"]
    end
    subgraph Lin["Linux (Electron)"]
        L_UI["Renderer<br/>SPA"] -->|"contextBridge / ipcRenderer"| L_Main["Main process"]
        L_Main -->|"napi AsyncTask"| L_Eng["tepst-napi (.node)"]
    end
    subgraph Web["Web"]
        B_UI["Main thread<br/>SPA"] -->|"postMessage (Comlink)"| B_Wk["Web Worker"]
        B_Wk --> B_Eng["tepst-wasm"]
    end
```

| 観点 | Tauri | Electron | Web |
|---|---|---|---|
| エンジンの実行場所 | Rust プロセス（blocking スレッドプール） | Main プロセス（libuv スレッドプール）※ | Web Worker |
| バイナリの受け渡し | `tauri::ipc::Response`（生バイト） | `Buffer` → `Uint8Array` | Transferable `ArrayBuffer` |
| ファイル I/O | `tepst-native`（Rust） | `tepst-native`（napi 経由） | ファイルの選択（開く）・ダウンロード（保存）/ IndexedDB。File System Access API はユーザーが許可したときだけ使う任意の機能（[01 §3.3](01_requirements.md)） |
| フォント | 同梱（アプリのリソースから読む） | 同梱（アプリのリソースから読む） | 同梱（遅延ロード） |
| 画像などのアセット | ネイティブ側の作業ディレクトリ | ネイティブ側の作業ディレクトリ | Worker のメモリ（＋IndexedDB） |

※ クラッシュを分離する必要が出てきたら `utilityProcess` に移す（Phase 2 で判断）。

## 4. 主要シーケンス：編集からプレビューまで

プレビューは任意の表示である（[04 §5](04_frontend.md)）。次の流れはプレビューを開いている間だけ動く。閉じている間は `preview` を呼ばず、入力が止まった後に `check` を呼んでページ数と診断だけを更新する。

```mermaid
sequenceDiagram
    participant U as ユーザー
    participant E as editor-core
    participant A as app-core
    participant P as EngineApi 実装
    participant R as tepst-render (Session)

    U->>E: 入力
    E->>E: トランザクション適用・Undo 記録
    E-->>A: docChanged（debounce 150ms）
    A->>P: session.preview(doc, { generation: n, isFullRefresh })
    P->>R: Session::preview(doc, opts)
    R->>R: convert → Typst source（ソースマップ付き）
    R->>R: typst compile（comemo の増分キャッシュ）
    R-->>P: pages[]（hash, svg）, diagnostics, generation
    P-->>A: 結果（generation=n）
    A->>A: 変わったページの SVG を受け手のページに反映 / n が最新のときだけ画面を切り替える
```

- **世代番号 (generation)** で古い結果を見分け、画面に出さない。ただし SVG は受け手のページに反映する。結果は差分なので、捨てると次の結果でページが欠けるためである。エンジン側での中断はしない（Typst のコンパイルは途中で止められないため）。
- コンパイル中に来た新しい要求は最新の 1 件だけ残す（**最新優先キュー**）。キューは `app-core` が持つ。
- 受け手が全ページを持っていない間は、`isFullRefresh: true` で全ページの SVG を受け取る（[03 §3.1](03_rust_engine.md)）。
- 本文の数式の表示はこの流れとは別で、式ごとに `MathRenderer` を呼ぶ（[04 §3.2](04_frontend.md)）。プレビューを閉じていても動く。

## 5. ディレクトリ構成（詳細）

```text
.
├── docs/
├── Cargo.toml                       # [workspace] members = crates/*, apps/tauri/src-tauri
├── package.json / pnpm-workspace.yaml
├── rust-toolchain.toml
├── crates/
│   ├── tepst-model/src/
│   │   ├── lib.rs
│   │   ├── document.rs              # Document, Meta, Settings
│   │   ├── node.rs                  # Block / Inline ノード
│   │   └── migrate/                 # schemaVersion ごとのマイグレーション
│   ├── tepst-convert/src/
│   │   ├── lib.rs                   # convert(&Document) -> ConvertOutput
│   │   ├── emit/                    # ノード種別ごとの Typst 出力
│   │   ├── escape.rs                # Typst のエスケープ
│   │   ├── sourcemap.rs             # Typst ソース範囲 ↔ ノード ID
│   │   └── template/                # 既定のプリアンブル (.typ)
│   ├── tepst-render/src/
│   │   ├── lib.rs
│   │   ├── session.rs               # 長く生きるコンパイルセッション
│   │   ├── math.rs                  # 数式の描画（MathEngine）
│   │   ├── world.rs                 # typst::World の実装
│   │   ├── provider.rs              # FontProvider / AssetProvider / PackageProvider トレイト
│   │   └── output.rs                # PDF / SVG / 診断情報
│   ├── tepst-native/                # ファイル I/O・同梱フォント読み込み・パッケージ DL・Git
│   ├── tepst-napi/
│   └── tepst-wasm/
├── packages/
│   ├── platform/src/{platform.ts,engine.ts,types.ts,errors.ts,generated/}  # generated/ は ts-rs の出力
│   ├── editor-core/src/{extensions/,commands/,state/}   # commands/ は Tiptap の command
│   ├── app-core/src/{action.ts,app-state.ts,app-api.ts,store.ts}  # AppApi・Action（ADR-0007）。増えてきたらディレクトリに分ける
│   ├── ui/src/{components/,tokens/}                     # UI 部品・デザイントークン
│   ├── app/src/{screens/,bindings/,i18n/}               # 画面・UI フレームワークとのつなぎ
│   └── plugin-api/                  # Phase 4 まで作らない
├── apps/
│   ├── tauri/
│   │   ├── src/{main.ts, platform/}         # platform/ に Platform・Engine の実装（Tauri command を呼ぶ）
│   │   └── src-tauri/                       # Rust 側（Cargo workspace の member）
│   ├── electron/
│   │   ├── src/main/                        # main プロセス。napi の .node を読み込み、IPC で応える
│   │   ├── src/preload/                     # contextBridge で window.tepstElectron を公開する
│   │   ├── src/renderer/{main.ts, platform/}  # platform/ に Platform・Engine の実装（IPC を呼ぶ）
│   │   ├── native/                          # build:napi の出力（.node）
│   │   └── electron-builder.yml
│   └── web/
│       ├── src/{main.ts, worker.ts, platform/}  # platform/ に Platform・Engine の実装（Worker を呼ぶ）
│       ├── src/wasm/                        # build:wasm の出力
│       └── vite.config.ts
├── schemas/                         # 公開する JSON Schema（document.schema.json。pnpm gen:schema の出力で、Git に入れる。05 §4.2）
├── resources/fonts/                 # 同梱フォントの実体と各ライセンス（正本。各アプリのビルドでコピーする。07 §4.2）
├── resources/licenses/              # 第三者ライセンス一覧（THIRD-PARTY-LICENSES.txt。各配布物に同梱する。07 §4）
├── resources/branding/              # ロゴとアイコンの正本（SVG。各アプリのアイコンはここから作る。07 §4.7）
├── fixtures/
│   ├── documents/                   # 3 ランタイム・各テストで共通に使う文書
│   ├── expected/                    # 期待する出力（Typst ソース・PDF の比較用データなど）
│   ├── math/                        # 数式の標本（LaTeX・GUI の LaTeX と手書きの正解の Typst。試作 S6 から。03 §2.7）と、
│   │                                # 数式の描画の契約テストの入力（render-requests.json。期待値は expected/math/。08 §2.3）
│   └── visual/                      # 見た目の回帰テストの基準の画像（expected/ の PDF と数式の SVG を PNG にしたもの。08 §2.5）
├── e2e/                             # Playwright の E2E（Web 版・Electron 版）
├── prototypes/                      # 試作 S1〜S4・S6〜S8（s1-wasm-size/ など。S5 は未着手）。製品のコードと混ぜない。公開リポジトリには含めない
├── scripts/                         # ビルド補助（Node の TS。Rust の xtask は使わない）
└── LICENSE                          # MIT
```

- `apps/*/src/main.ts` は自分の Platform 実装（`src/platform/`、Electron は `src/renderer/platform/`）を作り、`packages/app-core` の `createAppApi(platform, engine)` で作った `AppApi` を `packages/app` の `bootstrap(app, target)` に渡すだけにする。`packages/app` は `@tepst/platform` を import できないので（§8 の 3・ADR-0007）、`PlatformApi`・`EngineApi` を受け取らない。
- **生成物**（`packages/platform/src/generated/`・`apps/web/src/wasm/`・`apps/electron/native/`・`apps/tauri/src-tauri/gen/`・`apps/tauri/src-tauri/permissions/autogenerated/`）は Git に入れない（`.gitignore`）。ローカルでも CI でも毎回生成する。例外は `schemas/` で、外部に公開するものなので Git に入れ、型との一致をテストで確かめる（05 §4.2）。`packages/platform/src/generated/` には、型と一緒に新しい文書の既定値（`defaults.json`。開発リポジトリ#161）も `gen:types` が書き出す。`packages/platform` はそれを同期で読む。
- **試作**（`prototypes/`）の計測結果は `docs/` に記録する。本体のエンジンを使う試作（S5 など）は、本体の中で計測用のコードを足して行い、計測が終わったら残すか消すかを PR で決める。
- `resources/fonts/` を同梱フォントの正本とし、各アプリへはビルドのときにコピーする（同じフォントを複数の場所に置かない）。

## 6. 旧版との差分

| 項目 | 旧版 v0.3.2 | 新版 |
|---|---|---|
| Rust の構成 | `packages/converter` の単一 crate | model / convert / render / native に分割 |
| 抽象化 | `src/api/` の Api（Tauri / Electron） | `PlatformApi` と `EngineApi` に分け、Web 実装を追加 |
| 実行環境 | Tauri / Electron | ＋ Web（WASM） |
| ドキュメントモデル | Tiptap の doc ツリーをそのまま使う | 独自 AST（ADR-0005） |
| 数式 | LaTeX 記法。エディタは KaTeX、出力は mitex | Typst・LaTeX・GUI の LaTeX を保存し、Typst で描画（ADR-0004） |
| プレビュー・増分コンパイル | なし（PDF 出力時だけコンパイル） | Session ＋ comemo で増分コンパイル・変わったページだけ更新 |
| フォント | システムフォント（typst-kit の `FontSearcher`） | 初期リリースは同梱のみ。フォント管理は後で（06 §6） |
| Linux のパッケージング | electron-builder | 同じ |

## 7. 将来のプラットフォームへの備え（macOS・Android・iOS・iPadOS）

展開するかは未定だが、Tauri 2 で macOS・モバイルへ展開する道をふさがないように、次の制約を守る（[01 §2](01_requirements.md)）。

### 7.1 流用する部分と作り直す部分

| 部分 | モバイルで | 理由 |
|---|---|---|
| `crates/tepst-model` / `tepst-convert` / `tepst-render` | そのまま流用 | WASM 互換の純粋な Rust なので、Android / iOS のターゲットでもビルドできる |
| `crates/tepst-native` | 流用（パスの扱いだけ Platform 側から渡す） | ファイル I/O は使えるが、置き場所が OS ごとに違う |
| `apps/tauri/src-tauri` のコマンド | 流用 | Tauri 2 はモバイルでも同じコマンドの仕組みを使える |
| `packages/platform` / `packages/editor-core` / `packages/app-core` | そのまま流用 | UI フレームワークに依存しない（ADR-0007） |
| `packages/app` / `packages/ui`（UI） | **作り直す**（`packages/app-mobile` などを別に作る） | 画面の大きさ・タッチ操作・画面構成が違う |

### 7.2 守る制約

1. **`tepst-native` はパスを自分で探さない。** キャッシュ・設定・一時ファイルの場所は、呼び出し側（Tauri の path API など）から引数で受け取る。デスクトップ専用のディレクトリ探索を `tepst-native` の中に書かない。
2. **Rust の依存は、Android / iOS 向けにクロスコンパイルできるものを選ぶ。** C ライブラリに依存する crate（例: Git 連携の `git2` は libgit2 に依存する）は、純粋な Rust の代わり（例: gitoxide）があればそちらを優先して検討する。採用するときは PR に理由を書く。
3. **`packages/*` は WebView だけで動くように書く。** Node.js の API（`fs`、`path` など）や Electron 専用の機能を import しない。Electron 固有の処理は `apps/electron` に閉じ込める（§8 の 3）。
4. **操作は入力手段に依存させない。** 操作は `app-core` の Action（`file.save` など。ADR-0007・10 §4）で表し、キーボードショートカット・メニュー・タッチ操作は UI 側で Action に対応付ける。ホバーや右クリックがないと実行できない操作を `app-core` / `editor-core` に作らない。
5. **`PlatformApi` はデスクトップのダイアログやウィンドウを前提にしない。** ファイルは中身を見ない `FileHandle` で扱う（Android の content URI・iOS のセキュリティスコープ付き URL にも対応できる）。保存の確認は、ウィンドウを閉じるとき（`onBeforeClose`）だけでなく、アプリがバックグラウンドに回るときにも呼べる形にしておく。
6. **CSS は WebKit でも動くものだけを使う。** macOS・iOS の Tauri は WKWebView（WebKit）で動く。Web 版の対象に Safari を含めている（01 §2）ので、Web 版の E2E（Playwright の WebKit）でこれを確認できる。
7. **メモリを使いすぎない。** モバイルはメモリが少ないので、`comemo::evict` の値（03 §3.1）やプレビューの仮想スクロール（04 §5）は、設定で変えられるようにしておく。

## 8. 守るルール

層の分離と、3 つの実行環境・将来のプラットフォームへの展開を保つため、次を守る。コードのコメントやほかの設計書からは「02 §8 の 1」のように番号で参照する。

1. **`tepst-model` / `tepst-convert` / `tepst-render` は WASM 互換を保つ。** `std::fs`・`std::thread`・ネットワーク・OS API を直接使わない。I/O が必要な箇所はトレイト経由で注入する。`cargo build -p tepst-model -p tepst-convert -p tepst-render --target wasm32-unknown-unknown` が常に通ること。
2. **変換・組版ロジックはバインディング層や TS に書かない。** `tepst-napi` / `tepst-wasm` / `apps/tauri/src-tauri` は型変換と I/O の橋渡しのみ。
3. **UI から実行環境固有 API を直接呼ばない。** `@tauri-apps/*`、`window.tepstElectron`、WASM モジュールは `apps/*` の Platform 実装内でのみ使う。UI（`packages/app`）は `AppApi`（`packages/app-core`）を通してだけロジックとやり取りし、`packages/platform`・`packages/editor-core` を直接 import しない。部品ライブラリは `packages/ui` の中だけで使う（[ADR-0007](adr/0007-ui-logic-separation.md)）。
4. **`packages/editor-core`・`packages/app-core` は UI フレームワークに依存しない。** React / Vue 等の import 禁止（[ADR-0002](adr/0002-ui-framework.md)）。
5. **エンジン API を追加・変更したら 3 バインディング全てと `packages/platform` の型を同時に更新する。**
6. **ドキュメントスキーマを変更したら `schemaVersion` を上げ、マイグレーションとテストを追加する**（[05_document_model.md](05_document_model.md)）。ただし**正式版 v1.0.0 のリリースまでは `schemaVersion` を 1 のままにし**、スキーマを変えたらテストと fixtures だけを更新する（アルファ版 `1.0.0-alpha.x` の期間も含む。05 §3）。
7. Electron は `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` を維持し、preload の `contextBridge` 経由でのみ公開する。Tauri は capabilities で最小権限にする。例外: OS がサンドボックスを許さない環境（Ubuntu 24.04 以降の既定の設定など）で、起動の引数でサンドボックスが無効になったときは、起動を続けて画面で警告する（[ADR-0014](adr/0014-linux-sandbox-unavailable.md)。07 §4.1）。黙って無効にしない。
8. エラーは Rust の `TepstError` → TS の `{ code, message, detail? }` に統一する。
9. **将来の macOS・モバイル展開（Tauri 2）を妨げない。** UI 以外（Rust の crates・`packages/platform`・`packages/editor-core`）はモバイルでも流用する前提で書く。具体的な制約は §7。
