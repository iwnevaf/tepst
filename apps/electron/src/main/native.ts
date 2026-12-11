// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)
// build:napi の出力（native/tepst_napi.node）を読み込む

import { createRequire } from 'node:module'

/**
 * `crates/tepst-napi` の `Fonts`（同梱フォント。03 §3.3）。中身は Rust 側だけが使うので、JS からは
 * `Engine.open`・`MathRenderer.open` に渡すだけにする
 */
export type NativeFonts = object

/**
 * `crates/tepst-napi` の `Packages`（`@preview` パッケージキャッシュ。03 §3.2）。中身は Rust 側だけが使うので、
 * JS からは `Engine.open` に渡すだけにする
 */
export type NativePackages = object

/** `crates/tepst-napi` の `Engine`。名前は 03 §5 の表にそろえる */
export interface NativeEngine {
  /** `PreviewResult` の JSON を返す */
  preview(docJson: string, optsJson: string): Promise<string>
  /** `CheckResult` の JSON を返す */
  check(docJson: string, optsJson: string): Promise<string>
  exportPdf(docJson: string, optsJson: string): Promise<Uint8Array>
  close(): Promise<void>
}

/** `crates/tepst-napi` の `MathRenderer`。`Engine` と別のクラスで、別のロックで動く（03 §5.2） */
export interface NativeMathRenderer {
  /** `MathRenderRequest` の JSON を受け取り、`MathRenderResult` の JSON を返す */
  render(requestJson: string): Promise<string>
  close(): void
}

/**
 * `crates/tepst-napi` の `DocumentFiles`（03 §5.2）。パスを渡すのは main のダイアログで選んだものだけにする。
 * renderer には、返ってきた `FileHandle` の不透明なトークンだけを渡す
 */
export interface NativeDocumentFiles {
  /** `OpenedFile` の JSON を返す */
  open(path: string): Promise<string>
  /** トークンのファイルに上書きし、`FileHandle` の JSON を返す。覚えのないトークンと、別の文書の置き場は拒否する */
  save(token: string, docJson: string, store: string): Promise<string>
  /** 新しいファイルに保存し、新しいトークンの `FileHandle` の JSON を返す */
  saveAs(path: string, docJson: string, store: string): Promise<string>
  /**
   * トークンの `.tepst` と同じフォルダに、拡張子を `.pdf` に替えた名前で PDF を書き（#555）、`SameNamePdfResult` の JSON を返す。
   * 覚えのないトークンは INTERNAL を投げる
   */
  saveSameNamePdf(token: string, data: Uint8Array, shouldOverwrite: boolean): Promise<string>
  /** 新しい文書の置き場を作り、`AssetStoreHandle` の JSON を返す */
  createAssetStore(): Promise<string>
  /** 置き場を確かめる。覚えのない置き場は INTERNAL を投げる */
  checkAssetStore(store: string): void
  /** 画像のファイルを置き場に取り込み、`PickedAsset` の JSON を返す */
  importImageFile(store: string, path: string): Promise<string>
  /** 画像のバイト列を置き場に取り込み、`PickedAsset` の JSON を返す */
  importImageBytes(store: string, data: Uint8Array): Promise<string>
  /** 置き場の画像を読む（#490）。`mediaType` は中身で判定した形式 */
  readAsset(store: string, id: string, maxEdge?: number): Promise<{ data: Uint8Array; mediaType: string }>
  /** 置き場の、開いたときからのアセットの一覧（#503）を、`StoredAsset` の配列の JSON で返す */
  listAssets(store: string): Promise<string>
  /** 置き場のアセットに「保存で書かない」の印を付ける・外す（#503）。結果は `null` の JSON */
  setAssetsExcluded(store: string, ids: string[], isExcluded: boolean): Promise<string>
  /** 作業ディレクトリを消す。アプリを終えるときに呼ぶ */
  removeWorkDirs(): void
  /** トークンに結び付いたファイルのパスを返す（main だけが使う。renderer には渡さない） */
  pathForToken(token: string): string
}

/** `crates/tepst-napi` の `SettingsStore`（02 §7.2 の 1） */
interface NativeSettingsStore {
  /** `AppSettings` の JSON を返す */
  get(): string
  /** `AppSettingsPatch` の JSON を反映して保存し、更新後の `AppSettings` の JSON を返す */
  set(patchJson: string): string
}

/** `crates/tepst-napi` の `RecentFilesStore`（02 §7.2 の 1） */
export interface NativeRecentFilesStore {
  /** `RecentFile[]` の JSON を返す */
  list(): string
  /** パスを記録し、更新後の `RecentFile[]` の JSON を返す */
  record(path: string): string
  /** 不透明な `id` に対応するパスを返す（main だけが使う） */
  resolvePath(id: string): string
}

/**
 * `crates/tepst-napi` の公開する API。
 * 生成物は Git に入れないので、アドオンを作らなくても型検査と ESLint が通るようにここで宣言する。
 */
export interface NativeModule {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly Fonts: { load(dir: string): NativeFonts }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly Packages: { open(cacheDir: string): NativePackages }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly Engine: {
    /** アセットの無いセッション */
    open(fonts: NativeFonts, packages: NativePackages): NativeEngine
    /** `files` の置き場から画像を読むセッション。覚えのない置き場は INTERNAL を投げる */
    openWithAssets(
      fonts: NativeFonts,
      packages: NativePackages,
      files: NativeDocumentFiles,
      store: string,
    ): NativeEngine
  }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly MathRenderer: { open(fonts: NativeFonts): NativeMathRenderer }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly DocumentFiles: { create(): NativeDocumentFiles }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly SettingsStore: { open(dir: string): NativeSettingsStore }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- napi の公開するクラスの名前
  readonly RecentFilesStore: { open(dir: string): NativeRecentFilesStore }
  /** 名前を付けて保存のダイアログに出すファイル名を、文書の題名から作る */
  suggestedFileName(docJson: string): string
  /** 実行中の Tepst エンジンの版とビルド識別子（`EngineVersion` の JSON）を返す */
  engineVersion(): string
  openDocument(text: string, format: string): Promise<string>
  writeDocument(text: string, format: string): Promise<string>
  /** `MathCheckRequest` の JSON を検査し、`MathCheckResult` の JSON を返す */
  checkMath(requestJson: string): Promise<string>
  writeBinary(path: string, data: Uint8Array): Promise<void>
}

/** アドオンを読み込む。パスはビルド後の `out/main/` からの相対 */
export const loadNative = (): NativeModule => {
  const require = createRequire(import.meta.url)
  return require('../../native/tepst_napi.node') as NativeModule
}
