// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#116)
// 文書を開く・保存する（03 §5.2）。パスは main のダイアログで選び、renderer からは受け取らない

import { isAssetImageMaxEdge, isAssetImageType } from '@tepst/platform'

import type { NativeDocumentFiles, NativeModule, NativeRecentFilesStore } from './native'
import type {
  AssetImage,
  AssetStoreHandle,
  FileHandle,
  OpenedFile,
  PickedAsset,
  RecentFile,
  SameNamePdfResult,
  StoredAsset,
  TepstError,
} from '@tepst/platform'

/** `.tepst` のダイアログの絞り込み。Rust の `PACKAGE_EXTENSION` と同じ拡張子 */
export const DOCUMENT_FILTERS = [{ name: 'Tepst', extensions: ['tepst'] }] as const

/** 画像のダイアログの絞り込み。Rust の `IMAGE_EXTENSIONS` と同じ拡張子で、名前は言語に依らない形式の名前にする */
export const IMAGE_FILTERS = [
  {
    name: 'PNG / JPEG / GIF / WebP / SVG',
    extensions: ['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp', 'svg'],
  },
] as const

/** ダイアログ。キャンセルされたら `null` を返す */
export interface DocumentDialogs {
  pickOpenPath(): Promise<string | null>
  pickSavePath(suggestedName: string): Promise<string | null>
  pickImagePath(): Promise<string | null>
}

/** renderer から受け取る値の誤り。renderer の誤りなので `INTERNAL` にする */
const invalidArgument = (message: string): never => {
  const error: TepstError = { code: 'INTERNAL', message }
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
  throw error
}

/** `DocumentFile` の文書を JSON にする。中身の検査は Rust の `load` が行う */
const documentJson = (file: unknown): string => {
  if (typeof file !== 'object' || file === null || !('document' in file) || file.document === undefined) {
    return invalidArgument('保存する文書がありません')
  }
  return JSON.stringify(file.document)
}

/** `DocumentFile` の置き場。形は `storeToken` が確かめる */
const assetsOf = (file: unknown): unknown =>
  typeof file === 'object' && file !== null && 'assets' in file ? file.assets : undefined

/** `target` のトークンを取り出す。無ければ `undefined`（名前を付けて保存） */
const targetToken = (target: unknown): string | undefined => {
  if (target === undefined || target === null) {
    return undefined
  }
  if (typeof target !== 'object' || !('id' in target) || typeof target.id !== 'string') {
    return invalidArgument('保存先の指定が正しくありません')
  }
  return target.id
}

/** 置き場のトークンを取り出す */
const storeToken = (store: unknown): string => {
  if (typeof store !== 'object' || store === null || !('id' in store) || typeof store.id !== 'string') {
    return invalidArgument('画像の置き場の指定が正しくありません')
  }
  return store.id
}

/** IPC の `platform:openDocument`・`platform:saveDocument`・画像・最近使ったファイルの処理 */
export interface DocumentFileHandlers {
  openDocument(dialogs: DocumentDialogs): Promise<OpenedFile | null>
  openPath(path: string): Promise<OpenedFile>
  /** `file`・`target` は renderer から受け取った値なので、形を確かめてから使う */
  saveDocument(dialogs: DocumentDialogs, file: unknown, target: unknown): Promise<FileHandle | null>
  /** `file`・`data`・`overwrite` は renderer から受け取った値なので、形を確かめてから使う（#555） */
  saveSameNamePdf(file: unknown, data: unknown, overwrite: unknown): Promise<SameNamePdfResult>
  createAssetStore(): Promise<AssetStoreHandle>
  /** `store`・`data` は renderer から受け取った値なので、形を確かめてから使う */
  pickImage(dialogs: DocumentDialogs, store: unknown): Promise<PickedAsset | null>
  importImage(store: unknown, data: unknown): Promise<PickedAsset>
  /** `store`・`id` は renderer から受け取った値なので、形を確かめてから使う */
  readAsset(store: unknown, id: unknown, maxEdge?: unknown): Promise<AssetImage>
  /** `store` は renderer から受け取った値なので、形を確かめてから使う */
  listAssets(store: unknown): Promise<StoredAsset[]>
  /** `store`・`ids`・`excluded` は renderer から受け取った値なので、形を確かめてから使う */
  setAssetsExcluded(store: unknown, ids: unknown, excluded: unknown): Promise<void>
  recentFiles(): RecentFile[]
  openRecentFile(id: unknown): Promise<OpenedFile>
}

const recordSilently = (recent: NativeRecentFilesStore | undefined, path: string): void => {
  if (recent === undefined) return
  try {
    recent.record(path)
  } catch {
    // 最近使ったファイルの記録の失敗で開く・保存を失敗させない
  }
}

/** napi の `DocumentFiles` を、`PlatformApi` の文書・最近使ったファイルの操作の形にする */
export const createDocumentFileHandlers = (
  native: Pick<NativeModule, 'suggestedFileName'>,
  files: NativeDocumentFiles,
  recent?: NativeRecentFilesStore,
): DocumentFileHandlers => ({
  async openDocument(dialogs): Promise<OpenedFile | null> {
    const path = await dialogs.pickOpenPath()
    if (path === null) {
      return null
    }
    return this.openPath(path)
  },

  openPath: async (path) => {
    // napi は結果を JSON の文字列で返す（03 §5.2）。形は Rust の `OpenedFile` と同じ
    const opened = JSON.parse(await files.open(path)) as OpenedFile
    recordSilently(recent, path)
    return opened
  },

  saveDocument: async (dialogs: DocumentDialogs, file: unknown, target: unknown): Promise<FileHandle | null> => {
    const docJson = documentJson(file)
    const store = storeToken(assetsOf(file))
    const token = targetToken(target)
    if (token !== undefined) {
      // 覚えのないトークンは Rust 側で拒否する。renderer から任意のパスには書けない
      const saved = JSON.parse(await files.save(token, docJson, store)) as FileHandle
      if (recent !== undefined) {
        try {
          recordSilently(recent, files.pathForToken(token))
        } catch {
          // 最近使ったファイルの記録の失敗で保存を失敗させない
        }
      }
      return saved
    }
    // 覚えのない置き場では、ダイアログを出さずに断る
    files.checkAssetStore(store)
    const path = await dialogs.pickSavePath(native.suggestedFileName(docJson))
    if (path === null) {
      return null
    }
    const saved = JSON.parse(await files.saveAs(path, docJson, store)) as FileHandle
    recordSilently(recent, path)
    return saved
  },

  saveSameNamePdf: async (file, data, overwrite) => {
    // 覚えのないトークンは Rust 側で拒否する。書く場所はトークンの `.tepst` から Rust が決めるので、renderer から任意のパスには書けない
    const token = targetToken(file)
    if (token === undefined) {
      return invalidArgument('PDF の出力先の指定がありません')
    }
    if (!(data instanceof Uint8Array)) {
      return invalidArgument('書く PDF のバイト列がありません')
    }
    if (typeof overwrite !== 'boolean') {
      return invalidArgument('上書きの指定が正しくありません')
    }
    return JSON.parse(await files.saveSameNamePdf(token, data, overwrite)) as SameNamePdfResult
  },

  createAssetStore: async () => JSON.parse(await files.createAssetStore()) as AssetStoreHandle,

  pickImage: async (dialogs, store) => {
    const token = storeToken(store)
    files.checkAssetStore(token)
    const path = await dialogs.pickImagePath()
    return path === null ? null : (JSON.parse(await files.importImageFile(token, path)) as PickedAsset)
  },

  importImage: async (store, data) => {
    const token = storeToken(store)
    if (!(data instanceof Uint8Array)) {
      return invalidArgument('取り込む画像のバイト列がありません')
    }
    return JSON.parse(await files.importImageBytes(token, data)) as PickedAsset
  },

  readAsset: async (store, id, maxEdge) => {
    const token = storeToken(store)
    // `assets/<ファイル名>` かどうかは Rust が確かめる（置き場の外・サブディレクトリ・予約名を読まない）
    if (typeof id !== 'string') {
      return invalidArgument('画像の ID が正しくありません')
    }
    if (maxEdge !== undefined && !isAssetImageMaxEdge(maxEdge)) {
      return invalidArgument('表示用画像の長辺が範囲外です')
    }
    // 性能計測のときだけ、同じビルドで長辺の候補を切り替える（03 §6.7）。
    const measuredEdge = Number(process.env.TEPST_EDITOR_IMAGE_MAX_EDGE)
    const edge =
      maxEdge !== undefined && process.env.TEPST_MEASURE_PERFORMANCE === '1' && isAssetImageMaxEdge(measuredEdge)
        ? measuredEdge
        : maxEdge
    const read = edge === undefined ? await files.readAsset(token, id) : await files.readAsset(token, id, edge)
    if (!isAssetImageType(read.mediaType)) {
      return invalidArgument('画像の形式が正しくありません')
    }
    // IPC は view ではなく下の ArrayBuffer 全体を送るので、ほかのデータと共有する Buffer なら、画像の範囲だけを
    // 新しい ArrayBuffer に写す（Node.js の Buffer の slice() は写さずに同じ ArrayBuffer を指すので使わない）
    const isWhole = read.data.byteOffset === 0 && read.data.byteLength === read.data.buffer.byteLength
    const data = isWhole && read.data.buffer instanceof ArrayBuffer ? read.data : new Uint8Array(read.data)
    return { data: data as Uint8Array<ArrayBuffer>, type: read.mediaType }
  },

  listAssets: async (store) => JSON.parse(await files.listAssets(storeToken(store))) as StoredAsset[],

  setAssetsExcluded: async (store, ids, excluded) => {
    const token = storeToken(store)
    // ID の形と、開いたときからのアセットかは Rust が確かめる
    if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) {
      return invalidArgument('印を付ける画像の指定が正しくありません')
    }
    if (typeof excluded !== 'boolean') {
      return invalidArgument('印を付けるか外すかの指定が正しくありません')
    }
    await files.setAssetsExcluded(token, ids, excluded)
  },

  recentFiles: (): RecentFile[] => (recent === undefined ? [] : (JSON.parse(recent.list()) as RecentFile[])),

  async openRecentFile(id): Promise<OpenedFile> {
    if (typeof id !== 'string' || id.length === 0) {
      return invalidArgument('最近使ったファイルの指定が正しくありません')
    }
    if (recent === undefined) {
      return invalidArgument('最近使ったファイルストアがありません')
    }
    return this.openPath(recent.resolvePath(id))
  },
})
