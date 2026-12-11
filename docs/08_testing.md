# 08. テスト戦略

## 1. テストの層

| 層 | 対象 | ツール | 実行タイミング |
|---|---|---|---|
| 単体（Rust） | model / convert / render | `cargo test`, `insta`（スナップショット） | 毎コミット |
| 性質テスト | エスケープ・マイグレーション・往復変換 | `proptest` | 毎コミット |
| 単体（TS） | editor-core のコマンド、ストア | vitest ＋ jsdom | 毎コミット |
| 契約テスト | 3 バインディングが同じ結果を返すか | 共通のテストケース JSON | PR |
| E2E | 主要な操作の流れ | Playwright（Web / Electron）, WebdriverIO（Tauri） | ローカル（§2.4・§5.4） |
| 見た目の回帰 | PDF・本文の数式の見た目 | PDF → PNG に変換して画像差分。本文の数式は SVG を PNG にする（§2.5） | 手動（§2.5。定期実行は 開発リポジトリ#592 で検討） |
| 性能 | コンパイル時間・メモリ | `criterion` | 夜間 |

## 2. 重点項目

### 2.1 変換（tepst-convert）

- `tests/fixtures/*.json` → 出力された `.typ` を `insta` のスナップショットで固定する。
- **エスケープ**: どんな文字列を入れても Typst の構文エラーにならず、PDF のテキストが入力と一致すること（proptest で確認）。
- 出力が決定的であること（同じ入力で 2 回変換して結果が一致する）。

### 2.2 モデルと編集

- 各バージョンのサンプルを最新までマイグレーションすると期待通りの結果になる。
- 知らないノードを含む文書を読み込み → 保存しても内容が変わらない。数値は 05 §4.2 の保証する範囲（double の値）で確かめ、表記は `serde_json::Value` を通さずにバイト列で比べる（`Value` を通すと表記の違いが消える。開発リポジトリ#156）。アプリと同じ経路は、エンジンの `openDocument` → `JSON.stringify` → `writeDocument` を WASM と napi の契約テスト（§2.3）で、Electron の `DocumentFiles` で `.tepst` を開いて保存する経路を napi の契約テストで、Tauri の文書を開く・保存する command の本体を `apps/tauri/src-tauri` の Rust のテストで、エディタ（DocStore → ProseMirror → `toSavedDocument`）を editor-core のテストで確かめる（数の並びは 3 つとも契約テストの `NUMBER_INPUTS` と同じ。開発リポジトリ#544）。
- 既知のノードでフィールドが壊れている文書は、`Unknown` にならずにエラーになる。
- ファイルを開くときの `id` の検査が、05 §4.3 の表のとおりに動く（`load` は `id` の無いブロックをエラーにする）。
- 読み込み → 保存で `document.json` が 05 §4.2 の正規形と一致し、`JSON.stringify(doc, null, 2) + "\n"` と同じになる。
- `id` の印の計算が Rust と TS で同じ結果になる。
- 数式の標本（Typst・LaTeX・GUI の LaTeX）が期待する Typst に変換され、構文の誤った式は枠と `warnings` になり、文書の他の部分が組版される。実行時に失敗する式も枠になり、文書の他の部分が組版される。`#` の規則に当たる式も枠になる。
- 数式の編集部品が、同じ契約テストを通る（[06 §2.1](06_extensibility.md)）。
- `MathRenderer` の各実装が、同じ契約テストを通る（[04 §3.2](04_frontend.md)）。同じ入力で同じ結果になること、式の誤りが reject ではなく `failed` になることを確かめる。
- Tepst AST → ProseMirror → Tepst AST の往復で内容が変わらない（editor-core のアダプタ。proptest / fast-check）。往復の性質は 05 §4.2 のエディタの正規形の文書について確かめ、正規形でない文書は往復すると正規化した文書になること、正規化が冪等であることもあわせて確かめる。fast-check の生成器は `packages/editor-core/src/test-arbitraries.ts` に置き、ブロックの種類を足すときはそこに生成器を足す。生成器は入れ子（引用の中のリスト・リストの中の引用・入れ子のリスト）と、エディタで atom になる形（04 §4.2）も作る。性質テストの時間の上限の決め方は §4 を参照する。
- 表の編集（開発リポジトリ#132）のテストは、仕様（[04 §4.7](04_frontend.md)）の例と規則から先に書き、そのあとで実装する（iwnevaf 決定 / 2026-11-24 / 会話）。期待値は 04 §4.7.1 の表の記法で書く。何をどこで確かめるかは 04 §4.7.10 にある。
- エディタの Enter・Backspace・Tab で分割・結合・入れ子の上げ下げをしたとき、`id` が 05 §4.3 の規則のとおりに継がれ、どのブロックとリストの項目も重複しない `id` を持つ（`structured-editor-nested.test.ts`）。

### 2.3 3 ランタイムでの一致

`fixtures/documents/*.json`（入力文書。3 つのテストとも、このフォルダの文書をすべて実行する）と `fixtures/expected/`（期待する Typst ソース `*.typ` と PDF `*.pdf`）を使い、次の 3 つで実行して結果を比べる（開発リポジトリ#29）:

- Rust の直接呼び出し（基準。`crates/tepst-render/tests/contract.rs`。Tauri 版は同じ `tepst-render` を同じ手順で呼ぶので、このテストで代える。Tauri の command そのものは通らない）
- `tepst-napi`（Node から vitest で実行。`apps/electron/src/main/engine.contract.test.ts`）
- `tepst-wasm`（Web 版と同じ `build:wasm` の生成物を Node の vitest で実行。`apps/web/src/engine.contract.test.ts`）

`pnpm test:contract` で 3 つをまとめて実行する（07 §3.1 の `contract`。手元で `pnpm verify:local` が実行する）。期待値は Rust のテストの `update_expected`（`#[ignore]`）で書き出し、変わったときは PR で理由を書く。

比べる項目: Typst ソース、PDF のバイト列、エラーの `{ code, message, detail }`、診断の位置（UTF-16）。保存ファイル（ZIP）についても、`tepst-native` と Web 版の JS 実装が同じ中身を作ることを確認する。

- 画像のある文書（開発リポジトリ#130）: 図が指す画像は `fixtures/assets/` に置く。Rust はメモリのアセット（`MemoryAssetProvider`）に、WASM は `engine.putAsset` で、どの文書のセッションにも `fixtures/assets/` の画像を置く。napi は、同じ文書と画像を入れた `fixtures/packages/<名前>.tepst` を `DocumentFiles` で開き、その置き場のセッション（`Engine.openWithAssets`）で作業ディレクトリから読む（パッケージの無い文書は `Engine.open()`）。`tepst-native` の `tests/fixture_packages.rs` は、パッケージの文書と画像が `fixtures/documents/`・`fixtures/assets/` と同じことと、作業ディレクトリの画像（`WorkDirAssets`）で同じ期待値の PDF になることを確かめる（Tauri の経路に当たる）。文書か画像を変えたら、同じファイルの `update_fixture_packages`（`#[ignore]`）でパッケージを作り直す。
- Phase 0 で比べているのは、PDF のバイト列（3 つ）と Typst ソース（Rust だけ）。バインディングは Typst ソースを返す API を公開しない（03 §5）ので、Typst ソースは Rust で比べ、同じソースから同じ PDF が出ることを PDF のバイト列で確かめる。
- `check` の結果（開発リポジトリ#120）は、Rust が `fixtures/expected/<名前>.check.json` に書き出し、napi と WASM の結果と比べる。`elapsedMs` はランタイムで変わるので、期待値では 0 にし（Rust のテストは時計を渡さない）、napi と WASM の結果も 0 にしてから比べる。これで、変換の警告とコンパイルの警告（`fixtures/documents/warnings-en.json`）と、その位置（UTF-16）も 3 ランタイムで比べる。`preview` の SVG はランタイムで比べず、napi と WASM では全ページの SVG が返ることと、同じ文書の 2 回目は SVG を返さないことだけを確かめる（ページのハッシュはランタイムで値が違うことがあるため。03 §3.1）。
- 数式の描画（`MathRenderer`。開発リポジトリ#126）は、`fixtures/math/render-requests.json`（名前と `MathRenderRequest` の組の並び）を 1 つの描画で順に描き、結果を `fixtures/expected/math/<名前>.json`（成功は `{ "result": MathRenderResult }`、失敗は `{ "error": { code, message, detail? } }`）と比べる。SVG の文字列・大きさ・診断（UTF-16 の範囲を含む）・エラーを 3 ランタイムで比べる。期待値は Rust のテストの `update_expected_math`（`#[ignore]`）で書き出す。
- ノード ID に変換した診断の位置（開発リポジトリ#121。03 §2.2）は、`check` の結果の `blockId` と `range` で比べる。`fixtures/documents/diagnostic-position-en.json` は、サロゲートペアを前のブロックと RawTypst の `src` の中に含み、引用の中の RawTypst（最も内側のブロック）も指す。PDF が出せる文書しか置けないので、位置はコンパイルの警告で比べる。RawTypst 以外のブロック（図の画像の欠落など）で `range` を省くことも、PDF が出せない文書になるので、Rust のテストだけで確かめる。コンパイルのエラー（`TepstError::Compile` の `detail.diagnostics`）の位置は、Rust のテスト（`tepst-render` の `session.rs`）だけで確かめ、3 ランタイムでは比べていない。PDF を出せない文書を契約テストに置けるようにしたら足す。
- 誤った数式の警告の位置（開発リポジトリ#237。03 §2.2）は、`check` の結果の `blockId`・`mathId`（数式の `id`。[ADR-0011](adr/0011-display-math-in-paragraph.md)、開発リポジトリ#349）・`range` で比べる。`fixtures/documents/warnings-en.json` は、ディスプレイの数式の誤りと、段落の 2 番目のインラインの数式（`src` に UTF-8 と UTF-16 で長さの違う文字を含む）の誤りを持つ。`fixtures/documents/display-math-ja.json` は、段落の中の別行数式・句読点の移動（Typst と LaTeX の式、太字の句読点）・各段落の字下げ（`firstLineIndent`）を持つ（03 §2.7・§2.9。開発リポジトリ#349）。
- **フォント**（開発リポジトリ#122・開発リポジトリ#123）: 3 ランタイムとも同じ同梱フォント（`resources/fonts/`）をファイル名順に読む。WASM の契約テストは Node から `Fonts.load` にバイト列を渡し、PDF のバイト列・`check` の結果・数式の描画の結果を期待値と比べる。`fixtures/documents/japanese-ja.json` と数式の要求の `typst-japanese` で、和文・太字・斜体・等幅・式の中の和文を組んだ結果も比べる。Typst ソースの期待値は、セッションが同梱フォントの一覧から和文フォントを決めて変換した、実際にコンパイルしたもの（`Session::typst_source`）である。
- エラー・保存ファイルの比較は、それぞれの機能を作るときに同じ仕組みに足す。LaTeX の数式の標本は `fixtures/math/` に置いた（開発リポジトリ#110。今は Rust のテストだけが使う）。

### 2.4 E2E シナリオ（最低限）

1. 新規作成 → 見出しと本文を入力 → プレビューを開く → 入力の内容が反映される（開発リポジトリ#125: Electron の `preview.spec.ts`。ズーム・ページ送り・分割比率も確かめる）
2. 画像を挿入 → 保存 → 開き直す → 画像が表示される（開発リポジトリ#495: Electron の `image.spec.ts`。ファイル選択で入れた図にキャプションを足し、幅・配置を変えて名前を付けて保存し、新規の後に開き直して、画像（`naturalWidth` が 0 でない）・キャプション・幅・配置が残り、PDF を出力できることを確かめる。キャプションの無い図の PDF に番号が出ないこと、保存した ZIP の `assets/` の名前が中身の SHA-256 ＋形式の拡張子（05 §4.1）で `document.json` の `asset` と一致することも見る。貼り付けとドロップは、ブラウザが渡すのと同じ形の `DataTransfer` を持つ合成したイベントで確かめる（画像だけの貼り付け・文字のある貼り付け・複数枚のドロップの順序・画像でないファイルの `dragover` と `drop` で既定の動作が止まること。受け取れないカーソル（`dropEffect: none`）は、合成した `DataTransfer` では Chromium が書き込みを無視するので、手動で確かめる）。OS のファイルマネージャーからの D&D、画面の写しの貼り付け、図の前後の日本語入力、製品ビルドでの表示は手動で確かめる。大きな画像の計測は `image-performance.spec.ts`（03 §6.7））
3. 数式を挿入して編集を終える → 本文に組版した形で表示される（開発リポジトリ#128: `MainScreen.test.ts` でエディタに数式ノードを挿入し、描画を待つ間のソースと本文の SVG 画像への置き換えを確かめる。開発リポジトリ#148: Electron の `math.spec.ts`。ツールバーからインライン数式とディスプレイ数式を入れ、編集部品（開発リポジトリ#129）で式を打って Ctrl+Enter で確定し、本文の式が実エンジンの組版した画像（代替テキストは式のソース）になることと、確定の後は本文にフォーカスが戻り、キャレットが式の後ろ（別行数式で末尾の句読点を外へ移したときは、その句読点の後ろ）にあって、そのまま打ち続けられることを確かめる。Shift+Tab で本文へ戻ったときも、式の後ろへ出ることを見る（04 §4.4 の「確定後のキャレット」。開発リポジトリ#639）。組版できない式は画像にせず、失敗の印とソースを残すことも見る）
4. PDF を出力 → ファイルができ、ページ数が合っている
5. 日本語 IME で入力（プレビューを開いた状態で、変換中に更新されない・確定後に文字が重複しない）。（開発リポジトリ#125） の Electron E2E は Chromium の DevTools Protocol で変換中と確定の入力を送り、エディタとプレビューの反応を確かめる。
6. 未保存のまま閉じる → 確認ダイアログが出る（開発リポジトリ#148: Electron の `close-confirm.spec.ts`。main からウィンドウを閉じる要求を出し（閉じるボタンと同じ経路）、確認ダイアログが出ること、キャンセルで閉じずに打ち続けられること、「変更を破棄」でアプリが終わることを確かめる。変更の無い文書は確認なしで閉じることも見る。Tauri は未確認）
7. プレビューを閉じたまま入力して止める → ステータスバーのページ数が更新される（開発リポジトリ#124: `MainScreen.test.ts` で実際の AppApi・エディタ・画面と、エンジンのモックによる結合テストを追加。開発リポジトリ#148: Electron の `status-bar.spec.ts` で、プレビューを開かずに改ページを挟んで打ち、実エンジンの組版でページ数が 1 → 2 → 1 と替わることを確かめる。IME の実機確認は §2.6）

**表・図のキー操作（開発リポジトリ#148 に足したシナリオ。7 シナリオの外）。** 表の編集（04 §4.7.10。開発リポジトリ#382・開発リポジトリ#384・開発リポジトリ#451）と、文書の端の図からの矢印（04 §4.3.1。開発リポジトリ#540）のうち、実際のレイアウトとマウスが要るものを Electron の `table.spec.ts`・`figure-arrows.spec.ts` で確かめる（段落の途中の表の挿入、Tab・Shift+Tab、最後のセルの Tab と Undo、Ctrl+Enter、複数行のセルの ↑↓、表・図の後ろ・前にできる空の段落、ドラッグでのセルの範囲の選択と中身の消去）。クリックやブラウザの既定の動作で動いた選択を ProseMirror は `selectionchange` の後に読むので、`table.spec.ts` は、キーやクリックの後に ProseMirror の選択が DOM の選択に追いつくまで待ってから次のキーを送る。残りのシナリオは （開発リポジトリ#635）、IME の実機が要るものは §2.6 で確かめる。

> [!NOTE]
> IME の挙動は自動テストだけでは確認しきれない。リリース前に、Windows（MS-IME）と Linux（ibus + Mozc）で §2.6 のチェックリストを手動で確かめる。fcitx5 + Mozc は初期リリースの前には確かめない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#148）。

**Electron のローカル実行。** リポジトリのルートで `pnpm install --frozen-lockfile` と `pnpm test:e2e:electron` を実行する。Electron をビルドして起動し、シナリオ 4 では改ページを挟んで入力した本文を PDF に出力し、PDF.js でファイルのページ数と各ページの本文を検査する。OS の保存ダイアログの返答だけを差し替え、テスト専用の保存先を使う。結果は `e2e/test-results/` に出る。

Linux ではデスクトップセッションで実行する。ディスプレイがない環境では `xvfb-run -a pnpm test:e2e:electron` を使う。Playwright は Electron に同梱の Chromium を使うため、Playwright 用ブラウザーの取得は不要である。Web の E2E は Phase 2 で必須にする。

**Tauri のローカル実行。** Windows のデスクトップセッションで PowerShell 7（`pwsh`）を使い、リポジトリのルートから実行する。

1. `pnpm install --frozen-lockfile` を実行する。`cargo install tauri-driver --version 2.1.0 --locked` で tauri-driver を入れる。
2. [Tauri の WebDriver セットアップ](https://v2.tauri.app/develop/tests/webdriver/manual-setup/) に従い、インストール済みの WebView2 に対応する Microsoft Edge WebDriver を取得する。`tauri-driver.exe` と `msedgedriver.exe` を `PATH` から実行できるようにする。
3. `pnpm test:e2e:tauri` を実行する。ポート 4444・4445 が使用中の場合は、テストを開始せずに終了する。

シナリオ 4 は Tauri のデバッグビルドを起動し、WebdriverIO で改ページを含む本文を入力する。今回の WebDriver が起動したアプリの保存ダイアログを操作し、出力した PDF のページ数と各ページの本文を PDF.js で検査する。PDF と WebView2 のテスト用プロファイルは実行ごとに `target/tauri-e2e/tauri-*` に出る。

`e2e/tauri/asset-url.test.ts`（開発リポジトリ#490）は、同梱の画面で置き場の画像を Blob URL にして `img` に出し、SVG の script・イベント属性・外部リソースが動かないことを確かめる。`TEPST_TAURI_PROFILE=release` でリリースビルドを使い、`TEPST_MEASURE_PERFORMANCE=1` のときだけ大きな画像の読み出しを測る（03 §6.5）。起動の処理は `e2e/tauri/driver.ts` にまとめ、2 つのテストで共有する。`pnpm test:e2e:tauri` は、ポートを共有するのでテストを 1 つずつ実行する。インストール済みの Tepst が起動していると、多重起動の防止でテストのアプリが終了するので、閉じてから実行する。

### 2.5 見た目の回帰（開発リポジトリ#146）

契約テスト（§2.3）は、エンジンの出力が期待値（`fixtures/expected/`）とバイト列で同じことを確かめる。期待値を書き換えたとき（Typst の版を上げた・変換を直したなど）に、見た目まで変わったかは分からない。見た目の回帰テストは、期待値を画素にして、基準の画像と比べる。

- **何を比べるか:** `fixtures/expected/*.pdf` の全ページと、`fixtures/expected/math/*.json` のうち描けた式（`result.type` が `rendered`）の `svg`。失敗した式（枠になるもの）とエラーには画像が無いので比べない。プレビューの SVG は比べない（PDF と同じ組版の結果から作るので、組版の違いは PDF で分かる。SVG にする処理そのものの違いは、数式の SVG で一部を拾う）。
- **どう画素にするか:** PDF は hayro、SVG は resvg を使う（どちらも Typst の依存として既に入っている crate で、`tepst-render` の dev-dependency にだけ足した。製品のコードと WASM の互換（02 §8 の 1）には関わらない）。PDF は 1 pt を 1.5 px（108 dpi）、数式は 1 pt を 4 px にし、白の背景に重ねた RGB の画像にする。
- **フォントと OS の差:** PDF には Typst が使ったフォント（同梱フォント。§2.3 の「フォント」）が埋め込まれ、数式の SVG は字形を輪郭（`path`）で持つ。どちらも OS のフォントを読まないので、OS のフォントの有無では変わらない（SVG に `text` の要素があると、テストを止める）。残る差は、ラスタライザの浮動小数点と SIMD（CPU）の違いによる、アンチエイリアスの丸めである。
- **許容差:** 画素ごとに、色の成分（R・G・B）の差の最大が 32（0〜255 のうち）を超えたら「違う画素」とし、1 枚で違う画素が 4 個を超えたら失敗にする。大きさが違えば、それだけで失敗にする。丸めの違いは数段階の差で、32 を超えないと見込んでいる（同じ基準で繰り返し実行して違いが 0 画素になることは、Windows（x86_64）の 1 台で確かめた。ラスタライザは実行時に CPU の SIMD（AVX2 の有無・ARM の NEON など）で経路を選ぶので、OS より CPU の違いで差が出やすい。別の OS・CPU では確かめていない）。字形 1 つ・線 1 本の違いでも数十の画素が大きく変わるので、4 個までの許容で見落とすことはない。値は `crates/tepst-render/tests/visual.rs` の `CHANNEL_TOLERANCE`・`MAX_DIFFERENT_PIXELS` が正本で、比較の規則は同じファイルの単体テストで確かめる（エージェント決定 / 2026-12-08 / 開発リポジトリ#146 の PR）。別の環境で丸めだけの違いで落ちるようなら、値を見直す。
- **基準の置き場:** `fixtures/visual/`。PDF は `pdf/<名前>-<ページ番号（2 桁）>.png`、数式は `math/<名前>.png`。大きさを抑えるため、PNG は最も強い圧縮で書き出す。期待値の PDF・数式があるのに基準が無いとき、基準が残っているのに対応する期待値が無いとき（ページが減ったなど）も、失敗にする。
- **実行:** `pnpm test:visual`（`cargo test -p tepst-render --test visual -- --ignored match_baseline`）。時間がかかるので通常の `cargo test`・`verify:local` には入れず（`#[ignore]`）、手で実行する。比較の規則の単体テストは、通常の `cargo test` で実行する。違いがあると、実際の画像（`*.actual.png`）と、違う画素を赤で示した画像（`*.diff.png`）を `target/visual-regression/` に書き出し、件数と画素の数を出して失敗する。
- **いつ実行するか:** 期待値（`fixtures/expected/` の PDF・数式）を更新する PR では、更新した後に実行し、結果（通った・変わった画像と理由）を PR に書く。Typst の版を上げる PR、変換・組版・フォントを変える PR が当たる。
- **基準の更新:** 見た目の変化が意図どおりなら、次の順に行う。
  1. 契約テストの期待値を更新する（§2.3。`cargo test -p tepst-render --test contract -- --ignored update_expected`）。
  2. `pnpm test:visual` で違いを出し、`target/visual-regression/` の差分の画像を見て、変化が意図どおりかを確かめる。
  3. `pnpm test:visual:update`（`cargo test -p tepst-render --test visual -- --ignored update_baseline`）で基準を書き出す。`fixtures/visual/` を作り直すので、要らなくなった基準も消える。
  4. もう一度 `pnpm test:visual` が通ることを確かめ、変わった画像とその理由を PR に書く。基準の画像は、期待値と同じ PR に入れる。
- **定期実行:** 夜間などに定期実行する仕組み（GitHub Actions のワークフロー・OS のタスクスケジューラなど）は作っていない。実行の頻度と場所は （開発リポジトリ#592） で検討する（性能計測の夜間ジョブの検討 開発リポジトリ#455 の結論にそろえる）。決まるまでは、上の「いつ実行するか」で手で実行する。

### 2.6 リリース前の手動確認（IME。開発リポジトリ#148）

自動テストで確かめきれない日本語入力を、リリース前に製品の画面（配布物）で手で確かめる。CDP の模擬（§2.4 のシナリオ 5）は composition のイベントの流れまでで、確定の Enter・変換中のキーを IME が受け取るか・候補ウィンドウは再現できない（04 §6.1）。結果は [04 §6.2](04_frontend.md) に、環境・版・確認者・日付と一緒に書く。確かめていない項目は「未確認」のまま残す。

**環境**（どれも日本語の IME で、ローマ字入力）:

| 記号 | OS・シェル | IME |
|---|---|---|
| W | Windows 11・Tauri（WebView2） | Microsoft IME |
| L-i | Linux・Electron（AppImage） | ibus + Mozc |
| L-f | Linux・Electron（AppImage） | fcitx5 + Mozc（初期リリースの前には確かめない。下記） |

各項目（A1 など）は、リリース前に W と L-i で確かめる。L-f は初期リリースの前には確かめない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#148）。試作 S2 で fcitx5 を確かめた記録は 04 §6.1 にあり、製品の画面での確認はリリースの後に行う。「変換中」は、未確定の文字列（下線）がある状態を指す。

#### A. 本文の入力（04 §6）

- A1: 段落の途中で変換して確定する。文字が重複・欠落せず、前後の文字・他の段落が壊れない。続けて英数字を打てる。
- A2: 確定 → すぐ次の変換、を繰り返す。どの確定も 1 回だけ入る。
- A3: 確定した直後の Ctrl+Z で、確定した文字列が 1 段で消え、Ctrl+Y（または Ctrl+Shift+Z）で戻る。
- A4: 変換中の Ctrl+Z は IME が扱い、文書の Undo にならない（確定済みの前の文字が消えない）。
- A5: 変換中に本文の別の箇所をクリックする。未確定の文字列の扱い（確定・破棄）が IME の普段の動きと同じで、その後の入力が正常である。
- A6: 候補ウィンドウが変換中の文字列の近くに出る（行の折り返し・スクロールした後・ウィンドウの端を含む）。
- A7: プレビューを開いたまま変換する。変換中はプレビューが替わらず、確定の後に 1 回だけ替わる。
- A8: 変換を残したまま別のウィンドウに切り替え、戻って変換を続けて確定する。確定した文字が 1 回だけ入り、Undo の 1 段で消える（開発リポジトリ#111 の申し送り）。
- A9: 入力規則（`**太字**`・`*斜体*`、行頭の `#`・`1.`・`-` の後の空白、`---`、バッククォート 3 つ）で、閉じる記号や空白を IME で確定した直後に規則が働き、Ctrl+Z の 1 段で規則の前に戻る（04 §6.1 の入力規則）。

#### B. 数式・Typst ソースの編集部品

- B1: 数式の入力欄で変換する。変換中は「変換を確定すると組版します」と出て組版せず、確定すると組版する（04 §4.4）。
- B2: 数式の入力欄の変換中の Esc・Enter・Ctrl+Enter は IME が扱い、編集の取り消し・確定にならない。
- B3: Typst ソースのブロックの入力欄でも、変換して確定でき、変換中の Esc で編集が閉じない。
- B4: 数式を Ctrl+Enter で確定した直後に、本文で変換を始めて確定する。変換の文字が式の後ろ（直後の句読点の後ろ）に入り、式が消えない（04 §4.4 の「確定後のキャレット」。開発リポジトリ#639）。

#### C. 表（04 §4.7.7・§4.7.10）

- C1: セルの中で変換中に Tab・Shift+Tab を押しても、セルを移らず、行も増えない（開発リポジトリ#382 のシナリオ 7）。
- C2: セルの中で変換中に Ctrl+Enter を押しても、行が増えない（開発リポジトリ#384 のシナリオ 5）。
- C3: セルの範囲を選んで変換を始めると、変換の文字が左上のセルに出て、ほかのセルの中身が消えない（開発リポジトリ#451 のシナリオ 5）。
- C4: 複数行のセルで、変換中の ↑・↓ は IME が扱い、セルを移らない。

#### D. 図（04 §4.3.1）

- D1: 図の前後の段落（キャプションの中を含む）で変換して確定できる。
- D2: 図を選んだ状態で変換を始めても、図が消えない・置き換わらない。
- D3: 変換中の矢印で、図の前後に空の段落を作らない（開発リポジトリ#540 のシナリオ 4）。

#### E. 環境ごと

- E1: W: 表示スケール 100% と 150% で、候補ウィンドウの位置が合う。
- E2: L-i・L-f: Wayland のセッションで、起動の引数（`--enable-wayland-ime` など）を足さずに変換できる。

#### この一覧の外に置くもの

- Android の Chrome（Gboard など）で、IME の打鍵が `isComposing=false`・`key=Unidentified` で来ても、変換中の文字列が確定前に文書・Undo の段に入らないこと（開発リポジトリ#111 の申し送り。04 §6）。Web 版の確認で、初期リリース（Phase 1）の配布形態には入らない（[09](09_roadmap.md) の Phase 2）。
- スクリーンリーダーでの読み上げ（NVDA・Orca）は、初期リリースでは保証しない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#626）。数式の編集部品の読み上げの確認（開発リポジトリ#296 の申し送り）は （開発リポジトリ#626） で行う。

### 2.7 リリース前の配布物の確認（まっさらな環境。開発リポジトリ#569）

公開用のワークフローが作った下書きの Release の配布物を、開発に使っていない環境でインストールして確かめる。**リリースのたびに、下書きを公開する前に行う**（[07 §4.6](07_build_and_release.md)）。結果は、環境（OS と版）・Tepst の版・確認者・日付と一緒に、そのリリースの Issue のコメントに書く。確かめていない項目は「未確認」と書く。

#### 準備

- 下書きの添付（`.msi`・AppImage・`.pkg.tar.zst`・`SHA256SUMS.txt`）をダウンロードする。下書きの取得には、公開リポジトリに権限のあるアカウントの認証が要る。
- 見本の文書（公開リポジトリの `media/sample.tepst`）を用意する。
- 一つ前の版を残しておく。使い道は 2 つある。
  - 入れ替えとダウングレードの確認（Win8・Win9）: 前のリリースの `.msi`。
  - アップデートの通知の確認（Pub2）: 前のリリースの `.msi` と AppImage。
- 最初のリリースには前のリリースが無い。Win8・Win9 には、公開しない `1.0.0-alpha.0` の下書きの `.msi` を使う。この下書きにはアップデートの通知が入っていないので、Pub2 には、版を上げる直前の `main` から手元で作った `.msi`（`pnpm build:tauri`）と AppImage（`pnpm package:electron`）を使う。
- 環境は次の 4 つである。Linux は仮想マシンでよい。

| 記号 | 環境 | 使う配布物 |
|---|---|---|
| Win | まっさらな Windows 11（Windows Sandbox など） | `.msi` |
| Arch | まっさらな Arch Linux | `.pkg.tar.zst`・AppImage |
| Ubuntu | まっさらな Ubuntu 24.04（AppArmor は既定のまま） | AppImage |
| Other | ほかのディストリビューション 1 つ（Fedora など） | AppImage |

#### Windows（`.msi`）

Windows Sandbox は閉じると中身が消えるので、Win1〜Win10 は続けて行う。Windows Sandbox は Windows の Home では使えないので、そのときは仮想マシンを使う。

- Win1: 始める前に WebView2 の有無を記録する。PowerShell の `Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'` と、同じキーの `HKCU:\Software\Microsoft\EdgeUpdate\Clients\…` の、どちらかが `0.0.0.0` でない `pv`（版）を返せば入っている。すでに入っていたときは、Win3 の WebView2 の導入は「未確認」と書く。
- Win2: `Get-FileHash <ファイル>` の値が `SHA256SUMS.txt` と一致する（大文字と小文字の違いは無視する）。
- Win3: Windows の中のブラウザでダウンロードした `.msi` を実行すると SmartScreen の警告が出て、「詳細情報」→「実行」で進める。インストールが終わる（WebView2 が無ければ、導入も含めて）。下書きを取るには、そのブラウザで GitHub にログインする。ログインせずにコピーして持ち込んだときは警告が出ないことがあるので、SmartScreen の確認は、公開した後に公開ページからダウンロードして行う。
- Win4: スタートメニューから起動する。バージョン情報の版が、確かめる版である。
- Win5: 新規の文書に日本語の本文と数式を入れて保存し、開き直せる。見本の文書を開き、数式・表・図が表示され、PDF を出力できる。PDF の文字が欠けない。
- Win6: エクスプローラーで `.tepst` をダブルクリックすると、Tepst がその文書を開く。
- Win7: アンインストールできる。作った文書は残る。
- Win8: 一つ前の版の `.msi` を入れ、確かめる版の `.msi` を実行する。アプリの一覧の Tepst が 1 つだけで、版が新しくなる。アプリの一覧に出るのは `.msi` の版（[07 §4.3](07_build_and_release.md)。`1.0.0-alpha.1` なら `1.0.0.1`）である。
- Win9: 続けて一つ前の版の `.msi` を実行し、確認なしに古い版へ置き換わるか（ダウングレード）を記録する。
- Win10: アンインストールできる。
- Win11: §2.6 の環境 W の確認を、Microsoft IME のある Windows の実機で、下書きの `.msi` を使って行う（Windows Sandbox には日本語の IME が無いことがある）。

#### Linux

どの環境でも、始めに `sha256sum -c --ignore-missing SHA256SUMS.txt` が OK になることを確かめる。サンドボックスは、起動中に `ps -eo args | grep '[t]epst'` を実行して `--no-sandbox` の有無を見て、画面の警告のトースト（「サンドボックスを無効にして動いています」を含む文）の有無と合わせて記録する。

- Arch1: `sudo pacman -U <.pkg.tar.zst>` でインストールできる（依存が公式リポジトリだけで解決する）。
- Arch2: アプリの一覧から起動でき、アイコンが出る。`--no-sandbox` が付かず、警告も出ない。
- Arch3: 見本の文書を開いて PDF を出力できる。ファイルマネージャーで `.tepst` をダブルクリックすると開く。
- Arch4: `sudo pacman -R tepst` で削除できる。
- Arch5: `fuse2` を入れて AppImage を起動する。`--no-sandbox` が付かず、警告も出ない。
- Ubuntu1: FUSE 2 を入れる前に AppImage を起動したときの表示を記録し、`libfuse2t64` を入れると起動する。
- Ubuntu2: **`--no-sandbox` が付き、警告が出る**（[ADR-0014](adr/0014-linux-sandbox-unavailable.md)。この環境の期待値）。
- Ubuntu3: 見本の文書を開いて PDF を出力できる。
- Ubuntu4: README の手順で `.tepst` の関連付けを手で登録でき、ダブルクリックで開く。
- Other1: AppImage が起動する（要った追加のパッケージを記録する）。サンドボックスの状態を記録する（非特権のユーザー名前空間を使える環境では、`--no-sandbox` が付かず、警告も出ない）。
- Other2: 見本の文書を開いて PDF を出力できる。

§2.6 の環境 L-i の確認は、下書きの AppImage で行う。

#### 公開した後

公開リポジトリを Public にして、下書きを公開してから行う。非公開のリポジトリと下書きは認証なしで読めないので、アップデートの通知は公開の前には確かめられない。

- Pub1: SHA256 を含めて、公開ページからダウンロードできる。Win3 で SmartScreen を確かめていなければ、ここで確かめる。
- Pub2: 一つ前の版（Windows と Linux）を起動すると、新しい版の通知が出る。Windows Sandbox は閉じると消えるので、一つ前の版を入れ直すか、別の環境を使う。
- Pub3: 確かめる版を起動しても、通知が出ない。
- Pub4: 公開リポジトリの README の画像とデモが表示され、Issue のフォームと脆弱性の報告の画面を開ける。

#### 結果を文書に反映する

確かめた結果で、「未確認」と書いている記述と、食い違う記述を直す。

| 項目 | 直す場所 |
|---|---|
| Win8・Win9（入れ替えとダウングレード） | [07 §4.3](07_build_and_release.md)・`scripts/release-notes.ts`・README |
| Ubuntu1・Ubuntu2（Ubuntu 24.04 の AppImage） | README |
| Arch2・Arch5・Other1（起動の引数） | [07 §4.1](07_build_and_release.md) の「未確認のこと」 |

README は、公開リポジトリでは直下の `README.md`、開発リポジトリでは `publish/README.md` である。

#### 合わないことがあったとき

- 配布物かコードを直すときは、直した後の `main` で全部の検証をしてタグを付け直し、公開用のワークフローを同じ版で実行し直す（下書きは置き換わる。公開済みの版は出し直せない）。直した内容に関わる項目を確かめ直す。
- 説明の誤りは、Release の本文なら下書きの画面で直せる。ワークフローを実行し直すと下書きは作り直されるので、画面での修正は最後の実行の後に行う。README・設計書・`scripts/release-notes.ts` の修正は `main` に入れる。公開リポジトリに出るのは、次に公開用のワークフローを実行したときである。

## 3. カバレッジの目安

| 対象 | 目標 |
|---|---|
| tepst-model / tepst-convert | 行カバレッジ 90% 以上 |
| tepst-render | 主要な経路のみ（コンパイル・PDF・SVG・エラー） |
| editor-core | Tiptap の command とストアは 80% 以上 |
| app-core | Action と状態は 80% 以上（UI なしで単体テストする） |
| app（UI） | E2E で担保する（単体テストは必須にしない） |

## 4. Vitest の設定

- TS のテストは各パッケージの `vitest.config.ts`（契約テストは `vitest.contract.config.ts`）で設定し、`pnpm -r test` でパッケージごとに並行して実行する。
- **どの設定ファイルにも `fsModuleCachePath: 'node_modules/.vitest-cache'` を書く**（パッケージを追加したときも同じ）。Vitest 5 の `fsModuleCache`（変換結果のキャッシュ。既定で有効）は、何も指定しないとワークスペースのルートの `node_modules/.vitest-cache` を全パッケージで共有する。lockfile が変わった直後の初回は、最初に起動したプロセスがキャッシュ全体を削除するため、並行して書き込んでいる別のパッケージと衝突して起動に失敗する（Linux では `ENOTEMPTY` になることを確かめた。Windows で起きた `EPERM` も同じ原因と考えられる。開発リポジトリ#52）。相対パスは Vitest の `root`（`pnpm -r test` ではパッケージのディレクトリ）から解決されるので、パッケージごとの `node_modules/` の下に分かれる。
- ルートの `node_modules/.vitest-cache` は （開発リポジトリ#52） の修正後は使わないので、手元に残っていれば消してよい。
- **性質テスト（fast-check）の時間の上限（開発リポジトリ#443）:** パッケージ全体の `testTimeout` は既定（5 秒）のままにし、時間のかかる性質テストごとに `it(..., timeoutMs)` で上限を指定する（通常の単体テストでの無限ループや未解決の Promise を 5 秒で検出し続けるため）。検出力を落とさないよう、`numRuns` は原則として減らさない。上限は、無負荷の `vitest run` の所要時間に対して 5〜10 倍以上の余裕（負荷のある Windows での並行作業や複数 worker の競合に耐える値）を見込み、処理の種類と所要時間に応じて次の段階から選ぶ。
  - 無負荷で 100ms 未満の軽い性質テスト（インラインのみの純粋関数など）: 既定（5 秒）のまま（負荷で落ちるようになったら `15_000` に上げる）
  - エディタをマウントせず、文書や表の生成・ProseMirror ノードの往復・大量サンプリング（`fc.sample`）を行う性質テスト（無負荷で 100ms〜1 秒程度）: `15_000`（15 秒）
  - エディタ（happy-dom ＋ Tiptap の `Editor`）を繰り返しマウント・操作する性質テスト（無負荷で 2〜5 秒程度）: `30_000`（30 秒）
  - 1 試行の中でエディタを何度もマウントし直すなど、無負荷でも 5 秒を超える性質テスト: `60_000`（60 秒）

## 5. ローカル検証の手順

**検証の正本はローカルで、PR の前に、ローカルで検証を実行し、結果を PR 本文に貼る**（iwnevaf 決定 / 2026-11-10 / 会話、開発リポジトリ#199）。全部を毎回実行する方針から、変更範囲に応じた 2 段階の検証に改めた（iwnevaf 決定 / 2026-11-11 / 開発リポジトリ#204、§5.3）。[ADR-0010](adr/0010-verification-scope-and-resources.md) は提案中で、マージで承認になる。12 月以降もこの運用を継続する（§5.5）。

> **実装の状況:** 工程ごとのピークメモリの計測と、並列度の上限は実装済み（開発リポジトリ#218。§5.7）。排他ロックと共有の `CARGO_TARGET_DIR` は実装済み（開発リポジトリ#219。§5.8）。`--changed`（範囲選択）と範囲ごとのスクリプトは実装済み（開発リポジトリ#220。§5.3）。検証の証跡と `verify:check` は実装済み（開発リポジトリ#221。§5.6）。**既定は `--changed`**（範囲選択。ADR-0010 D3）で、全部を実行するのは `--full`（`pnpm verify:full`）である。レビューの基準は、テストが通ること、実害のあるコードがテストをすり抜けないことである。

### 5.1 一式を実行する

```bash
pnpm verify:local                    # 既定は変更範囲だけ（--changed。§5.3）。静的解析が失敗したら、テスト・ビルドは実行しない
pnpm verify:local --full             # 全部（pnpm verify:full と同じ。フェーズの区切りとリリース前は必須）
pnpm verify:docs                     # 範囲ごとのスクリプト（docs・ts・rust・wasm・full。§5.3）
pnpm verify:local --only fmt,clippy --allow-partial  # 一部だけ（修正の途中の確認用）
pnpm verify:local --skip contract --allow-partial    # 一部を外す（外したものは PR に理由を書く）
pnpm verify:local --allow-missing-tools              # 未導入のツールを許す（PR に理由を書く）
pnpm verify:local --list                             # ステップの一覧（ロックは取らない）
pnpm verify:local --help                             # オプションの一覧（ロックは取らない）
pnpm verify:local --lock-timeout 30                  # ロックの待機の上限を 30 分にする（既定 120 分。§5.8）
pnpm verify:local --no-lock                          # 排他ロックを取らない（PR に貼る結果には使わない。§5.8）
pnpm verify:local --no-fail-fast                     # 静的解析が失敗しても、テスト・ビルドまで実行する
```

- 実装は `scripts/verify-local.ts`（要約は `.md` にすると textlint が拾うので `.txt` で保存する）。各ステップの名前・成否・所要時間・ピークメモリを表示し、最後に PR 本文へ貼れる Markdown の要約を出す（末尾に検証の証跡が付く。§5.6。`target/verify-local/summary.txt` にも保存する。各ステップのログと、メモリの採取の全件 `memory.csv` も同じ場所に残る）。メモリの計測と並列度の上限は §5.7。
- **終了コードが 0 になるのは、必要なステップ（範囲選択で選んだもの。`--full` なら全部）を全部実行して失敗が無いときだけ**である。CI を止めている間は、この終了コードと要約が検証の全部なので、検証が抜けたまま 0 にならないようにしている（レビュー指摘 / PR 開発リポジトリ#200）。
  - 1: 失敗がある。または、ツールが未導入でスキップした（`--allow-missing-tools` のときだけ許す）。または、`--only` / `--skip` でステップを外した（`--allow-partial` のときだけ許す）。
  - 2: 使い方の誤り（`--only` / `--skip` の値が空、知らないステップ名（全部のステップのどれでもない名前）、知らない引数）。3: 予期しないエラー。4: 排他ロックを待機の上限まで待っても取れなかった（§5.8）。シグナルで終わったときは、慣例の 128 + シグナル番号（`SIGHUP` 129・`SIGINT`（Ctrl+C）130・`SIGTERM` 143・Windows の `SIGBREAK`（Ctrl+Break）149）。
  - 要約の見出しは、完全な成功なら「失敗なし」、スキップがあれば「失敗なし・スキップ N 件」、`--only` / `--skip` を使ったら「一部のみ実行（全部ではない）」と出る。外したステップも表に「スキップ」（備考: `--only の対象外`・`--skip で除外`）で載る。
  - **範囲選択との組み合わせ:** `--only` / `--skip` の名前は、範囲選択の前の全部のステップ（`--list` に出るもの）と照合する。範囲選択で既に外れたステップを `--skip` に書いても、何もしない（範囲選択の結果のまま。エラーにしない）。`--only` に書いたステップは、範囲選択で外れていても実行する（実行者の明示の指示を優先する。エージェント決定 / 2026-11-12 / PR 開発リポジトリ#227）。そのときは、要約に「範囲外だが --only で指定したので実行した」行が出る。cargo・pnpm の対象は、範囲選択で選んだ crate・パッケージが無ければ全体になる。`--only` で外した残りのステップの扱いは変わらない（範囲の中のものは `--only の対象外` で、`--allow-partial` が要る。範囲の外のものは `範囲外` のまま）。
  - `--allow-missing-tools`・`--allow-partial` の 2 つのフラグは、修正の途中の確認や、導入できないツールがあるときの明示のための逃げ道である。**PR に貼る最終の結果には使わない**（使ったときは、理由を PR に書く）。
- **2 段の実行（開発リポジトリ#434）:** ステップは、前の段（静的解析: `install`・`fmt`・`clippy`・`gen-types`・`lint`・`typos`・`lychee`・`commitlint`・`gitleaks`・`typecheck`）を先に、後ろの段（テスト・ビルド: `deny`・`machete`・`test-rust`・`tauri`・`wasm-check`・`test-ts`・`test-scripts`・`release-bundle`・`privacy`・`contract`・`e2e-electron`）を後に実行する。順序は `scripts/verify-local.ts` の `STATIC_STEPS` が正本である。
  - 前の段は、1 つ失敗しても残りを実行する（誤りをまとめて直せるようにする）。後ろの段は、1 つ失敗しても残りを実行する（従来どおり）。
  - **前の段に失敗があれば、後ろの段は実行しない。** 表では「スキップ」（備考: `静的解析の失敗（…）で実行しない`）になり、見出しは「失敗 N 件（静的解析の失敗で、テスト・ビルドは未実行）」、要約の末尾に実行しなかった工程の行が出る。終了コードは 1（その失敗のため）。直してから実行し直す。最後まで実行したいときは `--no-fail-fast` を付ける。
  - 前の段のスキップ（ツールの未導入など）では、後ろの段を止めない（終了コードの扱いは上のとおり）。
  - `deny`・`machete` は後ろの段に置く。新しい勧告（RUSTSEC）など、変更と関係なく落ちることがあり、そのためにテストの結果まで得られなくなるのを避ける（エージェント決定 / 2026-11-27 / 開発リポジトリ#434 の PR）。
  - `tauri`（Windows では Tauri 層の `clippy` と `cargo test`）は、静的解析を含むが後ろの段に置く。Tauri 層のビルドは 1〜2 分かかり、テストと同じ工程で実行するので、前の段を短く保つためである（エージェント決定 / 2026-11-27 / 開発リポジトリ#434 の PR）。
  - 前の段の `clippy`・`typecheck` はコンパイルを伴うので、数十秒〜1 分ほどかかる。それでも、後ろの段（`test-rust`・`contract` など）より短く、落ちたときに早く分かる。
- スクリプト自体のテストは `pnpm test:scripts`（`scripts/verify-local.test.ts`、node:test）で、`verify:local` のステップ `test-scripts` としても実行する。終了コードと要約の見出しの規則を確かめる。
- `commitlint`・`gitleaks` は、`origin/main` と HEAD の分岐点から HEAD までのコミットを見る（CI の PR での範囲と同じ）。**コミットしてから実行する**。事前に `git fetch origin main` で `origin/main` を新しくしておく。
- `--list` は、範囲選択を反映したコマンド（`-p <crate>`・`--filter <パッケージ>` で絞ったもの）を出す。そのため、範囲を決めるのに `git`・`cargo metadata`・`pnpm ls` を起動する（ロックは取らない）。
- 範囲（基準・範囲選択の計画）は、ロックを取った後に決める。ロックを待つ間のコミット・変更も反映するためである。範囲を決めた時点から要約を作る時点までに、HEAD か作業ツリーの状態（未コミットの変更があるか）が変わったら、要約の「コミット」の行の次に警告の行が出る（終了コードは変えない）。そのときは実行し直す。
- 所要時間は、キャッシュが無い初回は長い（Rust のビルドと `contract` が大きい）。2 回目以降は短くなる。

### 5.2 必須チェックとの対応

必須のチェックは 07 §3.1 の `lint`・`test-rust`・`wasm-check`・`test-ts`・`contract`。次の表の各行が、停止前の `ci.yml` の手順と 1 対 1 に対応する（表は CI のジョブの順。実行する順は §5.1 の 2 段）。必須のチェックを変えるときは、07 §3.1・この表・`scripts/verify-local.ts` を同じ PR で直す。

| ステップ | 元のジョブ | コマンド |
|---|---|---|
| `install` | 全ジョブ | `pnpm install --frozen-lockfile` |
| `fmt` | `lint` | `cargo fmt --all --check` |
| `clippy` | `lint` | `cargo clippy --locked --workspace --exclude tepst-tauri --all-targets --all-features -- -D warnings`（Tauri 層を外す。07 §3.1） |
| `gen-types` | `lint`・`test-ts` | `pnpm gen:types`（型検査と ESLint の前に要る） |
| `lint` | `lint` | `pnpm lint`（ESLint・Prettier・textlint・markdownlint・knip） |
| `typos` | `lint` | `typos` |
| `deny` | `lint` | `cargo deny --locked check` |
| `machete` | `lint` | `cargo machete` |
| `lychee` | `lint` | `git ls-files "*.md" \| lychee --files-from -`（下記） |
| `commitlint` | `lint`（PR のみ） | `pnpm exec commitlint --from <分岐点> --to HEAD` |
| `gitleaks` | `lint` | `gitleaks git --no-banner --redact --log-opts=<分岐点>..HEAD .` |
| `test-rust` | `test-rust` | `cargo test --locked --workspace --exclude tepst-tauri --all-features`（Tauri 層を外す。07 §3.1） |
| `tauri` | `lint`・`test-rust` の Tauri 層 | Windows: `cargo clippy --locked -p tepst-tauri --all-targets --all-features -- -D warnings && cargo test --locked -p tepst-tauri --all-features`（必須）。それ以外: `cargo xwin clippy --locked -p tepst-tauri --target x86_64-pc-windows-msvc --all-targets --all-features -- -D warnings`（cargo-xwin が無ければスキップ。07 §3.1） |
| `wasm-check` | `wasm-check` | `cargo build --locked -p tepst-model -p tepst-convert -p tepst-render --target wasm32-unknown-unknown` → `pnpm check:wasm-size`（07 §3.1） |
| `typecheck` | `test-ts` | `pnpm typecheck` |
| `test-ts` | `test-ts` | `pnpm test` |
| `test-scripts` | （ローカルのみ） | `pnpm test:scripts`（`verify-local.ts` 自体のテスト） |
| `release-bundle` | （ローカルのみ） | `pnpm check:release-bundle`（本番ビルドに開発版だけの項目が入らないことの検査。Tauri 版・Electron 版の renderer の Vite のビルドを本番と開発の 2 通りずつ。Rust・WASM は要らない。04 §5.5。開発リポジトリ#327） |
| `privacy` | （ローカルのみ） | `pnpm check:privacy`（公開ツリーの秘匿情報の検査。`scripts/verify-privacy.ts`。下の項目。ADR-0013 の D7。開発リポジトリ#562） |
| `contract` | `contract` | `pnpm test:contract`（wasm-pack が要る） |
| `e2e-electron` | （ローカルのみ） | `pnpm test:e2e:electron`（Electron の画面が必要。§2.4） |

- **lychee は追跡している Markdown に絞る**。停止前の CI は `lychee './**/*.md'` で、`pnpm lint:extra` も同じ書き方だが、`git ls-files` なら追跡しているファイルだけなので、CI のチェックアウトと同じ対象になり、OS によらない（`node_modules` や `target` の走査も避けられる）。`pnpm lint:extra` の側は、`lychee.toml` の `exclude_path` で `[\\/]` を許して Windows でも `node_modules`・`target` を除外する（開発リポジトリ#575）。
- Windows では PowerShell・Git Bash のどちらでも動く（ステップのコマンドは `shell: true` で実行する）。
- スクリプトの中から `pnpm`・`cargo` などを引数の配列で起動するときは、`scripts/spawn-command.ts` の `spawnCommandSync` を使う（開発リポジトリ#584）。Windows では引数を自前で引用して 1 本のコマンド文字列にし、`shell`（cmd.exe）経由で起動する（`pnpm` は `.cmd` で、`shell` 無しでは起動できない）。Linux・macOS では `shell` を使わず、引数の配列をそのまま渡す。引数の配列と `shell: true` を併用しない（Node は引数をエスケープせずに連結し、DEP0190 の警告を出す）。cmd.exe で安全に引用できない文字（`"`・`%`・`!`・改行）を含む引数は、Windows では起動せず、起動の失敗と同じ形（`status` が `null`、`error` に理由）で返す。`=`・`,`・`;` はバッチの `%1` などで区切りになるので引用する。
- **`privacy`（公開ツリーの秘匿情報の検査。開発リポジトリ#562。ADR-0013 の D7・D14）:** 公開リポジトリに出す形（公開ツリー。07 §4.4）をメモリの上で作り、`private/ng-words.txt` の NG ワード（ローカルのパス・旧版のリポジトリ・開発リポジトリの名前・公開しないファイルへの参照など）を、各行とファイルのパスで探す。見つかったら `パス:行: NG ワード` を並べて失敗にする。バイナリは中身を見ない。
  - `private/` が無ければ、スキップ（備考: `private/ が無い（公開版のため…）`）にする。対象が無いだけのスキップ（`benign`）なので終了コードは 0 だが、見出しのスキップの件数に数える。公開リポジトリで `pnpm verify:full` を実行しても失敗しない。開発リポジトリで一覧を消すとスキップになり、タグの条件（スキップ 0 件。ADR-0013 の D8。開発リポジトリ#563）を満たさないので、公開は止まる。`private/` があるのに一覧が無い・空のときは失敗にする（検査の空振りを防ぐ）。
  - 公開用のワークフローでは `--require-private` を付け、`private/` が無ければ失敗にする（D14）。作り済みの公開ツリーは `--dir <ディレクトリ>` で検査する。
  - PR では、範囲によらず実行せず、`main` の全部の検証に回す（§5.3）。
- **Tauri 層（`tepst-tauri`）は `clippy`・`test-rust` から外し、`tauri` の工程で Windows 向けに検証する**（iwnevaf 決定 / 2026-11-12 / 開発リポジトリ#222 のコメント。理由と方針は 07 §3.1）。GTK の無い Linux でも `clippy`・`test-rust` が通る。Linux で Tauri 層のビルドが通ることは必須にしない。
- 各ステップには、並列度の上限の環境変数（`CARGO_BUILD_JOBS`・`VITEST_MAX_WORKERS`・`pnpm_config_workspace_concurrency`。§5.7）を渡す。コマンドと、検査する対象は変えない。

### 5.3 PR に貼る結果

- **検証は 2 段階にする**（iwnevaf 決定 / 2026-11-11 / 開発リポジトリ#204）。
  - **開発中:** `cargo fmt`、変更した crate の `cargo check` / `cargo test`、変更した package の lint / typecheck / test。
  - **PR の前:** 下の範囲選択をした `pnpm verify:local`。
- **軽い検証と重い検証**（iwnevaf 決定 / 2026-11-12 / 会話。ADR-0010 D9）。
  - **軽い検証**（静的解析程度）: `fmt`・`lint`・`typos`・`commitlint`・`gitleaks`・`lychee`・`typecheck`・`test-scripts`、変更した package の unit、**変更した crate の `cargo check` と `cargo test`**。エージェントは自分の判断で実行してよい。変更した crate のコンパイルとテストが通ることは、保証する。OS に依存しない crate なら、Windows でも Linux でもよい。
  - **重い検証:** workspace 全体の `clippy`・`test-rust`、`wasm-check`、`contract`、E2E。**必要なとき（下の範囲選択の条件）と、iwnevaf が指示したときだけ**実行する。「不安なとき」（OS 固有の機能に触れたときなど）に、エージェントが自分の判断で足さない。
  - 目安（クラウドの Linux・4 コアでの実測）: `tepst-model`・`tepst-convert`・`tepst-render` の `cargo check` は、キャッシュが無い初回が 1 分 37 秒、1 行変えた後の再実行が 0.5 秒。初回のほとんどは、Typst の依存のコンパイルである。工程ごとのピークメモリは `verify:local` の要約に出る（§5.7）。3 つの worktree を並行したときの値は、iwnevaf の実機で測る（**未確認**）。
- **範囲選択（`--changed`。実装済み。開発リポジトリ#220、`scripts/verify-scope.ts`）。** 変更したファイルは、基準（`--base`。既定は `origin/main` との分岐点）から HEAD までのコミットと、まだコミットしていない変更・追跡していない新しいファイルを合わせたものである（多めに実行する側に倒す）。
  - **`main` に回す工程（開発リポジトリ#435。[ADR-0012](adr/0012-full-verification-on-main.md)。提案中）:** `contract` と `e2e-electron` は、下の表の条件に当たるときだけ PR で実行する。下の「全部を実行する変更」でも、条件に当たらなければ PR では実行せず、`main` の全部の検証（`pnpm verify:full`）に回す。`contract` は、（開発リポジトリ#435） より前に PR で実行していた変更（`crates/`・バインディングの、境界ではない部分）でも `main` に回す。要約の表では「スキップ」（備考: `main の全部の検証で実行する（理由）`）になり、終了コードと `verify:check` に影響しない。範囲を判定できないとき（基準が分からない・`cargo metadata` が失敗した・どの規則にも当たらないファイルがあるなど）は、これまでどおり全部を実行し、`privacy` のほかは `main` に回さない。`privacy`（§5.2）は、公開前の整理（開発リポジトリ#561・開発リポジトリ#565）が済むまで今の `main` でも落ち、PR の変更の正しさとも関係しないので、範囲によらず PR では実行しない（エージェント決定 / 2026-12-05 / PR 開発リポジトリ#571）。PR で確かめたいときは `pnpm check:privacy` を単独で実行する。正本は `scripts/verify-scope.ts` の `MAIN_ONLY_STEPS`・`isContractBoundary`。
  - **全部を実行する変更:** `crates/tepst-model/`（`gen:types` を経て TS にも波及する）・`schemas/`・`fixtures/`（`*.md` も含む）・`Cargo.lock`・`pnpm-lock.yaml`・ツールチェーン（`rust-toolchain(.toml)`・`.nvmrc`・`.node-version`・`.npmrc`）・ルートの `package.json`（`packageManager`・`engines`・scripts）・`pnpm-workspace.yaml`・ルートの `Cargo.toml`・`.cargo/`・`clippy.toml`・`rustfmt.toml`・`resources/`・検証のスクリプト自体（`scripts/verify-*.ts`）。
  - **判定できないファイル**（下のどの行にも当たらないもの）と、`git diff`・`cargo metadata`・`pnpm ls` が失敗したとき、基準との分岐点が分からないときも、全部を実行する。要約の「スクリプト」の行に理由が出る。
  - **説明の Markdown**（`fixtures/` の外の `*.md`）は、crate やパッケージの中にあっても、コードの変更として扱わない。コードが読む `.md`（`include_str!` の doctest・`?raw` の import など）を入れるときは、`scripts/verify-scope.ts` の `isProse` から除き、全部を実行する条件か crate・パッケージの対象に入れる（`verify:check` も同じ定義で再検証の要否を決めるため。§5.6）。
  - **工程ごとの条件:**

    | 工程 | 実行する条件 | 範囲 |
    |---|---|---|
    | `install`・`fmt`・`gen-types`・`lint`・`typos`・`commitlint`・`gitleaks`・`test-scripts` | 常に実行する（軽い工程。`gen-types` は `lint` の型情報に要る） | 全体 |
    | `deny`・`machete` | `Cargo.toml`（crate のもの）・`deny.toml` の変更時（`Cargo.lock` は全部を実行する） | 全体 |
    | `lychee` | `*.md`・`lychee.toml`・`.lycheeignore` の変更時 | 追跡している Markdown |
    | `clippy`・`test-rust` | crate の中のファイルの変更時（Tauri 層だけの変更は除く） | 変更した crate と、それに依存する crate（`cargo metadata --no-deps` の path 依存をたどる）を `-p` で並べる。Tauri 層（`tepst-tauri`）は並べない |
    | `tauri` | Tauri 層か、それが依存する crate の変更時（`apps/tauri/src-tauri/` の中の `tauri.conf.json`・capabilities も含む。`apps/tauri/` の TS だけの変更は除く） | `tepst-tauri`（07 §3.1） |
    | `typecheck`・`test-ts` | パッケージの中のファイルの変更時。ルートの `tsconfig*.json`・`vitest.*`・`eslint.config.*` は全パッケージ | 変更したパッケージと、それに依存するパッケージ（各 `package.json` の workspace の依存をたどる）を `--filter` で並べる |
    | `wasm-check` | `crates/`・`packages/platform/`・バインディング（`apps/electron/`・`apps/web/`・`apps/tauri/src-tauri/`）の変更時 | 全体 |
    | `contract` | エンジンの境界の変更時: `crates/tepst-model/`・`crates/tepst-napi/`・`crates/tepst-native/`・`crates/tepst-wasm/`・`crates/tepst-render/tests/`・`packages/platform/`・`apps/electron/`・`apps/web/`・`fixtures/`・`schemas/`（説明の Markdown を除く。開発リポジトリ#435） | 全体 |
    | `release-bundle` | 開発版と本番版の分け方に関わるファイルの変更時（開発リポジトリ#327。04 §5.5）: `packages/app-core/src/dev-placeholders.ts`・`placeholder-action.ts`・`packages/app-core/package.json`（`sideEffects`・`exports`）、`apps/*/vite.config.*`・`apps/electron/electron.vite.config.*`、入口（`apps/*/src/main.ts`・`apps/electron/src/renderer/main.ts`）、`scripts/dev-build.ts`・`scripts/verify-release-bundle.ts`、`eslint.config.js`（`DEV_PLACEHOLDERS`）。全部を実行する変更でも実行する（`main` に回さない） | Tauri 版・Electron 版（renderer） |
    | `e2e-electron` | `e2e/` のテスト・設定の変更時 | Electron の全シナリオ |
    | `privacy` | PR では実行しない（`main` の全部の検証だけ。開発リポジトリ#562） | 公開ツリー |

  - **常に実行する工程だけで足りるファイル:** `docs/`・`*.md`・`.github/`・`.vscode/`・`prototypes/`・`private/`・`publish/`（公開の設定と公開リポジトリだけで使うファイル。07 §4.4）・`scripts/`（`verify-*.ts` を除く。`scripts/dev-build.ts` は、上の表のとおり `release-bundle` も実行する）、lint の設定（Prettier・textlint・markdownlint・knip・typos・commitlint・lefthook。`.textlintignore` などの除外の設定も含む。lychee の設定 `lychee.toml`・`.lycheeignore` は、上の表のとおり `lychee` も実行する）・`.gitignore` など。追跡しているファイルがどれも「判定できないファイル」にならないことを、`scripts/verify-scope.test.ts` で確かめる（設定ファイルを足したら、規則にも足す）。同じテストファイルの crate・パッケージの表は、実際の workspace（`cargo metadata`・`pnpm ls`）と一致することを確かめている。crate・パッケージ・path 依存を変えたら、`scripts/verify-scope.test.ts` の表も直す。
  - textlint は、決定（D4）では `*.md` の変更時だけの工程だが、`lint`（`pnpm lint`）の一部なので、`lint` と一緒に常に実行する。`lint` を分けると、ステップの表と停止前の CI との対応（§5.2）が変わるためである。軽い工程なので、負荷は小さい。
  - TS のパッケージの範囲は、`pnpm --filter "...[<base>]"` に任せず、自前で求める。Rust と同じ規則（変更したファイル → 持ち主 → 依存するもの）でテストでき、未コミットの変更の扱いもそろうためである。
  - 範囲選択で外した工程は、要約の表に「スキップ」（備考: `範囲外（変更に関わらない）`）で出る。終了コードには影響しない。見出しは「範囲選択（全部ではない）」で始まる。
- **範囲ごとのスクリプト（実装済み。開発リポジトリ#220。ADR-0010 D11）:** 範囲を名前で指定する。要約の「スクリプト」の行に、起動したスクリプトの名前（足した引数も含む）と範囲が出る。`--only` / `--skip` を使ったときは、その行の末尾に「--only / --skip を指定」と出る（実際に外れた工程があるかは、見出しの「一部のみ実行」と表で分かる）。相当する範囲の `rust` は、`clippy`・`test-rust`・`tauri` のどれかを実行するときだけ出る（`deny.toml` だけの変更は `docs`）。`release-bundle` は `ts` の範囲に入るので、それを実行するときは `ts` が出る（TS のパッケージに属さない `scripts/dev-build.ts` だけの変更でも `docs・ts`。開発リポジトリ#327）。

  | スクリプト | 範囲 | 実行するステップ | 分類（D9） |
  |---|---|---|---|
  | `pnpm verify:docs` | `docs` | `install`・`fmt`・`gen-types`・`lint`・`typos`・`lychee`・`commitlint`・`gitleaks`・`test-scripts` | 軽い |
  | `pnpm verify:ts` | `ts` | docs ＋ `typecheck`・`test-ts`（全パッケージ）・`release-bundle` | 軽い |
  | `pnpm verify:rust` | `rust` | docs ＋ `deny`・`machete`・`clippy`・`test-rust`（Tauri 層を除く workspace 全体）・`tauri` | 重い |
  | `pnpm verify:wasm` | `wasm` | docs ＋ `wasm-check`・`contract` | 重い |
  | `pnpm verify:full` | `full` | 全部（`--full`） | 重い |
  | `pnpm verify:changed` | 変更範囲 | 上の表の条件で選んだステップ（`--changed`）。要約に、相当する範囲（例: `docs・ts`）と、crate・パッケージの一覧が出る | 変更範囲による |

  - `--scope <範囲>` でも同じ。範囲の外のステップのうち、**変更範囲から必要なもの**は「スキップ」（備考: `変更範囲から必要（理由）だが verify:<範囲> の範囲外`）にして、終了コードを 1 にする（`--allow-partial` で緩める）。範囲が足りないまま PR に貼らないためである。要らないものは「範囲外」で、終了コードに影響しない。
  - `--changed` は、変更範囲に合う範囲を組み合わせて選ぶ仕組みである（例: UI だけの変更は `docs・ts`、`tepst-convert` の変更は `docs・rust・wasm`）。PR の前は、通常これを使う。クラウドのエージェント（D7）は、軽い検証として `pnpm verify:docs`・`pnpm verify:ts` を使える。クラウドの浅いクローンなどで `origin/main` との分岐点が分からないと、範囲選択が全部に倒れ、範囲の外の重い工程が「変更範囲から必要」になって終了コードが 1 になる。先に `git fetch origin main`（必要なら `--unshallow`）を実行するか、`--allow-partial` を付けて、その理由を PR に書く。

- **`main` での全部の検証:** **`pnpm verify:full`** で実行する。既定の `pnpm verify:local` は `--changed` なので、`main`（基準 = HEAD）では変更が無く、常に実行する軽い工程だけになる（そのときは、要約に `pnpm verify:full` を案内する「注意」の行が出る）。重い検証は PR ごとではなく、ここでまとめて行う（iwnevaf 決定 / 2026-11-27 / 会話、開発リポジトリ#435。[ADR-0012](adr/0012-full-verification-on-main.md)。提案中）。
  - **いつ:** 前回のタグから PR を 5 件ほどマージしたとき。危ない変更（全部を実行する変更、Tauri 層・バインディングの変更）をマージした後。フェーズの区切りとリリースの前（**必須**）。`tepst-convert`・`tepst-render` の中身だけの PR は、`contract` を `main` に回しても危ない変更に数えず、件数で拾う。
  - **誰が:** iwnevaf か、iwnevaf が指示したエージェント（重い検証は、iwnevaf が指示したときだけ）。エージェントは、マージの後の片付けで、条件に当たれば iwnevaf に知らせる。
  - **通ったら:** 同じ作業ツリーで、続けて **`pnpm verify:tag`** を実行する（開発リポジトリ#563。`scripts/verify-tag.ts`）。`target/verify-local/summary.txt` の証跡を照合し、条件を満たせば、要約の全文（検証の証跡を含む）をメッセージにした注釈付きのタグ `verified/<YYYY-MM-DD>`（日付は日本時間（Asia/Tokyo）の今日で、実行環境のタイムゾーンによらない。`--date` で変えられる。同じ日の 2 回目は `verified/<YYYY-MM-DD>.2`、3 回目は `.3`）を、証跡の HEAD に付ける。push はしない。push は、iwnevaf か、iwnevaf が指示したエージェントが `git push origin <タグ>` で行う（コマンドが最後に案内する）。
    - **条件**（[ADR-0013](adr/0013-public-release-repository.md) の D8・D11。どれかに外れたら、理由を出し、タグを付けずに終了コード 1 にする）: `pnpm verify:check --require-full`（§5.6）が、手元の HEAD とログ（`--logs`。既定は要約と同じディレクトリ）で OK になる。つまり、範囲（`mode`）が全部（`full`）で、全工程が成功している（スキップは §5.6 の例外の一覧のものだけ）、作業ツリーが `clean` で `drift` が無い、記載の HEAD が今の HEAD と同じ。加えて、記載の HEAD が `origin/main` と同じである。
    - 先に `git fetch origin --tags` で、`origin/main` と手元のタグを最新にしておく（コマンドはネットワークに触れない。手元の `origin/main` と比べ、手元のタグを見て名前を決める）。条件だけを確かめるときは `--dry-run`、要約の場所を変えたときは `--file <パス>` を付ける（`--help`）。
    - 付けたタグは、`git cat-file tag <タグ> | sed '1,/^$/d' | pnpm verify:check --require-full --head <タグのコミット>` で照合できる（公開用のワークフローも同じ照合をする。ADR-0013 の D12）。
  - **落ちたら:** 不具合の Issue を作って要約を貼り、その修正の PR を他より先に行う。原因の PR は、前回のタグから `git bisect start --first-parent main <前回のタグ>` でたどる（マージコミットだけを調べる）。修正がマージされたら、全部の検証をやり直してタグを付ける。
- **実行の順序:** PR の前の検証は、worktree をまたいで 1 つずつ実行する（ロックで排他。実装済み。§5.8）。通ったら PR にし、**レビューではテストを再実行しない**。レビューの指摘の修正は、**コードを変えたときだけ**変更範囲の検証を再実行する（docs・コメントのみなら不要）。
- 省くのは、上の範囲選択と 5.4 の理由があるものだけにする。範囲選択で外した工程は、要約に「スキップ」（理由つき）で出す。範囲の判定が外れた（漏れた）ときは、`scripts/verify-scope.ts` の規則とそのテストを直す。
- **PR のときに、最新の HEAD でローカル検証を 1 回実行し**、PR 本文の「ローカル検証の結果」欄に、`pnpm verify:local` が出した要約をそのまま貼る（どんな検証をして、どんな結果だったか）。末尾の「検証の証跡」の折りたたみも含めて、書き換えずに貼る（§5.6）。貼る前に `pnpm verify:check --file target/verify-local/summary.txt --logs target/verify-local` で OK になることを確かめる。修正して再実行したら、最後の結果に差し替える（証跡のブロックは 1 つだけにする）。要約のコミットが PR の最新の HEAD と違うときは、コードを変えた分だけ再実行する。**実行していない検証を、実行したと書かない**（§5.6）。
- **レビュー:** レビュアーは検証を再実行せず、要約を読んで**本当にその検証だけで足りるか**を見る（6.1）。
- 失敗したステップが他の PR・`main` に由来すると思うときは、その根拠（`main` でも同じく失敗する、など）を PR に書く。黙って外さない。

### 5.4 ローカルで実行できないものの扱い

実行できなかったもの・結果が環境によって違いうるものは、**PR 本文に何をなぜ実行しなかったかを書く**。要約の「スキップ（未導入）」がそのまま残るので、書き忘れの目印になる。

| 場合 | 扱い |
|---|---|
| ツールが未導入（gitleaks など） | 07 §1 の手順で入れて実行する（gitleaks は `winget install Gitleaks.Gitleaks`）。入れていないと終了コードが 1 になる。どうしても入れられないときだけ `--allow-missing-tools` を付け、要約の「スキップ」を PR に残して理由を書き、レビューで秘密情報が無いことを目で確かめてもらう（CI を止めている間は、ほかに検査する場所が無い） |
| ubuntu 固有の差（改行・パスの区切り・権限など） | Windows で通っても ubuntu で落ちることがある。パス・改行・ファイル名の大小・Linux の依存に触れた PR では、PR に「ubuntu は未確認」と書き、WSL や Docker が使えるならそこで `pnpm verify:local` を実行する。リリース前には Linux で一度全部実行する。**Tauri 層の Linux のビルド（WebKitGTK・GTK）は検証の範囲に入れず、通ることを必須にしない**（07 §3.1。GTK の入れ方は 07 §1.1） |
| Windows 実機の確認（Tauri 層・`cfg(windows)` など） | **毎回の PR は Linux 相当の検証だけにする**（Tauri 層は `cargo check`。可能なら `cargo-xwin` でクロスチェックする）（iwnevaf 決定 / 2026-11-11 / 開発リポジトリ#204）。実装は `verify:local` の `tauri` の工程で、Windows 以外では cargo-xwin があれば Windows 向けの `clippy` を実行し、無ければスキップする。Windows で `verify:local` を実行すると、`tauri` の工程が Tauri 層の `clippy` と `cargo test` を必須で実行する（07 §3.1）。Windows 実機の確認は、**フェーズの区切りとリリース前は必須**、それ以外は iwnevaf が不安なときに任意で行う。次の条件は必須ではなく**目安**で、当てはまる PR では PR に「Windows 未確認」と書く: `apps/tauri/**`・capabilities・`cfg(windows)`・`tepst-native` のパス処理・エディタの IME。**当てはまる PR でも、iwnevaf が指示しない限り、エージェントは Windows の検証を自分の判断で行わない**（iwnevaf 決定 / 2026-11-12 / 会話） |
| 外部エージェント（クラウドのコンテナ）での作業 | クラウドが担当するのは、PR の検証が `verify:docs`・`verify:ts` の範囲に収まる Issue（iwnevaf 決定 / 2026-11-16 / 会話）。最新の HEAD でそのスクリプトを実行し、要約を PR に貼る（`verify:check` が OK になること）。それ以外（Rust・platform・バインディング・fixtures・schemas・ロックファイル）は、iwnevaf のマシンで `verify:local` を実行する。実行していない検証は、PR に「未実行」と書く。iwnevaf が指示して、クラウドが Rust の変更に着手した場合は、検証を行わずに Draft の PR にし、「未検証」と書く。実機で `verify:local` を実行して要約を貼るまで、レビューに出さない |
| 実機での手動確認（IME・ダイアログの見た目や操作性など） | 自動テストで確かめきれない操作・表示を確認する（§2.4 の注記）。確かめた環境と手順を PR に書く。確かめていないときは「未確認」と書き、iwnevaf に実機確認を頼む |
| Node 26 の `test-ts`（07 §1 は 26 で動かすことを妨げないとしている） | 手元が 24 のときは未確認。Node 26 に関わる変更（API・依存の追加）の PR では、`.nvmrc` を使わず 26 で `pnpm test` を実行して書く |
| Electron E2E（Playwright） | `verify:full` と、E2E のテスト・設定を変えたときに実行する。Linux で画面がない場合は `xvfb-run -a pnpm verify:local` を使う（§2.4）。画面を用意できない場合は `--skip e2e-electron --allow-partial` を指定し、PR に理由を書く |
| Tauri E2E（WebdriverIO） | Windows 実機の確認に合わせて `pnpm test:e2e:tauri` を実行する（§2.4）。Windows のデスクトップセッションと WebView2 の版に対応する WebDriver が必要なため、`verify:local` とは別に実行する。PR では実行の有無と結果を記載する |

### 5.5 GitHub Actions とローカル E2E

12 月以降も GitHub Actions の CI の停止を継続し、現行のローカル検証の運用を維持する。E2E はローカルで整備し、各環境で §2.4・§5.4 の手順に従って実行する（iwnevaf 決定 / 2026-11-21 / 会話、開発リポジトリ#144）。

### 5.6 検証の証跡と、検証の検証（実装済み。開発リポジトリ#221）

iwnevaf 決定 / 2026-11-12 / 会話（ADR-0010 D11）。実装は `scripts/verify-evidence.ts`（証跡の形・照合の規則。純粋関数）と `scripts/verify-check.ts`（`pnpm verify:check`）。

- **目的は、実行していない検証を「実行した」と PR 本文に書くこと（ハルシネーション）の防止である。悪意のある偽造の防止ではない**（iwnevaf の意思）。そのため、署名（HMAC）などの秘密鍵は使わない。検証コードは誰でも再計算できる。
- **証跡:** `verify:local` は、要約の「検証コード」の行と、末尾の折りたたみ「検証の証跡」（info string が `json verify-evidence` のコードブロック。中身は JSON）に、次を載せる。要約をそのまま PR 本文に貼れば、証跡も入る。
  - HEAD のコミット SHA（40 桁）と、ツリーのハッシュ（`HEAD^{tree}`）、基準、作業ツリーの状態（`clean` / `dirty`）、実行中に HEAD・作業ツリーが変わったか（`drift`）。
  - 工程ごとの実行コマンド・結果（`pass` / `fail` / `skip` とスキップの理由）・終了コード（実行しなかった工程は `null`）・所要時間（秒、小数 1 桁）。
  - 工程ごとの結果の数値（`metrics`）。ログから読み取る: `cargo test` の通過・失敗・無視の件数とテストのバイナリの数、Vitest の通過・失敗・総数、`node --test` の件数、cargo がビルドした単位の数（`Compiling`・`Checking` の行。キャッシュが効くと 0）、markdownlint の対象ファイル数、lychee のリンク数、commitlint・gitleaks が調べたコミットの数、`pnpm -r` の対象パッケージ数、`check:release-bundle` が検査したビルドの数（`releaseBundleTargets`。開発リポジトリ#327）。実際に実行しないと出ない値である。ESLint・Prettier・textlint は成功時に件数を出さないので、`lint` の数値は markdownlint の分だけである。
  - 工程ごとのログのファイル名・ハッシュ（SHA-256 の先頭 12 桁。改行は LF にそろえる）・行数。ログは `target/verify-local/` に残り、作成者が後から照合できる（下の `--logs`）。
  - 実行したスクリプトの名前（§5.3）と範囲（`full`・`changed`・`scope:<範囲>`）、`verify-local.ts` 自体のハッシュ（先頭 12 桁。改行は LF にそろえる）、プラットフォームと Node の版。
  - 上をまとめて計算した**検証コード**: `code` を除いた証跡を、キーを辞書順に並べた JSON にし、その SHA-256 の先頭 16 桁。記載の空白・キーの順に左右されない。
- **検証の検証（`pnpm verify:check`）:** 要約（PR 本文）を渡すと、次を確かめて OK / NG と理由を出す。終了コードは 0 = OK、1 = NG、2 = 使い方の誤り・`gh` が使えない（理由と `--file` の手順を出す）、3 = 予期しないエラー。

  ```bash
  pnpm verify:check --pr 123                          # PR 本文と最新の HEAD を gh で読む（gh pr view --json body,headRefOid）
  pnpm verify:check --file target/verify-local/summary.txt --logs target/verify-local  # 作成者が貼る前に、ログまで照合する
  pnpm verify:check < body.txt                       # 標準入力から。今の HEAD は --head <ref>（既定は HEAD）
  git cat-file tag <タグ> | sed '1,/^$/d' | pnpm verify:check --require-full --head <タグのコミット>  # verified タグの照合（下の 9）
  ```

  1. 証跡のブロックが 1 つだけあり、読める。版を知っている。本文の「検証コード」の行（要約の行と折りたたみの見出し）が、証跡の検証コードと一致する（古い要約と新しい証跡が混ざっていない）。
  2. 検証コードが、記載された内容から再計算した値と一致する（書き写しの誤り・手書き・一部の書き換え）。
  3. 記載の HEAD のコミットが手元にあり、記載のツリーと `verify-local.ts` のハッシュが、そのコミットの実際のものと一致する。作業ツリーが `clean` で、`drift` が無い。
  4. 記載の HEAD が、今の HEAD（`--pr` なら PR の最新の HEAD）と一致する。違うときは、記載の HEAD が今の HEAD の祖先で、その間の変更が**説明の Markdown**（`fixtures/` の外の `*.md`。§5.3 の範囲選択と同じ定義）だけなら OK（注記を出す。ADR-0010 D2）。それ以外のファイルの変更があれば、そのファイルを挙げて NG。Markdown だけで OK にしたときは、記載の HEAD より後のコミットが `commitlint`・`gitleaks`・`lint`・`lychee` の対象外であることも注記に出し、`pnpm verify:docs` での再実行を勧める（判定は変えない）。
  5. 基準（`--base`。既定は `origin/main`）との分岐点から今の HEAD までの、**コミット済みの**差分で、§5.3 の範囲選択の計画を作り（判定できなければ全部）、必要な工程がすべて成功している（対象が無いだけのスキップ（`commitlint` のコミットが無いなど）は可）。`clippy`・`test-rust` は `--workspace` か、計画の crate を全部 `-p` で並べていること。`typecheck`・`test-ts` は `--filter` が無いか、計画のパッケージを全部 `--filter` で並べていること。後から足した工程のうち、記載の HEAD の `verify-local.ts` が知らないものは除く（下の「工程を足したとき」）。4 で Markdown だけの変更を許したときは、記載の HEAD までの差分で計画を作る（Markdown の変更で `lychee` を必要にしない）。
  6. 失敗した工程が無く、成功の工程の終了コードが 0 である。工程の名前に重複・`verify-local.ts` に無いものが無く、実行した工程（終了コードがある）にログのハッシュと行数がある。
  7. 記載の基準が、基準（`--base`。既定は `origin/main`）との分岐点と同じか、その祖先である（`verify:local --base` で狭めると、`commitlint`・`gitleaks` が PR のコミットの一部しか調べないので NG）。分岐点が分からないときは注記だけ出す。`--no-lock` で実行した証跡は NG（§5.1）。
  8. `--logs <dir>` のときは、各工程のログのハッシュと行数も照合する（作成者の手元だけ。レビュアーの手元にはログが無い）。
  9. `--require-full` のときは、全部の検証の証跡であることも必須にする（`verified/*` のタグの照合。開発リポジトリ#563。[ADR-0013](adr/0013-public-release-repository.md) の D8・D11。実装は `scripts/verify-evidence.ts` の `checkFullRun`）。範囲（`mode`）が `full` である。記載の HEAD が今の HEAD（`--head`。タグのコミット）と同じである（4 の、説明の Markdown だけの変更を許す扱いはしない）。`verify-local.ts` の全工程が証跡にあり、成功している。スキップは、**例外の一覧**（`FULL_SKIP_ALLOWED`）にある工程の、対象が無いだけのスキップ（`benign`）だけを許す。範囲選択・`main` に回した工程・`--skip` で外した工程・ツールの未導入は、どれも NG である。
     - 例外の一覧は、今は `commitlint` だけである。タグは `origin/main` と同じコミットに付けるので、基準（`origin/main` との分岐点）が HEAD そのものになり、調べるコミットが常に無い（各コミットは PR の検証で調べている）。`privacy`（ADR-0013 の D7）は一覧に入れない。`private/` が無いときのスキップ（§5.2）も NG になり、タグは付かない（D14）。一覧を変えるときは、この項目と `FULL_SKIP_ALLOWED` を同じ PR で直す。
     - `--require-full` は、タグのコミットが `main` にあることは確かめない（`origin/main` との一致は `pnpm verify:tag` が確かめる。§5.3）。公開用のワークフローは、`git merge-base --is-ancestor <タグのコミット> origin/main` もあわせて確かめる（ADR-0013 の D12 の 2。開発リポジトリ#564。ワークフローの流れは 07 §4.6）。
  - **工程を足したとき（例: `release-bundle`。開発リポジトリ#327）:** 証跡の形は変わらないので、版（`version`）は上げない。`verify:check` は、記載の HEAD の `verify-local.ts`（証跡を作ったスクリプト。ハッシュは 3 で照合済み）が知っている工程（名前が引用符つきで本文に現れるもの。`stepNamesInScript`）を読む。**後から足した工程の一覧（`scripts/verify-evidence.ts` の `STEPS_ADDED_LATER`。今は `release-bundle`・`privacy`）のうち、そのスクリプトが知らないものは、証跡に無くても要求しない**（注記を出す。開発リポジトリ#531 のレビュー）。免除はこの一覧の工程だけに効く。既存の工程は、記載の HEAD のスクリプトの定義を消しても・書き方を変えても、従来どおり要求する（`main` のチェックアウトでの照合が、PR 側のスクリプトの書き方に左右されない）。工程を足すときは、一覧にも足す（足し忘れても、工程を足す前の PR が誤って NG になるだけで、安全な側に倒れる）。工程を足す前の `main` から分かれた PR を、足した後の `main` のチェックアウトで照合しても、その PR の HEAD で照合したのと同じ判定になり、誤って NG にならない。その工程は、PR が `main` を取り込んだ後の検証で実行される。記載の HEAD のスクリプトが知っている工程が証跡に無いときは、従来どおり NG である。足した後の証跡を、足す前の `verify-check.ts`（足す前の `main` のチェックアウトなど）で照合すると「知らない工程」で NG になる。そのときは、その PR の HEAD をチェックアウトして照合する（下の項目）。この NG は差し戻しの理由にしない。
  - 範囲の計画は、照合する人の作業ツリーの `cargo metadata`・`pnpm ls` で作る。PR のブランチを取ってきて（`git fetch origin pull/<番号>/head` など）、できれば今の HEAD をチェックアウトして実行する（作業ツリーの HEAD が今の HEAD と違うときは注記が出る）。記載の HEAD が手元に無いと NG になる。
  - **限界:** 証跡は秘密鍵で守っていないので、検証コードごと作り直せば通る（目的の外。iwnevaf の意思）。ログの中身が本物かは、作成者の手元の `--logs` でしか確かめられない。数値の妥当さ（テストの件数が以前より極端に減っていないか）は、レビュアーが目で見る。
- **範囲ごとの検証スクリプト（実装済み。開発リポジトリ#220）:** 名前と分け方は §5.3 の表。要約の「スクリプト」の行に、スクリプトの名前と範囲が出る。`--changed` は、変更範囲に合う範囲を選ぶ。

### 5.7 メモリの計測と、並列度の上限

（開発リポジトリ#218）（ADR-0010 D6）。実装は `scripts/verify-memory.ts`。

- **計測:** 各工程の実行中に、500ms ごとに次を採取し、要約の表の「ピークメモリ（全体 / 増分 / 子）」の列に出す。
  - **全体:** システム全体の使用メモリ（`os.totalmem() - os.freemem()`）の最大値と、総量に対する割合。**ほかの worktree・エディタ・ブラウザの分も含む**ので、並行作業の逼迫を見るのはこの値である。`os.freemem()` は、Windows では使える物理メモリ（スタンバイのキャッシュを含む）、Linux では `/proc/meminfo` の `MemAvailable`（Node 22 の libuv 1.51 で確かめた）である。どちらも、解放できるキャッシュを使用中に数えない。macOS は空きページだけを返すので、使用率が高めに出る（macOS は想定していない）。
  - **総量の扱い:** WSL の中で実行すると、総量は WSL の VM に割り当てた量（`.wslconfig` の `memory=`）になる。コンテナ（cgroup）でメモリの上限が総量より小さいときは、総量はホストの値のままなので、要約の「メモリ」の行に上限を注記する（使用率は上限に対する値ではない）。80% の基準は、iwnevaf の Windows 機で、Windows の上で直接実行したときの値で見る。
  - **増分:** 工程の開始前からの増え方。その工程が自分で使った量の目安。
  - **子:** 工程のプロセスの木の RSS の合計の最大値。Linux だけ（`/proc`）。共有ページを重複して数えるので大きめに出る。Windows・macOS では出さない。
  - 要約の上の「メモリ」の行に、全工程を通した全体のピークと、その工程を出す。
  - **単位:** 表示の `GB` は 1024 進（GiB。タスクマネージャーと同じ）で、小数 1 桁に丸める。割合は整数に丸めるので、79.5% 以上は「80%」と出る。増分は負にしない（開始前より減ったら `+0.0GB`）。
  - **記録:** 採取の全件は `target/verify-local/memory.csv` に残る（worktree ごと）。開始時に作り直し（前回の記録は消える）、採取のたびに 1 行ずつ追記するので、検証が途中で終わっても（Ctrl+C・メモリ不足での強制終了など）、そこまでの記録が残る。書けなかったときは警告を出し、検証は続ける。形式は UTF-8・LF・見出しつきで、列は `time`（ISO 8601、UTC）・`step`・`used_bytes`・`total_bytes`・`tree_rss_bytes`（取れないときは空）である。記録の場所は、環境変数 `TEPST_VERIFY_LOG_DIR` で変えられる。`test-scripts` の中で `verify-local.ts` を起動するテストは、これで一時ディレクトリに書き、親の記録を消さない。
- **並列度の上限:** 各工程に、次の環境変数を渡す。既定値は CPU 数（`os.availableParallelism()`）と総メモリから決め、要約の「並列度の上限」の行に出す。

  | 環境変数 | 効く先 | 既定値 | 22 スレッド・32GB | 4 コア・15GB |
  |---|---|---|---|---|
  | `CARGO_BUILD_JOBS` | cargo の並列ジョブ数（`clippy`・`test-rust`・`wasm-check`・`gen-types`・`contract`） | 総メモリ（GiB）÷ 4 の切り捨て、1 以上・CPU 数以下 | 7 | 3 |
  | `pnpm_config_workspace_concurrency` | `pnpm -r`（`typecheck`・`test-ts`）で同時に動かすパッケージ数 | 2（pnpm の既定は 4） | 2 | 2 |
  | `VITEST_MAX_WORKERS` | Vitest の 1 パッケージあたりの worker 数 | CPU 数 ÷ 4 と 総メモリ（GiB）÷ 8 の小さい方（それぞれ切り捨て）、1 以上 | 3 | 1 |

  - 考え方: rustc の 1 ジョブは Typst の依存で最大 2GB ほど使うとみて、検証が使うのは総メモリの半分ほどにとどめる。残りは、ほかの worktree のエディタ・rust-analyzer・開発サーバーの分である。
  - 表の「32GB」の機は、`os.totalmem()` が約 31.6GiB を返す（OS と内蔵 GPU の予約の分だけ少ない）とみた値である。実際の値は、要約の「メモリ」の行の総量で確かめる。CPU 数は `os.availableParallelism()` で、Core Ultra 7 155H は 22 である。
  - **上書き:** 同じ名前の環境変数を設定して `verify:local` を起動する（例: PowerShell は `$env:CARGO_BUILD_JOBS=4; pnpm verify:local`、Git Bash は `CARGO_BUILD_JOBS=4 pnpm verify:local`）。受け付けるのは、先頭が 0 でない 10 進の正の整数（`1`〜`9007199254740991`）だけで、それ以外（空白・符号・小数・`1e3`・`0x10`・`08`・`1_0`・桁あふれ）は無視して既定値を使う。上書きしたものは、要約に「環境変数で上書き」と出る。PowerShell の `$env:` は、そのセッションの間ずっと残るので、測り終えたら `Remove-Item Env:CARGO_BUILD_JOBS` で消す。
  - Electron の E2E は Playwright の設定で 1 worker に固定する。
  - 共有の `CARGO_TARGET_DIR` は、排他ロックを取ったときだけ使う（実装済み。開発リポジトリ#219、§5.8。ADR-0010 D6）。
- **3 つの worktree を並行して測る手順（iwnevaf の実機。結果は 開発リポジトリ#205 に書く）:**
  1. 測る間は、ふだんの作業と同じアプリ（エディタ・ブラウザなど）を開いておく。開いたものを記録する。
  2. 3 つの worktree で、それぞれ `git fetch origin main` のあと、ターミナルを 3 つ開き、ほぼ同時に `pnpm verify:local --allow-missing-tools --no-lock` を起動する（排他ロック（§5.8）を使わず、最悪の場合を測る。ロックを使うと 1 つずつ実行されるので、重ならない）。
  3. 終わったら、各 worktree の `target/verify-local/summary.txt` の「メモリ」の行と表の列を集める。「全体」はシステム全体の値なので、3 つの要約の最大値が、並行したときのピークである。どの工程が重なったときに高くなったかは、3 つの `memory.csv` を時刻で突き合わせる。
  4. ピークが総メモリの 80% 以上なら、`CARGO_BUILD_JOBS` などを下げて測り直し、その値と結果を （開発リポジトリ#205） に書く（既定値を変えるときは、`scripts/verify-memory.ts` の `defaultLimits` とこの表を直す）。
  5. 排他ロック（§5.8）を使ったときの測定として、1 つの worktree で `verify:local` を、ほかの 2 つでふだんの作業（`pnpm dev:*`・`cargo check` など）を動かした状態でも測る。
  - **状況: 未確認（iwnevaf の実機で測る）。** クラウドの Linux・4 コア・15GB では、仕組みが動くことだけを確かめた。

### 5.8 排他ロックと、共有の CARGO_TARGET_DIR

（開発リポジトリ#219）（ADR-0010 D2・D6）。実装は `scripts/verify-lock.ts`。

- **排他ロック:** `verify:local` は、ステップを実行する前に、Git の共通ディレクトリ（`git rev-parse --git-common-dir`。全 worktree で同じ。メインの作業ツリーの `.git/`）の `tepst-verify-local.lock` を作る。作るのは `open(path, 'wx')` で、同時に 2 つが取ることは無い。中身は、トークン・PID・ホスト名・プラットフォーム（`process.platform`）・WSL かどうか・開始時刻・worktree のパス・コミット（JSON）である。
  - **待機:** 既にあれば、1 秒ごとに確かめて待つ。待ち始めと、その後は 30 秒ごとに、持ち主（worktree・コミット・PID・開始時刻）と待った時間、自分より前に待っている件数を表示する。上限（既定 120 分。`--lock-timeout <分>`、`0` なら待たない。前に待機者がいれば、ロックが空いていても取らずに終わる）を過ぎたら、終了コード 4 で終わる。既定の 120 分は、キャッシュの無い全部の検証 3 回分ほどである。止まったまま動かない持ち主を、いつまでも待たないようにする。
  - **到着順（開発リポジトリ#433）:** 先に待ち始めた `verify:local` が先にロックを取る。待ち始めるときに、ロックの隣の `tepst-verify-local.lock.queue/` に札（名前は待ち始めた時刻とトークン。中身はロックと同じ）を置き、名前の順を到着順とする。自分より前に生きた札がある間は、ロックが空いていても取りに行かない。取ったとき・上限で終わったときに、自分の札を消す。
    - 札は、確かめるたびに更新時刻を新しくする（ハートビート）。前の札のうち、同じ環境で PID が死んでいるもの、60 秒より長く更新されないもの（別の環境で PID を確かめられない場合も含む）、読めないまま 10 秒を過ぎたものは、消して進む。強制終了・Ctrl+C で札が残っても、列は止まらない。スリープからの復帰などで生きている待機者の札を消しても、その待機者は同じ名前で作り直すので、順番が 1 回ずれることがあるだけで、排他は崩れない（排他はロックファイルの作成だけで守る）。
    - 待ち行列のディレクトリを作れない・読めないなど、操作に失敗した周回は、順番を持たずに取りに行く（開発リポジトリ#433 より前の動き）。一時的な失敗（`.queue/` の削除・Windows の EBUSY・EPERM など）なら、次の周回で札を作り直して順番に戻る（開発リポジトリ#442）。失敗した周回でロックが空いていると、1 回追い越すことがある。
    - 札の時刻は、待機者が動いている環境の時計である。WSL2 と Windows の時計は、スリープの後などにずれることがある。ずれた環境をまたぐと、順番は目安になる（未来の時刻の札は、更新が止まってから 60 秒で消える）。排他は崩れない。
    - 上限を過ぎたとき、ロックは空いていて前の待機者を待っていたのなら、ロックファイルではなく、待ち行列の古い札を消すよう案内する（開発リポジトリ#442）。
    - **（開発リポジトリ#433） より前のスクリプトの worktree が混ざる間:** 古いスクリプトは札を置かず、空いた直後に試した方が取るので、新しいスクリプトの待機者を追い越すことがある。同時に実行されることは無い（どちらもロックファイルの作成で排他する）。古い worktree は、`main` を取り込めば新しい動きになる。
    - **待ち方の決まり（エージェント向け）:** 順番を失うので、待機中に `verify:local` を止めて起動し直さない（起動し直すと列の最後に並び直し、要約の「待ち N 秒」も 0 から数え直す）。自分の検証の実行中に、次の `verify:local` を起動しない。検証の実行中に、その worktree でコミット・編集をしない（実行中に HEAD や作業ツリーが変わると、その結果は PR に使えない）。
  - **解放:** 正常に終わったとき、`exit`・`SIGINT`（Ctrl+C）・`SIGTERM`・`SIGHUP`（ターミナルを閉じた）・`SIGBREAK`（Windows の Ctrl+Break）・捕まえていない例外のときに消す。消すのは、トークンが自分のものと一致するときだけである。
  - **シグナルを受けたとき:** 実行中のステップの子プロセスを木ごと止め、終わるのを待ってから（最大 12 秒）ロックを解放する。孤児になった子（`cargo test` など）と、次の `verify:local` が並行しないためである。POSIX では、ステップを新しいプロセスグループで起動し、グループに `SIGTERM`（10 秒で終わらなければ `SIGKILL`）を送る。Windows では `taskkill /T /F` で木ごと止める。2 回目のシグナルでは待たずに解放して終わる。
    - 限界: 親の `verify:local` 自体が `SIGKILL`・タスクマネージャーの強制終了で止められたときは、子を止められない（ロックは次の実行が回収する）。POSIX で子が自分で別のプロセスグループ・セッションを作った場合（デーモン化）は、その先は止まらない。Windows の `taskkill /T` は、親が先に終わって親子関係が切れた孫を見つけられないことがある。
  - **古いロックの回収:** 強制終了（タスクマネージャー・`kill -9`・電源断）でロックが残っても、持ち主が**同じ環境**（ホスト名・プラットフォーム・WSL かどうかがすべて一致）で、PID が動いていなければ（`process.kill(pid, 0)`）、次の `verify:local` が回収して取る。
    - 回収は、回収の排他（`tepst-verify-local.lock.reclaim`。`open(path, 'wx')`）を取った中でだけ行う。排他の中でロックを読み直し、まだ同じ古い中身なら消す。ロックを置き換えられるのは「無いときの作成」と「排他の中の削除」だけなので、3 つ以上が同時に待っても、別の待機者が作った新しいロックを消すことは無い。回収の途中で落ちた待機者の排他は、30 秒たてば消す。
    - 中身が読めない（書き込みの途中・壊れた）ファイルは、最終更新から 10 秒たってから回収する。回収や読み込みに失敗し続けても、1 秒ごとの待機と上限の確認を通る（待たずに回り続けない）。
    - **同じ環境でないロックは、PID で確かめられないので、生きているとみなして待つ。** WSL（2）は既定で Windows と同じホスト名を名乗り、PID の名前空間は別なので、ホスト名だけでは区別しない。環境の項目が無い古い形式のロック（開発リポジトリ#219 の最初の版）も待つ。
    - **限界（PID の再利用）:** 持ち主が強制終了された後、その PID が別のプロセスに再利用されると、生きているとみなして上限（120 分）まで待つ。プロセスの開始時刻の照合は OS ごとに方法が違い、ロックの更新時刻（ハートビート）での判定は、スリープからの復帰で誤って回収しうるので、入れていない。表示される持ち主（worktree・PID・開始時刻）が動いていないと分かったら、表示されたパスのロックファイルを手で消す。
  - **ロックを取らない操作:** `--list`・`--help`。`test-scripts` の中から起動される `verify-local.ts`（テスト）は、`--no-lock` を付けて起動する（親のロックを待たないため。ロックを親から引き継ぐ仕組みは無い）。
  - **`--no-lock`:** ロックを取らない逃げ道。ロックを取れない環境の確認や、修正の途中の一部の実行のためである。**PR に貼る最終の結果には使わない**（要約に「排他ロック: なし（--no-lock）」と出る）。
- **共有の CARGO_TARGET_DIR:** ロックを取ったときだけ、各ステップに `CARGO_TARGET_DIR=<Git の共通ディレクトリ>/tepst-verify-target` を渡す（メインの作業ツリーなら `.git/tepst-verify-target`。bare リポジトリなどでも同じく共通ディレクトリの下）。worktree ごとに Rust の依存（Typst など）をビルドし直さずに済む。
  - **場所:** メインの作業ツリーの `target/` とは分ける。ふだんの cargo とロックを取り合わず、別のコードの成果物で汚さないためである。`.git/` の中なので、ESLint・Prettier・textlint・markdownlint・knip・typos・gitleaks・lychee の走査の対象にならず、除外の設定を増やさずに済む。大きくなったら、手で消してよい（次の `verify:local` で作り直す）。
  - **workspace メンバーの成果物を消してから使う（iwnevaf 決定 / 2026-11-12 / 会話。ADR-0010 D6 の追補）:** cargo は、workspace メンバーの成果物を workspace のルートからの**相対パス**で識別し、鮮度をソースの **mtime** で決める。worktree は同じ相対配置なので、共有の target では、別の worktree の同じ名前の成果物を「Fresh」として使ってしまう（別のコードが試され、`gen:types` が別の worktree に書き込む）。そこで、ロックを取った後、ステップを実行する前に、`cargo metadata --no-deps` で列挙したメンバーに `cargo clean -p <crate>` をかける。`cargo clean -p` は指定したプロファイルとターゲットの分しか消さず（`--release` が無いと release の分が残る）、ターゲット無指定（`<CARGO_TARGET_DIR>/{debug,release}`）と `--target <host>`（`<CARGO_TARGET_DIR>/<host>/{debug,release}`。napi CLI が付けて呼ぶ）も別になるため、`rustc -vV` の `host` でホストの三つ組を取得し、dev・release と「ターゲット無指定・`wasm32-unknown-unknown`・ホストの三つ組（`--target <host>`）」の 6 組（開発リポジトリ#401）と、`wasm-release`・`wasm32-unknown-unknown` の組（開発リポジトリ#123）を消す。依存の成果物は残る。消すのに失敗したら共有せず、worktree の `target/` を使う（要約にそう出る）。この現象と対策は、`scripts/verify-lock.test.ts` の H1 のテストで確かめている（cargo が無い環境ではスキップ）。なお、契約テストが読む `.node` / `.wasm` が現在の HEAD で作られたことは、ビルド識別子（`engineVersion().buildId` と `resolveBuildId()` の一致。開発リポジトリ#397）でも検証している。
  - ロックを取らない（`--no-lock`）ときは共有しない。ロック無しで共有すると、cargo のロック待ちで並行できなくなるためである（ADR-0010 D6）。
  - 実行者が `CARGO_TARGET_DIR` を設定していれば、それを使う。`--no-shared-target` なら、worktree の `target/` を使う。
  - 環境変数の `CARGO_TARGET_DIR` が、共有の置き場所（`<Git の共通ディレクトリ>/tepst-verify-target`）と**同じ場所**を指しているときは、ロックを取っていれば、共有として扱い、メンバーの成果物を消してから使う（開発リポジトリ#230）。掃除をしないと、別の worktree が同じ場所に作った成果物を「最新」として使い、`gen-types` が成功しても、この worktree に生成物ができず、`lint` が型を解決できずに失敗するなどの形で現れる。ロックを取っていない・`--no-shared-target` のときは、掃除をせず、「別の worktree の成果物を使う恐れがある」と要約の行に書く。共有の置き場所を環境変数に手で設定したまま、別の worktree で実行しない。
  - `gen-types` は、成功した後に `packages/platform/src/generated` が無ければ、失敗にする（成功したのに生成物が無いのを見逃さない。開発リポジトリ#230）。
  - 共有するのは `verify:local` の中だけである。開発中の `cargo check` などは、従来どおり worktree の `target/` を使う（メインの作業ツリーも、その `target/` を使う）。共有の target は専用の場所なので、開発中の cargo と、ロックを取り合うことも、成果物を混ぜることも無い。開発中に共有の target を指して cargo を動かさない（`verify:local` の cargo とロックを取り合い、上の汚染も起きる）。
  - 要約の「排他ロック」「CARGO_TARGET_DIR」の行に、どうしたかが出る。ログ（`target/verify-local/`）は、従来どおり worktree の `target/` に残る。
- 確かめたこと（クラウドの Linux。`scripts/verify-lock.test.ts`・`scripts/verify-local.test.ts` の自動テスト）: 一時 Git リポジトリで、持ち主が生きているロックに対して `--lock-timeout 0` が終了コード 4 になり、持ち主が出ること。空いていれば取って解放すること。死んだ PID のロックを回収すること。シグナルのときに、shell 経由の子と孫まで止まること。共有の target で、メンバーを消さないと別の workspace のコードが走り、消すと直ること。Windows（PowerShell・Git Bash）・WSL では未確認である（iwnevaf の実機で確かめる）。待ち行列（開発リポジトリ#433・開発リポジトリ#442）の自動テストは、Windows（win32）でも通ることを確かめた（2026-11-27）。2 つの worktree の `verify:local` を実際に並べての確認はしていない。書き方は、Node の API（`open(path, 'wx')`・`unlink`・`process.kill`）と、Windows の `taskkill` だけで、シェルに依存しない。

## 6. PR のレビュー

PR をレビューするエージェント・サブエージェントは、この節に従う。**全モデルに同じ依頼文（6.6）を渡す。** 依頼の詳しさがモデルごとに違うと、レビューの質の差がモデルの差か依頼の差か分からなくなるためである（開発リポジトリ#171、開発リポジトリ#210）。

### 6.1 検証の分担

- CI を止めている間（§5）、`pnpm verify:local` は**実装者が PR のときに、最新の HEAD で実行して、結果を PR 本文に貼る**。レビューでそれを再検証する必要はない。PR 本文の結果を前提にする。
- そのうえで、**本当にその検証だけで足りるか**を見る（iwnevaf 決定 / 2026-11-12 / 会話）。見るのは、要約があること、要約のコミットが PR の最新の HEAD と一致すること、全部を実行する条件（5.3）に当たるのに範囲が足りないことが無いこと、スキップに理由があること。要約が無い・古い・矛盾しているときは、差し戻す。
- **レビューで使う手順（`verify:check`。5.6）:**
  1. PR のブランチを取ってくる（例: `git fetch origin pull/<番号>/head` と `git fetch origin main`）。できれば PR の最新の HEAD をチェックアウトした worktree で実行する（範囲の計画に、その時点の `cargo metadata`・`pnpm ls` を使うため）。
  2. `pnpm verify:check --pr <番号>` を実行する（`gh` が使えないときは、PR 本文を保存して `pnpm verify:check --file <ファイル> --head <PR の最新の HEAD>`）。読み取り専用で、ビルドもテストも実行しない。
  3. **NG なら差し戻す。** ただし、照合に使った `verify-check.ts` がその PR で足した工程を知らないための「知らない工程」の NG は除く（PR の HEAD をチェックアウトして照合し直す。5.6 の「工程を足したとき」）。出た理由（検証コードの不一致・HEAD のずれ・再検証が要るファイル・足りない工程）を、そのままレビューの指摘に書く。PR 本文に、スキップの理由（未導入のツールなど。5.4）が書いてあっても、NG は NG として指摘し、理由が妥当かは別に判断する。
  4. **OK でも、** 要約の数値（テストの件数・対象のファイル数など）と表を読み、本当にその検証だけで足りるか（範囲選択が漏れていないか。5.3）を見る。`verify:check` は、記載の内容と手元のリポジトリが合うことを確かめるだけで、検証が十分かは判断しない。
  5. 実行したことと結果（OK / NG と理由）を、レビューの「確かめたこと」に書く（6.5）。
- レビュー中に、軽いテストを実行してよい。対象の crate・ファイルに絞ったもの（`cargo test -p <crate>`、特定ファイルの Vitest など）で、指摘の疑いを確かめるために使う。`verify:local` の全体・`contract`・WASM のビルドのような重いものは、レビューでは実行しない。
- 実行したときは、**対象のコミット**から検証したのか、既存のビルド成果物で実行したのかを区別して書く。テストが通ったことは、指摘が無いことの根拠にならない（6.2 の 3）。
- 読み取り専用で行う。PR・Issue へのコメント、コードの変更、コミット、push はしない。メインの作業ツリーを変更しない。

### 6.2 重視するポイント

テストが通っていても壊れる経路を探すのがレビューの仕事である。次の 6 つを必ず確認する。

1. **契約から確認項目を作る。** Issue の完了条件・設計書（PR が触った節）・API のコメントの「必ず」「〜の場合」を拾い、実装の分岐と 1 つずつ照合する。「不正なら reject」のような条件は、複数の不正が重なる場合（例: 式も設定も不正）も確かめる。
2. **失敗の後の次の操作を追う。** エラー・panic・キャンセル・`close` の後に、再試行や破棄ができるか、ロックや管理表に状態が残らないかを見る。
3. **テストが何を証明しているかを読む。** テスト名・成功だけで判断せず、assert が要件を直接検査しているかを見る。テストの名前・コメント・PR 本文の主張（「〜を確かめた」）と、実際のアサーションの範囲を比べる。
4. **境界と組み合わせを選んで試す。** 空・境界値・不正入力に加え、分岐が競合するケース（検査の順序、処理中の `close`、複数の不正の組）を選ぶ。
5. **3 つの実行環境の違いを確かめる。** 同じ正常結果に加えて、エラーの形・寿命・並行実行・リソースの解放が、Rust・napi・WASM（と Tauri・Electron・Web の通路）で揃っているかを見る。
6. **疑いと確認済みの不具合を分ける。** 指摘には、発生条件・影響・根拠を付ける。再現できていない懸念は、そうと明記する。

PR の内容によって優先順位は変えるが、最後に「正常系が通っていても壊れる経路」と「テストが見逃せる欠陥」をもう一度点検する。

加えて、次も確かめる。

- [02 §8](02_architecture.md#8-守るルール) の守るルール（WASM 互換、変換・組版ロジックの置き場所、UI から実行環境 API を呼ばない、エンジン API 変更時の 3 バインディングと `packages/platform` の同時更新、`TepstError` の統一など）と、10 の規約（テスト以外の `unwrap` の禁止など）。
- PR 本文に、追加した依存、テストの変更の理由、エージェントの決定が書いてあるか。
- 入力が出力に埋め込まれる箇所（Typst のソース・SVG・パス・IPC）の注入。

### 6.3 手順

1. 02 §8 の守るルールと、10 の規約を読む。
2. Issue（完了条件）と PR 本文を読む。`gh pr view <番号> --json title,body` のように取得する。既存のレビューの扱いは 6.4。
3. PR が触った設計書の節と ADR を読み、確認項目の表（契約 → 実装の分岐 → 確かめた方法）を作る。
4. 差分と、周りのコードを読む。6.2 の観点で、確認項目を足す。
5. 疑いは、軽いテストか、コードを読む推論で確かめる（6.1）。
6. 出力（6.5）を書く。

### 6.4 既存のレビューと投稿

- **すでにレビューがついていても、それが指摘のすべてだとは考えない。** 読んでよいが、鵜呑みにせず、他に問題点がないか自分で探す（iwnevaf 決定 / 2026-11-16 / 会話。以前は、モデルの質を比べるために互いのレビューを読まないことにしていた。手間がかかるので、やめた）。
- 結果は、ファイルに書き出したうえで、**書き換えずにそのまま** PR にコメントとして投稿してよい（iwnevaf の指示は待たない。iwnevaf 決定 / 2026-11-15 / 会話）。
- 指摘の妥当性は、修正を担当するモデルが、すべてのレビューを読んで判断する。

### 6.5 出力の書式

**重大度**は次の基準で付ける。

| 重大度 | 基準 |
|---|---|
| must | 誤った出力・データの消失・セキュリティの問題・02 §8 のルールの違反で、実害がある |
| should | 特定の条件で機能が失敗する、契約に反する、または失敗の後に回復できない |
| nit | 契約の細かい食い違い、テストの弱さ、記載の漏れ、読みにくさ |

- **nit も報告する。** 「修正を求めるか」で絞らない。必須かどうかは、重大度で分かる（must は必ず直す）。
- 各指摘に、`file:line`・欠陥を言う 1 文・具体的な失敗シナリオ（入力や状態 → 誤った結果）・確からしさ（確実 / おそらく / 疑い）を書く。
- must・should・nit の順に並べる。件数を重大度ごとに集計する。
- **指摘が無いときも、観点ごと（6.2）に何を確かめたかを書く。** 「問題なし」だけで終わらせない。
- 確かめていないこと（実行しなかったテスト、読まなかった範囲）を書く。
- 末尾に、PR にそのまま貼れる要約と、`🔍 レビュー: <環境> / <モデル名> / <日付>` を付ける。

### 6.6 依頼文のテンプレート

依頼文は、開発リポジトリの運用の文書に置く（公開しない）。`<…>` を埋めて、全モデルに同じに渡す。

### 6.7 このテンプレートの見直し

PR （開発リポジトリ#202） のレビュー（モデルによって、指摘の件数が 3 件と 0 件に分かれた）が、この節の出発点である。レビューの記録（開発リポジトリ#171）で見逃しが出たら、その原因が観点の足りなさか、依頼の足りなさかを調べ、この節を直す。
