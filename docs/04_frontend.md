# 04. フロントエンド

> UI フレームワークは Vue 3、UI 部品ライブラリは Vuetify 4（[ADR-0002](adr/0002-ui-framework.md)）。この文書は主にフレームワークに依存しない部分を定義する。状態管理の方針は ADR-0002 の「状態管理の方針」を参照。

## 1. パッケージの責務

| パッケージ | 内容 | 禁止事項 |
|---|---|---|
| `packages/platform` | `PlatformApi` / `EngineApi` / 共通の型（`tepst-model` から生成した型を含む） / エラー型 | 実装コードを置かない（型と小さなユーティリティのみ） |
| `packages/editor-core` | 文書状態ストア（DocStore）・Tiptap アダプタ・スキーマ・Tiptap の command・WYSIWYG コントローラ（Phase 6） | UI フレームワークの import、Platform 実装の import |
| `packages/app-core` | `AppApi` の実装: アプリ全体の状態（`AppState`）と Action。フロントで完結する操作（ズーム・ダイアログ・パネルなど）も含む | UI フレームワーク・部品ライブラリの import |
| `packages/ui` | UI 部品（Material Design 準拠）とデザイントークン。部品ライブラリを使うのはここだけ | `app-core` / `editor-core` / `platform` の import（部品はロジックを知らない） |
| `packages/app` | 画面（`@tepst/ui` の部品を組み合わせる）・i18n・UI フレームワークとのつなぎ | `@tauri-apps/*`・`electron`・WASM・部品ライブラリ・`editor-core`・`platform`・Tiptap の直接 import（`AppApi` を通す） |
| `apps/*` | Platform / Engine の実装と起動処理 | 業務ロジック |

UI とロジックの分け方は [ADR-0007](adr/0007-ui-logic-separation.md) で決めた。**画面の部品は `AppApi` を通してだけロジックとやり取りする。**

```mermaid
graph LR
    App["packages/app<br/>画面"] --> UI["packages/ui<br/>部品"]
    App -->|"AppApi（状態・Action）"| AppCore["packages/app-core"]
    AppCore --> EditorCore["packages/editor-core"]
    AppCore --> Platform["packages/platform"]
```

### 1.1 Phase 0 の実装の範囲

Phase 0（開発リポジトリ#25）の `AppApi` は ADR-0007 の形のうち `state`・`run`・`describe` だけを実装した。`mountEditor` は Tiptap を入れたとき（開発リポジトリ#111）に追加した。

- 起動の流れ: `apps/*` が `createAppApi(platform, engine)`（`packages/app-core`）で `AppApi` を作り、`bootstrap(app, target)`（`packages/app`）に渡す。`packages/app` が受け取るのは `AppApi` だけである。
- `run` は失敗しても reject しない。失敗は `AppState` にエラーコードとして入れ、画面が `error.<エラーコード>` の文言を表示する。`describe(id).canRun` が `false` の Action は何もしない。
- `ActionInfo` は `labelKey`・`shortcut`・`canRun` を持つ。ショートカットの UI への対応付けは画面側に置き、`app-core` は入力手段に依存しない。
- **ショートカットのマップの正本は `packages/app-core/src/shortcuts.ts` にまとめる**（開発リポジトリ#195 の案 2・開発リポジトリ#307。iwnevaf 決定 / 2026-11-13 / 会話）。どのキーがどの Action か、ユーザーが設定で変えられるか、反応する範囲（`scope`）を 1 つの表（`SHORTCUT_DEFINITIONS`）で持ち、`AppApi.shortcuts` と `AppApi.describe` に反映する。ユーザーが変えられるキーは、書式・ブロック操作・履歴を含めてすべてアプリ全体のキーイベントのリスナー（`MainScreen.vue`）で読み、`AppApi.run` を呼ぶ。一覧と衝突の検討は §5.7 を参照する。
- ProseMirror に残すキーは、文字入力に近いものだけにする（Enter・Backspace・Delete・Mod+Delete・矢印・Tab・Shift+矢印・Shift+Enter と、IME の変換中の判定に関わるもの）。これらはユーザーが変えない前提とする。
- 既存の `tepstBlockKeymap`（開発リポジトリ#192）のブロック操作キー・マークのキー（開発リポジトリ#191）・履歴のキーはアプリ全体のリスナーへ移行し、Ctrl+Shift+S の衝突は取り消し線を `Mod-Shift-x` に移して解消した（開発リポジトリ#258・開発リポジトリ#307）。
- `shortcut` はキーの割り当てを表す文字列で、画面で表示と照合に使う。ProseMirror のキー名の書式で書く。修飾キーは `Mod`・`Alt`・`Shift` の順に並べ、文字のキーは小文字（英数字・`,`・`+`・`-`・`=`、または `Enter`・`F1`〜`F12` などのキー名）にする（例: `Mod-Shift-z`、`Mod-,`、`Mod-+`、`Mod-Shift-F2`）。表示するときに OS に合わせて読み替える（`Mod` は Windows・Linux では Ctrl、macOS では ⌘）のは画面の役目である（エージェント決定 / 2026-11-10 / PR 開発リポジトリ#201）。
- F-01 の編集操作は `edit.*` Action として一覧に含める。Action は `editor-core` の `StructuredEditor` の `canRunCommand`・`runCommand`（`editor-commands.ts`）を呼び、エディタが未マウントのときは実行できない。キーと同じ操作は、キーと同じ command を呼ぶ（§4.2 の「型を替えたときの `id`」）。`canRun` は、その command を画面に反映しない transaction で試した結果である（`edit.undo`・`edit.redo` を除く。この 2 つは DocStore の履歴と待っている変更で決める。下の項目を参照）。水平線・改ページを入れた後は、その後ろで最初に文字を打てる位置にカーソルを移し、そこが無ければ直後に段落を作る（入れたブロックが選ばれたままだと、次に打った文字で消えるため。エージェント決定 / 2026-11-11 / PR 開発リポジトリ#201）。
- `edit.setLink` は範囲を選んでいるときだけ実行できる。`canRun` は URL を見ない。許さない URL（§4.2 の「入力の経路で受け付ける URL」）では何もせず、エラーにもしない（開発リポジトリ#166 の決定のとおり）。
- `edit.undo`・`edit.redo` は、待っている変更（通知の debounce の途中）を DocStore に入れてから実行する。打った直後でも取り消せる。
- 画面の Action（開発リポジトリ#114）: `edit.openLinkDialog`（リンクのダイアログを開く）・`view.closeDialog`。`AppState` には開いているダイアログ（`dialog`）とエディタの表示の版（`editor.revision`）を持つ。使い方は §5.1。
- ファイルの Action（開発リポジトリ#117）: `file.new`・`file.open`・`file.save`・`file.saveAs` を `app-core` に持つ。`file.confirmDiscard` は未保存の変更を破棄して続け、`notification.dismiss(id)` は指定したトーストを閉じる。`AppState.fileOperation` はファイル操作中・保存成功・失敗を表し、`dialog: 'discard'` は未保存の確認を表す。ファイル操作の割り当ては `shortcuts.ts`（`ActionInfo.shortcut`）に置き、画面全体で読み取って `AppApi.run` を呼ぶ（開発リポジトリ#258・開発リポジトリ#307）。Electron・Tauri は新規を Mod+N、Web はブラウザが Mod+N を予約しているため Mod+Shift+F2 とする。開く・保存・名前を付けて保存は Mod+O・Mod+S・Mod+Shift+S。Web では Phase 2 まで開く・保存を実行できない間も、`shouldSuppressShortcutDefault` でブラウザの開く・保存を抑止する。ダイアログや本文以外の入力欄にも抑止が及ぶ。IME 変換中はキーを IME に任せる。ファイルの Action は IME 変換中・ダイアログ内・本文以外の入力欄からは実行しない。取り消し線は `Mod-Shift-x` のほか、ツールバー・コマンドパレット・入力規則でも使える。
- 新規・開くでは、待っている編集を `flush()` してから未保存なら破棄確認を出す。ファイル選択の間に編集された場合は、選択後にもう一度確認する。確認の後に選んだファイルを再選択させない。保存は `flush()` → `toSavedDocument()` → 置き場が無ければ作る（§2.1）→ `PlatformApi.saveDocument()` → `markSaved()` を 1 関数で行う。保存中は新規・開く・別の保存を止める（開発リポジトリ#164 の申し送り）。書き出し中の編集は未保存のまま残す。開いて振り直された `id` は、読み込んだ文書を保存済みの基準にするので未保存扱いにしない（05 §4.3）。
- 画面（Vue）とのつなぎは `packages/app/src/bindings/app-api.ts` に置く。ルートの部品が `provideAppState()` で状態を 1 回だけ購読し、部品は `useAppState()` で受け取る（ADR-0002）。
- PDF 出力 Action（`file.exportPdf`。開発リポジトリ#118）は編集中の文書を出力する。待っている編集を `flush()` で入れ、保存と同じ `toSavedDocument()` の正規形（空の文字ブロックを落とす）にして `EngineSession.exportPdf()` に渡し、`PlatformApi.saveBinary()` で保存する。文書は最初の await の前に取り出すので、出力を待つ間の編集や「新規」「開く」は出力する内容を変えない。DocStore に書き戻さない（`markSaved` しない・未保存の印を替えない）ので、ファイルの Action とは直列にせず、`AppState.pdfExport` に別に状態を持つ。コンパイルエラーは `pdfExport` の失敗（`error.COMPILE`）としてステータスバーに出す。出力前に独立したセッションの `check` をキューの外で呼び、診断を `AppState.pdfDiagnostics` に表示する（開発リポジトリ#124）。裏の組版の世代は進めず、出力中の編集で診断を捨てない。検査に失敗したら出力しない（エージェント決定 / 2026-11-17 / PR 開発リポジトリ#259）。 文書を新規作成・読込したら `pdfExport` と `pdfDiagnostics` を消す。出力中に切り替えた場合、保存ダイアログをまだ開いていなければ旧文書の保存を取り消す。既に開いたダイアログは継続する。いずれも旧文書の結果を新文書に表示せず、出力処理の完了まで次の出力を止める（エージェント決定 / 2026-11-17 / PR 開発リポジトリ#265）。
- エディタ（開発リポジトリ#111）: 画面は要素を用意して `AppApi.mountEditor(element)` を呼び、戻り値の関数で取り外す。エディタは 1 つだけで、別の要素に取り付けると前のものを取り外す。取り外しても文書と Undo の履歴は DocStore に残る。起動したときの最初の文書は「新規」と同じ新しい文書（空の段落 1 つ）である（開発リポジトリ#118。Phase 0 の固定の文書は消した）。「新規」は （開発リポジトリ#161） の決定どおり `gen:types` が Rust の `Document::new` から生成した既定値を `packages/platform` から同期で読み、作成時刻とアプリ版を `app-core` が埋める。アプリ版は `app-core/package.json` から読み、`version:bump` がルートやシェルの版と一緒に更新する（エージェント決定 / 2026-11-17 / PR 開発リポジトリ#254）。

## 2. PlatformApi

```ts
export interface PlatformApi {
  readonly kind: 'tauri' | 'electron' | 'web';
  readonly capabilities: PlatformCapabilities;
  readonly isSandboxDisabled?: () => Promise<boolean>;   // Electron 版だけ。OS のサンドボックスを無効にして起動したか（ADR-0014）
  readonly nativeMenu?: {
    setMenus(menus: readonly NativeMenu[]): void;
    subscribe(listener: (id: string) => void): Unsubscribe;
  };

  // ファイル
  openDocument(): Promise<OpenedFile | null>;            // ダイアログ → 読み込み。外部ツールの検知の結果も返す（05 §4.3）
  saveDocument(file: DocumentFile, target?: FileHandle): Promise<FileHandle | null>;
  saveBinary(data: Uint8Array, suggestedName: string, filters: FileFilter[]): Promise<FileHandle | null>;
  saveSameNamePdf(file: FileHandle, data: Uint8Array, shouldOverwrite: boolean): Promise<SameNamePdfResult>;   // 同じ名前で PDF を出力（#555）
  createAssetStore(): Promise<AssetStoreHandle>;         // 新しい文書の、空の置き場
  pickImage(store: AssetStoreHandle): Promise<PickedAsset | null>;   // ダイアログ → 取り込み。実体は Platform 側に置き、ID を返す
  importImage(store: AssetStoreHandle, data: Uint8Array): Promise<PickedAsset>;   // 貼り付け・ドロップ
  readAsset(store: AssetStoreHandle, id: string): Promise<AssetImage>;   // エディタに表示するために読む（片道）
  recentFiles(): Promise<RecentFile[]>;

  // 設定
  getSettings(): Promise<AppSettings>;
  setSettings(patch: Partial<AppSettings>): Promise<void>;

  // その他
  openExternal(url: string): Promise<void>;
  onBeforeClose(handler: () => Promise<boolean>): Unsubscribe;   // 未保存の確認
}

export interface PlatformCapabilities {
  documentFiles: boolean;      // openDocument・saveDocument を使えるか。Web は Phase 2 まで false
  images: boolean;             // 画像の置き場（createAssetStore・pickImage・importImage・readAsset）を使えるか。Web は Phase 2 まで false
  overwriteSave: boolean;      // Web は既定で false。File System Access API の任意の機能（01 §3.3）をユーザーが許可したときだけ true
  sameNamePdf: boolean;        // saveSameNamePdf を使えるか（#555）。Web は Phase 1 では false
  systemFonts: boolean;        // フォント管理（F-24）の実装までは全環境 false
  git: boolean;
  plugins: boolean;
}

/** 保存する内容。アセットの実体は Platform 側（デスクトップはネイティブ、Web は Worker）が置き場に持つ */
export interface DocumentFile {
  readonly document: TepstDocument;
  readonly assets: AssetStoreHandle;   // 文書の置き場
}

/** 開いたファイル。OpenedDocument（document と signs。05 §4.3）に handle と置き場を足したもの */
export interface OpenedFile extends OpenedDocument {
  readonly handle: FileHandle;
  readonly assets: AssetStoreHandle;
}

/** パスは環境によって表現が違うので、中身を見ない値として扱う */
export type FileHandle = { readonly id: string; readonly name: string };

/** 文書のアセットの置き場。FileHandle とは別の、中身を見ない値 */
export type AssetStoreHandle = { readonly id: string };

/** 同じ名前で PDF を出力した結果（#555）。name は PDF のファイル名（フォルダを含まない） */
export type SameNamePdfResult =
  | { readonly status: 'written'; readonly name: string }
  | { readonly status: 'conflict'; readonly name: string };

/** 取り込んだ画像。id は図の asset に入れる assets/<ファイル名> */
export type PickedAsset = { readonly id: string };

/** 表示のために読んだ画像。type は中身で判定した形式（ASSET_IMAGE_TYPES のどれか） */
export type AssetImage = { readonly data: Uint8Array; readonly type: AssetImageType };
```

### 2.1 文書を開く・保存する（開発リポジトリ#116）

Issue （開発リポジトリ#116） で `capabilities`・`openDocument`・`saveDocument`（と `DocumentFile`・`OpenedFile`・`PlatformCapabilities`）を `packages/platform` に足した。Issue （開発リポジトリ#134） で `recentFiles`・`openRecentFile`・`getSettings`・`setSettings`・`setWindowTitle`・`requestClose`・`onBeforeClose` を足した。Issue （開発リポジトリ#489） で `createAssetStore`・`pickImage`・`importImage` を足した。Issue （開発リポジトリ#490） で `readAsset` を足した。Issue （開発リポジトリ#503） で `listAssets`・`setAssetsExcluded` を足した。Issue （開発リポジトリ#555） で `saveSameNamePdf`・`capabilities.sameNamePdf` とエラーコード `FILE_IN_USE` を足した。`openExternal` は、まだ型にも無い。

- **`FileHandle.id` は不透明なトークンにする**（iwnevaf 決定 / 2026-11-16 / 会話）。デスクトップでは、ネイティブ側（Tauri は Rust、Electron は main）が、`openDocument`・`saveDocument` のダイアログで選ばれたパスだけをトークンに結び付けて持つ。`saveDocument(file, target)` はトークンからパスを引き、覚えのないトークンは `INTERNAL` で拒否する。JS から任意のパスには書けない（[03 §5.1](03_rust_engine.md)・§5.2）。`saveBinary` の `FileHandle.id` は今までどおりパスで、`saveDocument` の `target` には使えない。
- `saveDocument` は、`target` があればそのファイルに上書きし（ダイアログを出さず、`null` を返さない）、無ければダイアログで保存先を選ぶ（キャンセルなら `null`）。上書きでは同じ `FileHandle` を返す。名前を付けて保存では、開いているファイルを選んだときも含めて、新しいトークンの `FileHandle` を返し、その後はそれで上書きする。ダイアログに出すファイル名は、文書の題名から作る（無ければ `document.tepst`）。
- `meta.updatedAt` は、保存のたびに Platform 側（`tepst-native`）が今の時刻（RFC 3339 の UTC）にしてから書く。
- **アセット**: 画像などのアセットは、文書ごとの置き場（`AssetStoreHandle`。`FileHandle` と別の不透明なトークン）にあり、実体はネイティブ側が持つ（iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#486。[03 §5](03_rust_engine.md)）。開くたびに `.tepst` の `assets/` を新しい置き場へ展開して `OpenedFile.assets` で返し、`saveDocument` は `DocumentFile.assets` の置き場から書く。組版は `EngineInit.assets` の置き場を読む。どこへ名前を付けて保存しても、同じ置き場の画像を運ぶ。置き場を作る・取り込む操作が、パスを受け取る・返すことは無い。覚えのない置き場では、画像と保存先のダイアログを出す前に `INTERNAL` で断る。
  - 今の文書の置き場は `DocState.assets` に持つ。新しい文書では `null` で始め、初めて画像を入れるか保存するときに `createAssetStore` で作る（`app-core` の `document-assets.ts`）。保存でも作るのは、上書きは保存したときと同じ置き場でしかできず、保存の後に別の置き場を付けると上書きできなくなるためである。`markSaved` はファイルと置き場を一緒に替える（エージェント決定 / 2026-12-02 / PR 開発リポジトリ#516）。
  - 置き場が替わったら（開く・新規・新しい文書に置き場を作った）、裏の組版のセッションを開き直す。名前を付けて保存では替わらないので、開き直さない。
  - 置き場の作成・取り込みを待つ間に文書が替わったら、成功も失敗も新しい文書に届けない（`null`）。作った置き場は、文書が替わっていないことを確かめるのと同じ同期の区間で文書に結び付け、結び付けるまで、重なった要求は同じ作成を待つ。画面の Action は （開発リポジトリ#492）・（開発リポジトリ#493） でつなぐ。
  - 置き場から図の画像か、開いたときからのアセットが消えていれば、保存を `IO` で拒否する（保存先は変えない。03 §5）。本物の書き込みの失敗と `code` では区別できないので、画面は一般の保存失敗と保存先の確認を伝え、上書き保存と名前を付けて保存のどちらの `IO` でも、解決しないときは編集した内容を控えてから開き直すよう案内する（エージェント決定 / 2026-12-02 / PR 開発リポジトリ#513）。
  - 取り込みの誤りは、対応していない形式・上限の超過が `INVALID_DOCUMENT`、読み書きの失敗が `IO`、覚えのない置き場が `INTERNAL` である（03 §5）。
  - **使っていない画像の削除**（iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#486 の 2。開発リポジトリ#503）: ファイルのメニューの「使っていない画像を削除…」（`file.removeUnusedImages`）で、ユーザーが手動で実行する。保存のたびに自動では消さない。`listAssets(store)` が置き場の開いたときからのアセットを容量と印と一緒に返し、`setAssetsExcluded(store, ids, isExcluded)` が「保存で書かない」の印を付ける・外す（03 §5）。印は次の保存から効き、置き場の実体は終了まで残す。`app-core` の `unused-images.ts` が対象を決める。
    - **使っているもの**は、(1) 文書の JSON のどこかの文字列に ID（`assets/…`）が現れるもの（図の `asset` のほか、`RawTypst` のソース・編集できない atom・未知のノードの中の文字列を含む）と、(2) 組版で読んだもの（独立したセッションの `check` の `usedAssets`。03 §3）である。対象は、置き場の印の無いアセットから、この 2 つを除いたものである。
    - (1) の文字列の検索は、組版で評価されない参照（`#let draft = false` で切り替える `#if draft [#image("/assets/watermark.png")]` など）も使用中とみなし、切り替えたときに画像が消えたように見えないようにするためである（開発リポジトリ#503 の申し送りの 2 の (b)。エージェント決定 / 2026-12-04 / 開発リポジトリ#503）。本文の文字に同じ名前を書いても使用中になるが、画像を残すだけで失うものは無い。評価されない参照のうち、文字列を組み立てたパスと、ID と同じ文字の並びにならない書き方（`\u{e9}` などのエスケープ・`/assets/./a.png` のような `.`・`..` を含むパス）は拾えない（評価されれば (2) で拾う）。
    - **手順**: 編集中の値を確定して `flush()` し、`toSavedDocument` の文書を、`renderPdf` と同じく独立したセッションで `check` する（裏の組版の世代を進めない）。`usedAssets` が無い（組版の失敗・書かれた内容の一部を枠にした）・セッションを開けないときは、`pageCount` があっても止め、文書に誤りがあることを通知する（`unusedImagesNotChecked`）。対象が無ければそう通知する（`noUnusedImages`）。あれば確認のダイアログ（`dialog: 'removeUnusedImages'`。`AppState.unusedImages` に枚数と合計のバイト数）を出す。探す間はファイル操作（`withFileOperation`。ステータスバーの表示は替えない）として、保存・開く・新規を始めない。
    - 探す間・確認の間に文書が編集された（`flush()` の後の文書の参照が違う）・置き場が替わったときは、印を付けずにやり直させる（`unusedImagesChanged`）。探す間にほかのダイアログ・コマンドパレット・エディタのメニュー・数式などの編集部品が開いた・IME の変換が始まったときも、確認でそれを奪わず同じく通知する。確認したら印を付け、`DocStore.markAssetsChanged()` で未保存にする（タイトルの未保存の印・閉じる前の確認に含まれる）。文書の中身は変えないので、Undo の履歴には入れない。`markSaved`・`load` で外れる。
    - **保存の前の確かめ直し**（開発リポジトリ#503 の手順 4）: 印を付けたことのある置き場（`app-core` が覚える）の保存では、書く前に `listAssets` で印を読み、印があれば同じ文書を独立したセッションで `check` し、使っているもの（上の (1)・(2)）の印を外してから `saveDocument` する。印を付けた後の Undo・図の貼り付け・`RawTypst` の編集で使い始めた画像を落とさないためである。`usedAssets` が無いときは、印を全部外して保存し、削除しなかったことを通知する（`unusedImagesKept`）。通知は保存が成功したときに出し、その保存を取り消した・失敗したときは、置き場ごとに覚えておいて次に成功した保存で出す（削除を取り消したことを伝えそこねない）。`pageCount` だけを見て `usedAssets ?? []` にはしない。印を外せなかったときは保存しない。図が参照する画像は、印があってもネイティブ側が書く（二重の守り）。印は、保存の後も置き場に残すので、その後の保存のたびに確かめ直す（組版 1 回分の時間がかかる）。
    - 画像を使えない環境（`capabilities.images` が `false`）と、置き場の無い新しい文書（まだ画像を入れず保存もしていない）では実行できない。置き場はあっても開いたときからのアセットが無ければ、`noUnusedImages` を通知する。
  - Web は Phase 2 まで `capabilities.images` を `false` にし、`createAssetStore`・`pickImage`・`importImage`・`readAsset`・`listAssets`・`setAssetsExcluded` は `INTERNAL` で reject する。Tauri・Electron は `true`。
  - **エディタでの画像の表示**（iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#486 の 3 の b。開発リポジトリ#490）: 図の画像は **Blob URL** で `img` に出す。`app-core` の `asset-urls.ts`（`createAssetUrls`）が `readAsset(store, id, maxEdge)` で表示用の長辺を指定し、返った中身と形式（`AssetImage`）を Blob URL にする。縮小中は既存の「読み込み中」を表示し、縮小できない場合は元の画像が返る（03 §5.1・§6.7）。
    - `editor-core` は URL の作り方を知らない。`StructuredEditorOptions.assetUrls`（`AssetUrlSource`）の `acquire(id)` で URL を借り、返り値の `release()` で返す。図の NodeView が、表示している間だけ借りる（見えている図だけを読めるようにするため）。後で独自スキームや粗い画像に替えても、`editor-core` は変えずに済む。`AppApi.mountEditor` が渡す。図の NodeView（開発リポジトリ#491）がこれを使う。
    - 同じ画像は 1 つの URL を共有し、読み込み中の要求も共有する。最後の借り手が返したら（図が無くなったら）、microtask を 1 つ待ってから `URL.revokeObjectURL` する。同じ更新の中で NodeView を作り直すとき（返してから借り直すとき）に読み直さないためである。返した後に Undo で図が戻ったら、読み直して新しい URL にする（エージェント決定 / 2026-12-02 / PR 開発リポジトリ#517）。
    - 文書が替わったとき（`load`。同じ置き場の文書の読み込み直しも含む）と、今の文書の置き場が替わったとき（新しい文書に置き場を結び付けた）は、すべての URL を解放する。読み込み中に文書が替わった・全員が返したら、読んだ結果を捨てて URL を作らない（`url` は `null`）。結果を借り手ごとに渡す直前にも、その借り手が返していないこと・文書が替わっていないこと・破棄していないことを確かめ、そうでなければ `null` にする（URL を作ってから渡すまでの間に文書が替わると、失効した URL を渡すため。PR 開発リポジトリ#517 の再レビュー）。置き場の無い文書（新しい文書で、まだ画像を入れていない）では読まずに `null` を返す。`AppApi.dispose` でもすべて解放する。
    - 読めなかったときは、借り手の `url` が `{ code, message }` で reject する（置き場に無い画像は `ASSET_NOT_FOUND`）。全員が返すまで同じ失敗を共有し、返した後にまた借りれば読み直す。
    - Blob の `type` は、縮小画像なら SVG、元画像ならネイティブ側が中身で判定した形式（`ASSET_IMAGE_TYPES`: PNG・JPEG・GIF・WebP・SVG。開発リポジトリ#486 の 5）にする。Electron の main と `app-core` も、そのどれかであることを確かめる。拡張子は見ない。
    - **安全（開発リポジトリ#490）**: SVG の Blob URL はアプリと同じオリジンになる。`img` の画像としての SVG は script・イベント属性・外部リソースを動かさない（Electron の E2E `asset-url.spec.ts` で確かめる）ので、Blob URL は `img` の `src` にだけ使う。`a`・`iframe`・`object`・`embed`・本文の DOM（SVG を要素として入れること）・CSS の `url()` には使わず、URL への移動や新しいウィンドウも起こさない。Tauri の CSP は `img-src` に `blob:` だけを足した（03 §5.1）。Electron の renderer には CSP が無く、安全の設定（`contextIsolation`・`sandbox` など）は変えていない。

- **Web**: Phase 2 まで `capabilities.documentFiles` を `false` にし、`openDocument`・`saveDocument` は `INTERNAL` のエラーで reject する。`null` は「キャンセルされた」を表す値（[10 §3.3](10_conventions.md)）なので返さない。`capabilities` で使えないとした操作を呼ぶのは呼び出し側の誤りなので、オプションの誤りと同じく `INTERNAL` にした（03 §3。エージェント決定 / 2026-11-16 / PR 開発リポジトリ#251）。
- `overwriteSave` は、Tauri・Electron で `true`、Web で `false`。Web の保存はダウンロードで行い、File System Access API はユーザーが許可したときだけ使う任意の機能である（01 §3.3。開発リポジトリ#553）。`systemFonts`・`git`・`plugins` は全環境 `false`。
- **同じ名前で PDF を出力（`saveSameNamePdf`。開発リポジトリ#555）**: 開いている `.tepst` の `FileHandle`（`saveDocument` の `target` と同じく、ネイティブ側が発行したトークン）と、`EngineSession.exportPdf()` で作った PDF を渡すと、`.tepst` と同じフォルダに拡張子を `.pdf` に替えた名前で書く。同じ名前の PDF があり、その永続 ID（[03 §3.4](03_rust_engine.md)）が違うか読めなければ、書かずに `{ status: 'conflict' }` を返す。ユーザーが確かめた後に `shouldOverwrite` を `true` にして呼び直すと、確かめずに上書きする。ほかのアプリが PDF を開いていて書けないときは `FILE_IN_USE`、覚えのない `FileHandle` は `INTERNAL` で失敗する。詳細は [03 §5](03_rust_engine.md)。Tauri・Electron は `capabilities.sameNamePdf` が `true`、Web は Phase 1 では `false` で、呼ぶと `INTERNAL` で断る（Web での扱いは Phase 2 で決める。iwnevaf 決定 / 2026-12-05 / 会話）。
  - **画面の Action（F-25。開発リポジトリ#556）**: `app-core` の `file.exportSameNamePdf`（「同じ名前で PDF に出力」）。出力するまでの流れ（編集中の値の確定・`flush()` → 独立したセッションでの `check` → `exportPdf`）は `file.exportPdf` と同じで、書き先だけが違う。`capabilities.sameNamePdf` が `false`（Web）なら実行できない。確認のダイアログを出しうるので、ほかのダイアログが開いている間も実行できない。
  - 文書にまだファイルが無い（保存していない）ときは、`file.exportPdf` と同じく `saveBinary` のダイアログで名前を決める。
  - 同じ文書の PDF かは、PDF に入る永続 ID（`meta.docId` から作る。[03 §3.4](03_rust_engine.md)）で見分けるので、`saveSameNamePdf` には `docId` のある文書から出力した PDF だけを渡す（守るのは `app-core`。03 §5）。`docId` は新規・開くで必ず振られる（開発リポジトリ#554）が、無い文書は、別の文書の PDF を黙って上書きしないよう、同じ名前では書かずに `saveBinary` のダイアログに回す。書き先は出力を始めたときの文書のファイルで、出力を待つ間に名前を付けて保存しても替えない。
  - `conflict` が返ったら、出力した PDF を覚えておき、確認のダイアログ（`dialog: 'sameNamePdfConflict'`。`AppState.sameNamePdfConflict` に PDF のファイル名。`SameNamePdfConflictDialog.vue`）を出す。「上書き」（`file.overwriteSameNamePdf`）は、組版し直さずに同じ PDF を `shouldOverwrite: true` で書く。その PDF にはこの文書の永続 ID が入るので、次からは確認が出ない。「別名で出力…」（`file.exportConflictingPdfAs`）は、同じ名前を候補にした `saveBinary` のダイアログで書く。「キャンセル」（`view.closeDialog`）は何も書かない。確認を閉じた・ほかのダイアログに替えたら、覚えていた PDF も捨てる。確認の間に文書が替わった（開く・新規）ときは書かない。上書きでも `conflict` が返ったら、Platform の誤りとして `INTERNAL` にする。
  - 出力を待つ間にほかのダイアログ・コマンドパレット・エディタのメニュー・数式などの編集部品が開いた・IME の変換が始まったときは、確認でそれを奪わず、書かなかったことを通知する（`sameNamePdfNotWritten`）。もう一度実行すれば確認が出る。
  - 結果の通知（`pdfSaved`）・失敗の通知（`operationFailed` の `exportPdf`。`FILE_IN_USE` を含む）・`AppState.pdfExport` は `file.exportPdf` と共有する。
- 開く・保存の Action（新規・名前を付けて保存・未保存の確認・外部ツールの通知）は `app-core` にある（開発リポジトリ#117、§1）。外部変更による上書きの拒否は `tepst-native::DocumentFiles` が行う（03 §5）。拒否時は `IO` の失敗として画面に出し、編集中の文書は残す。

### 2.2 設定・最近使ったファイル・閉じる前の確認・ウィンドウタイトル（開発リポジトリ#134）

- **設定（`getSettings` / `setSettings`）**: `AppSettings` は `locale`（`'ja' | 'en'`）・`theme`（`'light' | 'dark'`）・`defaultMathSyntax`（`'typst' | 'latex'`）・`viewMode`（`'editor' | 'split'`）・`splitRatio`（0.2〜0.8、既定 0.5）・`editorZoom`（50〜200%、既定 100%）を持つ。デスクトップは `tepst-native::SettingsStore` が呼び出し側から渡されたディレクトリ（Tauri は `app.path().app_config_dir()`、Electron は `app.getPath('userData')`。02 §7.2 の 1）の `settings.json` へ原子的に保存する。Web は `localStorage` に保存する。
- **既定の文書の設定**（iwnevaf 決定 / 2026-11-22 / 会話、開発リポジトリ#330 の E。形は [ADR-0011](adr/0011-display-math-in-paragraph.md)。開発リポジトリ#353・開発リポジトリ#370 で実装）: `AppSettings` に、既定の文書の設定（`DocumentSettings` の形）と、文書と違うときにダイアログを出す項目の集合を足す。項目は `settings` の中のパス（`math.trailingPunctuation`・`page.paper` など）で表し、既定の集合は `math.trailingPunctuation` だけにする（用紙サイズのように文書ごとに変えるのが普通の項目では出さず、句読点の扱いのようにユーザーが文書ごとに変えないであろう項目では出す）。
  - 新しい文書は、既定の文書の設定から作る（`AppApi` の `file.new`。起動時の最初の文書は Rust の既定値で作り、設定の読み込みに成功したら、未編集の白紙なら保存された設定で作り直す。入力・Undo の履歴・IME の変換中・ファイルがあれば替えず、違いがあれば確認のダイアログを出す。§4.2 の「最初の文書は引数で受け取る」）。
  - 文書を開いたとき、集合の項目で文書とアプリの設定が違えば、違う項目を並べたダイアログを 1 つ出す。「アプリの設定に合わせる」で文書の設定を書き換え（`format.updateDocumentSettings` と同じく 1 段の履歴。文書は未保存になる）、「このままにする」で閉じる。「この文書では今後確認しない」を持つか（持つなら記録をどこに置くか）は、実装の Issue で決める。
  - 設定画面（F-12）の「既定の文書設定」で新規文書の既定値を編集して保存し、確認ダイアログの対象を切り替えられる（開発リポジトリ#370）。確認対象の切り替えはその場で保存する。選べるのは `DOCUMENT_SETTINGS_ITEMS` に登録された項目（現時点では `math.trailingPunctuation`）である。
  - 「この文書では今後確認しない」は持たない（開発リポジトリ#353 の決め。毎回の確認は、項目の集合を空にすれば止められる。文書ごとの記録を持つ仕組みは、必要になったときに決める）。
- **最近使ったファイル（`recentFiles` / `openRecentFile`）**: `RecentFile` は不透明な `id`・表示名 `name`・最後に開いたまたは保存した時刻 `openedAt`（RFC 3339 の UTC）だけを持ち、生のパスを JS へ渡さない。デスクトップは `tepst-native::RecentFilesStore` が呼び出し側から渡されたディレクトリの `recent-files.json` に最大 10 件を保存し、開く・保存の成功時に先頭へ記録する。画面はツールバーの時計アイコンから「最近使ったファイル」を名前付きの一覧で開き、項目を選ぶと `file.openRecent` を呼ぶ。Web は Phase 2 まで空配列を返し、`openRecentFile` は `INTERNAL` で失敗する。
- **閉じる前の確認（`onBeforeClose` / `requestClose`）**: `createAppApi` は起動時に `onBeforeClose` を登録し、`dispose` で解除する。未保存の変更がある状態で閉じる要求が来ると、破棄確認ダイアログ（`dialog: 'discard'`）を出し、ユーザーの選択（破棄で `true`、キャンセルで `false`）を返す。`file.close` はデスクトップでは `requestClose` を呼んで `onBeforeClose` を経由してウィンドウを閉じ、Web では未保存確認の後に新しい無題の文書へ戻す。
- **ウィンドウのタイトル（`setWindowTitle`）**: 画面は `AppState.document.fileName` と `isDirty` からローカライズしたタイトル（例: `無題 - Tepst`、`● sample.tepst - Tepst`）を作り、`view.setWindowTitle` を通して `PlatformApi.setWindowTitle` を呼ぶ。Tauri は `WebviewWindow::set_title`、Electron は `BrowserWindow.setTitle`、Web は `document.title` を更新する。

### 2.3 OS メニュー（開発リポジトリ#472）

- シェルは OS メニューを提供するときだけ `PlatformApi.nativeMenu` を実装する。Web は省略する。各シェルのメニューの生成やアクセラレーターの接続は （開発リポジトリ#138） の子 Issue が扱う。
- `setMenus` は、翻訳済みの `NativeMenu[]`（トップレベルごとの `label` と `items`）の全体を受け取る。子の `NativeMenuEntry` は `item`（安定した `id`・`label`・任意の `disabled`・`checked`・`shortcut`）、`separator`、`submenu`（`label`・任意の `disabled`・再帰的な `items`）の 3 種類とし、配列順で表示する。シェルは `disabled: true` の項目を選べないようにする。チェック付きの項目だけに `checked` があり、`false` はチェックなしの状態を示す。生のパスや Vue のオブジェクトは渡さない。
- `setMenus` はスナップショットの引き渡しまでを同期で行う。シェルは非同期の処理で古い更新が新しい更新を上書きしないようにし、反映の失敗もシェル側で扱う。`subscribe` のリスナーには選んだ項目の ID を 1 回だけ渡す。解除関数を呼んだ後は通知しない。
- `shortcut` は `AppApi.describe` 由来のキー名（例 `Mod-Shift-z`）で、表示の情報として渡す。アクセラレーターを登録する場合も、画面のキーリスナーと二重に実行せず、入力欄・IME・ダイアログでの実行範囲は §5.7 に従う。
- **Windows 版（開発リポジトリ#474）:** Tauri は `main` ウィンドウで共通のスナップショットを受け取り、固定項目の構成が同じ間は既存項目を更新する。履歴を並べ替えた・減らしたときは、同じファイル ID の項目を再利用する。履歴に新しいファイル ID が加わったときは、メニュー全体を作り直す。Muda（0.22）は Win32 のコマンド ID を 16 ビットの範囲で順に割り当て、使い切ると先頭へ戻り、生きている項目の ID も避けないため、差分の更新で項目を作ると、古い項目と ID が重なって別の Action に配送されうる。作り直しだけで項目を作れば、生きている項目の ID は連続して重ならない。この方式は、同じウィンドウに長く生きる別の Muda のメニュー（コンテキストメニュー・トレイなど。Muda はそれらの木も同じ下位 16 ビットで探す）を付けないことと、メニューの項目数（作り直しの前後の合計）が ID の一巡（60,440 個）より十分小さいことを前提にする。それらを足すときは ID の重なりを考え直す（開発リポジトリ#479。Tauri 2.12 の Muda 0.20 は、ID が 16 ビットを越えると選択を失うか別の項目に配送したため、Tauri 2.13 に上げた）。履歴から消えた項目の選択通知は無視する。選択はその時点の項目 ID を共通側へ返し、最後の購読を解除するとウィンドウからメニューを外す。キーは Win32 のメニューラベルに表示し、発火は画面のキーリスナーが扱う（§5.7）。
- **Linux 版（開発リポジトリ#475）:** Electron は起動時に `Menu.setApplicationMenu(null)` で既定のメニューを出さず、main プロセスで送信元のウィンドウと main フレームおよびデータの形を検証したうえで、`BrowserWindow.setMenu` により共通のスナップショットを反映する（空配列で外す）。OS の編集用 `role` は使わず、ショートカットは `registerAccelerator: false` で表示だけを行い、発火は画面のキーリスナーに集約する（§5.7）。チェック項目はクリック時の自動反転を打ち消し、共通側からの状態更新で切り替える。更新を直列化して中間状態を省き、最新の反映が一時失敗した場合は 1 回だけ再試行する。最後の購読解除やウィンドウ終了時にメニューとセッションを破棄し、古いセッションからの選択通知を無視する。なお、Electron 45.1.0（Windows）ではメニューを開いたまま `setMenu(null)` を呼ぶと後のウィンドウ終了時に落ちる事象があるため（Linux は未確認）、将来ウィンドウ終了時に `dispose` からメニューを外す場合は挙動を確認する。

## 3. EngineApi

```ts
export interface EngineApi {
  openDocument(text: string, format: DocumentFormat): Promise<OpenedDocument>;
  writeDocument(doc: TepstDocument, format: DocumentFormat): Promise<string>;
  open(init?: EngineInit): Promise<EngineSession>;   // EngineInit = { assets?: AssetStoreHandle }（03 §5。#268・#489）
  openMathRenderer(): Promise<MathRenderer>;
  engineVersion(): Promise<EngineVersion>;  // 実行中のエンジンの版とビルド識別子（03 §5、#392・#397）
  checkMath(src: string, syntax: MathSyntax): Promise<MathCheckResult>;  // 式の書き方だけを検査する（03 §2.7。ADR-0011、#349）
}

export interface EngineSession {
  preview(doc: TepstDocument, opts: PreviewOptions): Promise<PreviewResult>;
  exportPdf(doc: TepstDocument, opts?: PdfOptions): Promise<Uint8Array>;
  check(doc: TepstDocument, opts: CheckOptions): Promise<CheckResult>;
  close(): Promise<void>;
}

export interface PreviewOptions {
  /** 呼び出し側の世代番号。結果にそのまま入って返る */
  generation: number;
  /** true なら、変わっていないページの SVG も返す。受け手が全ページを持っていない間に使う（03 §3.1） */
  isFullRefresh: boolean;
}

export interface PreviewResult {
  generation: number;
  /** コンパイルに失敗したら空。受け手は前のページを保つ（03 §3） */
  pages: PageOut[];
  diagnostics: Diagnostic[];
  elapsedMs: number;
}

export interface CheckOptions {
  /** 呼び出し側の世代番号。結果にそのまま入って返る */
  generation: number;
}

export interface CheckResult {
  generation: number;
  /** コンパイルに失敗したら undefined */
  pageCount?: number;
  diagnostics: Diagnostic[];
  elapsedMs: number;
  /** 組版で読めた `assets/<ファイル名>`（画像のほか read などで読んだファイルも。名前順・重複なし）。失敗したとき・内容の一部を枠にしたときは undefined（03 §3。#502） */
  usedAssets?: string[];
}

export interface PageOut {
  index: number;
  hash: string;
  /** 前回と同じページなら undefined */
  svg?: string;
  /** WYSIWYG モード用の各文字・行の座標マップ（Phase 6 で追加） */
  layoutMap?: PageLayoutMap;
}

/** Phase 6 で追加する。Rust 側（03）にも同時に追加すること */
export interface PageLayoutMap {
  lines: LayoutLine[];
}

export interface LayoutLine {
  nodeId: string;
  /** [start, end)。UTF-16 のコード単位（03 §2.3） */
  textRange: [number, number];
  bbox: { x: number; y: number; width: number; height: number };
  glyphs: Array<{ char: string; x: number; width: number }>;
}
```

- 各環境の実装は `apps/*/src/platform/`（Electron は `src/renderer/platform/`）の `platform.ts` と `engine.ts` に置き、`create<環境>Platform()` / `create<環境>Engine()`（`createWebPlatform` など）の名前で公開する。エンジンは通路（`EngineTransport`）だけを環境ごとに書き、`EngineApi` への変換は `packages/platform` の `createEngine` に任せる（[03 §5](03_rust_engine.md)）。
- `TepstDocument` などの型は Rust の `tepst-model` から **ts-rs で自動生成** し（`packages/platform/src/generated`）、手書きで二重管理しない。
- テキスト位置はすべて UTF-16 のコード単位で受け渡す（[03 §2.3](03_rust_engine.md)）。

### 3.1 Phase 0 の実装の範囲

Phase 0（開発リポジトリ#23）では「段落 1 つの文書を PDF に出力して保存する」ために必要な最小限の型だけを定義している。残りのメソッドと型は Phase 1 以降で実装するときに追加する。

- `PlatformApi`: `kind` と `saveBinary(data, suggestedName, filters)`（および `FileFilter`・`FileHandle`）だけを定義する。バイナリデータは Web API（`new Blob([data])` など）にそのまま渡せるよう `Uint8Array<ArrayBuffer>` とする。文書の開閉・設定・`capabilities` などは Phase 1 で追加する。
  - （開発リポジトリ#116） で `capabilities`・`openDocument`・`saveDocument` を足した（§2.1）。
- `EngineApi` / `EngineSession`: Phase 0 では初期化設定が不要なため `open()` は引数なしとし、`exportPdf(doc: TepstDocument)`・`close()` だけを定義する。`EngineInit` は Phase 1、`PageLayoutMap` は Phase 6 で追加する。
  - （開発リポジトリ#120） で `preview`・`check` と `exportPdf` の `opts?: PdfOptions` を足した。`PreviewOptions`・`PreviewResult`・`PageOut`・`CheckOptions`・`CheckResult`・`PdfOptions` は ts-rs で生成した型を `@tepst/platform` から再公開する。`PageOut.layoutMap` はまだ無い。
  - （開発リポジトリ#130） で `open(init?: EngineInit)`・`EngineInit = { file?: FileHandle }` を足した（iwnevaf 決定 / 2026-11-18 / 開発リポジトリ#268）。`file` があれば、セッションはそのファイルの画像を読む。`app-core` は PDF 出力と裏の組版で `DocState.file` を渡す（開発リポジトリ#269）。（開発リポジトリ#489） で `file` を `assets`（文書の置き場）に置き換え、`DocState.assets` を渡すようにした。詳細は [03 §5](03_rust_engine.md)。エラーコード `ASSET_NOT_FOUND`（`detail` は `{ path }`）も足した。
  - （開発リポジトリ#126） で `openMathRenderer` と `MathRenderer`（§3.2）、`EngineTransport` の `openMathRenderer`・`renderMath`・`closeMathRenderer` を足した。`MathRenderRequest`・`MathMode`・`MathStyle`・`MathRenderResult` は ts-rs で生成した型を再公開する。`app-core` から使うのは （開発リポジトリ#128） である。
- `errors.ts`: Rust の `tepst-model` から `ts-rs` で自動生成した `ErrorCode`（および `ErrorPayload`・`ErrorDetail`・`Diagnostic`・`DiagnosticSeverity`）を再公開し、バインディング境界の `TepstError`（`{ code: string, message: string, detail?: unknown }`）と型ガード `isErrorCode`・`isTepstError` を提供する。`TepstError.code` を `string` とすることで、未知のエラーコードも `isTepstError` で捕捉し、`isErrorCode` で判定して `error.INTERNAL` へフォールバックできるようにする（エージェント決定 / 2026-10-30 / PR 開発リポジトリ#54。[10 §4](10_conventions.md)）。

### 3.2 数式の描画（MathRenderer）

本文の数式の SVG は `MathRenderer` だけを通して取得する（[ADR-0008](adr/0008-editor-first-and-math-rendering.md)）。`editor-core` は実装を知らない。Rust 側は [03 §3.6](03_rust_engine.md)。

```ts
export interface MathRenderer {
  render(request: MathRenderRequest): Promise<MathRenderResult>;
  close(): Promise<void>;
}

// MathRenderRequest・MathRenderResult は tepst-model から生成する
export interface MathRenderRequest {
  src: string;
  syntax: MathSyntax;
  /** 'inline' | 'display' */
  mode: MathMode;
  /** 文書の設定のうち、数式の見た目に関わるもの（03 §3.6） */
  style: MathStyle;
}

/** どれも文書の settings.text の同じ名前の項目をそのまま入れる */
export interface MathStyle {
  font: string[];
  /** '10.5pt' など */
  size: string;
  lang: string;
  /** '1.0em' など。複数行の式の行の間隔（#266） */
  leading: string;
}

export type MathRenderResult =
  | { type: 'rendered'; svg: string; widthPt: number; heightPt: number; baselinePt: number }
  | { type: 'failed'; diagnostics: Diagnostic[] };
```

- **入力だけで結果が決まる。** アセット・パッケージ・今日の日付・文書の他のブロック（`RawTypst` の `#let` など）は参照しない。キャッシュと実装の差し替えを安全にするためである。文書全体でだけ組める式は、本文では失敗の表示になることがある。本文の表示は編集のためのもので、出力の正は PDF である。式の中の `#` の扱いは [03 §2.1](03_rust_engine.md) に従う。
- **式の誤りは `type: 'failed'` で返す。** reject するのはエンジン自体の失敗だけで、`TepstError` にする。`Diagnostic.range` は `src` の中の UTF-16 の範囲で、`src` を指せないときは省略する。
- **Phase 1 の実装は `createEngine` が作る。** Web 版は Worker の WASM、デスクトップ版はネイティブで動く。デスクトップ版でネイティブを呼ぶか WASM を常駐させるかは Q-10 と一緒に決める。実際の開発が進むまで比べられないためである（[ADR-0006](adr/0006-wysiwyg-dual-mode.md)）。
- **差し替えの単位は `MathRenderer` である。** `app-core` は `engine.openMathRenderer` で得た実装にキャッシュを被せて `editor-core` に渡す。実装を替えるときは `apps/*` の `EngineApi` の実装だけを替え、`createAppApi(platform, engine)`・`editor-core`・画面は変えない。
- **キャッシュは `app-core` の層に置く。** 実装を替えても残る。キーは `MathRenderRequest` の全体である。同じ要求が処理中なら、結果を共有する。成功と式の診断を最大 512 件、キーと SVG または診断の合計 4 Mi UTF-16 コード単位まで持ち、最後に使われてから長いものから捨てる。
  アプリにつき 1 つの描画器を初めて要るときに開き、同時に描く式は 1 つにする。`INTERNAL` なら開いていた描画器を破棄し、次にキャッシュに無い要求が来てから開き直す。アプリの終了時にも描画器を閉じる。インストール済みのフォントの集合を変える機能（F-24）を実装するときは、`MathRenderer` を開き直してキャッシュも捨てる。
- SVG の大きさは pt で返す。エディタの文字の大きさに合わせる倍率は表示側で掛ける。
- 各実装に同じ契約テストを通す（[08 §2.2](08_testing.md)）。
- `style` の値が使えない（`size` が正の絶対長でない、`lang` が 2〜3 文字の英字でない、`leading` が 0 以上の長さでない）ときは、式の誤りではないので `INVALID_DOCUMENT` で reject する。式に誤りがあっても `failed` にせず reject する（03 §3.6）。
- `MathStyle` の項目は `font`・`size`・`lang`・`leading` である（開発リポジトリ#126 で `font`・`size`・`lang` に決め、開発リポジトリ#266 で複数行の式の行の間隔に効く `leading` を足した。理由は 03 §3.6）。`baselinePt` は、インラインでは PDF で行に揃うベースラインの位置、ディスプレイでは式の最後の行のベースライン（PDF で式の直後の句読点が並ぶ位置。中身の無い式は下端）である（03 §3.6。開発リポジトリ#638）。SVG の glyph は既定で黒（`#000000`）。LaTeX の `\textcolor{white}{x}` などは色を持つ。

Phase 1 の実測（開発リポジトリ#128）。Linux クラウド（Debian 13、AMD EPYC 9V74、CPU 割当 2、メモリ上限 8 GiB）、Chromium 156 のヘッドレス実行、1,024 × 768、本文 16 CSS px、同梱フォントとデバッグビルド（デバッグ情報なし）の napi-rs エンジンを使用した。同じプロセスで実アプリの画面を起動し、本文の数式は計測用のローカル HTTP 経由で実エンジンを呼び、文書全体のバックグラウンド検査は固定応答にした。各計測で画面と app-core のキャッシュを作り直した。OS 固有の UI、Tauri と WASM の性能は計測していない。

- **`baselinePt`**: 幅と高さを `pt / 10.5 em` にし、インライン画像を `vertical-align: (baselinePt - heightPt) / 10.5 em` だけ動かす。10.5 pt は文書の既定値で、エディタの 1 em に当たる。`frac(x_0, y^2)` は高さ 15.675 pt、ベースライン 9.194 pt で、隣の幅も高さも 0 の inline-block で測った行のベースラインとの差は 0.011 CSS px 未満だった。ディスプレイは独立した行の中央に置く。ディスプレイの画像も同じ `vertical-align` でベースラインをそろえ、右端に描く句読点（§4.4）を式の最後の行に並べる（開発リポジトリ#638。§4.4 の「句読点の高さ」）。
- **`MathStyle`**: `settings.text` の `font`・`size`・`lang` をそのまま送る（開発リポジトリ#128 の時点。開発リポジトリ#266 で `leading` も送るようにした）。実エンジンで `"速度" = x/2` の `font` を `["XITS", "Noto Serif JP"]` から `["Noto Sans JP"]` に替えると SVG が変わった。`size` を 10.5 pt から 21 pt にすると幅 40.46 pt、高さ 13.88 pt がそれぞれ 2 倍になった。`lang` を `ja` から `en` に替えた場合、この式の SVG は同じだった。送る値と別のキャッシュキーになることは TS のテストで確かめる。
- **SVG の埋め込み**: SVG を `data:image/svg+xml` の `img` に読み込み、`load` の後にソースと置き換える。親文書に SVG の要素が入らず、画像としての読み込みでは script と外部リソースの読み込みが無効になる。同じ glyph ID を持つ Typst と LaTeX の分数 2 個の画像が並んで描かれ、エディタの DOM に SVG もその ID も無いことを確かめた。ライトでは元の色で描く。ダークでは CSS フィルターで明暗を反転したグレーにし、黒を白、白を暗背景でも見える灰色にする。ダーク画面の取り込み（背景 `#141218`）で、両方の分数とディスプレイ数式に明るい画素があった。`\textcolor{white}{x}` の字形は `#787878`、`\colorbox{white}{\textcolor{black}{x}}` は灰色の塗りに白い字形だった。SVG の長さが 1 Mi UTF-16 コード単位を超える、寸法が範囲外（0〜10,000 pt）、画像の読み込みに失敗した場合も、ソースに警告の印を付ける。
- **式の多い文書**: `Body` と `frac(x_0, y^2)` から `frac(x_299, y^2)` まで 1 式ずつを置いた 300 段落を開いた。計測の起点は「開く」の Action を呼ぶ直前。すべての式を要求した場合、最初の表示領域にあった 9 式が描かれるまで 117〜166 ms、全 300 式が描かれるまで 1.76〜2.00 秒だった（2 回）。`IntersectionObserver` で表示領域と交差した式だけを要求する方式では、9 式が描かれるまで 112〜160 ms（3 回）。最初から一部が見える式も含めて 9〜10 式を描き、末尾へ直接スクロールした後でも累計 20 式だった。初回に送る件数と表示領域外の描画を減らすため、この方式を採用した。

## 4. エディタ（editor-core）

### 4.1 構成

`packages/editor-core` は文書状態（DocStore）を中心に、次の 2 つのエディタ表現をつなぐ。

1. **構造化エディタ（Tiptap アダプタ）**:
   - `TepstDocument (AST) ⇄ ProseMirror Node` の双方向変換。往復しても内容が変わらないこと（[08 §2.2](08_testing.md)）。
   - スキーマ定義・ツールバーコマンド・リッチテキスト操作。
   - 未知のノードは、ProseMirror 上では編集できない atom ノードとして元のデータを保持し、往復で失わない。
   - `RawTypst` も ProseMirror 上では atom ノードで、往復で失わない。内容は等幅のテキスト入力で編集する（F-16）。編集の経路は §4.4 の数式と同じで、`app-core` を通す。数式と違い、内容の `#` は制限しない（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#96）。
2. **WYSIWYG コントローラ（Phase 6。[06 §5](06_extensibility.md)）**:
   - `PageLayoutMap` を元に、キャンバス上のクリック位置から該当ノードとテキスト位置を特定する。
   - 重畳キャレットと入力レイヤーを制御し、キー入力を文書へのパッチに変換する。

### 4.2 文書状態（DocStore）

- 正本は `TepstDocument`（独自 AST）。
- Undo/Redo 履歴、未保存フラグ、現在の FileHandle、アクティブなエディタモード（Structured / WYSIWYG）を UI 非依存のストアで一元管理する。エディタモードは Phase 6 で足す。

実装（開発リポジトリ#111。`packages/editor-core` の `createDocStore`・`mountStructuredEditor`）:

- **最初の文書は引数で受け取る。** DocStore は新しい文書の既定値を持たない。既定値は、`gen:types` が Rust の既定値（`DocumentSettings::default()` など）から `packages/platform/src/generated/defaults.json` に書き出したものを、`packages/platform` が同期で読んで使う（開発リポジトリ#161 の案 B。iwnevaf 決定 / 2026-11-13 / 会話）。既定値の正本は Rust のままにする。
- **エディタは debounce（150ms）してから `commit` で文書を入れる。** 打鍵ごとに AST へ変換しないためである。DocStore の文書は最大 150ms 遅れるので、保存・出力の前は `flush()` で待っている変更を入れさせる。Undo/Redo と `load` は自分で `flush` する。`flush()` の後の変更は Undo の別の段になる。
- **Undo/Redo の履歴は DocStore が持つ。** 文書のスナップショットと、編集の前後の選択範囲を積み、Tiptap（prosemirror-history）の履歴は使わない。Phase 6 の WYSIWYG と履歴を共有するためである。Mod+Z・Mod+Shift+Z と Windows / Linux の Ctrl+Y はアプリ全体のリスナー（§5.7）から `edit.undo`・`edit.redo` を呼び、ブラウザ・OS のメニューの「元に戻す」（`beforeinput` の `historyUndo`・`historyRedo`）は `editor-core` で DocStore につなぐ。Undo/Redo で文書が替わると、エディタは内容を作り直して選択範囲を戻す（下の「Undo/Redo の後の選択範囲」）。
- **段のまとめ方**: 前の `commit` から 500ms 未満の `commit` は同じ段にまとめる（prosemirror-history の既定と同じ値）。IME の確定 1 回は前後とまとめず 1 段にする（§6.1 の確定直後の Undo）。数式の挿入（§4.4）や表の command（§4.7.6）も独立した段にする。保存した時点は段の境目にする。段の数は 100 まで（prosemirror-history の既定と同じ）。まとめた段の「編集前の選択範囲」は、最初の `commit` の値を保つ（下の「Undo/Redo の後の選択範囲」）。
- **保存の記録**: 保存は「`flush()` → `toSavedDocument(getSnapshot().document)` を書き出す → `markSaved(file, document, assets)`」の順で行い、`markSaved` には書き出した文書と、書き出した置き場を渡す。`toSavedDocument` は文書を 05 §4.2 のエディタの正規形にし、空の文字ブロックを落とす（開発リポジトリ#193 の決定 5）。開いた文書は編集するまで DocStore に開いたままの形で持つので、開いて編集せずに保存するときも、これを通して空のブロックを落とす（PR 開発リポジトリ#247 のレビュー）。書き出しを待つ間の編集は未保存のまま残る。
- **未保存の判定**: 最後に開いた・保存した文書と、05 §4.2 のエディタの正規形にして比べる（`isSameDocumentContent`。開発リポジトリ#193 の決定 7。iwnevaf 決定 / 2026-11-09 / 会話）。Undo で保存した状態に戻ったときも、打って消しただけのときも、空のブロックを作って消しただけのときも、未保存でなくなる。エディタも、正規形で同じ内容になる変更は `commit` しない（Undo の段を作らない）。比べるたびに文書全体を正規化するので、文書の大きさに比例する（`commit` は debounce の後に 1 回なので、打鍵ごとではない）。文書の中身は同じでも、保存で書く画像を変えた（使っていない画像の削除。`markAssetsChanged`。§2.1・開発リポジトリ#503）ときは、次の `markSaved`・`load` まで未保存にする。これは Undo の履歴に入れず、Undo で保存した状態に戻っても未保存のままである。
- 外から文書が替わったとき（Undo/Redo・`load`）は、DocStore を購読しているエディタが表示を替える。エディタを通さずに文書を替える経路はこれだけにする。
- **開いたときの選択**（開発リポジトリ#193 の決定 5）: 文書を開いた（`load`。履歴が無く、選択範囲も無い）ときは、選択を文書の先頭に置く。ブロックが無い文書（`body: []`）は、空の段落を 1 つ表示してその中を選択する。Undo で開いた時点まで戻ったとき（Redo の履歴がある）に、取り消した段が編集前の選択範囲を持たなければ、選択を動かさない（エージェント決定 / 2026-11-16 / PR 開発リポジトリ#247）。
- **Undo/Redo の後の選択範囲**（開発リポジトリ#304。iwnevaf 決定 / 2026-11-20 / 会話）: prosemirror-history と同じ意味にする。Undo は、取り消す段の**編集前**の選択範囲、Redo は、やり直す段の**編集後**の選択範囲に戻す（範囲選択も戻す。範囲を選んで打ち換えた後の Undo は、その範囲が選択された状態になる）。DocStore は段ごとに `selection`（編集後）と `selectionBefore`（編集前）を持ち、`CommitOptions` で受け取る。まとめた段（500ms 以内の `commit`）の `selectionBefore` は、最初の `commit` の値を保つ。`DocState.selection` は「エディタが復元すべき選択範囲」で、`commit` は渡された `selection`、`undo` は取り消した段の `selectionBefore`、`redo` はやり直した段の `selection`、`load` は `undefined` である。`undefined` のとき（`selectionBefore` が取れなかった段・文書設定の変更）は、エディタは選択を動かさない。編集前の選択範囲は `structured-editor.ts` が取る。ProseMirror のプラグインの view `update(view, prevState)` で、文書を変える transaction のとき、まだ `commit` に渡していない編集前の選択範囲（`pendingBefore`）が空なら、`prevState` の選択範囲を入れる。スケジューラの待ちの状態には頼らない（イベントの順序に左右されないため）。`commit` に渡した後、内容が同じで `commit` しなかったとき（空のブロックだけの変更）、外から文書を替えた後（`setContent`）に空に戻す。IME の確定は変換の最初の transaction の前、`updateMath` は dispatch の直前の選択範囲になる。文書設定の変更（DocStore に直接 `commit`）は選択範囲を持たない。AST は空の文字ブロックを持たない（下の「空の文字ブロック」）ので、Undo/Redo で作り直したエディタの文書にも空のブロックは無い。そこで、`commit` に渡す選択範囲は、編集前・編集後とも、空のブロックを消した文書の位置に写してから積む（`tiptap-empty-blocks.ts` の `selectionWithoutEmptyBlocks`。エージェント決定 / 2026-11-16 / PR 開発リポジトリ#247）。制限: 空のブロックだけを作った変更（内容が同じなので `commit` されない）の直後 150ms 以内に別の場所を編集すると、その編集の編集前の選択範囲が空のブロックを作った時点のものになることがある。
- （開発リポジトリ#185）〜（開発リポジトリ#187） の時点の Tiptap のスキーマは、段落・見出し（階層 1〜6）・引用・箇条書きリスト・番号付きリスト・コードブロック・水平線・改ページ・テキスト・太字（Mod+B）・斜体（Mod+I）・下線（Mod+U）・取り消し線（Mod+Shift+X）・コード（Mod+E）・リンク（Mod+K）・改行（Shift+Enter）を編集できる。`code` は `excludes: ""` にして、ほかのマークと組み合わせられる（開発リポジトリ#112 の決定 2、開発リポジトリ#186）。Markdown 風の入力規則は Tiptap の標準の拡張と同じもの（`**太字**`・`__太字__`・`*斜体*`・`_斜体_`・`~~取り消し線~~`・バッククォートのコード）で、下線にはない。ブロックの入力規則（開発リポジトリ#187）も Tiptap の標準の拡張と同じもの（行頭の `#`（1〜6 個）の後に空白で見出し、`1.` の後に空白で番号付きリスト、`-`・`+`・`*` の後に空白で箇条書き、`>` の後に空白で引用、バッククォート 3 つまたは `~~~`（言語は小文字の英字）の後に空白でコードブロック、`---`、または `___`・`***` の後に空白で水平線）で、改ページには無い。独自の規則は足さない。`enableInputRules` は、マークとブロックの拡張の名前（`BLOCK_KIND_NAMES`）に限る。`1.` は番号を読まず、常に 1 から始まる（AST に開始番号が無いため）。水平線の規則は、打った段落の前に水平線を入れる（打った段落は `id` を保って後ろに残る。Tiptap の標準の動作）。ブロックの入力規則の直後に Backspace を押すと、マークの規則と同じく規則を取り消して打った文字に戻る（下の「入れ子のブロックと `id` の実装」）。表（開発リポジトリ#381 で編集できるようにする。§4.7）・プラグインのブロック・未知のブロックと、未知のキーを持つ図と、編集できない形の見出し（階層が 1〜6 の整数でない）・コードブロック・番号付きリスト（`items: []` など）は編集できない atom として元のデータを保つ。数式（§4.4）と `RawTypst`（開発リポジトリ#431。§4.4.1）も ProseMirror 上は atom ノードだが、クリックやキー操作から `app-core` の編集パネルを開いて編集できる。それ以外のブロックとインライン（未知のマークのテキスト・数式・脚注・プラグインのインライン・未知のノード）は編集できない atom として元のデータを保ち、往復で失わない。数式と編集できない atom は、コピー・切り取りの記録から復元する（§4.6、開発リポジトリ#371）。一般の HTML からは atom を作らない（開発リポジトリ#112 の決定 5）。`id` の振り直しと分割したときの継ぎ方は、下の「入れ子のブロックと `id` の実装」に書く。新しい `id` は 05 §4.3 の生成器（`createBlockId`。印のある UUIDv7）で作る。安全なコンテキストでなくても作れるように、乱数は `crypto.getRandomValues` から得る。

入れ子のブロックと `id` の実装（開発リポジトリ#185・開発リポジトリ#187。`packages/editor-core` の `tiptap-adapter.ts`・`tiptap-block-keymap.ts`）。この節の本体は （開発リポジトリ#192） のマージ（2c69fe5）の衝突の解消で落ち、上の段落の参照だけが残っていたので、PR （開発リポジトリ#196） で戻して （開発リポジトリ#187） の内容に合わせた（エージェント決定 / 2026-11-09 / PR 開発リポジトリ#196）。スキーマを標準にすることと、分割の `id` の原則とオフセット 0 の規則は iwnevaf 決定 / 2026-11-06 / 会話（開発リポジトリ#112 の決定 1・4）で、それ以外の細かい動作（atom にする単位、空のブロックを分けたとき・前が空のブロックと結合したとき・範囲を選んで分けたときの `id`、キーの動作、オフセット 0 の規則を Enter のキーで行うこと、キーを自前で扱うテキストブロックを名前で絞ること）はエージェント決定 / 2026-11-07〜2026-11-09 / PR （開発リポジトリ#192） である。（開発リポジトリ#187） で足した細かい動作（見出し・コードブロックのキー、型を替えたときの `id`、入力規則の取り消し）はエージェント決定 / 2026-11-09 / PR （開発リポジトリ#196） である:

- **スキーマは Tiptap の標準にする**（開発リポジトリ#112 の決定 1）。引用（`blockquote`）は `block+`、箇条書きリスト（`bulletList`）は `listItem+`、リストの項目（`listItem`）は `paragraph block*` で、HTML の `<blockquote>`・`<ul>`・`<li>` に当たる。引用・リスト・項目は `id` を持つ。05 のモデルはこれより広い形を許すが、モデルは変えず、標準に合わない形（項目の無いリスト `items: []`、`children` の空の項目、先頭が編集できる段落でない項目、中の空の引用）は、それを含むいちばん内側のブロック（項目ならリスト）ごと atom にして元のデータを保つ。編集できるリストの中の入れ子のリストが合わない形なら、atom になるのは入れ子のリストだけである。番号付きリスト（開発リポジトリ#187）も同じ `listItem` を使う。
- **空の本文の段落の `id`**（開発リポジトリ#470）: 空の本文を表示するための段落には、`toProseMirrorContent` が最初から `id` を付ける（AST は `body: []` のまま）。エディタを作るときの内容はトランザクションを通らないので、`id` の無い段落を置くと、起動直後の最初の 1 文字で `id` が振られて段落の DOM が作り直され、日本語入力の変換が途切れる。
- **`id` の振り直し**: ブロックの id のプラグインは、トランザクションで文書が変わるたびに、引用・リストの項目・入れ子のリストの中まで文書の順（親が子より先）にたどり、`id` が無いか重複したブロックと項目に新しい `id` を振る。重複したら先に現れたものが `id` を保つ。リストや引用を持ち上げて 2 つに分かれたとき（後ろの側が同じ `id` を写して持つ）も、後ろの側が新しい `id` になる。atom の中の `id`（atom になったリストの項目など）は検査も修復もしない（atom を複製すると重複しうる。ファイルを開くときの検査で直る。数式・図・表の NodeView の Issue で、あわせて扱う）。[ADR-0011](adr/0011-display-math-in-paragraph.md) に沿い、同じプラグインが数式（`math`）の `id` の欠けと重複も、ブロックの `id` と同じ名前空間で直す（§4.4。開発リポジトリ#348 で実装済み）。
- **分割したときの `id`**（開発リポジトリ#112 の決定 4。05 §4.3）: 原則は前の側が継ぐ。ブロックの先頭（オフセット 0）で分けたときだけは、元の中身の側（後ろ）が継ぎ、上にできる空のブロックが新しい `id` になる。段落・リストの項目で同じ規則にする（項目の先頭で Enter を押すと、項目と段落の両方の `id` が後ろに残る。項目の 2 つ目の段落の先頭で押すと、段落は後ろが、項目は前が継ぐ）。見出しも同じ規則にする（開発リポジトリ#187。`tiptap-block-keymap.ts` の `SPLIT_TEXTBLOCKS`）。中身の無いブロック（空の段落）を分けたときは原則のとおり前の側が継ぐ。範囲を選んで Enter を押したときは、選択を消した後の位置で同じ規則にする（先頭から選んだなら後ろが継ぐ）。結合（Backspace）では前のブロックの `id` が残る。前のブロックが空のまま結合する場面は、空の文字ブロックが選択のある 1 つだけになった（下の「空の文字ブロック」）ので、項目の先頭の空の段落（項目にほかの中身があるので残るもの）の後ろで押すときに限られる。このときは ProseMirror の既定の `joinBackward` のとおり、空の段落を消して後ろの `id` が残る。PR （開発リポジトリ#192） の決定 9 の例外（前が空の段落・項目での Backspace）と、前の項目が空のときの扱い（空の項目を消す）は、（開発リポジトリ#193） の決定 6 で不要になったので除いた。オフセット 0 で分けた後に元に戻すには、選択を外へ出す（空のブロックが消える）か、空のブロックで Delete を押す。オフセット 0 の規則は Enter のキー（`tiptap-block-keymap.ts` の `splitKeepingIds`）が行い、`splitBlock` などの command を直接呼んだときは原則のとおりである。文字のあるブロックの先頭で Enter を押したときは、選択を上にできた空のブロックに移す（開発リポジトリ#193 の決定 3。iwnevaf 決定 / 2026-11-09 / 会話）。見出しの先頭で分けたときも、上の空の段落に移す。
- **リストのキー**: Enter は項目を分ける（Tiptap の `splitListItem`）。空の項目（中身の無い段落 1 つだけ）では 1 段上げ、最上位の項目ならリストから抜ける。項目の 2 つ目以降の空の段落と、ほかの中身がある項目の先頭の空の段落では、Enter は何もしない（下の「空の文字ブロック」）。Tab は前の項目の入れ子に下げ（`sinkListItem`）、Shift+Tab は 1 段上げる（`liftListItem`）。下げられないとき（リストの先頭の項目・リストの外）の Tab は扱わず、ブラウザの既定（フォーカスの移動）に任せる（Tiptap の標準と同じ。キーボードだけでエディタから出られるようにするため）。項目の先頭の段落のオフセット 0 で押す Backspace は、前の項目の末尾が段落ならそこに結合し（項目の残りのブロックも前の項目に移る）、前の項目が空ならその項目を消し、前の項目が無いか末尾が段落でなければ（入れ子のリストなど）1 段上げる。リストの後ろの段落の先頭で押す Backspace は ProseMirror の既定のままで、段落は新しい `id` の項目に包まれてリストの末尾に入る（段落の `id` は残る）。番号付きリスト（Mod+Shift+7）・箇条書き（Mod+Shift+8）・引用（Mod+Shift+B）の切り替えはアプリ全体のリスナーから `AppApi.run` を通して実行する（§5.7）。行頭のハイフン・番号・`>` の後に空白を打つ入力規則（開発リポジトリ#187）は上の段落のとおりである。
- **空の文字ブロック**（開発リポジトリ#193 の決定。iwnevaf 決定 / 2026-11-09 / 会話。実装は 開発リポジトリ#194。LyX と同じ挙動）: 空の文字ブロック（中身の無い段落・見出し・表題・コードブロック。改行（Shift+Enter）だけの段落・見出し・表題も空と見なす。空の段落で縦の空きを作らせないため。エージェント決定 / 2026-11-16 / PR 開発リポジトリ#247 のレビュー）は、編集中は 1 つまでで、選択はその中にある。選択（ProseMirror の選択。DOM のフォーカスではない）が外へ出ると消える。ツールバーの操作やウィンドウの切り替えでは ProseMirror の選択が動かないので消えない。消すと空になる引用・リスト・項目は、まとめて消す。ただし、リストの項目の先頭の段落は、項目にほかの中身（入れ子のリストなど）があれば空でも消さない（スキーマが `paragraph block*` のため）。文書のただ 1 つのブロックも消さない（ProseMirror の文書は空にできない。AST では `body: []`）。親をたどるときはブロックの種類を見ないので、表のセルなど中身が必須の編集できるノードを足すときは、そこで止める規則を足し、AST の側の規則とそろえる（表のセルの規則は §4.7.3）。消すのは `tiptap-empty-blocks.ts` のプラグインで、トランザクションのたびに見る（選択だけが動いたときは前の選択のあった空のブロックだけ、文書が変わったときは全体を見る。ブロックの id のプラグインと同じく、ブロックの数に比例する）。AST は空のブロックを持たないので、消しても DocStore の文書は変わらず、Undo の履歴に残らない。
  - 空の文字ブロックで Enter を押しても何も起きない（空のブロックを続けて作らない）。段落・見出し・表題・コードブロックのどれでも、文書の直下・引用の中・項目の中のどこでも同じ。リストの項目は、空なら 1 段上げる（今のまま）。
  - 1 つの文字ブロックの中身をすべて選んで Enter を押すと、中身を消すだけで分けない（分けると空のブロックが 2 つでき、選択の無い前の側が `id` ごと消えるため。エージェント決定 / 2026-11-16 / PR 開発リポジトリ#247）。
  - 水平線・改ページ・編集できないブロックをノードの選択で選んで Enter を押すと、その後ろに空の段落を作って選択を移す（開発リポジトリ#193 の決定 4）。数式や `RawTypst`・図で Enter を押すと編集を開く（§4.4・§4.4.1・§4.3.1）。`RawTypst` か図を選択した状態で `Mod-Enter` を押す（表のセルの中でも、行を足さずに段落を作る）か、`RawTypst` を選択した状態で後ろに選択可能な位置が無い状態で `ArrowRight` / `ArrowDown` を押すと、後ろに空の段落を作って選択を移す（§4.4.1）。図を選択した状態で、図と同じ親（文書・引用・リスト項目）の端に隣のブロックが無いときに矢印を押すと、図の前・後ろに空の段落を作って選択を移す（§4.3.1。表の §4.7.7 と同じ）。Enter で後ろに段落を作る動きは、先頭や末尾、atom が続く場合にも同じである（エージェント決定 / 2026-11-16 / PR 開発リポジトリ#247）。
  - **先頭のブロック atom の前に入力する**（開発リポジトリ#249）: 文書・引用など、同じ親の先頭にあるブロック atom を選び、左矢印か上矢印を押すと、その親の中で atom の前に空の段落を作ってカーソルを移す。文字を打たずに段落から選択を外すと消え、Undo の履歴にも残らない。IME の変換中と修飾キー付きの矢印はこの操作の対象外である。リストの項目の先頭には編集できる段落があり、この条件に合わないリストはリスト全体が atom になる。表のセルでの矢印は §4.7.7 の規則に従う。
- **引用のキー**: 空の段落の Enter と先頭の atom の左・上矢印（上）のほかは Tiptap の既定のままにする。引用から出るには、引用の先頭で Backspace を押すか、Mod+Shift+B（§5.7）で外す。引用の先頭で Backspace を押すと段落を引用から出す。引用の後ろの段落の先頭で Backspace を押すと、その段落は引用の末尾に入る（もう一度押すと引用の中の段落と結合する）。
- **自前で扱うテキストブロック**: Enter・Backspace を自前で扱うのは `SPLIT_TEXTBLOCKS`（段落・見出し・表題）の中と、それを末尾に持つ前の項目と、コードブロックの境界（下）だけである。それ以外は Tiptap の既定に任せる。結合の前に `canJoin` と内容を置けるかを確かめる。
- **Tiptap の既製の拡張は使わない**（下の「Tiptap の拡張」と同じ理由）。リストのキーは `@tiptap/extension-list` の `ListKeymap` に近いが、Enter・Backspace で `id` の規則を守るために自分で書く。`tepstBlockKeymap` は `createTepstExtensions` の並びで後ろに置き、Tiptap の既定のキーより先に見る（書式・リスト・引用のショートカットキーは §5.7 のとおりアプリ全体のリスナーへ移した）。
- **見出し・コードブロック・水平線・改ページ・番号付きリスト（開発リポジトリ#187）**: 見出しの階層は属性 `level` で持ち、HTML では `h1`〜`h6` で表す。見出しとコードブロックにも `id` を持たせ（水平線・改ページも同じ）、見出しの分割・結合は段落と同じ規則にする（`SPLIT_TEXTBLOCKS`）。ただし先頭（オフセット 0）で分けると、上にできる空のブロックは Tiptap の標準の動作で段落になり、新しい `id` を持つ（見出しは元の文字の側が `id` と階層を保つ）。末尾で分けると新しい段落ができる。番号付きリストは箇条書きリストと同じ構造で、項目（`listItem`）を共有する。リストの項目の Enter・Backspace の特別な扱いは、項目の直下の段落だけに当てる（項目の 2 番目以降の見出しは、項目を分けず見出しの規則で分ける）。
- **表題（`title`。開発リポジトリ#482）**: 段落・見出しと同じ文字ブロックで、属性は `id` だけである。分割・結合・空のブロック・別行数式の扱いは見出しと同じ規則にする（`SPLIT_TEXTBLOCKS`。中ほどで分けると表題が 2 つになる。個数は制限しない。05 §2）。HTML では、貼り付けた `h1` を見出し 1 のまま読むために、`div[data-tepst-title]` で表す。入力規則は無く、Action `edit.toggleTitle`（メニュー「書式 → 段落」・ツールバー・コマンドパレット・`Mod-Alt-t`。iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#482）で切り替える。本文では中央揃え・太字・1.7em で表示する（`MainScreen.vue` の `.tepst-title`）。
- **コードブロックのキー**（開発リポジトリ#187）: コードブロックは中身を文字列（`text*`、マークなし、`whitespace: pre`）で持ち、`language` を属性に持つ。Enter・Shift+Enter は改行（空のコードブロックの Enter は、上の「空の文字ブロック」のとおり何もしない）で、末尾で改行を 2 回続けて Enter を押すと、その改行を消して後ろに段落を作って抜ける（Ctrl+Enter でも抜けられる）。コードブロックは分割・結合の `id` の規則の対象にしない。先頭（または全体が空）の Backspace は `id` を保ったまま段落にする。
- **コードブロックと段落の間の改行**: 改行ノード（`hardBreak`）に ProseMirror の `linebreakReplacement` を付け、型を替える・結合するときに、コードブロックの `\n` と段落の改行ノードを互いに置き換える（Tiptap の標準の `HardBreak` と同じ）。コードブロックを段落にしても `\n` が段落の文字に残らない（残ると、エディタでは空白に見え、PDF では改行になる）。
- **コードブロックの境界の結合で中身を捨てない**: コードブロックの直後のテキストブロックの先頭の Backspace と、コードブロックの末尾の Delete・Ctrl+Delete は、そのテキストブロックの中身がマークの無いテキストと改行ノードだけなら、コードブロックの末尾につなぐ（改行ノードは `\n` になる）。マーク・リンク・数式などの atom を含むときは、コードブロックに入れられないので何もしない（ProseMirror の既定の結合は黙って捨てる）。性質テストで、テキストブロックの端の Backspace・Delete が文字・マーク・改行・インラインの atom を失わないことを確かめる。テキストブロックの端の Backspace・Delete で隣のブロックの atom・水平線・改ページを消すのは、ProseMirror の既定の動作のままにする（Undo で戻る）。
- **型を替えたときの `id`**（05 §4.3）: 段落・見出し・表題・コードブロックの間で型を替えても `id` を保つ。入力規則・キー・リスト切り替え command のうち型を替えるもの（見出し・コードブロックの入力規則、コードブロックの先頭の Backspace、文書の先頭の空の見出し・表題の Backspace、見出し・表題・コードブロックでのリスト切り替え `edit.toggleOrderedList`・`edit.toggleBulletList`）は `id` を引き継ぐ。見出し・コードブロックの入力規則は、Tiptap の `textblockTypeInputRule` と同じ動作で `id` を引き継ぐものを自前で書く（`textblockTypeInputRuleKeepingId`）。リスト切り替えの command（`toggleListKeepingId`）は、範囲にかかる見出し・表題・コードブロックを先に `id` を保ったまま段落にしてから Tiptap の `toggleList` を呼ぶ（範囲が複数のブロックにかかるときも同じ）。Tiptap の command（`clearNodes`・`setNode` など）を直接呼んだときは既定のままで、新しい `id` になる。Action（§1.1 の `edit.*`）は、`tiptap-block-keymap.ts` の `toggleListKeepingId`・`toggleBlockquote` と、見出し・表題・段落・コードブロックに替える command（`toggleTextblockKeepingId`・`setParagraphsKeepingId`）を呼び、同じ規則で `id` を保つ（PR 開発リポジトリ#201）。見出し・表題・段落・コードブロックに替える command は、範囲にかかるテキストブロックをすべて替え、すでにその型（と属性）のブロックには触れない（`align`・`language` などの属性を保つ）。1 つでも替えられない（親が許さない・コードブロックに入れられない中身を持つ）ときは何もしない。リストの種類を替えたとき（箇条書き ⇔ 番号付き）のリストの `id` は、Tiptap の `toggleList` の既定のまま新しくなる。
- **入力規則の取り消し**: ブロックの入力規則の直後に Backspace を押すと、規則を取り消して打った文字に戻る（Tiptap の `undoInputRule`。マークの規則と同じ）。Backspace のキーは、リストの項目の先頭の扱いより先に `undoInputRule` を試す。リスト・引用・水平線の規則は `id` の無いノードを作るので、ブロックの id のプラグインが続けて `id` を振る。そのトランザクションで取り消しの記録が捨てられないように、プラグインは入力規則のプラグインの状態を引き継ぐ（入力規則のプラグインは `undoInputRule` と同じく `spec.isInputRules` で見分ける）。

インラインの変換の実装（開発リポジトリ#184。`packages/editor-core` の `tiptap-inline.ts`・`normal-form.ts`・`ast-nodes.ts`）:

- **AST は正規形で書き出す。** ProseMirror から AST に戻すたびに 05 §4.2 のエディタの正規形に正規化する。AST から ProseMirror にするときも先に正規化するので、正規形でない文書も開ける。
- **マークは 1 か所の表で定義する。** `tiptap-inline.ts` の `TEXT_MARK_DEFINITIONS` に、マーク 1 つにつき AST の名前（Tiptap のマークの名前と同じ）・表示する要素・貼り付けた HTML の読み方・`excludes`・`code`・`inputRules`（Markdown 風の入力規則）を書く。スキーマと AST との変換はこの表から作る。並びは 05 §4.2 の順（`TEXT_MARK_ORDER`）で、AST に戻すときもこの順に並べる。表に無いマークを持つテキストは atom にする。`code` は `excludes: ""` にして、ほかのマークと組み合わせられるようにする（開発リポジトリ#112 の決定 2。`tepst-convert` は `code` をいちばん内側の `#raw(..)` にし、ほかのマークで外から包むので、組み合わせても出力できる）。
- **リンクは AST ではノード、Tiptap ではマーク（`link`。属性は `url`）である。** AST から ProseMirror にするときは、リンクの中のテキストにマークを付ける。中身が空のリンクと、テキスト以外（改行・数式・入れ子のリンクなど）を含むリンクは、マークで表せないので atom にする。未知のマークのテキスト（AST の型に無いマーク）を含むリンクは、テキストと見なされないので、リンクごと atom にする。表に無いが AST の型にはあるマークのテキストだけは、リンク全体ではなくそのテキストだけを同じ URL のリンクの atom にする（今は全マークが表にあるので通らない枝で、AST にマークを足してエディタが対応するまでの備え）。隣の編集できるテキストを atom に取り込まないためで、AST に戻すと 05 §4.2 の規則で 1 つのリンクに結合される。ProseMirror から戻すときは、同じ URL のマークが続くテキストを 1 つのリンクにまとめる。リンクの末尾で打った文字はリンクに入れない（`inclusive: false`）。編集の画面の `<a>` には `href` を書かず、`data-tepst-url` に URL を持つ（編集中にリンク先に移らないようにし、`javascript:` などの URL を DOM に置かないため）。貼り付けた HTML の `<a href>` からはリンクを作る。
- **入力の経路で受け付ける URL**（iwnevaf 決定 / 2026-11-06 / 会話（開発リポジトリ#166、実装は PR 開発リポジトリ#188））: 貼り付けた HTML の `<a href>`（と `data-tepst-url`）を読むときと、リンクを付ける command（`setLink`）では、スキームが `http`・`https`・`mailto`・`tel`・`sms` の URL だけをリンクにする。スキームは大文字小文字を区別しない。判定の前に、前後の空白と C0 制御文字と、途中のタブ・改行を除く（ブラウザの URL の解釈と同じ。`JaVa\tScript:` も `javascript:` として扱う）。許さない URL（`javascript:`・`data:`・`file:`・`vbscript:`・`blob:` などのスキーム、相対パス、スキームの無い値、`#` で始まる値、空の値）は、貼り付けではリンクにせずテキストだけを残し、`setLink` は何もしない。エラーにはしない。規則は `tiptap-inline.ts` の `ALLOWED_URL_SCHEMES`（スキームを足すときは 1 行足す）と `toAllowedUrl` の 1 か所に置く。ファイルを開くときの読み込み（`load`・ProseMirror への変換）では URL を検査しない。外部のツールで書いた文書を開けなくしないためである。文書内リンクは外部リンクの `url` とは別の表現（`internalLink`。[05 §2](05_document_model.md)）にし、扱いは §4.5 で決める。空の URL のリンクの扱いは （開発リポジトリ#166） で決める。
- **AST に置けないマークは外す。** AST の改行と atom はマークを持たず、リンクは URL を持つ。範囲に太字を付けたときに改行と atom に付いたマークと、URL の無いリンクのマーク（属性なしの `setMark('link')` など）は、プラグインがすぐに外す。打鍵ごとに文書全体をたどらないように、プラグインはそのトランザクションで変わった範囲だけを見る。
- **ブロックの種類の表**: 編集できるブロックは `tiptap-adapter.ts` の `BLOCK_KINDS` に、1 種類ごとに Tiptap のノード（複数可）・`id` を持つノードの名前（`idNodeNames`。リストの項目のように AST のブロックでないノードも入れる）・AST との変換・中の正規化（`normalize`）を書く。入れ子のブロックは、変換と正規化に渡される `converter`（`toBlocksContent`・`fromBlocksContent`・`normalizeBlocks`）で子のブロックを扱う。往復の性質テストの基準 `normalizeDocument` はこの表から作る。ブロックを足すときは、この表と、`ast-nodes.ts` の型ガード（`GuardedBlockType`・`BLOCK_SHAPES`）と、`test-arbitraries.ts` の生成器（`BLOCK_ARBITRARIES`）に足す。
- **既知のノードの型ガード** `isInline(node, type)`・`isBlock(node, type)` を `editor-core` の入口から出す。生成された `InlineNode`・`BlockNode` は未知のノードを含むので、`type` を比べるだけでは型が絞れないためである（PR 開発リポジトリ#155 のレビュー）。フィールドの形まで確かめ、形の壊れたノードは偽にする。アダプタは偽になったノードを atom にする。
- **Tiptap の拡張**: `StarterKit` などの既製の拡張は使わず、ノードとマークを `@tiptap/core` で定義する（開発リポジトリ#112 の決定 7。エージェント決定 / 2026-11-06 / PR 開発リポジトリ#188）。属性の名前（リンクの `url`）・HTML から読む値・`excludes` を AST に合わせて決めるには、既製の拡張を設定で直すより、定義する方が短く、どこで AST と対応するかが 1 か所にまとまるためである。Tiptap の履歴の拡張は入れない（履歴は DocStore が持つ）。

### 4.3 NodeView

- 数式・図・未対応ノードなどの NodeView は、UI フレームワークの NodeView ラッパーを使わず、**DOM を直接扱う形を基本にする**。UI フレームワークを替えても editor-core が影響を受けないようにするため（[ADR-0002](adr/0002-ui-framework.md)）。

#### 4.3.1 図（開発リポジトリ#491）

決定: （開発リポジトリ#487）（iwnevaf 決定 / 2026-12-01 / 会話）。図（`figure`。05 §2）は、本文の中で画像とキャプションを編集できるノードにする（`tiptap-figure.ts`・`figure-editing.ts`）。サイズと配置は数値だけで、編集パネル（開発リポジトリ#494）で変える。ドラッグのハンドルは Phase 1 のスコープ外（開発リポジトリ#504）。

- **ProseMirror での形**: 図のノード（`figure`）は画像の属性（`id`・`asset`・`width`・`align`。HTML から読まない）を持ち、中身はキャプションのノード（`figureCaption`。中身はインライン）0 個か 1 個である。図そのものをテキストブロックにすると、段落・見出しへの変換で画像が消えるので、キャプションを子のノードにする。図とキャプションは `isolating` にし、結合・持ち上げ・書式の command（見出し・リスト・引用・コードブロック・表題・揃え）が図の境界を越えて中身を動かさないようにする。キャプションは別行数式を持てない（05 §2）。
- **キャプションが無い図**: キャプションのノードを持たない（開発リポジトリ#487 の 5）。AST では `caption: []` で、これを「キャプション無し」の唯一の表し方にする（スキーマは変えない）。AST の `[]` と、中身の無いキャプション（空のテキスト・改行だけ）は、キャプションのノードを作らない。正規形（`normalizeDocument`）も、中身の無いキャプションを `[]` にする。
- **往復**: `asset`・`width`・`align`・`caption`・`id` を変えない。`width` の無い図、規則に合わない `width`、`assets/` の直下でない `asset` も値を変えずに往復する。`align` の既定値の `center` は書かない（05 §2）。未知のキーを持つ図・`align` が `left`・`center`・`right` でない図は atom にする。
- **キャプションが空になったとき**（tiptap-empty-blocks.ts）: 空の段落と違い、キャプションだけを消して図（画像）は残す。中身があったキャプションが空になったら、選択が中にあってもすぐに消し、図を選ぶ。足したばかりで一度も入力していないキャプションは、選択が中にある間だけ残し、外へ出たら消す（AST は変わらず、Undo の履歴も増えない）。IME の変換中（範囲を選んで変換を始めた直後を含む）は消さず、変換が終わってから判定する（変換の文字は「入力した」に数えないので、足したばかりのキャプションで変換を取り消しても残る）。Undo で戻す選択の位置（`selectionWithoutEmptyBlocks`）は、空のキャプションの無い文書の位置にする。
- **選んだ図を守る**: 押し続けた Backspace・Delete（`event.repeat`）では、選んだ図を消さない（キャプションを消した直後に押し続けて図まで消さないため）。選んだ図に打った文字は捨て（`handleTextInput`）、IME の変換で図が置き換わる変更（ProseMirror が `composition` の印を付ける transaction）は止める。押し直した Backspace・Delete は図を消す。
- **キー**（04 §6 の IME の規則に従い、変換中は扱わない）:
  - キャプションの Enter は、図の後ろに段落を作って移る（キャプションを分けない。表のセルの中でも同じ）。
  - キャプションの先頭の Backspace・末尾の Delete は何もしない。図の直後のブロックの先頭の Backspace・直前のブロックの末尾の Delete は、図を選ぶ（中身を図やキャプションに結合しない）。隣のブロックが引用・リストで、その端に図があるときも同じにする（ProseMirror の結合は `isolating` を見ずに端の子をたどり、キャプションに結合するため）。
  - 図を選んで Enter を押すと、編集パネル（下記。開発リポジトリ#494）を開く。`Mod-Enter` は後ろに段落を作って移る（RawTypst と同じ。§4.4.1）。編集パネルを開く呼び出し側（`StructuredEditorOptions.onFigureOpen`）が無いエディタでは、Enter も後ろに段落を作る（atom と同じ。§4.2）。Backspace・Delete は図を消す。
  - キャプションの無い図はカーソルを置ける中身が無く、ProseMirror の矢印・`Selection.findFrom` は飛ばしてしまう。矢印では隣のキャプションの無い図を選ぶ（キャプションの端からも）。表のセルの端の選択も、図だけのセルを飛ばさない（`findSelectionFrom`）。キャプションの無い図だけの文書では、最初の選択を文書全体ではなく図にする（打った文字で図が消えないため）。
  - 図を選んだ状態（`NodeSelection`）で矢印を押したとき、図と同じ親（文書・引用・リスト項目）の中にその向きの隣のブロックが無ければ（末尾での右・下、先頭での左・上）、図の後ろ・前に空の段落を作ってカーソルを移す（エージェント決定 / 2026-12-04 / PR 開発リポジトリ#541）。この空の段落は §4.2 の空の文字ブロックで、文字を打たずに選択が外へ出る（キャプションの無い図へ ← / → で戻るなど）と消え、AST にも Undo 履歴にも残らない（表（§4.7.7）とそろえる）。文字を打ったときは Undo の 1 段で戻る。IME の変換中と修飾キー付きの矢印では何もしない。表のセルの中の図では表のキーの規則（§4.7.7）に従い、セルの中に段落を作らない（セルの中に段落を作るには `Mod-Enter` を使う）。
- **NodeView**: DOM を直接扱う（§4.3）。画像の部分は編集できない DOM で、`img` の `alt` はキャプションの文字列（無ければ空）。キャプションは `contentDOM` に出し、無ければ隠す。画像の URL は、`StructuredEditorOptions.assetUrls`（`AssetUrlSource`。§2.1。開発リポジトリ#490）から借りる。画面に入った図だけが借り（`IntersectionObserver`）、`asset` が替わったとき・破棄のときに返す。返した後に届いた URL は捨てる。読み込み中・画像が無い（URL が無い・`null`・読めない）ときの文言は、呼び出し側が `StructuredEditorOptions.figureLabels` で渡し、`StructuredEditor.setFigureLabels` で差し替える（表示中の図の文言も替わる。開発リポジトリ#492）。`app-core` は `AppApi.updateEditorLabels(translate)` で画面の翻訳（`editor.figure.loading`・`editor.figure.missing`）を受け取り、取り付けているエディタと後で取り付けるエディタに渡す。画面は `AppRoot.vue` で、初回と言語の切り替えのたびに呼ぶ（メニューの `updateNativeMenu` と同じ形。§5.6）。`width` は数と単位（`%`・`pt`・`mm`・`cm`・`in`）の形のものだけを CSS の幅にし（`%` は本文の幅に対する割合）、ほかの値は元の大きさで出す。`align` は画像とキャプションをまとめて寄せる（03 §2.6）。
- **貼り付け**: 貼り付けた HTML の `<img>`・`<figure>`・`<figcaption>` からは図を作らない（外部の画像を読まない）。エディタの中でコピー・切り取りした図は、直前のコピーの記録から同じ文書にだけ戻す（§4.6。開発リポジトリ#493）。画像のファイルのドロップ・貼り付けも §4.6。
- **command**（`StructuredEditor`）: `insertFigure({ asset, width?, align? }, place?)` は選択（`place` を渡したらその場所。§4.6 の画像のドロップ・貼り付け）を図で置き換えて（選んだ図・範囲も置き換わる。ほかのブロックの挿入と同じ）その図を選び、対象（`FigureTarget`。`RawTypstTarget` と同じく位置を持たない不透明な値）を返す。キャプションの中の選択では、キャプションを分けずにその図の後ろに置く。既定値は幅 50%・中央・キャプション無し（開発リポジトリ#487 の 4）。`updateFigure(target, { width?, align? })` は幅・配置を変える（`null` は値を消す）。`addFigureCaption(target)` はキャプションを足してカーソルを中に置き、あれば中へ移るだけ。挿入と更新は Undo の独立した 1 段で、無変更なら履歴を増やさない。`selectedFigure()`（図そのものかキャプションの中の選択）・`readFigure(target)`・`hasFigure(target)` で、編集パネル（開発リポジトリ#494）が対象と今の値を得る。IME の変換中は、どの command も実行しない。ファイル選択からの挿入の Action は §5.1 の「画像の挿入」（開発リポジトリ#492）。キャプションの無い図だけの文書では、図を選ぶと文書全体を選んだことになり、Tiptap の `clearDocument`（文書全体を選んだ変更で中身が空になると、ブロックを作り直す）が足したばかりのキャプションを消してしまうので、更新とキャプションの追加の transaction には `preventClearDocument` の印を付ける（開発リポジトリ#494）。

##### 図の編集パネル（開発リポジトリ#494）

決定: （開発リポジトリ#487） の 2・3（iwnevaf 決定 / 2026-12-01 / 会話）。幅は数値だけ、配置は左・中央・右。ドラッグでの変更は （開発リポジトリ#504）。数式・RawTypst の編集（§4.4・§4.4.1）と同じく、`editor-core`（`FigureTarget`・`onFigureOpen`）と `app-core`（`AppState.figureEditing` と `figure.openEditor` / `figure.edit` / `figure.commit` / `figure.cancel` / `figure.addCaption`）を通して編集する。値の読み取りと検査は `app-core` の `figure-editing.ts`、画面は `packages/app` の `FigureEditingPanel.vue`。

- **開き方**: 図の画像のクリック、図を選んで Enter（editor-core の `onFigureOpen`）、編集メニュー・本文のコンテキストメニュー・コマンドパレットの `figure.openEditor`（図そのものか、キャプションの中に選択があるとき。開くときに図そのものを選ぶ（`StructuredEditor.selectFigure`）ので、どの入口でも編集中の図に選択の枠が付く）。キャプションのクリックでは開かない（キャプションは本文の中で編集する）。IME の変換中は開かない。
- **幅**: 選択欄で「元の大きさ」（`width` を書かない）と「本文の幅に対する割合（%）」を選ぶ。% の欄は、0 より大きく **100 以下**の 10 進数（`50`・`12.5`）を受け、`width` に `50%` の形で書く（03 §2.6 の `is_relative_length` を通る形。先頭の余分な 0 と小数の末尾の 0 は落とす）。全角の数字と、末尾に打った `%` も受け付ける。誤り（空・数でない・範囲の外）は、欄の下に理由を出し、確定できない（確定のボタンも押せない）。IME の変換中は誤りを出さない。開いたときの `width` が `mm`・`pt` など、または範囲の外の % なら、選択欄に「今の値（80mm）」を足して選んだ状態で開き、幅の指定を変えない限りその値を保つ（配置だけを変えても `width` は変わらない）。
  - **上限（エージェント決定 / 2026-12-02 / 開発リポジトリ#494）**: % の上限は 100 にする。本文の幅を超える図は余白や紙面の外にはみ出し、`500` のような打ち間違いを防げるため。上限を設けない案（はみ出しを許す）と、より大きな上限（例: 200）は採らなかった。100 を超える値が既に文書にあれば、上の「今の値」として保つ。
- **配置**: 選択欄で左・中央・右を選ぶ。中央は `align` を書かない（05 §2）。
- **確定と取り消し**: `figure.commit`（% の欄の Enter、`Mod-Enter`、確定のボタン）で `updateFigure` を 1 回呼び、Undo の 1 段にする。開いたときの値と同じなら（変えて戻した場合も）文書と履歴を変えない。`figure.cancel`（`Esc`、閉じるボタン）は文書を変えずに閉じる。開いている選択欄のメニューを閉じる `Esc` ではパネルを閉じない。閉じたら本文にフォーカスを戻す（選択は図のまま）。
- **自動の確定と排他**: 数式・RawTypst の編集と同じ規則に従う（§4.4・§4.4.1）。ダイアログ・コマンドパレット・ほかの編集パネルとは同時に開かず、別の図・式・RawTypst を開くとき、本文へフォーカスを移したとき、保存・PDF 出力・閉じる・開く・新規の前に確定する（`commitActiveEditing`）。% の欄の IME の変換中と、幅に誤りがあるときは確定できないので、これらの操作は行わず、パネルを開いたまま残す（入力を黙って失わないため。Undo も実行できない）。編集中の Undo は確定してから戻し、編集中の変更があると Redo できない。編集中に図が消えたら（削除・Undo・開き直し）閉じる。
- **キャプションを追加**: `figure.addCaption` は、パネル・編集メニュー・本文のコンテキストメニュー・コマンドパレットにある。パネルを開いていれば確定して閉じてから、開いていなければ選んでいる図に、`addFigureCaption` でキャプションを足し、本文にフォーカスを戻してキャプションの中で続けて打てるようにする。キャプションが既にある図では実行できない。キャプションは中身を全部消せば無くなる（開発リポジトリ#487 の 5。上記）。
- **キーボード**: 開くと幅の選択欄にフォーカスする。Tab で幅・%・配置・キャプションを追加・確定を移る。編集中の図は、本文のフォーカスが外れていても選択の枠を実線で示す。枠は本文の選択（`.ProseMirror-selectednode`）に付けるので、幅に誤りがあって確定できないままパネルを残し、本文で別の図を選んだときは、枠がその図に付く（編集の対象は変わらない。見た目だけの制約として残す）。

### 4.4 数式の編集

> [!NOTE]
> 数式は [ADR-0011](adr/0011-display-math-in-paragraph.md)（決定: 開発リポジトリ#330）で、別行数式も段落の中のインラインのノード（`math`。`display` の属性を持つ）に改めた。`math` ノードの統合・`id` の付与は （開発リポジトリ#348）、表示・上下の矢印キー・`toggleMathDisplay` command は （開発リポジトリ#350）、切り替えの Action は （開発リポジトリ#352）、句読点処理は （開発リポジトリ#351） で実装した。

**段落の中の別行数式**（iwnevaf 決定 / 2026-11-22 / 会話、開発リポジトリ#330 の C・D・E。細目はエージェント決定 / 2026-11-22 / PR 開発リポジトリ#356。ADR-0011。一部実装済み、開発リポジトリ#350）:

- **ノード**: Tiptap の `math`（`inline: true`・`atom: true`）1 つで、属性に `id`・`display`・`syntax`・`src` を持つ。`id` は、ブロックの `id` と同じプラグインで、トランザクションのたびに欠け・重複を直す（§4.2）。
- **表示**: `display` のとき NodeView を `inline-block; width: 100%` にして中央に置く（試作 S8 の (a)。`display: block` は段落の先頭・末尾・連続で空の行が出て、隠すとキャレットが壊れた）。
- **上下の矢印キー**: ブラウザに任せると、Chromium 系は数式の次の行を飛ばし、WebKit は数式の前で止まる。S8 の回避策（数式の直前・直後の位置の座標から次の位置を決める）を `editor-core` に移し、「前の行 → 数式を選ぶ → 後の行」にそろえる。S8 で試していない大きな式・複数行の式・長い文書でも確かめる。Firefox の左右の矢印キー（S8 の課題 3）は Web 版（Phase 2）で扱う。
- **挿入と切り替え**: `insertMathDisplay` は、段落の中のカーソルの位置に `display` の数式を入れる。数式の後ろに入力用の空の段落は作らない（同じ段落の続きを書ける）。切り替えは `display` を反転する command と Action（`edit.toggleMathDisplay`）で、`id`・`src`・`syntax` は変えない。
- **置ける場所の制約を守る**（エージェント決定 / 2026-11-22 / PR 開発リポジトリ#356）: 別行数式を置けるのは段落の直下だけ（05 §2）で、それ以外にあると読み込みエラーになり、保存した文書を開けなくなる。
  - `insertMathDisplay` と、インラインから別行への `edit.toggleMathDisplay` は、カーソル（選んだ式）が段落の直下のときだけ実行できる（見出しの中などでは `canRun` が `false`）。
  - それ以外の経路（段落を見出しに変える command や入力規則、貼り付け、移動など）は列挙せず、一般の規則で直す: トランザクションのたびに、変わった範囲で段落の直下にない別行数式をインラインにする（`display` を外し、`id`・`src`・`syntax` は保つ。`id` のプラグインと同じく、変わった範囲だけを見る）。AST に戻すときのアダプタの正規化でも同じ規則を当てる。
  - リンクには別行数式は入らない。リンクのマークが付いた場合は、マークを外して別行の書式を保つ（§4.2）。リンクのテキストの途中に挿入した式はマークを引き継がず、前後のテキストはリンクのままとする。
- **句読点の表示**（試作 S9。開発リポジトリ#330 の D）: 別行数式の直後のテキストの先頭の 1 字が文書の `settings.math.trailingPunctuation`（05 §2）に含まれるとき、その字を Decoration で隠し、NodeView の右端に同じ字を表示する。本文のテキストと選択位置は変えない。対象は変換（03 §2.7）と同じにする。`bold` などのマークの有無は問わないが、リンク・内部リンクのマークを持つ字は対象にしない（AST ではリンクはノードで、変換は直後のインラインがテキストのときだけ移すため。エージェント決定 / 2026-11-22 / PR 開発リポジトリ#356）。式の誤りの有無にかかわらず同じ行に表示する（iwnevaf 決定 / 2026-11-22 / 会話。ADR-0011 の決定 7）。このとき、誤った別行数式では、組版で句読点が次の行の先頭に出るので、エディタと PDF で位置が違う。
  - **句読点の高さ**（開発リポジトリ#638。エージェント決定 / 2026-12-11 / PR 開発リポジトリ#642）: 描いた字は本文の字なので、本文のベースラインに並ぶ。式の画像も、インラインと同じく `vertical-align: (baselinePt - heightPt) / 10.5 em` で置き、式の最後の行のベースライン（エンジンの `baselinePt`。03 §3.6）を本文のベースラインにそろえる。以前は画像を `vertical-align: middle` で置いていたので、式の上下の偏りによって句読点の高さがずれた（ヘッドレスの Chromium、本文 16 CSS px での実測で、`x^2 + 1,` は句読点が 2.6 px 高く、`v_0^2 sin 2 theta / g.` は 1.5 px 低かった。直した後の差は 0.02 px 未満）。本文の幅より広い式の画像でも、句読点を次の行へ送らず、横スクロールの中で式の右に置く（画像を含む式の表示を `inline-block` にする。式のソースの表示（組版の前・失敗）は折り返し、句読点はその最後の行に続ける）。
  - 実装（開発リポジトリ#351。`editor-core` の `math-punctuation.ts`）: プラグインの状態に、対象の字の一覧と Decoration を持ち、文書が変わるたびと、文書の設定が変わったとき（`StructuredEditor` が DocStore の文書の設定の変化を受けて、メタの transaction を流す）に作り直す。本文の字には `tepst-math-punctuation--hidden`（画面の CSS で `font-size: 0`）を付ける。NodeView は式の表示（`.tepst-math__content`）の後ろに句読点の要素（`.tepst-math__punctuation`。`aria-hidden`）を置き、ノードの Decoration の spec から字を読む。句読点の Decoration だけが替わったときは NodeView を作り直さない（組版結果の画像を保つ）。範囲選択が句読点の字を含むときは、数式に `tepst-math--punctuation-selected` を付けて描いた字を選択の色にする。描いた字のクリックは、字の左半分なら本文の句読点の前、右半分なら後ろにキャレットを置き（Shift なら選択を広げる）、数式は開かない（エージェント決定 / 2026-11-23 / PR 開発リポジトリ#361）。
- **別行数式の前後のキャレット**（開発リポジトリ#438）: 式の直前が本文テキストのときは、その表示行の末尾に、式と同じ行に描いた句読点の直後ではその字のすぐ後ろにキャレットを表示する。本文の選択と入力位置は保ち、フォーカス中のキャレットだけを補助表示に替える。範囲選択や IME の変換中は補助表示を使わない。左右キーで表示上の幅がない本文の句読点をまたぐときは、エディタが 1 字分の移動を行う。句読点の直後に移動したとき、式の横スクロール枠の外なら式を横に動かして見えるようにする。
- **句読点を外へ移す**（開発リポジトリ#330 の E）: 数式の編集を確定したとき（`updateMath`）に、`src` の末尾（後ろの空白を除く）の 1 字が `trailingPunctuation` に含まれ、直前が `\` でなければ、その字を `src` から除き、数式の直後にテキストとして入れる。インラインと別行の両方に当て、確定と同じ Undo の段にする（`StructuredEditor.updateMath(target, value, { shouldMoveTrailingPunctuation })`。移した字は数式と同じマークのテキストにする）。句読点を除くと本体が空白だけになる式（`,` だけの式など）は移さない（空の式にしないため。エージェント決定 / 2026-11-23 / PR 開発リポジトリ#361）。`\` を除くのは、LaTeX の `\,`（細い空白）や Typst のエスケープを壊さないためである。式の書き方に誤りがあれば移さず、句読点は式の中に残す。誤りが直った式を確定したときに移す（iwnevaf 決定 / 2026-11-22 / 会話。ADR-0011 の決定 7）。
- **誤りの判定**: `convert_math`（03 §2.7）が返す誤り（構文の誤り・使えない `#`・LaTeX の変換の失敗など）だけを誤りとし、組版のときの誤り（未定義の名前など）は含めない（iwnevaf 決定 / 2026-11-22 / 会話。ADR-0011 の決定 7）。本文の数式の表示（`MathRenderer`）は文書の中の RawTypst の定義を見ず、失敗の種類も区別しないので、判定には使わない。仕組みは次のとおり（エージェント決定 / 2026-11-22 / PR 開発リポジトリ#356）。
  - エンジンの `EngineApi.checkMath(src, syntax)`（§3。`convert_math` の結果だけを返し、コンパイルしない。開発リポジトリ#349）で判定する。
  - `app-core` は、`math.edit` のたびに、末尾の句読点を除いた `src` を `checkMath` で検査し、最新の値に対する結果を持つ。
  - `math.commit` は、今の値に対する判定の結果を待ってから確定する（PR のレビューを受けて改めた。エージェント決定 / 2026-11-22 / PR 開発リポジトリ#356）。同じ正しい入力なら、検査の応答の速さに依らず同じ AST になるようにするためである。
    - 結果がすでにあれば、すぐに確定する。無ければ、待つ間も編集部品と入力を開いたまま保ち（新しい入力と、ほかの確定・取消は受け付けない）、結果が返ったら、対象がまだある（`hasMath`）ことと値が変わっていないことを確かめてから確定する。`checkMath` はコンパイルしないので、待ち時間は短い。
    - 誤りがあれば移さずに確定する。検査が失敗した（`INTERNAL` など）か、1 秒以内に返らなければ、移さずに確定する（句読点は式の中に残り、誤りの無い値で次に確定したときに移る）。
    - 待つ間に本文の操作で対象が無くなったときは、今の「対象が無くなったとき」の規則のとおり閉じる。
    - 待っているかは `MathEditingState.isCommitting` で表す。待つ間は `math.edit`・`math.commit`・`math.cancel`・`edit.undo`・`edit.redo` を実行できず、別の式を開く・文書全体を扱う Action・閉じる前の確認も先へ進まない（確定が 2 つ重ならないように）。
    - `math.commit` 以外で確定するとき（Undo・文書全体を扱う Action・閉じる前の確認・別の式を開く）は待たず、その時点で分かっている結果を使う（無ければ移さない）。これらは同期で確定するためである。入力のたびに検査を始めるので、ふつうは結果がすでにある（エージェント決定 / 2026-11-23 / PR 開発リポジトリ#361）。
    - 検査は、確定で文書に入る構文（`latex-gui` は `latex`）で行う。IME の変換中の値は検査しない。持つ結果は最新の値の 1 つだけで、編集を閉じたら捨てる（`app-core` の `math-check.ts`）。
    - 確定と句読点の移動は、1 つの Undo の段にする。（開発リポジトリ#351） のテストでは、検査の応答をわざと遅らせ、正しい式の末尾の句読点が直後のテキストに分かれ、Undo 1 回で戻ることを確かめる。
  - **確定後のキャレット**（開発リポジトリ#439。開発リポジトリ#639 で句読点を移さない確定と取り消しに広げた。iwnevaf 決定 / 2026-12-11 / 会話）: 下の「確定後のキャレット」。
- **句読点の直後の Backspace**: 句読点だけを消す（試作 S9 の 開発リポジトリ#334）。もう 1 回押すと数式を消す。句読点は本文の字なので、エディタは特別な処理をせず、ブラウザの既定の削除に任せる（数式の直後の Backspace で数式を消すのは 開発リポジトリ#350 の処理）。
- 実際の IME と点滅するキャレットは、製品に移すときに手動で確かめる（S8・S9 は CDP の模擬だけ）。

今の編集 UI の詳細（開発リポジトリ#284・開発リポジトリ#285。数式ノードは 開発リポジトリ#348 で `math` に統合済み）:

数式の編集部品は `packages/ui` に置き、GUI とソースを同じ契約で分ける（[06 §2.1](06_extensibility.md)）。Phase 1 ではソースのモードだけを作る。

- **経路**: NodeView のクリックで式を選択するか、選んだ式で Enter を押すか、メニュー・コマンドパレットの `math.openEditor` を実行すると（`StructuredEditor.openSelectedMath`。§5.6）、`editor-core` が `onMathOpen({ mode, src, syntax, target })` を通知する。IME の変換中は通知しない。`app-core` が `AppState` に編集中の数式を持ち、`packages/app` が編集部品を表示する。確定時は `AppApi.run` を通して `StructuredEditor.updateMath(target, { src, syntax })` を呼び、Undo の独立した段に入れる。
- **式の対象**: `target` は呼び出し側からは不透明な値である。エディタは式の ProseMirror 上の位置を transaction の `mapping` で追う。式を削除・置換したときや Undo・Redo・`load` で文書を読み直したときは失効し、`updateMath` は `'invalid'` を返す（無変更で確定したときは `'unchanged'`、更新して Undo の段を作ったときは `'updated'` を返す）。失効したかは `hasMath(target)` で確かめられる（開発リポジトリ#284）。`insertMathInline`・`insertMathDisplay` は指定の `syntax` を持つ空の式を挿入・選択し、同じ型の対象を返す。
- **選択**: 式を選んで Enter を押しても文書は変わらない。
- **確定後のキャレット**（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#639。インラインと別行の両方）: 式が選ばれたままだと、続けて打った字（IME の変換を含む）で式が置き換わって消えるので、編集を閉じたら式から出る。
  - キーボードで確定したとき（`Mod-Enter`。確定のボタンも同じ）は、キャレットを式の後ろに置いて本文にフォーカスを戻す。式の直後のテキストの先頭が句読点（`settings.math.trailingPunctuation`）なら、その後ろに置く。確定で外へ移した句読点も同じである（開発リポジトリ#439）。確定で文書が変わるときは、キャレットの移動を確定と同じ Undo の段に入れる（Undo は式を選んだ範囲、Redo は式の後ろに戻る）。文書が変わらない確定（編集していない・同じ値）でも、同じ位置へ移す（文書と履歴は変えない。`StructuredEditor.placeCaretAfterMath`）。
  - 本文の別の場所をクリックして確定したとき（本文の `focusin`）は、クリックした場所のままにする。クリックの mousedown のフォーカスの中で確定して文書が替わると、ProseMirror が DOM の選択を式の選択に書き戻し、ブラウザが置こうとしたキャレットが失われる。そこで、エディタは押しているクリックの座標を覚えておき、確定のときに式がまだ選ばれていれば、その座標の位置（文書を替える前の表示で読み、確定の変更で写した位置）にキャレットを置く。Shift を押したクリック・続けてのクリック・式などの atom のクリックでは置かない（atom は ProseMirror のクリックの処理が選ぶ・開く。エージェント決定 / 2026-12-11 / PR 開発リポジトリ#641）。クリックの途中かどうかは、本文の mousedown から mouseup までで見る。HTML5 のドラッグを始めると Chromium は mouseup を出さないので、`dragstart`・`dragend`・キー入力・窓のフォーカスの喪失でもクリックの途中でなくなったとみなし、古い押下でキャレットを動かさない。クリックの位置へ置くのは本文の `focusin` での確定だけで、ほかの確定では押下の記録を使わない（PR 開発リポジトリ#641 のレビュー）。
  - Shift+Tab などキーボードで本文へ戻ったとき（本文の `focusin` で、クリックの途中でないとき）は、キーボードの確定と同じく式の後ろ（直後の句読点の後ろ）に置く（iwnevaf 決定 / 2026-12-11 / 会話、PR 開発リポジトリ#641 のレビュー）。クリックかどうかは、`checkMath` を待つ前の `focusin` の時点で決める（`StructuredEditor.isPointerPressed`）。
  - キャレットを動かすのは、確定のときに式がまだ選ばれている場合だけである。確定と句読点の移動が `checkMath` を待つ間（上の「誤りの判定」）にユーザーが本文のカーソルを動かしていたら、その位置を保ち、勝手に戻さない。
  - 取り消し（`math.cancel`。Esc・取り消しのボタン）も、キーボードの確定と同じく式の後ろ（句読点の後ろ）に置く。挿入した空の式を空のまま確定・取り消したときも、式（空の枠）の後ろに置く。段落・表のセルの末尾の式では、その末尾に置く（エージェント決定 / 2026-12-11 / PR 開発リポジトリ#641）。
  - 確定・取り消しのほかに編集を閉じる経路（別の式を開く・Undo・文書全体を扱う Action・閉じる前の確認）は、選択を変えない（次の操作が選択を決めるため）。
- **型**: `packages/ui` は `platform` を import できないので、部品の props は `src: string`・`syntax: string` とする。`MathSyntax` の検証は `app-core` で型ガードを通して行う。
- **編集中でない式の表示**: NodeView が `MathRenderer` の SVG を本文の中に表示する（Phase 1）。SVG が届くまでの間と描画に失敗したときは、ソースの文字列を表示する。失敗したときはエラーの印も付ける。これが本文での「数式のエラー」の枠に当たる（[ADR-0004](adr/0004-math-representation.md)）。PDF とプレビューの枠は [03 §2.1](03_rust_engine.md)。
- **編集中の表示**: 入力のたびに `app-core` が `MathRenderer` を呼び、結果を `AppState` に入れる（開発リポジトリ#300。下の「組版」）。`packages/app` はそれを編集部品のそばに表示する（Phase 1）。IME の変換中は呼ばない。最新の入力より古い結果は捨てる。
- **編集部品を開く場所**: ノードの場所を基本にし、難しければポップアップにする方針だったが、Phase 1 では**エディタの領域の下端に固定したパネル**（エディタとステータスバーの間。本文に重ねない）にした（iwnevaf 決定 / 2026-11-20 / 会話。PR 開発リポジトリ#293 のレビュー S2 を受けて確認した）。Phase 3 の GUI の編集部品（開発リポジトリ#78）も同じ契約の部品なので、同じ場所に出すかは （開発リポジトリ#78） で改めて決める。矢印キーで式に入る動きは Phase 3 で作る（開発リポジトリ#78）。画面の側の作りは下の「画面の側（開発リポジトリ#285）」。
  - ノードの場所にしなかった理由（難しかった点）: (1) 位置を編集中の式の DOM（`getBoundingClientRect`）から決めると、エディタの領域のスクロール・ウィンドウの大きさ・ズーム（開発リポジトリ#137）・式の前の本文の変化（組版結果の画像の大きさが替わると行が動く）のたびに位置を計り直す追従が要る。`packages/app` は editor-core を import できない（ADR-0007）ので、追従の合図は本文の DOM を外から監視して作ることになり、editor-core の内部の DOM の作りに強く依存する。(2) 本文に重ねると、インラインの式の後ろの行や、ディスプレイ式の下の段落を隠す。組版結果の画像の高さで部品の大きさも替わるので、隠す範囲が決まらない。(3) 入力欄が本文の行の中に浮くと、IME の候補ウィンドウがその下の本文に重なり、実機での確認（開発リポジトリ#148）の項目が増える。将来のモバイル（02 §7）では、画面の下端の固定の方がソフトウェアキーボードとも両立しやすい。
  - 式が隠れないように: パネルは本文に重ねず、エディタの領域の高さを縮める。開いたときと、エディタの領域の大きさが替わったとき（組版結果でパネルの高さが替わる・ウィンドウの大きさ）に、編集中の式（本文で選択したままのノード。ProseMirror が付ける `ProseMirror-selectednode` の要素）を `scrollIntoView({ block: 'nearest' })` で見える範囲に入れる。大きさの変化で見せ直すのはエディタの領域が狭まったときだけで、広がったときは動かさない（ユーザーが本文をスクロールして読んでいる位置を、むやみに引き戻さない）。パネルの高さは画面の 40% までで、超えたらパネルの中をスクロールする。
- `openMathRenderer` などの操作は （開発リポジトリ#126） で 3 バインディングと `packages/platform` に足した（[03 §5](03_rust_engine.md)）。

`app-core` の側（開発リポジトリ#284。`packages/app-core` の `app-api.ts`・`math-preview.ts`）:

```ts
interface AppState {
  // ……
  /** 編集中の数式。無ければ null */
  readonly mathEditing: MathEditingState | null
}

interface MathEditingState {
  readonly target: MathTarget        // editor-core の不透明な値。画面は中身を見ない
  readonly mode: MathMode            // 'inline' | 'display'
  readonly initial: MathEditingValue // 開いたときの値
  readonly value: MathEditingValue   // 今の値。確定するまで文書に入れない
  readonly isEdited: boolean         // math.edit を受けたか
  readonly isComposing: boolean      // 最後の math.edit の IME の状態
  readonly isCommitting: boolean     // math.commit が checkMath の結果を待っているか（#351）
  readonly preview: MathPreviewState
}

interface MathEditingValue { readonly src: string; readonly syntax: MathSyntax }

type MathPreviewState =
  | { status: 'none' }      // 式が空
  | { status: 'pending' }   // IME の変換中・組版中（直前の結果が無いか、入力が止まっても結果が無い）
  | { status: 'rendered'; svg: string; widthPt: number; heightPt: number; baselinePt: number }
  | { status: 'failed'; diagnostics: Diagnostic[]; errorCode: ErrorCode | null } // 式の誤りか、エンジンの失敗
```

| Action | 引数 | 動作 |
|---|---|---|
| `insert.inlineMath`・`insert.displayMath` | なし | 既定の `syntax` で空の式を挿入し（`insertMathInline`・`insertMathDisplay`）、すぐに編集を開く |
| `edit.toggleMathDisplay`（開発リポジトリ#352） | なし | 選んだ式のインラインと別行を切り替える。数式の編集パネルを開いている間は実行できない。別行を置けない場所（段落の直下でないところ）では、インラインから別行へは実行できない |
| `math.openEditor`（開発リポジトリ#319） | なし | 選んでいる式の編集を開く（選んで Enter と同じ）。式を選んでいるときだけ実行でき、編集中・確定待ち・ダイアログ中・IME の変換中は実行できない |
| `math.edit` | `{ src, syntax }`（`syntax` は文字列）、`isComposing` | 今の値を替え、組版を始める（遅い式と組版中は後で始める。下の「組版の呼び方」）。変換中でなければ、末尾の句読点を除いた値の `checkMath` を始める（開発リポジトリ#351）。`syntax` が `MathSyntax` でなければ受け付けない（`isMathSyntax`）。`isCommitting` の間は実行できない |
| `math.commit` | `source?`（本文の `focusin` なら `editor-focus`） | 編集を閉じ、編集していれば `updateMath` で文書に入れる。明示的な確定では、式がまだ選ばれていればキャレットを式の後ろ（直後の句読点の後ろ）に置いてエディタにフォーカスを戻し、本文の `focusin` での確定ではフォーカスを保ち、クリックならクリックした位置を保ち、Tab などキーボードなら式の後ろに置く（上の「確定後のキャレット」。開発リポジトリ#639）。エディタの IME の変換中は実行できない。今の値に対する `checkMath` の結果を待ち（待つ間は編集部品と入力を保ち、`isCommitting` を立てる。1 秒で打ち切る）、誤りが無ければ末尾の句読点を数式の外へ移す（上の「誤りの判定」。開発リポジトリ#351） |
| `math.cancel` | なし | 文書を変えずに編集を閉じ、式がまだ選ばれていればキャレットを式の後ろ（直後の句読点の後ろ）に置いて、エディタにフォーカスを戻す（開発リポジトリ#639） |

- **既定の `syntax`** は、アプリ設定の `defaultMathSyntax`（§2.2。初期値 `typst`）を使う。（開発リポジトリ#284） の起票の時点では設定の仕組み（開発リポジトリ#134）が無く、`AppState` にメモリだけで持つ予定だったが、（開発リポジトリ#134） が先に入ったので設定を読む。設定画面で変えるのは （開発リポジトリ#135） である（エージェント決定 / 2026-11-20 / PR 開発リポジトリ#290）。
- **開く**: `editor-core` の `onMathOpen` を `mountEditor` で受ける。ダイアログを開いている間は開かない。コマンドパレットは閉じる。別の式を編集中なら、それを確定してから開く。同じ式なら何もしない。
- **組版**: 入力のたびに、アプリの `MathRenderer`（キャッシュ付き。§3.2）を呼ぶ（呼び方は下の「組版の呼び方」）。IME の変換中（`isComposing: true`）は呼ばず、変換の確定の `math.edit` で呼ぶ。空の式は呼ばない。`MathStyle` は文書の `settings.text` から `editor-core` の `toMathStyle` で作る（本文の NodeView と同じ関数）。各要求に世代の番号を付け、新しい入力の後と、編集を閉じた後に届いた結果は捨てる。実行中の組版は中断しない。
- **組版の呼び方**（開発リポジトリ#300）:
  - 同時に走る組版は 1 つまでにする。実行中に来た入力は最後の 1 つだけを覚えておき、終わったら組版する（[02 §4](02_architecture.md) の最新優先キューと同じ考え方）。描画器のキュー（§3.2）は要求を捨てないので、`math-preview.ts` で溜めないようにする。
  - 直前の組版が `MATH_PREVIEW_SLOW_MS`（50ms）より長くかかったときは、その時間（上限 `MATH_PREVIEW_MAX_DELAY_MS` = 300ms）だけ、最後の入力から待って組版する。前の入力からその時間が過ぎていれば待たない。待つのは、遅い式を続けて入力するときだけである。組版の時間は、要求を出してから結果が届くまでで、描画器のキューや Worker で待った時間と、結果を受け取る画面の処理が混んで遅れた時間も含む。別の式を開いたら 0 に戻す。
  - 古い入力の結果は捨てるので、組版が打鍵の間隔より長い式では、50ms 以下でも、打ち続けている間は画像が替わらない。打つのをやめれば最後の結果が出る。
  - 50ms は、1600 字の式が Web 版でも待たずに出る値として選んだ（計測は [03 §6.4](03_rust_engine.md)。エージェント決定 / 2026-11-29 / PR 開発リポジトリ#464）。300ms は以前の固定の待ちと同じ値である。
  - 途中の式の結果も描画器のキャッシュに入り、本文の式の分を追い出すことがある。追い出されても画面の画像は残り、描き直しは短いので、キャッシュは分けない（エージェント決定 / 2026-11-29 / PR 開発リポジトリ#464）。
- **組版の結果の知らせ方**（iwnevaf 決定 / 2026-11-29 / 会話。開発リポジトリ#300。「入力のたびに前の画像を消す」とした PR 開発リポジトリ#293 の決定を改めた）: 成功した結果はすぐに知らせる。誤りと `pending` は、入力が `MATH_PREVIEW_SETTLE_MS`（300ms）止まってから知らせ、それまでは直前の結果（画像か誤り）を残す。打鍵のたびに画像と文言が切り替わることと、入力の途中の式（`frac(1,` など）の誤りが何度も出て読み上げられることを防ぐためである。そのため、入力が止まって 300ms が過ぎるまでは、入力欄の値より古い画像が出ていることがある（途中の式の誤りが続く間は、入力を続ける限り残る）。画像の代替テキストは今の値のソースである。開いたとき、IME の変換を始めたとき、式を空にしたときは、直前の結果を残さない。開いたときの誤りは、待たずに知らせる。
- **確定の規則**: ユーザーが編集していない（`math.edit` を受けていない）なら、文書を変えない。値の比較では決めない（06 §2.1）。`latex-gui` の式を編集して確定すると `latex` にする（06 §2）。確定は Undo の独立した段になる（§4.4 の `updateMath`）。
- **対象が無くなったとき**: エディタの transaction のたび（`onEditorChange`）に `StructuredEditor.hasMath(target)` で確かめ、無ければ文書を変えずに編集を閉じる。式の削除・置換・Undo・Redo・開く・新規・エディタの取り外しが当たる。
- **ほかの Action との関係**（エージェント決定 / 2026-11-20 / PR 開発リポジトリ#290）:
  - 編集中は、ダイアログ（`edit.openLinkDialog`）・コマンドパレット（`view.openCommandPalette`）・式の挿入・編集の command（`edit.*`。Undo・Redo を除く）を実行できない（`canRun` が `false`）。式を選択したエディタに command を当てて、式を置き換えないためである。
  - `edit.undo` は、編集中の式を先に確定してから戻す。編集して文書が変われば確定の段だけが戻り、文書は編集を開く前になる（Redo で入力を取り戻せる）。編集して元の値と同じになり確定の段が作られなかった場合（`latex-gui` の構文変更や末尾句読点の移動を含めて確定で文書が変わらない場合）は、前の無関係な段を戻さず、編集を閉じてエディタへフォーカスを戻すだけにする。そのため、履歴が無く確定で文書が変わらない状態では実行できない（`canRun` が `false`、開発リポジトリ#295）。編集していなければ文書を変えずに閉じてから、前の段に戻る。取り消してから戻すと、入力を失ったうえに式と関係のない前の段まで戻るためである（PR 開発リポジトリ#290 のレビュー S1）。
  - `edit.redo` は、確定で文書が変わる未確定の編集や数式欄の IME の変換中（`isComposing`）がある間は実行できない（`canRun` が `false`）。確定すると Redo の履歴が消え、取り消すと入力や変換中の文字列を失うためである。編集していない場合と、変換確定後に元の値と同じで確定しても文書が変わらない場合は、閉じてから進む（文書が替わると対象が無くなる）。
  - 文書全体を扱う Action（`file.new`・`file.open`・`file.openRecent`・`file.close`・`file.save`・`file.saveAs`・`file.exportPdf`）と、ウィンドウを閉じる前の確認は、編集中の式を先に確定する。編集中の値を未保存の確認・保存・出力に含めるためである。確定で文書が替わるので、未保存の確認のダイアログと数式の編集は同時に開かない。閉じる前の確認は、ファイルの操作中・確認のダイアログ中などで閉じる要求を拒否するときは確定しない（拒否するのに編集部品だけが消えないように）。
  - エディタの IME の変換中は `updateMath` が文書を替えられないので、確定できない。このとき編集は閉じずに残し、確定を先に行う Action・閉じる前の確認は先へ進まない（閉じる要求は `false`）。編集中の値を確認なしに失わないためである。
  - 本文（エディタ）での操作は Action を通らないので、上の扱いにならない。本文で式を消す・本文のキーで Undo するなどして対象が無くなると、編集中の値は捨てて閉じる（上の「対象が無くなったとき」）。（開発リポジトリ#285） の画面は、本文にフォーカスが移ったら編集を確定して閉じる（下の「画面の側（開発リポジトリ#285）」。このとき本文の IME の変換中に数式の編集が開いていることも起きない）。
- **挿入した式の取り消し**（開発リポジトリ#291）: `math.cancel` は編集中の値を捨て、挿入した空の式を文書に残す。挿入した位置から編集を開き直せるようにするためである（エージェント決定 / 2026-12-07 / PR 開発リポジトリ#588）。空のまま確定した式も残る。挿入直前に通知待ちの本文入力を反映し、インライン数式・別行数式の挿入を Undo の独立した段にする（§4.2）。Undo で直前の入力を保ったまま挿入を戻せる。
- **空の式の表示**: ソースが空文字なら、編集パネルと同じく本文でも組版を要求しない。本文では小さな枠を表示し、その位置から式を選択して編集を開ける。枠は本文の表示だけに使う。

画面の側（開発リポジトリ#285。`packages/app` の `MathEditingPanel.vue`・`MainScreen.vue`）:

- `AppState.mathEditing` があるあいだ、`MathEditingPanel.vue` が `@tepst/ui` の `mathSourceEditor.component`（`TepstMathSourceEditor`）を出す。見出し（インライン数式・ディスプレイ数式の編集）・構文の名前・操作の案内（`Mod-Enter` で確定、Esc で取り消し）・取り消しのボタンを添える。部品の `edit` は `math.edit`、`submit` は `math.commit`、`cancel` は `math.cancel` を `AppApi.run` で呼ぶ。部品は式ごとに作り直す（`key` に対象を渡す。IME の状態とフォーカスを別の式に持ち越さない）。
- 組版結果の渡し方: `none` は `preview` を渡さない（空の式）。`pending` は組版中の文言（IME の変換中は組版を呼ばないので、変換の確定を待っている旨の文言（`mathEditor.previewComposing`）にする）。`rendered` は SVG（部品が `img` の data URL で読む）。`failed` は、エンジンの失敗（`errorCode`）があればそのエラーの文言（`COMPILE` は部品の失敗の文言と同じ意味なので省く）、続けて診断の `message` と補足（`hints`。ステータスバーと同じく ` — ` でつなぐ）を並べる。入力の直後に直前の結果を残すか、`pending` にするかは app-core が決める（上の「組版の結果の知らせ方」）。`pending` の間は前の画像を出さない。そのままではパネルが「画像 → 1 行の文言 → 画像」と縮んで伸び、本文の領域とスクロールが揺れるので、`pending` の間は部品の枠に直前の高さを `min-block-size` として保つ（別の式を開いたときは保たない。PR 開発リポジトリ#293 のレビュー S1）。
- **本文にフォーカスが移ったら確定する**: エディタの要素の `focusin` で `math.commit` を実行する。クリック・Tab のどちらでも、本文に入った時点で編集中の値を文書に入れて閉じる（LyX と同じく、外へ出たら確定）。本文での操作は Action を通らず、対象が無くなると編集中の値を捨てるので（上の「ほかの Action との関係」）、その前に確定しておくためである。本文の別の式をクリックしたときは、mousedown のフォーカスで確定してから、editor-core の `onMathOpen` で次の式を開く。本文以外（ツールバー・ウィンドウの外）へのフォーカスの移動では閉じない。
- 閉じたとき（確定・取り消し）は、app-core がエディタにフォーカスを戻す。キャレットは式の後ろ（直後の句読点の後ろ）に置く（上の「確定後のキャレット」。開発リポジトリ#639）。
- 挿入: ツールバーとメニューに `insert.inlineMath`（`Mod-Alt-m`）・`insert.displayMath`（`Mod-Alt-Shift-m`）を置く（§5.1・§5.7）。
- **ダブルクリック・トリプルクリック（開発リポジトリ#292）**: 単独のクリックと同じく式を開く。ProseMirror は 500ms 以内の近い 2 回目・3 回目のクリック（Ctrl / ⌘ を押したものを除く）では `handleClickOn` を呼ばず、mousedown の時点で `handleDoubleClickOn`・`handleTripleClickOn` を呼ぶ。`editor-core` がこれを扱ったことにして mousedown の既定の動作を止めるので、本文にフォーカスは移らず、1 回目のクリックで開いた編集部品が、入力欄のフォーカスと入力を保って開いたままになる（同じ式の `onMathOpen` では何もしない）。トリプルクリックは、扱わないと ProseMirror が段落を選択してフォーカスを本文に移すので、同じにする。4 回目のクリックは単独のクリックに戻るので、いったん確定して開き直す。mousedown の時点で開くので、単独のクリックと違い、押したままドラッグしても開く。IME の変換中・主ボタン以外・Shift を押したクリックでは開かない（開いている式を Shift を押してクリックすると、選択を広げる操作として本文にフォーカスが移り、確定して閉じる）。`RawTypst` ブロック（§4.4.1）も同じ処理を通る（エージェント決定 / 2026-12-01 / PR 開発リポジトリ#484）。
- **編集部品に当たった続けてのクリック（開発リポジトリ#485）**: 画面の下端の式では、1 回目のクリックで開いた編集部品がマウスの位置に重なり、2 回目のクリックが編集部品に当たる。編集部品は、開いてから自分の中で 1 回目のクリック（`MouseEvent.detail` が 1 以下）を一度も押していないのに届いた主ボタンの続けてのクリック（`MouseEvent.detail` が 2 以上）を、開いたクリックの続きとみなして受け止める（`packages/app` の `opening-click-guard.ts`）。mousedown の既定の動作を止めて入力欄のフォーカスを保ち、ボタンも動かさない。編集部品の中で始めたダブルクリック（入力欄の単語の選択など）と、1 回のクリックは妨げない。続けてのクリックかどうかの判定（間隔・距離）はブラウザに任せる。ProseMirror の判定（500ms・10px）とは基準が違い、ブラウザが続けてと数えないクリックは、編集部品への 1 回のクリックとして扱う（余白なら入力欄のフォーカスが外れ、ボタンなら押される）。`RawTypst` ブロック（§4.4.1）の編集部品も同じである（エージェント決定 / 2026-12-01 / PR 開発リポジトリ#496）。
- 既知の制約: 編集した値の検査を `math.commit` が待っている間に同じ式をクリックしたときは、続けてのクリックでも開き直さず、検査の後に確定して閉じる。
- 既知の制約: Ctrl+S などのファイル操作のショートカットは、数式の入力欄からは実行しない（本文以外の入力欄と同じ。§5.1）。

ソースの編集部品 `TepstMathSourceEditor` は、表示時に `VTextarea` による等幅の複数行入力欄へフォーカスを当てる。ソースのほか、翻訳した文言と最新の組版状態を props で受ける。

組版に失敗すると、あらかじめ置いた `aria-live="polite"` の領域で失敗の文言と診断を通知する（開発リポジトリ#296）。組版中・IME の確定待ちの文言と組版結果の画像は、この領域の外に置く。画像の代替テキストは本文の数式と同じく式のソースを使い、ソースが空白だけの場合は翻訳した「組版結果」を使う。スクリーンリーダーでの読み上げは、初期リリースでは保証しない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#626）。ここに書いた `aria-live` と代替テキストは読み上げのための作りだが、NVDA・Orca で確かめていない（Linux の Orca では、英文が 1 文字ずつ読まれて確認できなかった。原因は調べていない）。確認と保証する範囲は （開発リポジトリ#626） で決める。

| Prop | 型・用途 |
|---|---|
| `src`, `syntax` | `string`。数式のソースと構文 |
| `labels` | `{ source: string; submit: string; preview: string; previewPending: string; previewFailed: string }`。入力欄、確定ボタン、ソースが空白だけの場合の画像の代替テキスト、組版中、失敗の文言 |
| `preview?` | `{ type: 'pending' }` なら組版中の文言、`{ type: 'rendered'; svg: string }` なら SVG の data URL を `img` に読み込む。`{ type: 'failed'; messages: readonly string[] }` なら失敗の文言と診断を表示する。結果がまだない場合は、親が `preview` を渡さないか `pending` を渡す。入力の直後に直前の結果を残すかは親が決める（開発リポジトリ#300） |

- `edit` はユーザーによる入力を `{ src: string; syntax: string; isComposing: boolean }` で通知する。IME の途中は `true`、変換が終わると `false`。ソースの構文は受け取った値を渡す（保存時の遷移は [06 §2](06_extensibility.md)）。入力欄が LF にそろえた改行は、編集で変わらなかった位置では元の形式に戻す。貼り付けではブラウザが渡したクリップボードの改行形式を使う。
- 変換中に親から受け取ったソースは、変換の終了まで入力欄に反映しない。変換で編集があったときは確定した入力を通知し、変更がなければ親のソースを反映する。
- `submit` は Ctrl/Cmd+Enter または確定ボタン、`cancel` は Esc で出す。Enter 単独は改行に使い、IME 変換を確定する Enter（`event.isComposing` または `keyCode === 229`）は IME に任せる。

#### 4.4.1 RawTypst ブロックの編集（開発リポジトリ#431）

`RawTypst` ブロック（`rawTypst`）は、§4.4 の数式と同じく `editor-core`（`RawTypstTarget`・`onRawTypstOpen`）と `app-core`（`AppState.rawTypstEditing` と `insert.rawTypst` / `rawTypst.openEditor` / `rawTypst.edit` / `rawTypst.commit` / `rawTypst.cancel`）を通して編集する。

- **挿入と開き方**: ツールバー・挿入メニュー・コマンドパレットの `insert.rawTypst` から空の `RawTypst` ブロックを挿入し、続けて編集パネルを開く。本文にあるブロックは左クリック、選択中の `Enter`、編集メニューおよびコンテキストメニューの `rawTypst.openEditor` で開く。
- **組版診断から開く（開発リポジトリ#432）**: ステータスバーの裏の組版診断（§5.2）で、`blockId` が現在の本文の `RawTypst` を指す項目に「Typst ソースを開く」を表示する。`rawTypst.openDiagnostic` は対象ブロックを選択して既存の編集パネルを開く。現在の文書の診断で、入力欄のソースに変更がなく、有効な `range` があるときは、UTF-16 の範囲を選択する（[03 §2.2・§2.3](03_rust_engine.md#22-ソースマップ)）。入力欄で CRLF が LF になる分は表示上の位置に換算し、選択の先頭が見える位置まで入力欄をスクロールする。古い診断や範囲が無い診断はブロックまで移動する。
- **UI と入力の扱い**: `RawTypstEditingPanel.vue` が `@tepst/ui` の `TepstRawTypstEditor`（等幅の複数行入力欄 `VTextarea`）をエディタ領域の下端に固定表示する。数式の編集と違いプレビュー領域は持たず、`src` の `#`・改行・前後の空白文字や空文字列を正規化せずそのまま保持する。`Mod-Enter` または確定ボタンで確定し、`Esc` または閉じるボタンで取り消す。RawTypst の入力欄で IME が変換中の間も（`isComposing`）、確定・保存・PDF 出力・Undo・クローズによる確定を保留して変換中の文字列を失わないようにする。
- **無変更・Undo・後続段落への移動・排他の扱い**: 既存の `RawTypst` ブロックを開いてソースを変えずに閉じたときは AST と Undo 履歴を変更しない。編集中に数式の編集・ダイアログ・コマンドパレットを開くときや、本文へフォーカスを移したとき（`focusin`）の自動確定と取り消し、および `mathEditing` との排他は §4.4 と同じ規則に従う。`RawTypst` を選択中に `Mod-Enter` を押すか、後ろに段落などが無く移動先が無い状態で `ArrowRight` / `ArrowDown` を押すと、直後に空の段落を作ってカーソルを移す（何も入力せず別の箇所へ移れば空の段落は履歴を残さず消える）。

### 4.5 内部リンク（文書内リンク）

iwnevaf 決定 / 2026-11-06 / （開発リポジトリ#189）（名前の重複は同日の追記）。表現は [05 §2](05_document_model.md)、Typst への変換は [03 §2.8](03_rust_engine.md)。実装の Phase は未定（[09](09_roadmap.md)）。F-01 の範囲外で、Phase 1 の （開発リポジトリ#184）〜（開発リポジトリ#187） には入れない。

- **Tiptap での表現**: `internalLink` は、外部リンク（§4.2）と同じ構造のマーク（属性は `target`）にする。`anchor` は、`id` を持つノードの属性として Tiptap のスキーマに持つ。アダプタは AST との間で往復しても失わない。
- **リンクの作り方**: 行き先を探すダイアログを出す。
  - `name` の文字列で検索できる。名前の無い印（`anchor: { name: null }`）の付いたノードの一覧も出せる。
  - 検索の結果には、ノードの種類（見出し・図・表など）と、周りの文脈（直前の見出し、本文の冒頭）を併せて表示する。同じ名前が複数あっても、種類と文脈で見分けられるようにするためである（05 §2。名前は一意にしない）。
  - あらかじめ印を付けなくても、行き先のノードをクリックして選べる。そのとき行き先のノードに `anchor`（`name` は `null`）が付く。
  - 行き先にできるのは `id` を持つブロックだけである（05 §2）。
- **名前を付けるとき**: 付けようとする名前が文書内に既にあれば、止めずに確認を出す。重複は許すので、確認で「そのまま付ける」を選べる。
- **リンク切れの警告**: リンクが切れるタイミング（行き先のブロックの削除・結合、`anchor` の削除など）で、エディタが警告する。切れたリンクを含む文書を PDF に出力するときは、エンジンが `warnings` を返す（03 §2.8）。
- **コピー・貼り付け**: ノードの複製で `anchor` が増えないよう、貼り付けるときは `anchor` を外す。貼り付けた内部リンクの `target` は変えない（行き先が文書に残っていれば、リンクは切れない）。ノードの移動（切り取りと貼り付け）で行き先の印が失われないようにする方法は、実装で決める。
- **入力の経路の検査**: 外部リンクの URL のスキームの規則（§4.2）は内部リンクに適用しない。内部リンクの `target` は UUID の形かを確かめ、`#` で始まる `url` の外部リンクで代用させない。
- 実装の Issue は、09 でフェーズを決めてから切る。

### 4.6 コピー・貼り付け（開発リポジトリ#371）

- **Tepst 内の貼り付け** — 数式と編集できないインライン・ブロックの atom を復元する。コピー・切り取りでは、選択範囲の HTML と atom の AST データを、バージョン付きの独自形式 `application/x-tepst-clipboard+json` に書く。貼り付けは独自形式、HTML、プレーンテキストの順。独自形式のバージョン・AST の型と配置・HTML の印の対応が合わないときは HTML に戻る。
- **HTML の印** — HTML には `data-tepst-copy`（コピーの ID と atom の番号）を入れる。独自形式が残らない場合も、同じ実行環境で直前のコピー・切り取りに一致する印から atom を戻せる。ドラッグで記録は更新しない。編集パネルで編集する `RawTypst` ブロックはこの復元の対象外である。外から渡された独自形式に `RawTypst` の AST ノードが含まれる場合は、HTML に戻る。
- **ID** — 貼り付け先に同じ ID が残る場合は、貼る側の ID だけを振り直す。未知の型のブロック atom 自身の `id` と、編集できないブロック・インラインの中の既知のノードの ID も同じ扱いにする。表に貼るときに置き換わるセルの中身の ID は、衝突の判定から外す。別文書への初回の貼り付けや切り取りで衝突しない ID は保つ。
- **Tepst の外** — HTML では文字の書式を保ち、数式はソースを文字として出す。プレーンテキストにも同じソースを出す。Typst は行内なら前後の空白を除いて `$x$`、別行なら `$ x $` とし、LaTeX と LaTeX GUI は元のソースを `\(x\)` または `\[x\]` で囲む。編集できない atom は取り出せる文字や数式のソースを出し、無ければ型名を角括弧に入れる。
- 切り取りは Undo で戻る。キー操作・メニューは従来どおり。
- **図のコピー・切り取り・貼り付け**（開発リポジトリ#493）: 図も数式と同じく「直前のコピーの記録」で戻す。コピー・切り取りで、図の値（`id`・`asset`・`width`・`align`）を、この実行環境のメモリにだけ記録し、HTML には印 `data-tepst-figure-copy`（コピーの ID と図の番号）とキャプションだけを書く。図の値と置き場は、独自形式にも書かない（ほかのアプリ・別のウィンドウに渡さない）。貼り付けでは、印がこの実行環境の直前のコピーに一致する `<figure>` だけを図にし、`asset` などは HTML から読まない（`<figcaption>` は戻した図の中だけでキャプションにする）。
  - **同じ文書にだけ貼る**: 記録には、コピーした文書の画像の置き場（`DocState.assets`）も持つ。貼る文書の置き場が違う（別の文書・開き直した文書・置き場の無い新しい文書）か、コピーした文書に置き場が無ければ、図は作らずにキャプションの文字の段落にする。図を含む編集できないブロックの atom も、別の文書には貼らない（空の段落にする。選択が外へ出ると消える）。画像の無い図を作らないためである。別のウィンドウ（Electron の別のプロセス）からの独自形式も、図を戻さない。
  - **ID**: 数式と同じく、貼り付け先に同じ ID が残る場合は、貼る側の ID だけを振り直す（切り取って貼ると ID を保つ）。
  - **キャプションの一部**: キャプションの中をコピーした HTML は、ProseMirror の文脈（`data-pm-slice`）に図の属性を持つ。貼り付けでは、図・キャプションを含む文脈を外し、文字として貼る（HTML に書かれた `asset` で図を作らない。試した貼り方（段落の中・図や水平線を選んだ状態・空の文書）では文脈から図はできなかったが、念のため外す）。
  - **Tepst の外**: キャプションの文字だけが出る（画像は出さない）。
- **画像のドロップ・貼り付け**（開発リポジトリ#493。親 開発リポジトリ#131）: 画像のファイルを本文にドロップするか、クリップボードの画像を貼ると、図として入れる。`editor-core` は、ファイル（メディアタイプが `image/` のもの。形式の検査は取り込みが行う）と入れる場所（`FigurePlace`。transaction をまたいで位置を追う）を `StructuredEditorOptions.onImageFiles` で知らせるだけで、文書は変えない。`app-core` は （開発リポジトリ#492） と同じ経路（`importImage` → `insertFigure`）で取り込んで入れる。バイト列は取り込みのために 1 回だけ JS を通る（開発リポジトリ#486 の 4 の a。iwnevaf 決定 / 2026-12-01 / 会話）。
  - **どれを採るか**（エージェント決定 / 2026-12-04 / 開発リポジトリ#493）: クリップボードに文字（`text/plain` が空白だけでない）か Tepst の独自形式があれば、画像は採らず、文字・HTML を貼る（表計算・ワープロは、文字・HTML と一緒に表示用の画像を載せるため。表のセルの範囲の貼り付け（§4.7.9）と数式の貼り付けも今までどおり）。画像だけのとき（画面の写し、ブラウザの「画像をコピー」の `<img>` だけの HTML と画像）に画像を採る。ドロップは、ファイルがあればファイルを採り、文字は使わない（ファイルマネージャーは文字の URI も一緒に載せるため）。画像でないファイルは無視する。
  - **Windows のクリップボードの履歴（Win+V）**: 表をコピーして Ctrl+V で貼ると表になるが、Win+V の履歴から貼ると文字としてしか貼れない（iwnevaf の実機の確認 / 2026-12-04 / PR 開発リポジトリ#539）。貼り付けの処理は、`paste` イベントに `text/html` があれば（画像のファイルがあっても文字があれば）HTML として貼るので、Tepst の判定は HTML を捨てない。Win+V では `text/html` が届かない（または `paste` イベントを経ずに文字として入る）と判断し、対応しない（Windows の機能の制限。イベントの中身は実機で確かめていない）。
  - **場所**: 貼り付けは選択の位置（範囲は図で置き換える。セルの範囲の選択では左上のセルの中身の末尾。キャプションの中ではその図の後ろ）。ドロップは、ドロップした位置に近いブロックの境目（ProseMirror のブロックのドロップと同じ `dropPoint`。段落を分けない）。場所は取り込みを待つ間の編集に合わせて動く（範囲は内側へ縮む）。文書を作り直したとき（開く・新規・Undo・Redo）は場所が無くなり、残りは入れない。
  - **複数の画像**: 1 枚ずつ順に取り込み、入れた図の後ろに次の図を並べる。1 枚ごとに Undo の 1 段で、最後に入れた図を選ぶ。1 枚の失敗（上限を超える・読めない・取り込めない）は通知（操作 `insertImage`。§5.1）して次へ進む。1 枚の上限（64 MiB。03 §5）を超えるものは、バイト列を読む前に断る（`INVALID_DOCUMENT`）。
  - **入れないとき**: 受け取ったときと入れるときに、ダイアログ・数式や RawTypst・図の編集が開いている、IME の変換中、設定の読み込み前（§5.1）、画像を使えない環境（Web。`onImageFiles` を渡さないので、画像の貼り付けは文字・HTML の貼り付けのまま）なら入れない。待つ間に文書が替わったら入れない（取り込んだ画像は置き場に残る。開発リポジトリ#503）。ファイル操作（`withFileOperation`）にはしないので、保存の間のドロップも受け取り、待つ間も文字を打てる。
  - **画面の移動を止める**: ファイルをドロップしても、画面がファイルへ移動しない。本文は、ファイルのあるドロップの既定の動作を必ず止める（画像でない・`onImageFiles` が無い・変換中でも）。本文の外は `packages/app` の `file-drop-guard.ts` が、ファイルを含むドラッグだけ既定の動作を止め、受け取れないカーソル（`dropEffect: none`）にする（入力欄への文字のドロップは妨げない）。Electron は main で `will-navigate` も止める（多重の防御。Tauri には同じ防御（`on_navigation`）を置かず、renderer の止め方（本文と `file-drop-guard.ts`）だけにする）。Tauri は、OS のファイルのドロップを WebView の HTML の D&D に渡すため、`tauri.conf.json` のウィンドウに `dragDropEnabled: false` を置く（Tauri のドロップのイベントは使っていない）。Windows の実機（Tauri の開発版）で、`dragDropEnabled: false` で画像のドロップが届くことと、本文の中のドラッグの移動が動くことを確かめた（iwnevaf の実機の確認 / 2026-12-04 / PR 開発リポジトリ#539）。Linux（Electron）の実機は未確認である。

### 4.7 表の編集（開発リポジトリ#132）

表の編集（F-05）の仕様である（開発リポジトリ#379）。（開発リポジトリ#132） を分けた子 Issue（開発リポジトリ#381 基盤・開発リポジトリ#382 行と列・開発リポジトリ#383 見出しと結合・開発リポジトリ#384 ツールバーとキー）は、この節を実装する。実装の PR は、この節の例と規則を先にテストにし（赤）、そのあとで実装する（緑）（iwnevaf 決定 / 2026-11-24 / 会話）。表のモデルは [05 §2](05_document_model.md)、Typst への出力は [03 §2.6](03_rust_engine.md) にある。この節の細かい動作は、断りが無ければエージェント決定 / 2026-11-24 / PR （開発リポジトリ#385） である。

表の実装に使うもの（iwnevaf 決定 / 2026-11-24 / 開発リポジトリ#380）:

- `prosemirror-tables` だけを使い、Tiptap の拡張（`@tiptap/extension-table` など）は使わない。`prosemirror-tables` の結合・範囲の選択・行と列の操作を使い、スキーマ（§4.7.2）と Tiptap の拡張は自前で薄く書く。スキーマの属性（`id`・`colspan`・`rowspan`・`headerRows`・`headerColumns`）を Tepst の AST に合わせやすいためである。
- `prosemirror-tables` は `@tiptap/pm` に含まれ（確認した時点で 1.8.5、MIT。依存は ProseMirror のパッケージだけで、UI フレームワークに依存しない。02 §8 の 4）、`@tiptap/pm/tables` から import する。そのため、依存のパッケージは増えない。
- `prosemirror-tables` の既定の動作がこの節と違うときは、この節に合わせる（例: §4.7.4 の正規化の規則と順。`fixTables` の結果が違うなら使わない。§4.7.7 の範囲の選択での入力）。
- 乗り換える条件: この方針でマージまで進めるのが望ましい。ただし、（開発リポジトリ#381）〜（開発リポジトリ#384） の実装で、自前で書く部分（スキーマとの対応・`prosemirror-tables` の既定の動作を合わせる部分）が重すぎて進められないときは、Tiptap の公式拡張に乗り換える。`prosemirror-tables` の前提（`tableHeader` のノード・`colwidth` など）が Tepst の表の拡張を妨げるときは、完全に自前の実装に乗り換える。どちらも、乗り換える前に iwnevaf に確認し、この節を直す。

未決のもの:

- 表の列・行の数の上限（開発リポジトリ#170）。決まるまで、エディタは上限を検査しない。

#### 4.7.1 表の記法（テストの期待値）

テストでは、表を次の文字列で書く。テスト用の補助（`packages/editor-core` の `test-table-notation.ts`。開発リポジトリ#381 で作る）が、この記法と AST の表を相互に変換する。この節の例も同じ記法で書く。

```text
headerRows=1
| A  | B | C |
| a  | < | c |
| ^  | ^ | f |
| *g | h | _ |
```

- 1 行が表の 1 行で、`|` でセルを区切る。先頭の行の `headerRows=`・`headerColumns=` は省略でき、省略すると 0 である。
- セルに書いた文字は、そのセルの中の段落 1 つの文字である。`_` は中身の無いセル（`children: []`）である。ブロックを 2 つ以上持つセルは記法では書かず、AST で書く。
- `<` は左のセルに横に結合された位置、`^` は上のセルに縦に結合された位置である。補助は `<`・`^` からセルの `colSpan`・`rowSpan` を決める（上の例の `a` は `colSpan: 2`・`rowSpan: 2`）。結合が矩形にならない書き方は、補助が誤りにする。
- 選択: `*` を付けたセルは、中身の末尾にカーソルがある。中身の無いセルのカーソルは `*_` と書く。`[a]` のように角括弧で囲んだセルが、セルの範囲の選択（prosemirror-tables の `CellSelection` に当たる）である。囲んだセルは矩形をなす。選択の起点（anchor）と終点（head）を区別するテスト（Shift+矢印など）では、起点を `[@a]`、終点を `[#a]` と書く。書かなければ、起点は範囲の左上、終点は右下である。
- 空白と特別な字: セルの文字の前後の空白は削る（列をそろえるための空白は意味を持たない）。前後に空白のある文字のセルは、記法では書かず AST で書く。セルの文字の `|`・`\` と、文字の先頭の `*`・`[`・`@`・`#`、文字全体が `<`・`^`・`_` のときは、前に `\` を付ける（`\|`・`\<` など）。
- `id` は記法に書かない。補助は、表に `t`、行に `r<行>`、セルに `c<行>-<列>`（結合したセルは左上の位置）、セルの段落に `p<行>-<列>` を振る（行・列は 1 から数える）。`id` の規則（§4.7.5）は、この値で期待値を書く。

#### 4.7.2 編集できる表と、ProseMirror での表現

- `load` を通った表（05 §2 の形の検査を満たすもの）は、すべて編集できる。セルの中のブロックが編集できるか atom かは、文書の直下と同じ規則で決める（§4.2）。編集できないブロックを含むセルでも、atom になるのはそのブロックだけで、表は編集できる。
- 表の中に表は作れない（セルの中では `insertTable` を実行できない）。読み込んだ文書の入れ子の表は、外の表のセルの中で atom にし、外の表は編集できる。入れ子にすると、キーの操作とセルの範囲の選択がどの表のものか曖昧になるためである。
- ProseMirror のノードは、表（`table`）・行（`tableRow`）・セル（`tableCell`）で、どれも `id` を属性に持つ。セルは `colspan`・`rowspan`、表は `headerRows`・`headerColumns` を属性に持つ。
- 見出しのセルを別のノードの種類（prosemirror-tables の `tableHeader`）にしない。見出しはセルごとに持たず、AST と同じく表の属性から決める。セルごとに持つと、表の属性と食い違う状態を作れてしまうためである。
- セルの中身は `block+` である。列の幅（prosemirror-tables の `colwidth`）は持たない。AST に列の幅が無いためで、列の幅をドラッグで変える操作も作らない。
- 全部の位置が上の行から縦に結合されている行（AST の `cells: []`）も、セルの無い行としてそのまま持つ。
- 見た目: 見出しのセルは文字の太さと背景で区別し（太字は実装済み、背景は保留。下の「見出しのセル」）、選択したセルは §5.1 の「本文の選択表示」のトークン（`--tepst-sys-selection-background` など）で塗る。選んだセルは、本文の選択と同じトークンで塗り、フォーカスが外れたら塗らずに枠だけにする（`MainScreen.vue`。エージェント決定 / 2026-11-28 / 開発リポジトリ#451）。（開発リポジトリ#384） では、表専用のトークンを足さず、この扱いのままにする（専用のトークンが要るほど、選択の色と見分けにくい場面が無い。見出しのセルの背景の色は、テーマのトークンの更新（開発リポジトリ#320 と同じ見直し）で決める。エージェント決定 / 2026-11-29 / PR 開発リポジトリ#460）。「表専用のトークンを足さない」は、選択したセルと見出しの色についての決定で、次の罫線は別である。
- 見出しのセル（開発リポジトリ#499）:
  - 太字を先に実装し、背景の色はテーマのトークンの見直しまで保留する（iwnevaf 決定 / 2026-12-01 / 会話）。
  - 見出し行にあるセルと、始まりの列が見出し列にあるセルを太字にする。判定は組版（[03 §2.6](03_rust_engine.md)）と同じで、結合で列の位置がずれる行でも列の位置で決める。セルの属性やノードには持たず、ProseMirror の Decoration でクラス `tepst-table-cell--header` を付ける（`tiptap-table-header.ts`）。保存やコピーには含めない。数式と RawTypst のソースの表示、編集記号は、組版の出力ではないので太字にしない（エージェント決定 / 2026-12-01 / PR 開発リポジトリ#509）。
- 罫線と幅（`MainScreen.vue`。iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#498）:
  - 罫線は実線で、太さ 2px・色 `#808080`（ライト・ダーク共通）。専用のトークン `--tepst-sys-table-border-width`・`--tepst-sys-table-border-color`（`packages/ui/src/tokens/css.ts`）にし、編集記号のトークンは流用しない。組版の罫線（Typst の既定の線）は変えない。
  - すべての表を中央に揃える。セルの文字の揃えは変えない（既定は左）。モデルに属性は足さない。
  - 各列の最小幅は 4em 程度で、内容に応じて本文の幅まで広がり、超える分は折り返す。最小幅は組版に適用しない。
- 罫線と幅の細かい点（エージェント決定 / 2026-12-01 / PR 開発リポジトリ#507）:
  - 最小幅は 4em で、余白と罫線を含む。横に結合したセルだけが占める列には効かない。長い語や URL も途中で折り返すので、長い文章と並んだ短い列では、英単語が途中で折り返すことがある。
  - セルの余白は上下 0.375em・左右 0.5em、縦の揃えは上で、表の前後の空きは 1em にする。セルの直下の最初と最後のブロックの前後の空きは、余白に重ねない（引用とリストの中の段落の空きは残る）。
  - セルの中の別行数式は、式の幅を列の最小の幅にし、隣の長い文章に押されて切れないようにする。本文の幅から 10rem（ほかの列の分）を引いた幅（下限 8rem）を超える式だけを、式の中で横にスクロールする。編集記号の枠（§5.6）を表示している間は、枠の分がこの幅に加わる。
  - 最小幅の合計、幅の広い別行数式、折り返せないインライン数式などで本文の幅を超える表は、左端をそろえて右にはみ出し、エディタのペインを横にスクロールして見る。幅の広い別行数式は、同じ行に並ぶときのほか、1 つだけでも、ほかの列の数、式の右の句読点、引用やリストの中の幅によっては超えることがある（10rem にほかの列の余分・句読点・入れ子の分は入らない）。
  - 選択したセルの、フォーカスが外れたときの枠は、罫線と見分けられるように罫線から離して内側に描く。

#### 4.7.3 空のセルと、エディタの正規形

- AST の `children: []` のセルは、ProseMirror では空の段落を 1 つ持つセルにする。AST に戻すときは、セルの中の空の文字ブロックを落とし（05 §4.2 の規則をセルの中にも当てる）、何も残らなければ `children: []` にする。
- 空のセルの段落の `id` は、作るたびに `createBlockId` で新しく作る。読み込むたびに変わるが、空の段落は AST に戻すときに落ちるので、文字を打つまで AST に現れない。文字を打って初めて AST に現れたときは、新しく作ったブロックの `id` と同じ扱いになる。このため、決定的な `id` を作る仕組み（表の `id` から作るなど）は入れない（開発リポジトリ#132 の申し送りへの答え）。往復のテストでは、この段落は AST に現れないので比べる対象にならない。
- 空の文字ブロックを消すプラグイン（§4.2）は、セルの中では、セルのただ 1 つのブロックを消さない（リストの項目の先頭の段落と同じ扱い）。セルの中のほかの空のブロックは、文書の直下と同じく、選択が外へ出ると消える。消すと空になるセル・行・表は消さない（表の形が変わるため）。セルのただ 1 つのブロックが引用・リストで、その中の空の段落を消すと引用・リストが空になるときは、§4.2 の規則のとおり引用・リストごと消し、セルには空の段落を 1 つ残す（セルの中身は `block+` のため）。AST では、このセルは `children: []` になる。

#### 4.7.4 表の形の正規化

AST に書き出す前と、ProseMirror の transaction のたび（`appendTransaction`）に、表の形を次の順で直す。prosemirror-tables の `fixTables` に当たる処理で、内容（セルの中のブロック）を失わない直し方だけを使う。AST から ProseMirror にするときも、同じ正規化を先に通す（05 §4.2 の「正規形でない文書も開ける」と同じ）。

1. 行が無い表と、どの行にもセルが無い表は消す。
2. `colSpan`・`rowSpan` が 1 未満なら 1 にする。
3. `headerRows` が行の数を超えるなら、行の数にする。
4. 表の下にはみ出す `rowSpan` は、表の最後の行までに縮める。見出し行のセルの `rowSpan` が見出し行の外に出るなら、見出し行の最後の行までに縮める。
5. 各行で、左から順に、空いている最初の位置にセルを置く（05 §2 の検査と同じ置き方）。上の行から縦に結合されたセルと重なるセルは、重ならない幅まで `colSpan` を縮める。置く位置が空いているので、縮めても 1 以上残る。
6. 列の数は、全部の行の中で最も広い行の幅とする。幅が足りない行には、行の `cells` の末尾に中身の無いセル（新しい `id`）を、足りない幅の数だけ足す。足したセルは 5 の置き方で空いた位置に入るので、空いた位置が行の途中（右端は上から縦に結合されたセルがふさいでいる）でも、その位置が埋まる。05 §2 の検査は 1 行目の幅を列の数にするが、正規化では最も広い行に合わせる。削らずに足すので、中身を失わない。
7. `headerColumns` が列の数を超えるなら、列の数にする。

例（左が直す前の AST、右が直した後）。2 行目は幅が 1 足りないので、セルを 1 つ足す。

```text
| a | b | c |      | a | b | c |
| d | e |          | d | e | _ |
```

- 正規化した結果は 05 §2 の形の検査を通る。正規化は冪等で、形の正しい表は変えない（§4.7.10 の性質テストで確かめる）。
- 形の検査は Rust の `load` だけが持つ（05 §2）。TS の正規化は形を直す処理で、形が正しいかを判定して誤りを返す API は作らない。エディタが不正な形を書き出さないことは正規化が保証するので、Rust の検査をエンジンの API として TS に出す必要は無い（05 §2 の「開発リポジトリ#132 で決める」への答え）。

#### 4.7.5 `id` の規則

05 §4.3 の規則を、表の行とセルにも当てる。

- 表・行・セルを新しく作るときは `createBlockId` で作る。ブロックの id のプラグイン（§4.2）は、表の中（行・セル・セルの中のブロック）までたどり、`id` の欠けと重複を直す（先に現れたものが `id` を保つ）。貼り付けや複製で重複した `id` も、このプラグインが後ろの側を振り直す。
- 行・列を足したとき: 新しい行と、そこに作るセルが、新しい `id` を持つ。既存の行とセルの `id` は変わらない（縦や横に結合したセルは `rowSpan`・`colSpan` が増えるだけ）。
- 行・列を消したとき: 消えた行とセルの `id` は無くなる。縦に結合したセルの起点の行を消しても、そのセルが下の行に残るなら、セルは `id` と中身を保って下の行へ移る。
- 結合したとき: 範囲の左上のセルが `id` を保ち、ほかのセルの `id` は無くなる。中身は、左上から読む順（行ごとに左から右）につなぎ、中身の無いセルは飛ばす。セルの中のブロックはどれも `id` を保つ。
- 分割したとき: 左上の位置のセルが `id` と中身を保ち、ほかの位置には中身の無いセル（新しい `id`）を作る。
- 見出し行・見出し列を切り替えても、`id` は変わらない（表の属性が変わるだけ）。

結合の例（`[..]` が選択、右が結合した後の形）。結合したセルは段落を 3 つ持つので、記法ではその中身を書けない。右の `X` の位置のセルは `c1-1` の `id` を保ち、`p1-1`（a）・`p2-1`（d）・`p2-2`（e）の 3 つの段落を、この順で持つ。テストでは、形を記法で、中身を AST で確かめる。`c1-2` は中身が無いので飛ばす。

```text
| [a] | [_] | c |      | X | < | c |
| [d] | [e] | f |      | ^ | ^ | f |
```

#### 4.7.6 操作（editor-core の command）

`editor-commands.ts` の `EditorCommandName` に次の command を足す。引数を取るのは `insertTable` だけで、実行する command の型（`EditorCommand`）は `setLink` と同じくオブジェクトで渡す（`{ readonly type: 'insertTable'; readonly rows?: number; readonly columns?: number }`）。`canRunCommand` は既存の command と同じく名前だけで判定し、引数を見ない。`insertTable` のほかは、カーソル（またはセルの範囲の選択）が表の中にあるときだけ実行できる。「対象のセル」は、カーソルのあるセル、またはセルの範囲の選択に入る全部のセルである。どの command も、実行すると DocStore の履歴に 1 段を積む（ほかの `edit.*` と同じ）。

| command | 動作 | 実行できないとき |
|---|---|---|
| `insertTable`（`rows`・`columns`。省略すると 3 行 3 列） | `insertContent` と同じ位置に入れる（文の途中なら段落を分け、空の段落なら置き換える）。`headerRows: 1` の表にし、1 行目 1 列目のセルにカーソルを移す。行か列が 1 未満か整数でなければ、何もせず、エラーにもしない（`edit.setLink` の URL と同じ扱い。`canRun` は大きさを見ない） | 表のセルの中・コードブロックの中 |
| `deleteTable` | 表を消し、水平線を入れた後と同じ規則（§1.1）でカーソルを移す | |
| `addRowBefore`・`addRowAfter` | 対象のセルの最も上（`Before`）・最も下（`After`）の行の上・下に、中身の無いセルの行を足す。足す位置を縦にまたぐセルは `rowSpan` を 1 増やす。カーソルは元のセルのまま | |
| `addColumnBefore`・`addColumnAfter` | 対象のセルの最も左・最も右の列の左・右に、中身の無いセルの列を足す。足す位置を横にまたぐセルは `colSpan` を 1 増やす。カーソルは元のセルのまま | |
| `deleteRow`・`deleteColumn` | 対象のセルがかかる行・列を全部消す。消す行・列にかかる結合したセルは、`rowSpan`・`colSpan` を縮める。全部の行（列）を消すなら `deleteTable` と同じ。カーソルは、消した位置の直後（無ければ直前）の行・列の同じ位置のセルに移す | |
| `mergeCells` | 選択したセルを 1 つに結合する（§4.7.5）。カーソルは結合したセルの中身の末尾 | セルの範囲の選択でない、選択が 1 つのセルだけ、選択が見出し行と本文の行にまたがる |
| `splitCell` | 対象のセルを 1×1 のセルに分ける（§4.7.5）。カーソルは左上のセル | 対象のセルがどれも結合していない |
| `toggleHeaderRow` | `headerRows` が 0 なら 1、1 以上なら 0 にする | 0 から 1 にするとき、1 行目に `rowSpan` が 2 以上のセルがある |
| `toggleHeaderColumn` | `headerColumns` が 0 なら 1、1 以上なら 0 にする | |

- 見出しと足した行: 足した行が見出しかは、足した行の位置だけで決める。足した行の位置（0 から数える）が足す前の `headerRows` より小さければ見出し行とし、`headerRows` を 1 増やす。そうでなければ本文の行で、`headerRows` は変えない。どの command・どのセルから足したかは見ない。見出し行と本文の行の境目に足した行は、`addRowAfter`（見出し行の最後の行から）でも `addRowBefore`（本文の最初の行から）でも、本文の行になる。列と `headerColumns` も同じ規則にする。見出し行・見出し列を消したときは、消した数だけ `headerRows`・`headerColumns` を減らす。
- 実装の細目（エージェント決定 / 2026-11-28 / 開発リポジトリ#382）:
  - 行・列の追加と削除は、prosemirror-tables の `addRow*`・`deleteRow` などを使わず、`TableMap` でマスを調べてセルの挿入・削除と `rowspan`・`colspan` の変更だけで書く（`tiptap-table-structure.ts`）。prosemirror-tables の command は、見出しのセルを別の型で持つ前提・列の幅を扱う前提で、この節の規則（見出しの数の増減・起点の行を消したセルを下へ移す・カーソルの移し方）と合わないためである。変えた後の表は形が正しいので、§4.7.4 の正規化は何もしない。
  - 対象の範囲: セルの範囲の選択は、起点と終点のセルの外接矩形に左上のマスがあるセル全部である（prosemirror-tables の `CellSelection` と同じ）。そのセルが矩形の外へ伸びるなら、伸びた先までを対象の範囲とし、「最も上・下の行」「最も左・右の列」はこの範囲で決める。
  - 削除の後のカーソル: 「同じ位置のセル」は、行の削除では対象の範囲の左の列、列の削除では対象の範囲の上の行のマスを覆うセルである。カーソルはそのセルの中で最も後ろの文字を打てる位置に置く。セルの末尾の編集できないブロックを選ぶと、次に打った文字でそのブロックが消えるためで、文字を打てる位置が無いセルだけ、末尾のブロックを選ぶ。
  - `deleteTable`（全部の行・列の削除を含む）で、表が親（文書・引用・項目）のただ 1 つのブロックなら、後ろに文字を打てる位置があっても、表を空の段落で置き換えてそこに移す。親を空にしない（親の中身は `block+`）ためである。空の段落は §4.2 の空の文字ブロックで、文字を打たずに出ると消える（親が空になるなら親ごと消える）。
  - `insertTable` は Tiptap の `insertContent` で入れるので、範囲を選んでいれば、その範囲を表で置き換える（水平線・改ページと同じ）。
  - 追加の後のセルの範囲の選択: 表を変える transaction の後では、選択を起点と終点のセルから作り直す。後から足す transaction（新しい行・セルに `id` を振るもの、§4.7.4 の正規化）でも同じにする（`keepCellSelection`）。prosemirror-tables の選択の写し方は、表のノードが変わると行・列の全部を選んだ選択の起点と終点を行・列の端のセルに置き直し、縦や横に結合したセルがあると、選んでいなかった行・列まで選択を広げるためである。
  - 列・行の数の上限（開発リポジトリ#170）は検査しない（iwnevaf 決定 / 2026-11-28 / 会話。開発リポジトリ#170 が決まったら command の側で扱う）。
  - 実行環境の上限: `insertTable` は、マスの数（行 × 列）が JavaScript の配列の長さの上限（2³²−1）を超えるなら、行とセルを作る前に何もせず `false` を返す（例外にしない）。（開発リポジトリ#170） の製品としての上限とは別で、（開発リポジトリ#170） が決まるまでは、これより小さい大きさは検査しない。
  - 履歴の 1 段: 表の command（開発リポジトリ#383 の結合・分割・見出しを含む）は、実行の前に通知待ちの変更（打った文字など）を流し、実行した結果を前後の変更とまとめない 1 段にする（`structured-editor.ts` の `runAsHistoryStep`。DocStore の `isIsolated`）。通知の debounce に任せると、続けて実行した command や直前に打った文字と 1 段にまとまるためである。IME の変換中は通知待ちの変更を流せないので、ほかの command と同じく実行するだけにする。最後のセルの Tab で足した行（§4.7.7）も、同じく 1 段にする（エージェント決定 / 2026-11-28 / 開発リポジトリ#451。行を足すのは表の形を変える操作で、command の `table.addRowAfter` と同じ扱いにそろえる）。行を足さない Tab（隣のセルへの移動）は文書を変えないので、通知待ちの変更を流さない。

見出し行の例（左が前、右が `addRowBefore` の後）。上は 1 行目から実行した例で、足した行の位置 0 が 1 より小さいので見出し行になる。下は 2 行目から実行した例で、足した行の位置 1 は 1 より小さくないので本文の行になる。

```text
headerRows=1        headerRows=2
| *A | B |          | _  | _ |
| a  | b |          | *A | B |
                    | a  | b |

headerRows=1        headerRows=1
| A  | B |          | A  | B |
| *a | b |          | _  | _ |
                    | *a | b |
```

- `pressed`（トグルの状態）: `toggleHeaderRow`・`toggleHeaderColumn` は、`headerRows`・`headerColumns` が 1 以上なら `true` である。ほかの command は `undefined` である。
- 見出しは先頭から 1 行・1 列だけを付け外しする。2 行以上の見出し行を持つ文書も編集できる（見出し行の中で行を足すと増える）が、行の数を指定する操作は作らない。
- 作らない操作: 行・列の移動と並べ替え、セルの揃え（セルの中の段落の揃えは §5.1 の段落の揃えで行う）、列の幅、罫線や背景の指定。

行を足す例（カーソルは `*`、右が `addRowBefore` の後）。足す位置（1 行目と 2 行目の間）を縦にまたぐ `a` は `rowSpan` が 3 になり、新しい行のセルは 2 列目の 1 つだけになる。結合したセルの端（`a` の下）に足すときは、`a` をまたがないので `rowSpan` は変わらない。

```text
| a | b  |      | a | b  |
| ^ | *c |      | ^ | _  |
| d | e  |      | ^ | *c |
                | d | e  |
```

#### 4.7.7 キー

ProseMirror に残す、文字入力に近いキーである（§1.1）。IME の変換中はどのキーも扱わず、IME に任せる。Tab・Shift+Tab は （開発リポジトリ#382） で、ほかのキーは （開発リポジトリ#451） で作る（iwnevaf 決定 / 2026-11-28 / 会話）。

- **Tab・Shift+Tab**: 次のセル・前のセルに移り、移った先のセルの中身を全部選ぶ。セルの中のリストの項目で、下げられる（上げられる）なら、リストの規則（§4.2）を先に当てる。セルの中の最上位のリストの項目では Shift+Tab は常に上げられる（リストから抜けて、セルの中の段落になる）ので、前のセルへは移らない。前のセルへ移るには、もう一度 Shift+Tab を押す。最後のセルの Tab は、表の末尾に行を足して、その行の最初のセルに移る。最初のセルの Shift+Tab は扱わず、ブラウザの既定（フォーカスの移動）に任せる。
  - 実装の細目（エージェント決定 / 2026-11-28 / 開発リポジトリ#382）: 次・前のセルは、文書の順（行ごとに、行の中のセルの順）で決める。縦に結合したセルは、起点の行のセルとして数える。「中身を全部選ぶ」は、セルの中の最初の文字ブロックの先頭から最後の文字ブロックの末尾までの文字の選択で、文字ブロックが無いセルでは最初のブロックを選ぶ。セルの範囲の選択では、Tab は選んだセルのうち文書の順で最後のセルの次へ、Shift+Tab は最初のセルの前へ移る。リストの規則を当てるのは、規則が対象にするリスト（選択の両端を含む範囲のうち、先頭の子がリストの項目であるノード）がカーソルのあるセルの内側にあるときだけで、表を含むリストの項目（セルの外のリスト）は上げ下げしない。セルの中身を全部選んで選択の始点がセルの中のリストの外にあるときも、規則は外のリストを対象にするので当てず、セルを移る。IME の打鍵の `keydown`（`isComposing`・`Process`）の Tab は ProseMirror に渡さない（`structured-editor.ts`）。
- **Enter・Shift+Enter**: セルの中で、文書の直下と同じ動作をする（段落を分ける・改行）。セルを分けたり、表を抜けたりはしない。
- **矢印**: セルの中では文字を移る。セルの端では隣のセルへ移る。表の最初の行で上、最初のセルの先頭で左に押すと、表の前へ出る。最後の行で下、最後のセルの末尾で右に押すと、表の後ろへ出る。出た先に文字を打てる位置が無ければ（表が文書・引用・項目の先頭か末尾にある）、そこに空の段落を作って移る。この空の段落は §4.2 の空の文字ブロックで、文字を打たずに出ると消える。
- **Shift+矢印・マウスのドラッグ**: セルの境界を越えると、セルの範囲の選択になる。
- **Backspace・Delete**: セルの範囲の選択では、選んだセルの中身を消す（セルは残す）。セルの中では、セルの先頭の Backspace と末尾の Delete は、隣のセルの中身を結合しない。セルの先頭のブロックがリスト・引用で、§4.2 の規則で動けるとき（項目の先頭の Backspace で 1 段上げる、引用の先頭の Backspace で段落を引用から出すなど）は、Tab と同じくその規則を先に当てる。動けなければ何もしない。表の直後のブロックの先頭の Backspace は、表の最後のセルの中の最も後ろの文字を打てる位置（末尾が数式なら、その直後）へカーソルを移す。最後のセルの末尾が編集できないブロックで、その後ろに文字を打てる位置が無ければ、そのブロックをノードの選択で選ぶ（Enter で後ろに段落を作れる。§4.2）。表の直前のブロックの末尾の Delete は、同じ規則で、表の最初のセルの最も前の位置へカーソルを移す。どちらも表を消さず、表の外の中身を表に結合しない。
- **セルの範囲の選択での入力**: 範囲を選んだまま文字を打つか、IME の変換を始めると、先に選択を範囲の左上のセルの中身の末尾のカーソルにしてから入力させる。選んだセルの中身は消さない（prosemirror-tables の既定は全部のセルを空にするが、合わせない）。選択を替える時点は、文字のキーの `keydown`（IME の `keydown` の `Process`・`keyCode` 229 を含む）と、`beforeinput` の文字の入力（`insertText`・`insertCompositionText`）で、変換が始まる前に DOM の選択と ProseMirror の選択をそろえる。中身を消して打ち換えたいときは、先に Backspace・Delete で消す。
- **全部を選ぶ（Mod+A）**: 文書の既定のまま、文書全体を選ぶ。
- 実装の細目（エージェント決定 / 2026-11-28 / 開発リポジトリ#451）:
  - prosemirror-tables の `tableEditing` のプラグインは使わず、要る動作だけを `tiptap-table-editing.ts` のプラグインに書き、`CellSelection`・`TableMap`・`nextCell`・`cellAround` などの部品だけを使う。`tableEditing` は、§4.7.4 と別の正規化（`fixTables`）を毎回の transaction の後に当て、表でない中身をセルの範囲の選択に貼ると全部のセルを置き換え（§4.7.9 と違う）、表の外へ出られないときに空の段落を作らない。どれもプラグインの中で決まっていて外せないためである。マウスのドラッグでの範囲の選択は、`tableEditing` と同じ手順で書く（公開されていないため）。`tableEditing` の `normalizeSelection` は、別のセルにまたがる文字の選択を起点のブロックの中の選択に縮めるが、ここでは「セルの境界を越えるとセルの範囲の選択」に合わせて、範囲の選択にする（下の Shift+矢印の項）。
  - 矢印の「セルの端」は、カーソルが文字ブロックの端（上下は最初・最後の行。ProseMirror の `endOfTextblock`）にあり、文字ブロックからセルまでのどの段でも最初・最後の子であるときである。セルの中の編集できないブロックを選んでいるときは、そのブロックがセルまでのどの段でも最初・最後の子であるときである。空でない文字の選択では扱わない（既定の動作で選択を縮める）。修飾キーの付いた矢印は扱わない。
  - 隣のセル: 左右は文書の順（Tab と同じ。行の端から次の行へ移る）、上下は同じ列のマス目の隣のセル（縦に結合したセルは、その下端・上端の隣）である。右・下で移った先はセルの中身の先頭、左・上ではセルの中身の末尾にする。中身の先頭・末尾が編集できないブロックなら、そのブロックを選ぶ。
  - 表の前・後ろへ出るとき、表と同じ親の中に前・後ろのブロックがあれば、その中の最も近い位置（編集できないブロックなら、そのブロックの選択）へ移る。
  - セルの範囲の選択の矢印は、終点のセルの中身の末尾（右・下）・先頭（左・上）のカーソルにする。
  - Shift+矢印: カーソル（または文字の選択の終点）がセルの端にあり、選択の起点が同じセルにあるとき、そのセルと隣のセル（同じ列・行。文書の順ではない）の範囲の選択にする。隣のセルが無いとき、左右（行の端）は選択を変えずにキーを止め（既定に渡すと、文書の順の次の行のセルへ文字の選択が伸びるため。表の最後のセルの末尾・最初のセルの先頭でも、行の端の扱いをそろえて止める）、上下（表の端）は既定の文字の選択（表の外へ伸びる）に任せる。セルの範囲の選択では、終点を同じ列・行の隣のセルへ動かし、表の端では選択を変えない（表の外へ広げない）。
  - 別のセルにまたがる文字の選択（ブラウザの既定の選択などでできたもの）は、両端のセルの範囲の選択に直す。そのまま消すと、表の形と文字が壊れるためである。同じセルの中の選択と、片方の端が表の外にある選択は、そのままにする。
  - マウス: セルの中で押して別のセルへ動かすと、押したセルから今のセルまでの範囲の選択にする。Shift を押しながら別のセルを押すと、今の選択の起点のセル（セルの範囲の選択ではその起点）から押したセルまでにする。
  - Backspace・Delete: Mod・Shift を付けたキー（Mod+Backspace・Shift+Backspace・Mod+Delete）も同じに扱う（Tiptap の既定と同じ）。macOS・iOS で Tiptap の既定の Keymap が足す別名（Backspace の Ctrl+H・Option+Backspace、Delete の Ctrl+D・Ctrl+Option+Backspace・Option+Delete・Option+D）も、§4.2 の規則を含めて同じに扱う。ただし、セルの末尾でキーを止める規則には Option+D を含めない（macOS の既定では `∂` などの文字の入力で、止めると文字を打てなくなるため。`platform-keys.ts`。エージェント決定 / 2026-12-02 / 開発リポジトリ#522・PR 開発リポジトリ#526）。セルの先頭・末尾で、リスト・引用・コードブロック・見出しの規則（§4.2）がどれも当たらなければ、キーを止める（ブラウザの既定の削除に任せると、隣のセルの DOM を結合するため）。セルのただ 1 つのブロックが空の見出しなら、先頭の Backspace で `id` を保ったまま段落にする（文書の先頭の空の見出しと同じ。Tiptap の既定は新しい `id` にする）。「表の直後のブロックの先頭」は、ProseMirror の結合の境目（`joinBackward` の `$cut`）の前が表であるときで、表の直後の引用の先頭の段落もこれに当たる（引用から出さずに表へ移る）。表の直後のリストの最初の項目の先頭では、リストの規則（1 段上げる）を先に当て、リストを抜けた後の Backspace で表へ移る。「最後のセル」は文書の順で最後のセルである（最後の行がセルの無い行なら、その前の行のセル）。セルの範囲の選択の Backspace・Delete は、選んだセルの中身を空の段落 1 つにし、選択はセルの範囲の選択のまま残す。macOS・iOS の上の別名（Option+D を含む）も同じに扱う（Option+D は、Tiptap の既定の Keymap が削除として扱うのに合わせる。エージェント決定 / 2026-12-04 / 開発リポジトリ#525）。
  - セルの範囲の選択での入力: 「左上のセル」は、選んだセルのうち文書の順で最初のセルである。選択を替えるのは、文字のキー（1 つの書記素の `key`。ショートカットの修飾キー（Meta・Ctrl・Alt）が無いもの。Windows の AltGr の文字は Ctrl+Alt で来るので、AltGr（`AltGraph`）が押されていれば含める。Ctrl+Alt のショートカットは含めない）・IME の打鍵（`isComposing`・`Process`・`Unidentified`）・Enter・Shift+Enter の `keydown` と、`beforeinput` の文字の入力・DOM の変更から来た文字の入力（`handleTextInput`）・表でない中身の貼り付けである。macOS・iOS の削除のキーの別名（§4.7.7 の Backspace・Delete の項）は、文字のキーより先に見て、削除として扱う（Option+D がブラウザから AltGr として報告されても、文字のキーにしない。開発リポジトリ#525）。`keydown` では選択を替えるだけで、キーは既定の動作に渡す（Enter は、替えた後のカーソルで段落を分ける）。`beforeinput` の `insertText` は、DOM を替えさせずに自分で入れる（ProseMirror は文字の入力を DOM の変更から読むため）。左上のセルに文字を打てる位置が無ければ（中身が編集できないブロックだけ）、セルの末尾に空の段落を作ってそこに置く。表（表・行・セル）の貼り付けは、§4.7.9 の別の規則で扱う（`tiptap-table-paste.ts`。開発リポジトリ#453）。セルの中でコピーした文字は、ProseMirror が表・行・セルの文脈で包む（両端が開いた中身）ので、両端が開いた 1 つだけの子を外してから、行・セルの並びか閉じた表のときだけ表とみなす。
  - セルの中の `RawTypst`・図を選んだ矢印（`RawTypst` は ↓・→、図は上下左右）は、表のキーの規則に従う（最後のセルの末尾なら表の後ろへ、最初のセルの先頭なら表の前へ出る）。セルの中に段落を作る規則（§4.4.1・§4.3.1）は、表の外だけに当てる。

#### 4.7.8 Action（app-core）

表の操作は、どれも Action（§1.1）として出し、ツールバー・メニュー・コマンドパレット・右クリックメニュー（開発リポジトリ#305）から実行できるようにする。Action は §4.7.6 の command を呼び、`canRun`・`pressed` も command の結果である。

| Action | command |
|---|---|
| `insert.table`（引数 `size?: { rows: number; columns: number }`） | `insertTable` |
| `table.delete` | `deleteTable` |
| `table.addRowBefore`・`table.addRowAfter` | `addRowBefore`・`addRowAfter` |
| `table.addColumnBefore`・`table.addColumnAfter` | `addColumnBefore`・`addColumnAfter` |
| `table.deleteRow`・`table.deleteColumn` | `deleteRow`・`deleteColumn` |
| `table.mergeCells`・`table.splitCell` | `mergeCells`・`splitCell` |
| `table.toggleHeaderRow`・`table.toggleHeaderColumn` | `toggleHeaderRow`・`toggleHeaderColumn` |

- `insert.table` の大きさを選ぶ画面（マス目を選ぶ部品など）は作らない。ツールバー・メニュー・コマンドパレットからは、引数なし（3 行 3 列）で入れる。大きさを選びたいときは、入れた後に行・列の Action で足す・削除する。画面を足すと `packages/ui` の部品（ポップアップの管理・キーボード操作・読み上げ）が要り、表の編集の Issue の範囲を超える。Action の引数 `size` は残すので、後から画面を足しても Action は変わらない（エージェント決定 / 2026-11-29 / PR 開発リポジトリ#460）。
- 置き場所（開発リポジトリ#382）: Action は全部 `app-core` に登録し（開発リポジトリ#383 の結合・分割・見出しの command の分を含む。iwnevaf 決定 / 2026-11-28 / 会話）、メニューの「挿入」の「表」のサブメニュー（§5.6）、コマンドパレット（§5.3）、本文のコンテキストメニュー（§5.8）に出す。サブメニューの並びは、先頭に `insert.table` を置き、その後ろをコンテキストメニューと同じ並び（行・列の追加、行・列の削除、見出し、結合・分割、表の削除）にする（エージェント決定 / 2026-11-28 / 開発リポジトリ#382）。どの表の Action も `customizable: true`・`scope: 'editor'` で登録する（§5.7）。ツールバーのボタンとショートカットは （開発リポジトリ#384） で足した（下の 2 つの項目）。
- `insert.table` は引数を省略できるので、メニューとコマンドパレットからは引数なし（3 行 3 列）で実行する。メニューに置ける Action の型（`MenuActionId`）は、引数を取らないものから、引数を省略できるものに広げた（エージェント決定 / 2026-11-28 / 開発リポジトリ#382）。
- ショートカット: 割り当てを下の表に書く。（開発リポジトリ#307） ではほかの Action との衝突を避けるため `Mod-Enter` を未割り当てのまま空けており、表の行追加案（`table.addRowAfter`）と衝突しない。既定のキーを割り当てない操作は、コマンドパレット（§5.3）・メニュー（§5.6）・§4.7.7 のキーで実行できる。実装した割り当ては、`table.addRowAfter` の `Mod-Enter` だけである（下の表のとおり。開発リポジトリ#384。Issue の「全操作にショートカットを割り当てる」は、この表に従い、割り当てないと決めた操作には割り当てない。iwnevaf 決定 / 2026-11-29 / 会話）。既存のキーとの衝突は、`packages/app-core/src/shortcuts.test.ts` が、全 Action の割り当ての重複・OS とブラウザの予約キーとの衝突を機械的に確かめ、`Mod-Enter` が `table.addRowAfter` だけに割り当たることも確かめる。

  | Action | 割り当て | 候補と衝突 |
  |---|---|---|
  | `insert.table` | 割り当てない | Mod+T（Typora と同じ）は、Web ではブラウザの新しいタブで、止められない。Mod+Alt+T は、GNOME の端末の起動（Ctrl+Alt+T）と重なる（その後、iwnevaf 決定で `edit.toggleTitle` に割り当てた。§5.7、開発リポジトリ#482） |
  | `table.addRowAfter` | Mod+Enter（表の中だけ。開発リポジトリ#384 で割り当てた） | Typora と同じ。コードブロックを抜ける Ctrl+Enter（§4.2）と重なるので、セルの中のコードブロックでは、コードブロックの規則を先に当てる。表の外では何もせず、ほかの Action も割り当てない |
  | `table.addRowBefore`・列の追加と削除・行の削除 | 割り当てない | Mod+Alt+矢印は、GNOME の作業スペースの切り替え（Ctrl+Alt+↑↓）と、macOS のブラウザのタブの切り替え（⌘⌥←→）と重なる |
  | `table.mergeCells`・`table.splitCell`・見出しの切り替え・`table.delete` | 割り当てない | 使う頻度が低い。右クリックメニュー（開発リポジトリ#305）とコマンドパレットで足りる |

- `Mod-Enter` の実装（開発リポジトリ#384）: アプリ全体のリスナー（§5.7）が `table.addRowAfter` を実行する。ProseMirror は、キーマップが扱わなかった Enter を `captureKeyDown` で止め、止めるとアプリのリスナーは何もしないので、エディタ（`structured-editor.ts` の `isModEnterForApp`）は、Ctrl（macOS では ⌘）だけを押した Enter を、コードブロックの中（選択の両端が同じコードブロックにあるときだけ。`exitCode` の条件。段落とコードブロックにまたがる範囲は、向きによらずアプリへ通す）と選択中の `RawTypst`・図（図そのものの選択。開発リポジトリ#494）を除いて ProseMirror に渡さず、既定の動作も止めずにリスナーへ通す。コードブロックの中は Tiptap の `exitCode`（コードブロックを抜ける）、選択中の `RawTypst`・図は後ろに段落を作る規則が先に当たる。このため、表のセルの中で `RawTypst` か図を選んでいるときの `Mod-Enter` は、行を足さずに、セルの中のそのブロックの後ろに段落を作る。表の外では `canRun` が `false` なので何もしない。
- ツールバー（開発リポジトリ#320。§5.1）: 「挿入」グループの格子のアイコンで表を挿入する。行・列・見出し・セルの操作と表の削除は「挿入 → 表」のサブメニュー、表の中のコンテキストメニュー、コマンドパレットで行う。
- コマンドパレットの一覧には、ほかの Action と同じく全部を載せる。表の外では実行できないことを、そのことを示す文言と一緒に表示する（§5.3）。

#### 4.7.9 コピー・貼り付け

- セルの範囲の選択をコピーすると、選んだセルの矩形を表として書き出す。
- 表（セルの矩形）を表の中に貼ると、貼る先の左上（カーソルのあるセル、またはセルの範囲の選択の左上のセル）から、貼る表の大きさの範囲のセルの中身を置き換える。足りなければ、表に行・列を足す。範囲が結合したセルの一部にかかるときは、そのセルを先に分割する（§4.7.5 の分割の規則）。表の `headerRows`・`headerColumns` は変えない（貼る表の見出しは読まない）。貼るセルの縦の結合が見出し行の外にはみ出すなら、§4.7.4 の正規化と同じく見出し行の最後の行までに縮め、空いたマスに中身の無いセルを置く（同じ行のほかのセルは動かさない）。
- 表でない中身をセルの範囲の選択に貼ると、文字の入力と同じく（§4.7.7）、先に範囲の左上のセルの中身の末尾のカーソルにしてから貼る。
- 表を表の外に貼ると、新しい表になる。
- 外のアプリの HTML の `<table>` は表にする。`<thead>` の行、または全部のセルが `<th>` の先頭からの行を `headerRows` にする。`colspan`・`rowspan` は読み、列の幅・罫線・背景は読まない。読んだ表は §4.7.4 の正規化を通す。セルの中の入れ子の `<table>` は、表にも atom にもしない（表の中の表を作らず、編集できない atom を HTML から作らない。開発リポジトリ#112 の決定 5）。内側の表のセルの中身のブロックを、読む順に外側のセルの中身として並べる。
- 貼った行・セルの `id` は、重複すればブロックの id のプラグインが振り直す（§4.7.5）。数式の記録の扱い（§4.6）は、セルの中でも同じである。表の中に貼ったときは、中身を置き換えたセルが `id` を保ち（下の実装の細目）、貼ったセルの中のブロックは貼る中身の `id` のまま、重複すれば後ろの側を振り直す。
- 実装の細目（エージェント決定 / 2026-11-28 / PR 開発リポジトリ#458）:
  - コピーは、prosemirror-tables の `CellSelection` の既定（`content()`）のままで、この節のとおりである。選んだ矩形の外へ伸びる結合したセルは、矩形の中に縮めて書き出し、左上のマスが矩形の外にあるセルは中身を書き出さない。表の全部のセルを選んだときは、表 1 つとして書き出す。
  - 表の中への貼り付けは、prosemirror-tables の `handlePaste`・`insertCells` を使わず、`tiptap-table-paste.ts` に書く。`handlePaste` は、セルの範囲の選択に貼ると貼る表を範囲の大きさまで繰り返す・切り詰める（この節は貼る表の大きさのまま）。`insertCells` は、範囲に一部だけかかる結合したセルを範囲の境目で 2 つに分け（§4.7.5 の分割は 1×1 にする）、分けた側に同じ `id` のセルを作り、置き換えたセルの `id` を貼るセルの `id` にする。どちらも公開されていない API（`__insertCells` など）である。
  - 置き換え方: 貼る先の表と貼る表をマス目にし、範囲のマスを貼る表のセルにした表を作り直して、表のノードごと置き換える。範囲の外のセルは `id` と中身を保つ。貼るセルの左上のマスが、貼る前のセルの左上のマスなら、そのセルの `id` を保つ（中身を置き換えたセルとして扱う）。見出し行の外へはみ出す縦の結合を縮めて空いたマスに置くセルも、同じくそのマスにあったセルの `id` を保つ。ほかの貼るセルと、足した行・列のセルには、新しい `id` を振る。結合したセルで覆われて無くなったセルの `id` は無くなる。貼る表の結合は、そのまま貼る。
  - 貼る中身が表とみなすのは、両端が開いた 1 つだけの子を外した中身（§4.7.7）が、表 1 つだけ・行の並び・セルの並び（1 行）のどれかのときである。表と表でない中身が混ざるときは扱わず、従来どおり表の中に表を入れる変更として拒む（§4.7.2）。
  - 貼る表の形は、§4.7.4 の正規化と同じ置き方で読む（表の下へはみ出す縦の結合は縮め、幅の足りない行には中身の無いセルを足す）。
  - 貼った後は、貼った範囲をセルの範囲の選択にする（prosemirror-tables と同じ）。表の形を変えるので、表の command と同じく、前後の変更とまとめない Undo の 1 段にする（§4.7.6 の `runAsHistoryStep`）。

#### 4.7.10 テスト

先に書くテストと、置く場所である。子 Issue の最初のコミットに入れる。Action のテストは `packages/app-core`、オラクルの標本を読むテストは Rust（`tepst-model`）と TS の両方に置き、ほかは `packages/editor-core` の Vitest である。

- **生成器**（開発リポジトリ#381。`test-arbitraries.ts`）: 行・列の数が可変の表を作る。見出し行・見出し列、中身の無いセル、セルの中の入れ子のブロック（リスト・引用・別行数式を含む段落）、atom になるセルの中身、上から縦に結合された行（`cells: []`）を含める。結合（`colSpan`・`rowSpan`）は （開発リポジトリ#383） で足す。形の正しい表を作る生成器と、§4.7.4 の各規則に当たる不正な表を作る生成器を分ける。
- **往復と正規化**（開発リポジトリ#381）: 正規形の表は AST → ProseMirror → AST で変わらない。不正な表は正規化すると形の正しい表になり、正規化は冪等である。どちらも、表を含む文書全体の往復の性質テスト（08 §2.2）に入れる。
- **形の正しさの判定（テストのオラクル）**: 正規化の結果が 05 §2 の形の検査を通るかは、テストのコードだけに置く判定で確かめる。製品のコードには置かない（§4.7.4）。この判定が Rust の `check_table_shape` と食い違わないことを、正しい形と不正な形の標本を集めた 1 つのファイルを Rust と TS の両方のテストで読んで確かめる（`block-id.json` と同じ方法。05 §4.3）。このファイルは `crates/tepst-model/tests/fixtures/` に置くので、作る Issue は Rust の変更を含む。
- **command**（開発リポジトリ#382・開発リポジトリ#383）: §4.7.6 の各 command を、§4.7.1 の記法の「前」と「後」の組で確かめる。実行できないときに `canRun` が `false` で、文書も選択も変わらないことも確かめる。§4.7.5 の `id` の規則は、記法の補助が振った `id` で確かめる。
- **Undo・Redo**（開発リポジトリ#382・開発リポジトリ#383）: 各 command の後の Undo で前の文書と選択に戻り、Redo で後の文書と選択になる。
- **キー**（Tab・Shift+Tab は 開発リポジトリ#382、ほかは 開発リポジトリ#451）: §4.7.7 の各キーを、記法の「前」と「後」の組で確かめる。IME の変換中（`view.composing`）にキーを扱わないことも確かめる。セルの範囲の選択での文字の入力・IME の変換の開始・貼り付け（§4.7.7・§4.7.9）で、選択が左上のセルのカーソルになり、ほかのセルの中身が消えないことも確かめる。
- **コピー・貼り付け**（開発リポジトリ#453。`tiptap-table-paste.test.ts`）: §4.7.9 の各規則を、記法の「前」と「後」の組で確かめる。コピーと貼り付けは、ProseMirror の実際の `copy` イベントと HTML の貼り付けを通す。貼った後の Undo・Redo も確かめる。
- **見出しのセルの印**（開発リポジトリ#499。`tiptap-table-header.test.ts`）: 印の付くセルが、組版と同じ規則のオラクルと、標本・生成した表・各 command の後と Undo・Redo の後で一致する。コピーと保存に入らないことも確かめる。
- **Action**（開発リポジトリ#382。`packages/app-core`）: 各 Action の `canRun`・`pressed` が、同じ command の結果と一致する。表の外では、`insert.table` のほかは実行できない。
- **E2E**: シナリオの一覧だけを （開発リポジトリ#148） に足す（実行は 開発リポジトリ#148 で行う）。

## 5. 画面構成

```text
┌──────────────────────────────────────────────────────────┐
│ タイトルバー（OS ネイティブ。ファイル名 ●未保存）         │
├──────────────────────────────────────────────────────────┤
│ メニューバー（OS ネイティブ）                             │
├──────────────────────────────────────────────────────────┤
│ アイコンツールバー（ファイル・書式・挿入など）            │
├──────────────────────────────────────────────────────────┤
│                                                          │
│   エディタ（Tiptap）                                     │
│   ・リッチテキストとして編集する                         │
│   ・編集中でない数式は組版した形で表示する               │
│                                                          │
├──────────────────────────────────────────────────────────┤
│ ステータスバー（ページ数・診断・コンパイル時間）          │
└──────────────────────────────────────────────────────────┘
```

- タイトルバーは OS ネイティブのものを使い、独自のタイトルバーは作らない。ファイル名と未保存の印はウィンドウのタイトルに出す（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#9）。
- メニューは OS のメニューバーに出す。将来の macOS ではウィンドウではなく画面上部に出るのが正しい挙動で、Linux でもユーザーのデスクトップ環境に馴染むためである（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#9）。Web 版は OS のメニューを使えないので、画面の中に出す。
- メニューの項目は、コマンドパレットと同じ Action（[ADR-0007](adr/0007-ui-logic-separation.md)）で表す。OS のメニューへの反映と、関連付けから渡されたファイルの受け取りは Platform 実装で行う。
- **ファイル関連付け（開発リポジトリ#142）:** デスクトップの Platform は `associatedFiles` を持つ。起動引数から得たパスはネイティブ側のキューに残し、`subscribe` の登録時と開く要求が届いたときに画面側へ知らせる。`openNext` はキューから 1 件を開き、通常の「開く」と同じ `OpenedFile` を返す。空なら `null` を返す。パスはネイティブ側だけが持つ。
- 起動中なら既存のウィンドウを前面に出し、現在のファイル操作・PDF 出力・ダイアログ・数式入力・IME の変換が終わってから、受け取った順に開く。未保存の変更があれば破棄確認を出し、キャンセルすると今の文書が残る。次の要求は引き続き処理する。失敗した場合は通常の「開く」と同じ通知を出し、関連付けから後続の文書を開いても通知を残す。
- **既定の画面はエディタのみである。** プレビューは任意で開き、エディタの横に 2 ペインで表示する（[ADR-0008](adr/0008-editor-first-and-math-rendering.md)）。プレビューにはズームとページ送りがある。クリックでエディタへ移動する機能は Phase 6 と同じ段階で作る。
- Phase 1 の表示モードは「エディタのみ（既定）」「並べて表示」の 2 つである。モードと分割比率は設定に保存する。分割比率はドラッグで変えられる。プレビューと WYSIWYG（Phase 6）は将来統合する方針で、形は Phase 6 の前に決める。
- ステータスバーのページ数・診断・コンパイル時間は、最後に組版したときの値を表示する。プレビューを閉じている間は、入力が止まってから 1 秒ほど待って `check` を呼ぶ（待ち時間の値は計測して調整する）。文書を開いた直後に 1 回呼ぶ。編集の後でまだ組版していない間と、コンパイルに失敗した後は、値が古いことを表示する。`preview` と `check` のどちらでも、コンパイルに失敗したらページ数は前の値のまま、診断だけを更新する。前の値が無いときは「不明」と表示する。プレビューを閉じている間の `check` は、`preview` と同じ世代番号と最新優先キューで扱う（[02 §4](02_architecture.md)）。
- プレビューは SVG の `viewBox` からページの位置と大きさを計算し、見えているページだけを画像として DOM に置く。ページごとに SVG を画像として開くので、異なるページの ID は干渉しない。ズームの 100% はプレビューの幅に合わせた大きさとする（開発リポジトリ#125）。
- **エディタのズーム（開発リポジトリ#137）**: `view.zoomIn`・`view.zoomOut`・`view.zoomReset` の 3 Action で、エディタの表示倍率を 50〜200%（10% 刻み、既定 100%）の範囲で変更し、`AppSettings.editorZoom` に保存する。保存に失敗した場合は `saveSettings` のエラー通知を出し、100%・上限・下限で未保存が残っている間は同じ Action の再実行で再保存でき、保存が成功したときに通知を消す。画面はエディタ本体（`.main-screen__editor`）の `font-size` に倍率を当て、本文の数式 SVG は `em` 単位（`10.5pt` = `1em`）で大きさを指定しているため、再組版せずに同じ倍率で表示される。プレビューのズームはペイン幅を基準（100%）としているため、エディタのズームとは別の倍率として持つ（エージェント決定 / 2026-12-01 / PR 開発リポジトリ#514）。

### 5.1 画面の骨格とアイコンツールバー（開発リポジトリ#114、開発リポジトリ#298、開発リポジトリ#320）

- **骨格**: `packages/app` の `MainScreen.vue` が、上から画面内のメニュー（`MainMenuBar.vue`。§5.6）・アイコンツールバー（`MainToolbar.vue`）・エディタ・ステータスバーを並べる。既定の画面はエディタのみで、プレビューを開くとエディタとプレビューを別々にスクロールできる（開発リポジトリ#125）。ステータスバーは PDF 出力とファイル操作の進捗、文書を保存済みかどうかを表示する。保存成功の表示は再編集で消す。警告・エラーの表示は §5.4 を参照。ページ数・診断・コンパイル時間と、未取得・古い値・組版中の印を `AppState.typesetting` から表示する（開発リポジトリ#124）。メニューの構成は §5.6、OS のメニューへの反映は （開発リポジトリ#138）。開発版と本番版の分け方は §5.5。
- **操作の配置**: ボタンはタブの無い 1 つのアイコンツールバーに置く（iwnevaf 決定 / 2026-11-20 / PR 開発リポジトリ#310 のレビュー）。ツールバーには、文書の基本操作・本文の編集と挿入・表示切り替え・コマンドパレット・アプリの設定を置く。閉じる、引用、揃えの既定値への復帰、リンクの解除、数式の表示形式の切り替え、改行、水平線、表の編集、ズーム（拡大・縮小・元の大きさ）、文書設定、バージョン情報はメニューとコマンドパレットからたどれる（§5.3・§5.6）。表示される操作は同じ Action を使う。最近使ったファイルは、履歴があるときだけ開くボタンの直後の時計のアイコンでも選べる。デスクトップで画面内のメニューが出ない場合（§5.6）にも、この一覧とコマンドパレットから操作をたどれる。数式や `RawTypst` の入力欄にフォーカスしている間はコマンドパレットや保存のショートカットを使えないため、保存と名前を付けて保存の両方をツールバーに置き、編集中の内容を確定して保存できるようにする。
- **グループと折り返し**: 次の表の上から、各グループは左から並べる。`packages/app/src/screens/toolbar-layout.ts` に並びとアイコンを書く。グループ名は読み上げ用に持ち、縦線でグループを区切る。横幅に収まらないグループは丸ごと次の行へ折り返す。グループ全体が行の幅より広いときは、その中のボタンも折り返す。どの幅でも Tab は表示順に進み、無効のボタンを飛ばす。有効なボタンは Enter または Space で実行できる。

  | グループ | 操作（左から） | アイコン（左から） |
  |---|---|---|
  | ファイル | 新規、開く、最近使ったファイル（履歴があるとき）、保存、名前を付けて保存、PDF に出力 | ＋付きの書類、フォルダー、時計、フロッピー、ペン付きのフロッピー、PDF と下矢印 |
  | 履歴 | 元に戻す、やり直す | 左と右の曲がった矢印 |
  | 文字 | 太字、斜体、下線、取り消し線、コード | 太い B、斜めの I、下線付きの U、横線付きの S、山かっこ |
  | 段落 | 本文、表題、見出し 1・2・3、コードブロック | T と行、上下に線のある T、小さい数字付きの H、枠付きの山かっこ |
  | リスト | 箇条書き、番号付きリスト | 点付きの行、数字付きの行 |
  | 揃え | 左揃え、中央揃え、右揃え、両端揃え | 各方向に揃った行 |
  | 挿入 | リンク、表、画像、改ページ | 鎖、格子、枠の中の山と太陽、中央に切れ目がある書類 |
  | 数式・Typst | インライン数式、別行数式、Typst ソースのブロック | 行の途中の x、∑、波かっこ付きの T |
  | 表示・操作 | プレビュー、編集記号、コマンドパレット、設定 | 2 ペイン、¶、虫眼鏡、歯車 |

- **ボタン**: `packages/ui` の部品を使い、アイコンは `button-icons.ts` の 24×24 の単色 SVG をボタンの前景色で描く。ライト・ダークとも、通常時は `onSurface`、押されたトグルは `primary` の塗りと `onPrimary` のアイコンで示す。無効のボタンはコントラストを抑え、実行できない状態を示す。トグルが無効の間も `aria-pressed` は現在の状態を示す。アイコンのボタンは 36 CSS ピクセル四方、粗いポインターでは 48 CSS ピクセル四方にする（ルート文字サイズが既定のとき）。操作名を読み上げ名に付け、ホバーとキーボードフォーカスでは操作名と利用できるショートカットを表示する（開発リポジトリ#298）。操作名とショートカットは `AppApi.describe` から取り、OS に合わせた表示は `packages/app/src/shortcut.ts` で行う。最近使ったファイルの各項目はメニューでファイル名を表示する。
- **押せるかとトグル状態の更新**: 編集の Action の `canRun` と `pressed` は選択範囲で変わるが、DocStore の通知は debounce される。そこで `mountStructuredEditor` の `onEditorChange`（transaction のたびと、IME の変換中かどうかが替わりうるとき（`compositionstart`・`compositionend`・`blur` の後）に呼ぶ）で `AppState.editor.revision` を 1 増やし、画面はそれを合図に `describe` を取り直す。トグルは現在の選択範囲や次に入力する文字の書式が有効なら塗りつぶし、`aria-pressed` も付ける。エディタの取り付け・取り外しでも増やす。`edit.undo`・`edit.redo` は変換中は実行できず、確定では transaction が来ないことがあるので、変換の開始と確定も合図にする（PR 開発リポジトリ#248 のレビュー）。
- **起動時のフォーカス**（開発リポジトリ#261）: 初期文書のエディタを初めて取り付けた後、編集できる状態で 1 回だけフォーカスする。既に別の操作対象にフォーカスがある場合と、取り付け後の待機中に別の操作対象やウィンドウへフォーカスを移した場合は移さない。取り外し・再取り付けや、文書を開く・新規にする操作では、この起動時の処理を繰り返さない。
- **フォーカス**: ツールバーやダイアログから編集の Action を実行した後は、`StructuredEditor.focus()` でエディタにフォーカスを戻し、続けて打てるようにする。選択範囲は変えない。
- **本文の選択表示（開発リポジトリ#297）**: 3 つのシェルで共用する `packages/app/src/screens/MainScreen.vue` でスタイルを定義する。`packages/ui/src/tokens/css.ts` のライト・ダーク両テーマで、テキスト選択の `--tepst-sys-selection-background` と `--tepst-sys-selection-foreground` に `primary` と `onPrimary` を割り当てる。本文からフォーカスが外れたときは、選択範囲を保ったままテキストのハイライトを消す。ノード選択（`ProseMirror-selectednode`）と範囲選択内の数式（`tepst-math--range-selected`）は枠で示し、フォーカス中は `--tepst-sys-selection-outline`（`primary`）の実線、非フォーカス時は `--tepst-sys-selection-outline-inactive`（`outline`）の破線を使う。数式パネルを開いている間の対象の式は実線を保つ（§4.4）。
- **ラベルの選択（開発リポジトリ#306）**: ボタン・見出し・メニューなど操作用のラベルは、意図しないテキスト選択を防ぐために選択できないようにする。`packages/ui/src/tokens/css.ts` が `body` に `user-select: none` を当てる（Vuetify のダイアログとメニューは `body` 直下に出るので、ここで全体に効く。WebKit 系のために `-webkit-user-select` も付ける）。選択できるままにするのは、エディタ本文（`contenteditable`）・入力欄（`input`・`textarea`）と、クラス `tepst-selectable`（`SELECTABLE_CLASS`）を付けた要素である。診断メッセージなどコピーが要る情報（ステータスバーと、数式の編集部品の組版エラーの診断）には、このクラスを付ける。新しい部品でコピーが要る情報を出すときも同じである。
- **リンクの入力**: `edit.openLinkDialog`（範囲を選んでいるときだけ実行できる）で `AppState.dialog` を `'link'` にし、`LinkDialog.vue` が URL の入力欄を出す。確定（ボタンまたは Enter。IME の確定の Enter は除く）で `edit.setLink` を実行し、`view.closeDialog` で閉じる。キャンセル・Esc でも `view.closeDialog` を呼ぶ。閉じるとエディタにフォーカスを戻す。開いている間はエディタの選択範囲がそのまま残るので、開く前に選んだ範囲にリンクが付く。空の入力では確定できない（空の URL の扱いは 開発リポジトリ#166 で決める）。許さない URL では `edit.setLink` が何もしない（§4.2）ので、そのまま閉じる。
- **画像の挿入（開発リポジトリ#492）**: `insert.image` で、ダイアログで画像を選び（`PlatformApi.pickImage`）、今の文書の置き場に取り込んで（置き場が無い新しい文書では作る。`document-assets.ts`。§2.1）、図として今の選択位置に入れる（`StructuredEditor.insertFigure`。§4.3.1）。挿入の直後は幅 50%・中央（`align` を書かない）・キャプション無し（iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#487 の 4）で、図を選んでエディタにフォーカスを戻す。挿入は Undo の 1 段で、キャンセルでは文書も履歴も変えない。挿入メニュー・ツールバーの挿入のグループ・コマンドパレットから実行でき、既定のショートカットは無い（§5.7）。画像のファイルのドロップ・貼り付け（開発リポジトリ#493）は Action ではなく、同じ取り込みと挿入の経路を通る（§4.6）。
  - **実行できるとき**: 画像を使える環境（`capabilities.images`。Web は Phase 2 まで不可）で、アプリの設定を読み終えていて（読み終えると、白紙の新しい文書をアプリの既定の文書の設定で作り直すことがあり、待つ間に作り直されると選んだ画像が入らないため）、ファイル操作の最中でなく、ダイアログ・数式や RawTypst の編集が開いておらず、IME の変換中でなく、今の選択位置に図を入れられるとき（`canInsertFigure`）。
  - **ダイアログを待つ間**（エージェント決定 / 2026-12-02 / PR 開発リポジトリ#523）: ファイル操作（`withFileOperation`）として 1 つずつ行い、待つ間は新規・開く・保存・ほかの画像の挿入を始めない（ステータスバーの表示は替えない）。そのため待つ間に文書は替わらないが、替わったときは（`document-assets.ts` が `null` を返す）入れずに捨てる。文書が同じなら、選んだときの位置ではなく、**戻ったときの選択位置**に入れる（元のブロックが Undo などで消えていても入れられ、位置を覚え直す仕組みが要らない）。戻ったときにエディタが外れている・ダイアログや数式・RawTypst の編集が開いている・変換中で入れられないときは、入れずに捨てる（取り込んだ画像は置き場に残り、保存では書かない。使っていない画像の削除は 開発リポジトリ#503）。
  - **失敗**: 形式・上限（1 枚 64 MiB、置き場の合計 256 MiB。03 §5）・読み込み・置き場の作成の失敗は、操作 `insertImage` の失敗として通知する（§5.4）。取り込めない画像（`INVALID_DOCUMENT`。形式・拡張子と中身の不一致・1 枚と合計の上限を `code` では区別できない）は、一般の「文書の内容が正しくありません」ではなく、これらの条件をまとめて案内する専用の文言（`notification.insertImageInvalid`）にする。
  - **図のスタイル**: `MainScreen.vue` に書く。画像の代わりの文言（読み込み中・画像が無い）は破線の枠の中に出す。選択の枠は、本文の幅いっぱいの `figure` ではなく画像の枠（`.tepst-figure__frame`）に描き、色と線は共通の選択の枠と同じにする（ライト・ダークのトークンを使う）。
- **書式設定・文書設定（開発リポジトリ#133）**: 段落の揃え（`edit.alignLeft`・`edit.alignCenter`・`edit.alignRight`・`edit.alignJustify`・`edit.alignDefault`）は `editor-core` の command として実行する。文書全体の設定（`DocumentSettings`）は `AppState.documentSettings` に持ち、`format.openDocumentSettings` で `DocumentSettingsDialog.vue` を開き、`format.updateDocumentSettings` で DocStore に 1 段の履歴として反映する。段落の字下げ（`settings.text.firstLineIndent`）と、別行数式の中へ移す句読点（`settings.math.trailingPunctuation`）の項目も持つ（開発リポジトリ#352）。中身は共通部品 `DocumentSettingsForm.vue` に分け、設定画面（F-12）の「ドキュメント設定」でも同じ部品を使う。本文が変わらない設定変更では、`structured-editor` がエディタの選択範囲を保ったまま `math.setStyle` で本文の数式だけを描き直す（エージェント決定 / 2026-11-20 / PR 開発リポジトリ#294）。
- **バージョン情報（開発リポジトリ#147）**: ヘルプメニューとコマンドパレットの `help.about` で `AppState.dialog` を `'about'` にし、`AboutDialog.vue` を開く。アプリの版（`AppApi.appVersion`）・本体ライセンス（MIT）・同梱フォント・Rust 依存クレート・JavaScript / TypeScript 依存パッケージの一覧を `AppApi.loadThirdPartyLicenses()` で遅延読み込みし、検索とライセンス全文の展開表示を行う。コピーできるよう情報部分には `SELECTABLE_CLASS` を付ける。
- **部品**: `packages/ui` に `TepstToolbarGroup`（名前付きのボタンのまとまり）・`TepstToolbarButton`・`TepstToolbarMenu`・`TepstMenuBar`（§5.6）・`TepstDialog`・`TepstTextField`・`TepstSelect`・`TepstSwitch` を置いた（§7）。

- **本文のフォーカス（開発リポジトリ#326）**: ツールバー・ステータスバー・空白をクリックしたあとや、画面内のメニュー・ダイアログ・コマンドパレットを閉じたあとには、本文の選択範囲を保ってフォーカスを戻す。画面は開閉とクリックを受け取り、`AppApi.focusEditor` で復帰を依頼する。ポップアップや数式パネルが開いている間、および本文で IME の変換中は、本文へ自動で戻さない。本文の変換中に本文以外をマウスで押しても、既定のフォーカス移動で変換が確定しないようにする。ツールバーやメニューは、変換が終わってから操作できる。Tab や F8 での移動、通知のボタンでの操作、ステータスバーなどのテキスト選択は保つ。

### 5.2 裏の組版（開発リポジトリ#124）

- `app-core` は起動・新規・開いた直後に `check` を呼び、以降は DocStore の文書変更から 1 秒待つ。エディタの通知待ち・IME 変換中は呼ばず、確定した正本だけを検査する。世代は通知待ちの編集でも進め、実行中の古い結果を表示しない。待ち行列は最新の 1 件だけを残し、次の要求にも idle の待ち時間を適用する。
- セッションは文書の編集中に再利用する。文書を開く・新規作成する・保存でファイルの識別子が変わると、古い結果を消し、実行中の準備や検査が終わってからセッションを閉じる。次の検査では最新の文書の `DocState.file` があれば `open({ file })` に渡す（開発リポジトリ#269）。`AppApi.dispose()` は画面の終了（`bootstrap` の戻り値）で呼び、タイマーを止め、実行中の処理を待ってセッションを閉じる。開くのに失敗したら次の編集で開き直す。
- 新しい文書に替えたら前の文書の値を消す。同じ文書のコンパイル失敗ではページ数を保ち、返った診断と時間を表示する。通信などの失敗ではエラーコードを表示する。PDF の検査の診断は別に保持し、通常の組版結果を置き換えない。PDF 出力も変換中は実行できない。
- 診断の範囲を使えるかは、プレビューのページの鮮度と分けて管理する。コンパイルに失敗しても、診断は検査した文書のものなので範囲を使える。エディタの通知待ちや文書の変更が発生したら、次の検査結果が届くまではブロック単位で移動する（§4.4.1）。
- 待ち時間は設計の初期値 1 秒を採用した。実際の IME の操作性とコンパイル時間の計測は実機で確認する。長い文書での組版の遅さと、部分的な再組版の先行事例（TeXmacs・TeX64）は [11 §2.2・§4](11_prior_art.md) にまとめた。

### 5.3 コマンドパレット（開発リポジトリ#136）

- 画面上のボタンか `Mod-Shift-p` で開き、翻訳した Action の表示名で絞り込む。利用できない操作も、そのことを示す文言とともに残す。
- 各候補に、Action の ID（例: `edit.toggleBold`。ASCII の名前）を表示名の横に小さく表示し、表示名と ID のどちらでも検索できる。大文字小文字と全角半角は区別せず、部分一致で絞り込む（開発リポジトリ#309）。ID は `PaletteItem.name` で `packages/ui` に渡す。
- ショートカットが割り当てられた Action には、`ActionInfo.shortcut` を `packages/app/src/shortcut.ts` で OS に合う表記（Windows・Linux は `Ctrl+B`、macOS は `⌘B`）にして候補の右端に表示する。割り当てが無い Action には表示しない（開発リポジトリ#308）。
- 上下キーで候補を選び、Enter で実行、Esc で閉じる。IME の変換中と確定キーでは移動・実行・閉じる操作を行わない。
- 開閉は `AppState.commandPaletteOpen` と Action で管理する。別のダイアログと同時には開かない。入力が必要な操作は、リンクのように入力画面を開く Action を一覧に載せる。ダイアログ内部の操作や引数だけを受け取る Action は載せない。
- `packages/ui` の `TepstCommandPalette` は、ダイアログを Vuetify の `VDialog`、候補の列を `VList`・`VListItem`（`role="listbox"`・`role="option"`）で作る（開発リポジトリ#366）。ショートカットの `kbd` は `VListItem` の末尾の slot に置く。
- 開いている間は、フォーカスを検索の入力欄に固定する。固定はパレットが自前で行う（`VDialog` の focus trap は、`retain-focus` が Tab の移動を扱い、`capture-focus` が開いた後の最初の `focusin` を 1 回見るだけで、フォーカスを閉じ込め続けない。Vuetify 4.3.1 で確認）。中の別の要素（一覧・閉じるボタン）にフォーカスが移ったら入力欄へ戻す。Tab は入力欄で止め、`VDialog` の focus trap にも渡さない。一覧と項目は `tabindex="-1"` にし、入力欄以外でのマウスの押下（スクリムを含む）ではフォーカスを動かさない。選んでいる候補は入力欄（`combobox`）の `aria-activedescendant` で示す。
- `VDialog` は `persistent` にし、Esc と外のクリックで自分では閉じない。Esc はパレットが受け取って閉じる要求を出し（IME の変換中と確定キーでは出さない。`VDialog` の Esc の処理にも届かせない）、外のクリックは `VDialog` の `click:outside`（外で押して外で離したときだけ届く）で閉じる要求を出す。`click:outside` は右クリック・中クリックでも届くが、閉じるのは左クリックだけにする。
- `VDialog` は呼び出し元（activator）を持たないので、開く前にフォーカスがあった要素を覚えておき、閉じたときにパレットが戻す。選択した Action を実行する前に復元を済ませ、次のダイアログやエディタからフォーカスを奪わない。

### 5.4 通知（開発リポジトリ#317）

| 表示する場所 | 重大度・種類 | 用途 |
|---|---|---|
| ステータスバー | 情報・警告・エラー | 文書の現在の状態。ファイル操作・PDF 出力の進捗、文書の保存成功、裏の組版の結果と PDF の組版エラー・診断を表示する。修正に必要な診断は文書や出力の状態に合わせて参照できるように保つ。 |
| トースト | 情報（`pdfSaved`） | PDF を保存した場所を一度知らせる。本文の保存状態には関係しない。 |
| トースト | 情報（`appUpdateAvailable`） | 新しい配布版を知らせる（07 §4.6）。閉じるまで、文書を切り替えても残す。 |
| トースト | 警告（`sandboxDisabled`） | OS のサンドボックスを無効にして起動したことを知らせる（`PlatformApi.isSandboxDisabled`。Electron 版だけ。[ADR-0014](adr/0014-linux-sandbox-unavailable.md)）。起動時に 1 回だけ問い合わせ、閉じるまで、文書を切り替えても残す。問い合わせの失敗は表示しない。 |
| トースト | 警告（`externalTool`） | 外部ツールの印（05 §4.4）を文書を開くたび 1 回知らせる。 |
| トースト | エラー（`operationFailed`） | 開く・保存・名前を付けて保存・PDF 出力の操作が失敗したことを知らせる。PDF の組版エラーは診断と一緒にステータスバーで扱う。キャンセルでは通知を出さない。 |

- `AppState.notifications` は ID・重大度・種類・種類に応じた情報を持つ。操作が投げた `TepstError` は `app-core` で型を確かめ、既知のエラーコードを通知に使う。想定外の値や未知のコードは `INTERNAL` にする。画面がコードを翻訳し、エラーの生の `message` や `detail` は表示しない。名前を付けて保存するときの `IO` は既存の図の案内を引き続き表示する。
- `packages/app` が翻訳した文言を `packages/ui` の `TepstToast` に渡す。同じ種類（失敗は操作ごと）は最新の 1 件を表示し、別の種類や操作の通知は同時に表示できる。文書を切り替えたら、その文書の通知を消す。文書の保存が成功したら保存エラーと外部ツールの警告を消し、PDF の出力をやり直したら前回の出力通知を消す。前の文書の PDF 出力は通知を出さない。
- 読み上げは情報・警告が `aria-live="polite"`、エラーが `aria-live="assertive"`。表示時のフォーカスはその場に残す。読み上げやキーボード操作の途中で消えないよう、トーストは時間で消さず、ステータスバーと、開いている編集パネル（数式・`RawTypst`・図）を合わせた実際の高さを基準にその上に表示する。パネルのボタンに通知が重なって押せなくならないためである（開発リポジトリ#545）。閉じるボタンには Tab で移動できる。リスト内で Tab がインデントになる場合も、F8 で通知の先頭の閉じるボタンに移動できる。通知が無いとき、IME 変換中、ダイアログ・コマンドパレット・数式編集部品を開いている間は F8 を処理しない。Enter・Space・Escape で選んだ通知を閉じる。閉じたら隣の閉じるボタンに移り、最後の 1 件なら通知の外で直前にフォーカスしていた要素、そこに戻れなければ本文に戻す。

### 5.5 開発版と本番版（開発リポジトリ#318）

UI の調整のため、開発版では実装前の項目（未実装のメニューなど）を画面に出す。本番版には出さない（iwnevaf 決定 / 2026-11-21 / 会話）。

- **ビルド時に決め、本番ビルドには入れない。** Platform API で実行時に判定して隠す案は採らない。開発版か本番版かはシェルごとの実行環境の違いではなくビルドの属性で、実行時の判定では本番の成果物に定義が残るためである。
- **判定:** `apps/*` の Vite の設定が、ビルド時の定数 `__TEPST_DEV_BUILD__` と `__TEPST_BUILD_ID__` を `define` で置き換える（`scripts/dev-build.ts`）。開発サーバー（`pnpm dev:*`）だけが `__TEPST_DEV_BUILD__ = true`。配布するビルド（アルファ版を含む）はすべて `false`。本番ビルドの検査のためだけに、環境変数 `TEPST_DEV_BUILD=1` でビルドを開発版にできる（配布の手順では使わない）。`__TEPST_BUILD_ID__` は `crates/tepst-render/build.rs` と同じ規則（`TEPST_BUILD_ID` または Git コミットハッシュ先頭 8 桁＋追跡済みファイルの変更があれば `-dirty`、取得できなければ `null`）で求める。
- **読む場所:** 定数は各 `apps/*` の入口（`main.ts`）だけが読み、`createAppApi(platform, engine, { placeholderActions, appBuildId })` に渡す（`appBuildId` も `__TEPST_DEV_BUILD__` のときだけ渡し、本番ビルドでは `undefined` にする）。`app-core` はビルドの種類を自分では判定せず、`packages/app` は定数を見ない。引数で渡すので、テストで両方を確かめられる。
- **未実装の項目の置き場所:** 値の一覧は `packages/app-core/src/dev-placeholders.ts`（`@tepst/app-core/dev-placeholders`）、型 `PlaceholderAction` は `placeholder-action.ts`（型だけなので、どこから import してもよい）。値の一覧は `app-core` の入口（`index.ts`）からは再公開せず、各 `apps/*` の入口（`main.ts`）だけが import する。他からの import は ESLint の `no-restricted-imports`（`eslint.config.js`。`packages/*` と `apps/*` の入口以外が対象。`app-core` のテストだけは例外）が止める（開発リポジトリ#318 のレビュー）。入口が `__TEPST_DEV_BUILD__ ? DEV_PLACEHOLDER_ACTIONS : []` と書くので、定数が `false` のビルドでは、一覧と ID が取り除かれる（`app-core` は `sideEffects: false`）。ID の接頭辞は `dev.placeholder.`（`DEV_PLACEHOLDER_PREFIX` が正本で、検査のスクリプトも同じ定数を読む）。実装したら一覧から外して `ActionArgsById` に移す。
- **画面からの見え方:** `AppApi.placeholderActions` が登録した項目を返す（本番版は空）。各項目はメニューの差し込み口（`PlaceholderAction.menu`）を持ち、メニューの構成に入る（§5.6）。押すと `AppApi.runPlaceholder(id)` が、§5.4 の通知に警告の種類 `notImplemented`（項目の表示名を持つ）を足して出す（開発リポジトリ#319）。処理（`run`）を持つ項目（デバッグ。§5.6・開発リポジトリ#322）は、その処理を実行する。処理には app-core が `DevActionContext`（シェルの種類・アプリの版・開発者向けの通知・エンジンへの問い合わせ）を渡し、投げた値は操作の失敗（`devAction`）として通知する。処理も `dev-placeholders.ts` に置くので、本番ビルドには入らない。登録されていない ID（本番版ではすべて）では何もしない。`run`・`describe` は本物の Action の ID だけを受け取り、未実装の項目を含まない。項目の名前は `PlaceholderAction.label` をそのまま渡し（i18n を通さない）、「「{label}」は未実装です」の定型文だけを文言の表（`notification.notImplemented`）に置く（項目の名前を含まないので、本番の文言の表に入ってよい。`dev.placeholder.*` のキーは置かない）。押せる/押せないの区別（`canRun`）は未実装かどうかと独立で、未実装だからといって押せなくしない。
- **表示名は i18n に入れない（エージェント決定 / 2026-11-21 / PR 開発リポジトリ#324）:** 未実装の項目の表示名（`PlaceholderAction.label`）は、`dev-placeholders.ts` の中の文字列リテラルにする。開発者向けで翻訳が要らず、一覧と一緒に本番の JS から取り除かれるためである。`packages/app/src/i18n` の文言の表（ja・en）は本番の JS に必ず入るので、`dev.placeholder.*` の表示名を入れない（`i18n.test.ts` が確かめる）。代替案: (a) 開発版だけ読み込む文言のカタログを入口で足す — 仕組みが増え、`vue-i18n` のメッセージの差し込みが要るので採らなかった。(b) 文言の表に入れて検査の対象から外す — 本番に未実装のメニュー名が残るので、Issue の目的に反するため採らなかった。
- **検査:** `pnpm check:release-bundle` が、Tauri 版と Electron 版（renderer）の Vite のビルドを本番と開発（`TEPST_DEV_BUILD=1`）の 2 通りずつ行い、本番の成果物に `dev.placeholder.` が含まれず、開発版には含まれることを確かめる（Rust・WASM は要らない。Web 版は `build:wasm` が要るので対象外で、設定は同じ `devBuildDefine`）。`verify:local` の工程 `release-bundle` として、次のファイルを変えたときと、全部を実行するときに自動で実行する（開発リポジトリ#327。条件の正本は `scripts/verify-scope.ts` の `isReleaseBundleInput`。08 §5.3）: `packages/app-core/src/dev-placeholders.ts`・`placeholder-action.ts`・`packages/app-core/package.json`、`apps/*/vite.config.ts`・`electron.vite.config.ts`・`apps/*/src/main.ts`（Electron は `src/renderer/main.ts`）、`scripts/dev-build.ts`・`verify-release-bundle.ts`、`eslint.config.js`（`DEV_PLACEHOLDERS`）。限界: 取り込み方に関わるファイルだけを見るので、他のファイル（メニュー・文言の表など）に目印の文字列 `dev.placeholder.` を書いた変更では実行しない（文言の表は `i18n.test.ts` が見る。それ以外は `main` の全部の検証で分かる）。環境変数 `TEPST_DEV_BUILD=1` が残ったままの配布用のビルドは、`devBuildDefine` が警告を出す（検査のスクリプトは `TEPST_BUNDLE_CHECK=1` を渡して警告を止める）。

### 5.6 メニュー（開発リポジトリ#319）

メニューの内容は iwnevaf 決定 / 2026-11-21 / 会話（開発リポジトリ#319 のコメント）。

- **構成の置き場所:** `packages/app-core/src/menu.ts` が、トップレベルのメニュー・項目・区切り・サブメニュー・並びを持つ。項目はコマンドパレット・ツールバーと同じ Action を指し、コマンドパレットに出る Action はすべてメニューにもある（テストで確かめる）。`AppApi.menu` が構成を返し、OS のメニューバー（開発リポジトリ#138）と画面内のメニューが共有する。押せるか（`canRun`）・チェックの状態（`pressed`）・ショートカット（`shortcut`）は、項目ごとに `describe` で取る。
- **トップレベル:** ファイル / 編集 / 挿入 / 書式 / 表示 / ヘルプ。開発版だけデバッグがある。書式は、文字・段落・リスト・揃えのサブメニューにまとめる。最近使ったファイルはファイルのサブメニューで、ファイル名を並べ、選ぶと `file.openRecent` を実行する。
- **未実装の項目:** `menu.ts` には書かず、差し込み口（`slot`）の名前だけを置く。項目は `dev-placeholders.ts` が差し込み口を指定して持ち（§5.5）、`buildMenu` が差し込み口の位置に入れる。同じ差し込み口で同じ `submenu` の名前を持つ項目は、1 つのサブメニューにまとめる（開発リポジトリ#382 で表の Action を実装するまでの挿入の「表」がそうだった）。差し込み口 `debug` はメニューバーの直下で、デバッグのメニューになる。本番版は未実装の項目を渡さないので、差し込み口は消え、前後の余った区切りと、中身の無くなったメニュー（デバッグ）も出さない。ヘルプメニューは本番版でも `help.about`（バージョン情報）を含むため表示する。差し込み口の名前には未実装の項目の ID や表示名を含めない（本番ビルドに入るため）。実装したら、項目を `dev-placeholders.ts` から外し、`menu.ts` の差し込み口の位置に Action として置く。
- **使っていない画像を削除…（開発リポジトリ#503）:** `file.removeUnusedImages` は、ファイルのメニューの名前を付けて保存の後ろに置き、コマンドパレットにも出す（ツールバーには置かない）。確認のダイアログ（`RemoveUnusedImagesDialog.vue`。`DiscardDialog.vue` が手本）は、対象の枚数と合計の容量（`format-bytes.ts`。B・KiB・MiB）を出し、「削除」で `file.confirmRemoveUnusedImages`（パレットには出さない内部の Action）を実行する。§2.1 の「使っていない画像の削除」。
- **同じ名前で PDF に出力（開発リポジトリ#556）:** `file.exportSameNamePdf` は、ファイルのメニューの「PDF に出力」（`file.exportPdf`。名前を付けて出力する）の前に置き、コマンドパレットにも出す（ツールバーには置かない）。確認のダイアログの「上書き」「別名で出力…」（`file.overwriteSameNamePdf`・`file.exportConflictingPdfAs`）は、パレットには出さない内部の Action である。§2.1 の「同じ名前で PDF を出力」。
- **画像…（開発リポジトリ#492）:** `insert.image`（§5.1 の「画像の挿入」）は、挿入メニューの表のサブメニューの後ろ、差し込み口 `insert.objects` の位置に置く（未実装の項目だった `dev.placeholder.insert.image` を外して移した。差し込み口には脚注が残る）。
- **デバッグのメニュー（開発リポジトリ#322）:** UI の調整と、層をまたぐ配線の確認に使う。本番版には出さない。項目は `dev-placeholders.ts` に、処理（`PlaceholderAction.run`）を持つ開発版だけの項目として置く（§5.5）。
  - **トーストの見本（情報・警告・エラー）:** 開発者向けの文言（翻訳しない）で通知 `devMessage` を出す。`devMessage` は重大度ごとに最新の 1 件を出すので、3 つを並べて見られる。
  - **疎通の確認（ping）:** シェルの種類・アプリの版とビルド識別子・実行中のエンジンの版とビルド識別子・応答の時間を通知する。`EngineApi.engineVersion()`（03 §5、開発リポジトリ#392・開発リポジトリ#397）でエンジンに 1 往復問い合わせ、アプリの版とエンジンの版が違えば「アプリの版と不一致」、版が同じで両方のビルド識別子が取得できていて違えば「ビルドが不一致」、どちらかのビルド識別子が取得できていなければ「ビルド未比較」と表示する。時間には、エンジンの待ち行列（Web 版の Worker など）と初回の初期化も含まれる。問い合わせが失敗したら、操作の失敗として通知する。打ち切りの時間は設けないので、エンジンが応答しないままなら何も出ない（それ自体が疎通しないことの印になる）。（開発リポジトリ#322） では版を返す API を足さず、エンジン自身の版は表示しなかった（iwnevaf 決定 / 2026-11-24 / 会話）。（開発リポジトリ#392） で版を返す API を足して表示するようにし、（開発リポジトリ#397） でビルドの識別子も比べるようにした。
  - **意図的なエラー:** `TepstError`（コード `IO`）を投げ、app-core の失敗の通知（`operationFailed`、操作 `devAction`）からトーストまでの経路を確かめる。既定の `INTERNAL` に落ちず、投げたコードの文言が出ることで、コードの対応も確かめられる。バインディングの中（Rust）から投げる経路は確かめない（エンジンにエラーを起こす API が無いため）。
- **数式を編集…:** `math.openEditor` で、選んでいる式の編集部品を開く（式を選んで Enter と同じ。`StructuredEditor.openSelectedMath`）。式を選んでいるときだけ押せ、編集中・ダイアログ中は押せない。既存の `math.edit` は編集部品の入力を受け取る Action で、引数が要り、メニューからは実行できないので分けた（iwnevaf 決定 / 2026-11-24 / 会話、PR 開発リポジトリ#390 のレビュー）。数式の切り替え（`edit.toggleMathDisplay`）も、数式を選んでいるときだけ押せる。
- **図を編集…・キャプションを追加（開発リポジトリ#494）:** 編集メニューの `rawTypst.openEditor` の後ろに `figure.openEditor` と `figure.addCaption` を置く（§4.3.1 の「図の編集パネル」）。図そのものか、キャプションの中に選択があるときだけ押せる。キャプションを追加は、キャプションの無い図だけで押せ、図の編集パネルを開いている間も押せる（確定して閉じてから足す）。
- **画面内のメニュー:** `packages/app` の `MainMenuBar.vue` が `AppApi.describeMenu` の表示データを受け、ショートカットを画面用の表記（`shortcut.ts`）に整えて `packages/ui` の `TepstMenuBar` に渡す。ツールバーの上に置く。Web 版は OS のメニューを使えないので常に出す（01 §3.3）。デスクトップのメニューは OS のメニューバーに出す（01 Q-09）ので、本番版では出さず、開発版だけ UI の調整のために出す（`AppApi.showsInScreenMenu`）。app-core はビルドの種類を自分では判定しないので、入口が未実装の項目を渡したか（開発版の入口だけが渡す。§5.5）で開発版と見なす。
  - **ARIA と構成（開発リポジトリ#473）:** トップレベルは横方向の `role="menubar"`（`aria-orientation="horizontal"`・`aria-label`）、各メニューは `role="menuitem"`・`aria-haspopup="menu"`・`aria-expanded` を持ち、roving tabindex（`0` / `-1`）で管理する。開いたメニューとサブメニューは `role="menu"`（`aria-label`・`tabindex="-1"`）、項目は `menuitem` または `menuitemcheckbox`（`aria-checked`）、区切りは `separator`、実行できない項目は `aria-disabled="true"`（矢印移動のフォーカス対象には含め、読み上げ可能にしたうえで実行と展開だけを抑止する。項目が無いメニューでは `role="menu"` 本体にフォーカスする）とする。サブメニューの項目は `aria-haspopup="menu"`・`aria-expanded` を持ち、フォーカスしただけでは開かない。
  - **キー操作（開発リポジトリ#473）:** WAI-ARIA APG の Menubar パターンに沿い、トップレベルでは左右矢印（循環）・Home・End で項目を移り、Enter・Space・下矢印でメニューを開いて最初の項目へ、上矢印で最後の項目へ移る（クリックで開いた場合は `role="menu"` 本体にフォーカスし、開いたまま別のトップレベルへポインターを移すと切り替わる。既に開いているトップレベルから Enter・Space・上下矢印を押した場合も項目へ移る）。メニュー内では上下矢印（循環）・Home・End で無効項目を含む各項目を移り、Enter・Space で有効項目を実行（サブメニューなら開いて最初の項目へ、ホバー等で既に開いている場合も中へ移る）する。右矢印（RTL では左）はサブメニューを開き（既に開いている場合も中へ移り）、それ以外の項目では次のトップレベルメニューへ切り替える。左矢印（RTL では右）はサブメニューを閉じて親項目へ戻り、トップレベルのメニューでは前のトップレベルメニューへ切り替える。Esc はサブメニューだけを閉じて親項目へ戻し、トップレベルでは閉じて §5.1 の本文フォーカス復帰と整合させる。Tab / Shift+Tab は開いているメニューをすべて閉じてメニューバーの前後へ移動し、本文へ引き戻さない。Action がダイアログや数式・`RawTypst` の編集部品を開いた場合はそちらへフォーカスを渡し、本文の選択と IME 変換中の扱いは §5.1 に従う。先頭文字による項目の移動は日本語のラベルやショートカットの入力と紛らわしいため実装しない（エージェント決定 / 2026-11-30 / 開発リポジトリ#473）。
- **共通の表示と選択（開発リポジトリ#472）:** `AppRoot.vue` は i18n が反映した言語と `AppState` の変化を監視し、初回とその後の更新で `AppApi.updateNativeMenu` を呼ぶ。画面内と OS のメニューは同じ `describeMenu` の処理で、構成に翻訳、Action の表示状態、最近使ったファイルの名前を加える。履歴が空なら、翻訳済みの無効な項目を表示する。app-core は前回と同じ表示データを再送しない。選択はどちらも `AppApi.selectMenuItem` に入り、現在の構成の Action は `run`、開発版の項目は `runPlaceholder`、現在の履歴は `run('file.openRecent', id)` で扱う。実行時にも Action の `canRun` が適用され、未知の ID、メニューに配置されなかった開発用項目の ID、履歴から消えた ID は無視する。app-core は `dispose` で OS メニューの購読を解除し（§2.3）、シェルで解除に失敗してもエディタやエンジンの破棄を続け、以降の選択通知を無視する。
- **ショートカット:** 表示は `ActionInfo.shortcut` を使う（正本と一覧は §5.7）。未実装の項目にはショートカットを付けない。
- **編集記号（開発リポジトリ#377）:** 「表示 → 編集記号」またはツールバーの `¶` で切り替える。既定は非表示で、選択した状態はアプリを閉じるまで保つ。段落末は `¶`、段落内の明示的な改行は `↵`、数式は太さ 2px の枠で示す（枠の太さはトークン `--tepst-sys-editing-mark-frame-width`。表の罫線の太さとは別にする。iwnevaf 決定 / 2026-12-01 / 会話、開発リポジトリ#500）。枠にも場所を取らせて、隣の文字・句読点や上下の行の数式と重ならないようにする。枠の分だけ、数式の左右の幅と、高い式がある行の高さが増える。低い式では、式の中の行送りから枠の分を引き、行の高さを変えない。数式の選択枠は、この枠の外側に描く。半角・全角の空白には記号を表示しない（iwnevaf 決定 / 2026-11-28 / 会話）。記号と枠はライト・ダークの両方で控えめな灰色にする。段落末の別行数式では、同じ行に表示する句読点も含めた式の直後に `¶` を出す。同じ段落に続きがあれば、その続きの末尾に出す。記号は ProseMirror の Decoration で描画し、保存やコピーには含めない。
  - **本文の DOM とキャレット（開発リポジトリ#468）:** 段落末の `¶` は、要素を置かず、段落（末尾が数式などの atom なら atom）に付けたクラスの疑似要素で描く。段落末に要素（widget）を置くと、キャレットが要素の後ろに入り、そこで始めた変換のテキストを ProseMirror の再描画が取り除く。そのため変換が途中で終わり、文字が重複し、左キー・Backspace が効かなくなった。`<br>` には疑似要素を描けないので、`↵` だけは widget を使い、キャレットが記号の前に入るように `side` を正にする。幅 0 の `inline-block` にするのは、箱が無いと、空行で End キーが次の行の末尾へ飛ぶためである（Electron の Chromium で確認）。
- **カーソルがある段落（開発リポジトリ#378）:** 別行数式は段落の中に置く（[ADR-0011](adr/0011-display-math-in-paragraph.md)）ので、行間の差だけでは、別行数式の前後の文が同じ段落か分かりにくい。そこで、選択の先端（範囲を選んでいれば動かしている側の端）がある段落に、本文にフォーカスがある間だけ薄い背景色を付ける。別行数式とその前後の文が同じ段落なら一続きの範囲に、段落が切り替われば別の範囲に見える。カーソルを別の段落へ移すと追従する。対象は段落だけで、見出し・表題・コードブロックと、ブロックの選択（図・RawTypst など）・セルの範囲の選択では付けない。段落の中の数式を選んだときは、その段落に付ける。編集記号と違い切り替えは無く、常に表示する。色はトークン `--tepst-sys-current-paragraph-background`（主色を 7% に薄めたもの。ライト・ダークで配色に従う）で、余白を変えずに背景だけを左右に少し広げる（エージェント決定 / 2026-12-02 / PR 開発リポジトリ#520）。数式の編集パネルを操作している間（本文のフォーカスが外れている間）も、選択した式の枠と同じく残す。ProseMirror の Decoration（クラス `tepst-current-paragraph`。`current-paragraph.ts`）で描き、保存やコピーには含めない。

### 5.7 キーボードショートカット（開発リポジトリ#195・開発リポジトリ#235・開発リポジトリ#258・開発リポジトリ#307）

- **正本（`packages/app-core/src/shortcuts.ts`）:** `ActionId` ごとに `defaultShortcut`・`webShortcut`・`aliases`・`customizable`・`scope`・`suppressDefaultOnWeb`・`allowRepeat` を `SHORTCUT_DEFINITIONS` として定義する。`createAppApi` は環境（`tauri`・`electron`・`web`）向けに解決した `AppApi.shortcuts` を公開し、`AppApi.describe` も同じ正本から `shortcut` と `shouldSuppressShortcutDefault` を返す。
- **反応する範囲（`scope`）:**
  - `global`: ダイアログや入力欄の中でも反応を試み、実行可否は `canRun` に従う（`view.openCommandPalette`）。
  - `app`: ダイアログ・コマンドパレット・本文以外の入力欄の中では実行しない（ファイル操作・設定・表示・文書設定・ヘルプ）。Web では `file.open`（`Mod-o`）・`file.save`（`Mod-s`）・エディタのズーム（`view.zoomIn`・`view.zoomOut`・`view.zoomReset`）だけ入力欄やダイアログの中でも `preventDefault()` する。
  - `editor`: エディタ本文（`.ProseMirror`）内にフォーカスがあり、ダイアログとコマンドパレットが開いていないときだけ実行する（`edit.*`・`insert.*`・`math.openEditor`）。数式パネルやダイアログの入力欄では実行も `preventDefault()` もしないため、入力欄標準の Undo 等を妨げない。
  - `editor-native`: ProseMirror が文字入力に近いキーとして処理し、アプリ全体のリスナーは処理しない（`edit.setHardBreak` の `Shift-Enter`）。
- **画面の照合（`packages/app/src/shortcut.ts`・`MainScreen.vue`）:**
  - `isImeKeyboardEvent`（`isComposing`・`key === 'Process'`・`key === 'Unidentified'`・`keyCode === 229`）と PC の `AltGraph` 記号入力（`ctrlKey && altKey` かつ `AltGraph` 状態で通常のショートカットキー以外の文字に変化した入力）・修飾キー単体の押下は無視する。
  - ProseMirror が既定の動作を止めるキー（Ctrl（macOS では ⌘）だけを押した B・I・Y・Z。contenteditable の既定の太字・斜体・Undo・Redo を止める `captureKeyDown`）は、エディタ（`structured-editor.ts` の `keydown`）が ProseMirror に渡さず、既定の動作も止めずに、アプリ全体のリスナーへ通す。ProseMirror が止めると、アプリ全体のリスナーはほかが扱ったキー（`defaultPrevented`）として何もしないので、`edit.toggleBold`・`edit.toggleItalic`・`edit.undo`・`edit.redo`（`Mod-y`）が効かなかったためである（開発リポジトリ#436）。どのキーマップもこれらのキーを扱わない。アプリが扱わなかったときのブラウザの既定の書式（`beforeinput` の `format*`）はエディタが止め、Undo・Redo（`historyUndo`・`historyRedo`）は従来どおり DocStore の履歴で行う。単体テストでこの経路を確かめるときは、実際のキーと同じく `keyCode` を付ける（ProseMirror は `keyCode` で見るため）。修飾キーの条件は ProseMirror と同じく、PC で Ctrl だけ、macOS で ⌘ だけにする（macOS の Ctrl だけの B などは、ProseMirror が Emacs 風のカーソルの移動に使うので渡す。エージェント決定 / 2026-11-28 / PR 開発リポジトリ#457）。
  - `eventToShortcut` は `event.key` の ASCII 英数字・`,`・`Enter`・`F1`〜`F12` を優先して配列差（Dvorak 等）に対応し、Shift+数字の記号（`*`・`(` 等）や macOS Option 修飾文字（`µ`・`Dead`・`¡` 等）は `event.code` と `event.keyCode` から元のキーへ戻す。

| Action | 既定（Tauri / Electron） | Web での扱い | 変更可 | scope | 備考 |
|---|---|---|---|---|---|
| `file.new` | `Mod-n` | `Mod-Shift-F2` | ○ | `app` | Web はブラウザが `Mod-n` を予約 |
| `file.open` | `Mod-o` | `Mod-o`（抑止のみ） | ○ | `app` | Web Phase 2 まで実行不可・既定抑止 |
| `file.save` | `Mod-s` | `Mod-s`（抑止のみ） | ○ | `app` | Web Phase 2 まで実行不可・既定抑止 |
| `file.saveAs` | `Mod-Shift-s` | `Mod-Shift-s` | ○ | `app` | 取り消し線を `Mod-Shift-x` へ移し衝突解消 |
| `file.close` | `Mod-w` | 未割当 | ○ | `app` | Web はブラウザが `Mod-w` を予約 |
| `file.exportPdf` | `Mod-Alt-e` | `Mod-Alt-e` | ○ | `app` | `Mod-p` は印刷、`Mod-Shift-e` は IBus 絵文字入力と衝突 |
| `file.exportSameNamePdf` | `Mod-Alt-Shift-e` | 未割当 | ○ | `app` | （開発リポジトリ#556）。Web は Phase 1 では実行できない（`capabilities.sameNamePdf`）。`Mod-Shift-e` は IBus 絵文字入力と衝突 |
| `edit.undo` | `Mod-z` | `Mod-z` | ○ | `editor` | 長押し連続実行を許可 |
| `edit.redo` | `Mod-Shift-z` | `Mod-Shift-z` | ○ | `editor` | PC（Windows・Linux）のみ `Mod-y` も別名で受付 |
| `edit.toggleBold` | `Mod-b` | `Mod-b` | ○ | `editor` | |
| `edit.toggleItalic` | `Mod-i` | `Mod-i` | ○ | `editor` | |
| `edit.toggleUnderline` | `Mod-u` | `Mod-u` | ○ | `editor` | |
| `edit.toggleStrike` | `Mod-Shift-x` | `Mod-Shift-x` | ○ | `editor` | |
| `edit.toggleCode` | `Mod-e` | `Mod-e` | ○ | `editor` | |
| `edit.openLinkDialog` | `Mod-k` | `Mod-k` | ○ | `editor` | |
| `edit.setParagraph` | `Mod-Alt-0` | `Mod-Alt-0` | ○ | `editor` | `Mod-0` はズーム初期化（開発リポジトリ#137）に予約 |
| `edit.toggleTitle` | `Mod-Alt-t` | `Mod-Alt-t` | ○ | `editor` | iwnevaf 決定 / 2026-12-01 / 会話、（開発リポジトリ#482）。`Mod-t` はブラウザの新しいタブと衝突。Linux の一部のデスクトップ環境は `Ctrl+Alt+T` を端末の起動に使い、その環境では届かない（メニューなどで操作する） |
| `edit.toggleHeading1`〜`3` | `Mod-Alt-1`〜`3` | `Mod-Alt-1`〜`3` | ○ | `editor` | `Mod-1`〜`9` はブラウザのタブ切り替えと衝突 |
| `edit.toggleOrderedList` | `Mod-Shift-7` | `Mod-Shift-7` | ○ | `editor` | |
| `edit.toggleBulletList` | `Mod-Shift-8` | `Mod-Shift-8` | ○ | `editor` | |
| `edit.toggleBlockquote` | `Mod-Shift-b` | `Mod-Shift-b` | ○ | `editor` | |
| `edit.toggleCodeBlock` | `Mod-Alt-c` | `Mod-Alt-c` | ○ | `editor` | `Mod-Shift-c` は DevTools と衝突 |
| `table.addRowAfter` | `Mod-Enter` | `Mod-Enter` | ○ | `editor` | 表の中だけ（表の外では実行できない）。セルの中のコードブロックでは、コードブロックを抜ける規則が、セルの中で選んだ `RawTypst`・図では後ろに段落を作る規則が先に当たる（§4.7.8） |
| `edit.setHardBreak` | `Shift-Enter` | `Shift-Enter` | × | `editor-native` | ProseMirror で処理 |
| `insert.inlineMath` | `Mod-Alt-m` | `Mod-Alt-m` | ○ | `editor` | `Mod-m` は macOS ウィンドウ最小化と衝突 |
| `insert.displayMath` | `Mod-Alt-Shift-m` | `Mod-Alt-Shift-m` | ○ | `editor` | `Mod-Shift-m` はブラウザのレスポンシブモード等と衝突 |
| `view.togglePreview` | `Mod-Alt-p` | `Mod-Alt-p` | ○ | `app` | `Mod-\` は JIS 配列差、`Mod-Shift-v` は貼付と衝突 |
| `view.zoomIn` | `Mod-+` | `Mod-+`（抑止） | ○ | `app` | 長押し連続実行を許可。別名で `Mod-=`・`Mod-Shift-+` も受け付ける。Web ではダイアログ・入力欄内でも既定のズームを抑止 |
| `view.zoomOut` | `Mod--` | `Mod--`（抑止） | ○ | `app` | 長押し連続実行を許可。Web ではダイアログ・入力欄内でも既定のズームを抑止 |
| `view.zoomReset` | `Mod-0` | `Mod-0`（抑止） | ○ | `app` | Web ではダイアログ・入力欄内でも既定のズームを抑止 |
| `view.openSettings` | `Mod-,` | `Mod-,` | ○ | `app` | デスクトップ標準に準拠 |
| `view.openCommandPalette` | `Mod-Shift-p` | `Mod-Shift-p` | ○ | `global` | |

- **未割り当ての Action:** `edit.unsetLink`（リンク内でメニューまたはコマンドパレットから解除）・`edit.insertHorizontalRule`（入力規則 `---` あり）・`edit.insertPageBreak`（`Mod-Enter` をコードブロック脱出・数式確定・`RawTypst` 脱出・表の行追加（`table.addRowAfter`）のために空ける）・`edit.alignLeft/Center/Right/Justify/Default`（`Mod-Shift-r` はブラウザ強制再読込、`Mod-Shift-j` は DevTools と衝突するため揃えて未割当）・`edit.toggleMathDisplay`・`insert.rawTypst`・`insert.image`・`math.openEditor`・`rawTypst.openEditor`（ブロック選択中の `Enter` あり）・`figure.openEditor`（図の選択中の `Enter` あり）・`figure.addCaption`・`format.openDocumentSettings`・`view.toggleEditingMarks`・`help.about`・表の Action（`insert.table`・`table.addRowAfter` を除く `table.*`。割り当てない理由は §4.7.8）は `customizable: true` として未割り当てで登録する。引数付き Action・ダイアログ内専用 Action・内部 Action（`file.openRecent`・`file.confirmDiscard`・`file.overwriteSameNamePdf`・`file.exportConflictingPdfAs`・`notification.dismiss`・`edit.setLink`・`format.updateDocumentSettings`・`format.applyAppDocumentSettings`・`math.edit`・`math.commit`・`math.cancel`・`rawTypst.edit`・`rawTypst.commit`・`rawTypst.cancel`・`figure.edit`・`figure.commit`・`figure.cancel`・`view.updatePreferences`・`view.setSplitRatio`・`view.closeCommandPalette`・`view.closeDialog`・`view.setWindowTitle`）は `customizable: false`・未割り当てとする。
- **ProseMirror 残留キーと UI 局所キー:** `Enter`・`Backspace`・`Delete`・`Mod-Delete`・`Mod-Enter`（コードブロック・選択中の `RawTypst` と図の脱出。それ以外では `table.addRowAfter` がアプリのリスナーで受ける）・矢印・`Tab`・`Shift-Tab`・`Shift-Enter`・`Mod-a` は ProseMirror が処理する。この通す条件の `Mod-Enter` は editor-core に固定で書いてあるので、ユーザーがキーの割り当てを替えられるようにする（開発リポジトリ#135）ときは、editor-core の判定も割り当てに合わせる（ProseMirror は割り当てたキーに関わらず Enter を止める）。`F8`（通知フォーカス）・ダイアログ内の `Esc`/`Enter`・数式や `RawTypst` の編集部品内の `Mod-Enter`/`Esc`・図の編集パネル内の `Enter`（% の欄）/`Mod-Enter`/`Esc`・分割仕切りの矢印/`Home`/`End` は各 UI 部品が局所的に処理する。
- **衝突と予約の扱い:** OS・ブラウザの標準操作（`Mod-a/c/v/x/f/g/h/q`、macOS の `⌘Y`・`⌘M`・`⇧⌘3/4/5`、Linux IBus の `Ctrl+Shift+E`/`U`、Web の `Mod-n/w/t/r/l/1..9/Shift-r/Shift-j/Shift-v`）と重複させない（ズーム用の `Mod-0`・`Mod-+`・`Mod--` は 開発リポジトリ#137 で割り当てた）。PC 限定の `Mod-y` は、macOS で Safari 等の「履歴」と重なるため `style: 'pc'` で限定している。

### 5.8 本文のコンテキストメニュー（開発リポジトリ#305）

- 本文の右クリック、メニューキー、Shift+F10 で開く。右クリックでは、文字範囲やセルの矩形の内側、選択済みの数式・`RawTypst`・図を押した場合は選択を保つ。選択外を押した場合はクリック先にカーソルを移す。クリック先が数式や `RawTypst`、図の画像ならそのノードを選択する（キャプションの中ならカーソルを置く）。キーで開いたときは選択を保ち、現在の選択位置に出す。本文以外の入力欄、ダイアログ・コマンドパレット・数式や `RawTypst`・図の編集中、IME の変換中には独自メニューを開かない。
- 項目は、選択中の数式の編集と行内・別行の切り替え、選択中の `RawTypst` の編集（`rawTypst.openEditor`）、選択中の図（図そのものかキャプションの中）の編集とキャプションの追加（`figure.openEditor`・`figure.addCaption`。開発リポジトリ#494）、表の編集（§4.7.8）、文字範囲の書式とリンクの設定、リンクの解除、表の挿入、元に戻す・やり直すの順で、対象に当てはまるものを並べる。表の操作は正式な Action が登録されたものを表示する。切り取り・コピー・貼り付けは標準のキーで行う。独自メニューを開いた箇所ではブラウザ・WebView の標準メニューが置き換わる。
- 項目を実行できるか、チェックが付くか、ショートカットの表示はメニューバーと同じく `AppApi.describe` の結果を使い、項目の選択で `AppApi.run` を呼ぶ。表示の対象だが実行できない項目は無効と分かる形で出す。メニューには読み上げ名を付け、矢印で移動し、Enter または Space で実行できる。Esc・Tab・メニュー外のクリックで閉じられる。閉じたら本文にフォーカスを戻し、ダイアログや数式の編集部品に移った場合はそのフォーカスを保つ。

## 6. 日本語入力（IME）

- 変換中（`compositionstart`〜`compositionend`）は文書変更の通知とプレビュー更新を止める。
- 実装（開発リポジトリ#111、`packages/editor-core` の `createChangeScheduler`）: 変換中の判定は `view.composing` と、composition のイベントから持つ印の両方で行う（両方が変換中のときだけ変換中とする）。変換中の変更は保留し、`compositionend` から debounce して流す。タイマーより先に次の `compositionstart` が来たら、その時点で前の変更を流す（§6.1 の観測 1・2）。`compositionend` が届かないときに備えて、変換中でない `input`・`keydown`（`isComposing=false` で、`key` が `Process`・`Unidentified` でない）と `blur` を受けたら印を下ろす（観測 4）。`Unidentified` を除くのは、Android の Chrome が IME の打鍵を `isComposing=false`・`key=Unidentified` で出すことがあるためである（Android での動きは未確認。開発リポジトリ#148）。印を誤って下ろしても（変換を残したままの `blur` など）、変換が続いていれば次の `compositionupdate` で印を立て直す。Ctrl+Z と `beforeinput` の `historyUndo`・`historyRedo` も同じ判定で変換中かを決める。変換中の Ctrl+Z は IME に任せ、DocStore の Undo を呼ばない。`historyUndo`・`historyRedo` はブラウザの既定の Undo を常に止める（prosemirror-history を使わないので、ブラウザの編集の履歴は ProseMirror の状態と合わない）。外から文書が替わってエディタの内容を作り直したら、変換中で流せなかった変更は捨てる。エディタの中に独自の入力欄を持つ NodeView（数式・`RawTypst` の編集など）を作るときは、その入力欄の `beforeinput` を `stopEvent` で止める。止めないと、入力欄の中の「元に戻す」が DocStore の Undo になる。
- WebView2 / Chromium / Firefox / Safari で、変換中の Undo・確定時の重複入力・候補ウィンドウの位置を E2E と手動で確認する（[08](08_testing.md)）。

### 6.1 試作 S2 の結果（ブラウザでの自動・手動の確認）

試作は開発リポジトリの `prototypes/s2-ime/`（Vue 3.5.44 + Tiptap 3.32.1（StarterKit）、prosemirror-view 1.42.8、prosemirror-history 1.5.1）。手動での確認の手順もその README にある。2026-10-30 時点（開発リポジトリ#31）。

**手動で確かめた範囲（実際の日本語 IME）**: Windows 11 / Google Chrome で iwnevaf が確認した（2026-10-30、根拠: 開発リポジトリ#31 のコメント）。使った IME の種類の記録は無い。

| 確認（Windows 11 / Chrome） | 結果 |
|---|---|
| 確定時の重複入力 | ○（Enter での確定時に余計な文字の混入や重複なし） |
| 変換中の別箇所クリック・変換中の Undo | ○（どちらも未確定の文字列が確定される。日本語入力として想定される挙動で、CDP の模擬で見られた `composing=true` が残る問題は起きなかった） |
| 候補ウィンドウの位置 | ○（折り返しの部分を含め、怪しい挙動なし） |

**追加の手動確認（2026-11-02、根拠: 開発リポジトリ#56 のコメント）**: Windows の Edge と Firefox で、Google 日本語入力と Microsoft IME を使い、問題が無いことを iwnevaf が確認した。

**Linux の手動確認（2026-11-02、根拠: 開発リポジトリ#56 のコメント）**: 開発リポジトリの `prototypes/s2-ime/README.md` の手動確認を、CachyOS / KDE / Wayland と fcitx5 5.1.23 + fcitx5-mozc-ut 3.34.6345 で行い、iwnevaf が確認した。ただし 3-6 の Windows の表示スケールの記録は対象外である。

| シェル | 版 | 起動フラグ | 結果 |
|---|---|---|---|
| Electron | 45.2.1（製品の lockfile は 45.1.0） | なし（`--enable-wayland-ime` は不要） | ○ |
| Tauri（参考） | Tauri 2.12.5・wry 0.57.1・WebKitGTK 2.54.2 | なし | ○ |

Tauri は Linux 版の構成に含まれず、Phase 0 の条件でもない。ADR-0001 が挙げる IME の問題が今のスタックでも起きるかを見るために、iwnevaf の提案で行った。CSS の互換性、製品の画面、版の古い WebKitGTK、X11、ibus は確かめていない。Linux 版は Electron のままとした（iwnevaf 決定 / 2026-11-02 / 会話、開発リポジトリ#87）。

**Windows の Tauri の手動確認（2026-11-02、根拠: 開発リポジトリ#56 のコメント）**: 開発リポジトリの `prototypes/s2-ime/README.md` の手動確認を、Tauri のウィンドウに S2 のページを読み込んで行い、全項目で問題が無いことを iwnevaf が確認した。使った IME の種類と Windows の表示スケールの記録は無い。

**入力規則の手動確認（未実施。開発リポジトリ#186・開発リポジトリ#187）**: マークの Markdown 風の入力規則（`**太字**` など）と、ブロックの入力規則（`#` の後の空白・`1.` の後の空白・`---`・バッククォート 3 つなど）が、IME で閉じる記号を確定した直後に働くこと（Tiptap は確定後に `setTimeout` で規則を走らせる）と、その変換が DocStore の Undo の 1 段に収まることを、実際の IME で確かめる。

| シェル | 版 | 起動フラグ | 結果 |
|---|---|---|---|
| Tauri | Tauri 2.12.5・wry 0.57.1・WebView2 156.0.4314.58 | なし | ○ |

確かめたのは試作のページで、製品の画面は含まない。

**自動で確かめた範囲**: Playwright 1.64.1（Chromium 156 / Firefox 157 / WebKit 27.2）。

- IME の変換は **Chromium だけ**、CDP の `Input.imeSetComposition`（未確定の文字列を置く）と `Input.insertText`（確定する）で模擬した。Firefox・WebKit には Playwright から IME を模擬する API が無いので、確定済みの日本語の挿入（`keyboard.insertText`）と Undo だけを確かめた。
- **模擬は実際の IME と同じではない。** 確定の Enter の keydown（`keyCode=229`）、変換中の Ctrl+Z を IME が受け取るかどうか、文節の区切り直し、候補ウィンドウは再現できない。以下の結果は「ProseMirror が composition 系のイベントの典型的な流れを正しく扱えるか」の確認にとどまる。

| 確認（Chromium の CDP の模擬） | 結果 |
|---|---|
| 変換中の入力 → 確定で文字が重複しない | ○ |
| 段落の途中で確定し、続けて英数字を打つ。前後の文字・他の段落が壊れない | ○ |
| 続けて変換する（確定 → すぐ次の変換） | ○ |
| 選択範囲を変換で置き換える | ○ |
| 確定直後の Undo で変換した文字列がまとめて 1 段で消え、Redo で戻る | ○ |
| 変換の取り消し（未確定の文字列を空にする）で文字が残らない | ○（ただし下の観測 3） |
| 変換中の Ctrl+Z で ProseMirror の状態と DOM がずれない | ○（ただし下の観測 4） |
| 確定済みの日本語の挿入と Undo（Chromium / Firefox / WebKit） | ○ |

**観測したこと**:

1. 変換中も ProseMirror は `compositionupdate` ごとに transaction を作る（`meta` の `composition` が付き、`view.composing` が `true`）。**変換中の transaction も文書を変える**ので、「変換中は通知を止める」は transaction の有無ではなく `view.composing` で判定する必要がある。
2. 確定の transaction が `composing=true` のまま来ることがある（`compositionend` より前に `input` が来るため）。**`update` だけを見て通知すると、確定後の通知が出ない**。試作では変換中の `update` で保留フラグを立て、`compositionend` の後（またはタイマー発火前に次の `compositionstart` が始まった時点）で保留した通知を 1 回出す形にし、これで連続変換を含めて「変換中は通知せず、確定ごとに 1 回通知する」を満たせた。editor-core でも、変換中は保留して `compositionend` を起点に流す形が候補になる。
3. 変換を取り消した後に、見た目に変化の無い Undo の段が 1 つ残る（`undoDepth=1`。Ctrl+Z を押しても何も起きないように見える）。重大ではない。
4. CDP の模擬で変換中に `keyboard.press('Control+z')` を直接送ると、ブラウザが `beforeinput`（`inputType=historyUndo`）を出し、prosemirror-history が未確定の文字列を取り消した後に `compositionend` が届かず `view.composing` が `true` のまま残った。一方、**実際の IME（上の手動確認）では、変換中の Ctrl+Z や別箇所クリックで未確定の文字列が確定され、`composing=true` が残る現象は起きなかった**。ほかの IME で `compositionend` が届かない場合に備えて、editor-core で「変換中でない入力（`isComposing=false` の `input` など）を受け取ったら保留を解消する」ガードを入れることが候補になる。

**確認の範囲から外したもの**:

- Safari は Phase 0 の条件から外した（iwnevaf 決定 / 2026-11-02 / 会話）。
- ibus は Phase 0 の条件から外し、fcitx5 の確認で完了とする（iwnevaf 決定 / 2026-11-02 / 会話）。リリース前の確認は [08](08_testing.md) のとおり。

旧版のフロントエンドには IME 向けの対策のコードが無い（`composition` などのイベントを扱う箇所が無い）。旧版で IME の問題が起きていたかは不明。

### 6.2 製品の画面での手動確認（リリース前。開発リポジトリ#148）

[08 §2.6](08_testing.md) のチェックリストの結果である。項目の記号（A1 など）は 08 §2.6 のもの。確かめていない項目は「未確認」と書き、推測で埋めない。

| 環境 | 版・起動 | 確認者・日付 | 結果 |
|---|---|---|---|
| W: Windows 11・Tauri・Microsoft IME | — | — | 未確認 |
| L-i: Ubuntu 26.04.1・GNOME・Wayland・Electron・ibus + Mozc | `main`（01cb482）から作った AppImage。`--no-sandbox` で起動していた（開発リポジトリ#625） | iwnevaf・2026-12-11（#148 のコメント（開発リポジトリ#148）） | 下記 |
| L-f: Linux・Electron・fcitx5 + Mozc | — | — | 初期リリースの前には確かめない（iwnevaf 決定 / 2026-12-11 / 会話、開発リポジトリ#148）。試作 S2 での確認は §6.1 |

**L-i（ibus + Mozc）の結果（部分的）:** iwnevaf に依頼した確認は、図の前後、表のセルの中の Tab、数式の編集中、入力規則（`**太字**`・行頭の `#` と空白など）を確定した直後の 4 つの場面で日本語入力ができるかで、返答は 4 つとも問題なしだった。08 §2.6 の項目の条件は伝えていないので、項目としては次のとおりとする。

| 項目 | 結果 |
|---|---|
| A9（入力規則） | 部分的: 確定した直後の入力に不具合の報告は無い。規則が働くこと・Ctrl+Z の 1 段で戻ることは未確認 |
| B1（数式の入力欄の変換） | 部分的: 数式の編集中の入力に不具合の報告は無い。変換中の「変換を確定すると組版します」の表示と、確定後に組版することは未確認 |
| C1（変換中の Tab・Shift+Tab） | 未確認: 確かめたのはセルの中で Tab を使う場面の入力で、変換中に Tab・Shift+Tab を押したときにセルを移らないかは確かめていない |
| D1（図の前後の変換） | 部分的: 図の前後の段落での入力に不具合の報告は無い。キャプションの中は未確認 |
| ほかの項目 | 未確認 |

表や図とその外の内容をまとめて選べないこと（開発リポジトリ#627）が見つかったが、IME の不具合ではなく、リリースは止めない。

**まだ確かめていないもの:** W の全項目、L-i の全項目の条件どおりの確認（上の部分的な結果を含む）。スクリーンリーダーは保証の外とした（§4.4 の数式の編集部品の読み上げ。開発リポジトリ#626）。

## 7. スタイル・i18n

- 見た目は Material Design 3 に準拠する。デザイントークン（色の役割・タイポグラフィ・形・余白など）は Material Design 3 の考え方に沿って CSS 変数（`--tepst-sys-color-primary` など）で定義し、ライト/ダークを切り替えられるようにする。トークンと部品は `packages/ui` に置く（[ADR-0007](adr/0007-ui-logic-separation.md)）。
- 部品ライブラリ（Vuetify）の初期化は `packages/ui` の `createTepstUi()` が行い、Vue の Plugin として返す（`packages/app` は `app.use(createTepstUi())` するだけで、Vuetify を import しない）。デザイントークンは `packages/ui/src/tokens/` の TS が正本で、CSS 変数と Vuetify の theme の設定はそこから作る。
- 操作用のラベルは選択できない（§5.1 の「ラベルの選択」）。コピーが要る情報を出す部品には `SELECTABLE_CLASS`（`tepst-selectable`）を付ける。
- 部品ライブラリに無い部品や、Material Design から外れた表現が必要なときは、トークンを使って `packages/ui` に自前の部品を作ってよい（書き方の自由度を残す）。ツールバーのグループ（`TepstToolbarGroup`）は、Vuetify に当たる部品が無いので自前で作った（開発リポジトリ#114）。
- **操作できる要素は部品ライブラリの部品で作る**（開発リポジトリ#363）。生の `<input>` `<textarea>` `<select>` `<button>` `<dialog>` は `packages/app` にも `packages/ui` の部品の中にも書かない。許す生の HTML と、ライブラリに当たる部品が無いときの例外は [ADR-0007](adr/0007-ui-logic-separation.md) の「操作できる要素は部品ライブラリの部品で作る」に従う。テンプレートの生の要素は ESLint で禁止している（開発リポジトリ#368。10 §5.2）。`<script>` や描画関数（`h('button')`）は lint の対象外なので、レビューで確かめる。
- 選択欄（`TepstSelect`）は Vuetify の `VSelect`、スイッチ（`TepstSwitch`）は `VSwitch` で作る（開発リポジトリ#365）。`VSelect` のメニューは、キーボード（Enter・Space・↑↓ で開く、↑↓ で移る、Enter で選ぶ、Esc で閉じる、頭文字で選ぶ）と、Chromium（WebView2・Electron と同じエンジン）・happy-dom で動くことを確かめた。Firefox・Safari（WebKit。Web 版で使われうる）では確かめていない（開発リポジトリ#418）。ただし Vuetify 4.3.1 の `VSelect` は、ダイアログの中ではメニューを閉じたときにフォーカスを選択欄へ戻さない（閉じたメニューが `inert` になり、項目にあったフォーカスが body に落ちる）。そのままではフォーカスがダイアログの外へ出るので、`TepstSelect` が、メニューの中にフォーカスがあるまま閉じたときだけ選択欄へ戻す。`VSwitch` は中の `<input type="checkbox">` に `role` を付けないので、`TepstSwitch` が `role="switch"` を渡す。
- `packages/ui` の部品は `.vue` をそのまま再公開せず、`index.ts` で型を付けた定数として公開する。props・emits・slots の型は `.ts`（`components/tepst-button.ts` など）に置き、SFC もそこから import する。素の TypeScript（typescript-eslint）は `.vue` を `packages/ui/src/vue-shim.d.ts` の shim でしか解決できないので、利用側に見える型を `.ts` の型に固定するためである。公開する型と SFC が合っていることは、`packages/ui` の vue-tsc が入口の代入で検査する。`.vue` を持つパッケージ（`packages/ui`・`packages/app`）の型検査は vue-tsc で行う（開発リポジトリ#25、PR 開発リポジトリ#37・開発リポジトリ#49 の案 E）。
- 文言はキーで管理し（`packages/app/src/i18n/` の `ja.json` / `en.json`）、i18n ライブラリは vue-i18n を使う（エージェント決定 / 2026-10-31 / PR 開発リポジトリ#58）。Composition API（`useI18n()`）だけを使うので `legacy: false` にする。`AppRoot` が設定の言語を vue-i18n と HTML の `lang` に反映し、テーマも `packages/ui` 経由で切り替える（開発リポジトリ#135）。
- 設定画面（F-12、開発リポジトリ#135）はツールバーとコマンドパレットの `view.openSettings` で開く。言語・テーマ・数式の既定の入力形式・プレビューの表示モードは、選ぶと `view.updatePreferences` で反映され、設定に保存される。分割比率はエディタとプレビューの間の仕切りで調整し、設定に保存する。「現在の文書」と「既定の文書設定」の欄は、書式設定と同じ `DocumentSettingsForm` を使う。「現在の文書」は「適用」で文書に反映する。既定値と確認対象は `view.updatePreferences` からアプリ設定に保存する。
- エラーの文言は `TepstError` の `code` をキーにして引く（[03 §4](03_rust_engine.md)）。
