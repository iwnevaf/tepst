// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ASSET_IMAGE_TYPES, findAppUpdate, isAssetImageMaxEdge } from '@tepst/platform'

import { createTauriNativeMenu } from './native-menu'

import type {
  AppSettings,
  AssetImage,
  AssetStoreHandle,
  FileHandle,
  OpenedFile,
  PickedAsset,
  PlatformApi,
  RecentFile,
  SameNamePdfResult,
  StoredAsset,
  TepstError,
  Unsubscribe,
} from '@tepst/platform'

const BEFORE_CLOSE_EVENT = 'tepst://before-close'
const ASSOCIATED_FILE_PENDING_EVENT = 'tepst://associated-file-pending'

/** 応答や引数の誤り。境界のエラーは Error ではなく { code, message } で投げる（02 §8 の 8） */
const throwInternal = (message: string): never => {
  const error: TepstError = { code: 'INTERNAL', message }
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
  throw error
}

/** 置き場のトークン。文字列でなければ、コマンドを呼ばずに断る */
const storeIdOf = (store: unknown): string =>
  typeof store === 'object' && store !== null && 'id' in store && typeof store.id === 'string'
    ? store.id
    : throwInternal('画像の置き場が正しくありません')

/**
 * `platform_read_asset` の応答を読む。生のバイト列の末尾の 1 バイトが、形式（`ASSET_IMAGE_TYPES` の添字）である。
 * 中身はコピーせず、末尾を除いた範囲を指す
 */
const decodeAsset = (response: unknown): AssetImage => {
  if (!(response instanceof ArrayBuffer) || response.byteLength === 0) {
    return throwInternal('画像の読み出しの応答が正しくありません')
  }
  const end = response.byteLength - 1
  const type = ASSET_IMAGE_TYPES[new Uint8Array(response, end, 1)[0] ?? ASSET_IMAGE_TYPES.length]
  if (type === undefined) return throwInternal('画像の読み出しの応答の形式が正しくありません')
  return { data: new Uint8Array(response, 0, end), type }
}

/** Tauri 版の PlatformApi を作る */
export const createTauriPlatform = (releasesApiUrl?: string): PlatformApi => {
  const beforeCloseHandlers = new Set<() => boolean | Promise<boolean>>()
  let unlistenFn: Unsubscribe | undefined
  let guardGeneration = 0
  let isCheckingClose = false

  const handleBeforeCloseEvent = async (): Promise<void> => {
    if (isCheckingClose) return
    isCheckingClose = true
    try {
      for (const handler of [...beforeCloseHandlers]) {
        const canClose = await handler()
        if (!canClose) return
      }
      await invoke('platform_confirm_close')
    } catch {
      // 確認ハンドラや閉じるコマンドの失敗で未処理の rejection にしない（ウィンドウは開いたまま残る）
    } finally {
      isCheckingClose = false
    }
  }

  return {
    kind: 'tauri',
    ...(releasesApiUrl === undefined
      ? {}
      : { checkForAppUpdate: (version, signal) => findAppUpdate(releasesApiUrl, version, signal) }),
    nativeMenu: createTauriNativeMenu(),
    capabilities: {
      documentFiles: true,
      images: true,
      overwriteSave: true,
      sameNamePdf: true,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    // ダイアログは Rust 側で出し、パスは Rust 側だけが持つ。JS には不透明なトークンが返る（03 §5.1）
    openDocument: () => invoke<OpenedFile | null>('platform_open_document'),
    associatedFiles: {
      openNext: () => invoke<OpenedFile | null>('platform_open_associated_file'),
      subscribe: (listener) => {
        const subscription = new AbortController()
        let unlisten: Unsubscribe | undefined
        // 登録後に起動時のキューを読む。登録までに届いた要求も Rust 側に残っている。
        void (async () => {
          try {
            const stop = await listen(ASSOCIATED_FILE_PENDING_EVENT, listener)
            if (subscription.signal.aborted) stop()
            else unlisten = stop
          } catch {
            // イベントの登録に失敗しても、起動時のキューは読む。
          }
          if (!subscription.signal.aborted) listener()
        })()
        return () => {
          subscription.abort()
          unlisten?.()
        }
      },
    },
    saveDocument: (file, target) =>
      invoke<FileHandle | null>('platform_save_document', {
        docJson: JSON.stringify(file.document),
        storeId: file.assets.id,
        target: target?.id ?? null,
      }),
    createAssetStore: () => invoke<AssetStoreHandle>('platform_create_asset_store'),
    pickImage: (store) => invoke<PickedAsset | null>('platform_pick_image', { storeId: store.id }),
    // saveBinary と同じく、バイト列は本文、置き場はヘッダで渡す（Rust の ASSET_STORE_HEADER）
    importImage: (store, data) =>
      invoke<PickedAsset>('platform_import_image', data, {
        headers: { 'Tepst-Asset-Store': encodeURIComponent(store.id) },
      }),
    // バイト列は本文で生のまま渡す。本文を生にすると引数を渡せないので、残りはヘッダに入れる。
    // ヘッダは ASCII だけなので encodeURIComponent する（Rust の SAVE_OPTIONS_HEADER）
    saveBinary: (data, suggestedName, filters) =>
      invoke<FileHandle | null>('platform_save_binary', data, {
        headers: { 'Tepst-Save-Options': encodeURIComponent(JSON.stringify({ suggestedName, filters })) },
      }),
    // saveBinary と同じく、バイト列は本文、残りはヘッダで渡す（Rust の SAME_NAME_PDF_HEADER）。
    // Tauri は `null` を引数が無いのと同じに読むので、形の誤りはここで断る
    saveSameNamePdf: async (file: unknown, data: unknown, overwrite: unknown) => {
      if (
        typeof file !== 'object' ||
        file === null ||
        !('id' in file) ||
        typeof file.id !== 'string' ||
        !(data instanceof Uint8Array) ||
        typeof overwrite !== 'boolean'
      ) {
        return throwInternal('PDF の出力先か内容の指定が正しくありません')
      }
      return invoke<SameNamePdfResult>('platform_save_same_name_pdf', data, {
        headers: { 'Tepst-Same-Name-Pdf': encodeURIComponent(JSON.stringify({ file: file.id, overwrite })) },
      })
    },
    // JSON にせず生のバイト列で受け取る（03 §5.1）。Tauri は `null` を引数が無いのと同じに読むので、
    // 文字列でない値はここで断る（engine_open と同じ）
    readAsset: async (store: unknown, id: unknown, maxEdge?: unknown) => {
      if (
        typeof store !== 'object' ||
        store === null ||
        !('id' in store) ||
        typeof store.id !== 'string' ||
        typeof id !== 'string'
      ) {
        return throwInternal('画像の置き場か ID が正しくありません')
      }
      if (maxEdge !== undefined && !isAssetImageMaxEdge(maxEdge)) {
        return throwInternal('表示用画像の長辺が範囲外です')
      }
      return decodeAsset(
        await invoke<unknown>('platform_read_asset', {
          storeId: store.id,
          id,
          ...(maxEdge === undefined ? {} : { maxEdge }),
        }),
      )
    },
    // Tauri は `null` を引数が無いのと同じに読むので、形の誤りはここで断る（readAsset と同じ）
    listAssets: async (store: unknown) => invoke<StoredAsset[]>('platform_list_assets', { storeId: storeIdOf(store) }),
    setAssetsExcluded: async (store: unknown, ids: unknown, excluded: unknown) => {
      const storeId = storeIdOf(store)
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string') || typeof excluded !== 'boolean') {
        return throwInternal('印を付ける画像の指定が正しくありません')
      }
      await invoke<null>('platform_set_assets_excluded', { storeId, ids, excluded })
    },
    recentFiles: () => invoke<RecentFile[]>('platform_recent_files'),
    openRecentFile: (id) => invoke<OpenedFile>('platform_open_recent_file', { id }),
    getSettings: () => invoke<AppSettings>('platform_get_settings'),
    setSettings: async (patch) => {
      if (patch.splitRatio !== undefined && !Number.isFinite(patch.splitRatio)) {
        const error: TepstError = { code: 'INTERNAL', message: '分割比率は有限の数でなければなりません' }
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw error
      }
      if (patch.editorZoom !== undefined && !Number.isFinite(patch.editorZoom)) {
        const error: TepstError = { code: 'INTERNAL', message: 'エディタの倍率は有限の数でなければなりません' }
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw error
      }
      await invoke('platform_set_settings', { patchJson: JSON.stringify(patch) })
    },
    setWindowTitle: async (title) => {
      await invoke('platform_set_window_title', { title })
    },
    requestClose: async () => {
      await invoke('platform_request_close')
    },
    onBeforeClose: (handler) => {
      beforeCloseHandlers.add(handler)
      if (beforeCloseHandlers.size === 1) {
        const generation = ++guardGeneration
        void (async () => {
          try {
            const unlisten = await listen(BEFORE_CLOSE_EVENT, () => {
              void handleBeforeCloseEvent()
            })
            if (generation !== guardGeneration || beforeCloseHandlers.size === 0) {
              unlisten()
              return
            }
            unlistenFn = unlisten
            await invoke('platform_set_close_guard', { enabled: true })
          } catch {
            // リスナー登録やガード設定の失敗で未処理の rejection にしない
          }
        })()
      }
      return () => {
        if (!beforeCloseHandlers.delete(handler)) return
        if (beforeCloseHandlers.size === 0) {
          guardGeneration += 1
          const currentUnlisten = unlistenFn
          unlistenFn = undefined
          currentUnlisten?.()
          void (async () => {
            try {
              await invoke('platform_set_close_guard', { enabled: false })
            } catch {
              // ガード解除の失敗で未処理の rejection にしない
            }
          })()
        }
      }
    },
  }
}
