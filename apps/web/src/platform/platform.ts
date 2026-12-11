// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import { DEFAULT_APP_SETTINGS, isDocumentSettingsShape, normalizeEditorZoom } from '@tepst/platform'

import type { AppSettings, PlatformApi, TepstError } from '@tepst/platform'

const SETTINGS_STORAGE_KEY = 'tepst:settings'
const MIN_SPLIT_RATIO = 0.2
const MAX_SPLIT_RATIO = 0.8

/** ダウンロードさせる。保存先を選ぶダイアログと上書き保存（FS Access API）は Phase 2（09）で足す */
const download = (data: Uint8Array<ArrayBuffer>, fileName: string): void => {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // click の直後に破棄すると、ブラウザによってはダウンロードが始まる前に URL が無効になる
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 0)
}

/**
 * まだ使えない機能の操作。`capabilities` で使えないとしているので、呼ぶのは呼び出し側の誤りであり、
 * `INTERNAL` で失敗させる（キャンセルを表す `null` は返さない。10 §3.3）
 */
const notSupported = (operation: string): Promise<never> => {
  const error: TepstError = { code: 'INTERNAL', message: `Web 版では ${operation} をまだ使えません（Phase 2）` }
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
  return Promise.reject(error)
}

const normalizeSplitRatio = (ratio: number): number =>
  Number.isFinite(ratio) ? Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio)) : DEFAULT_APP_SETTINGS.splitRatio

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const parseSettings = (raw: string | null): AppSettings => {
  if (raw === null) return DEFAULT_APP_SETTINGS
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_APP_SETTINGS
    const record = parsed as Record<string, unknown>
    const locale = record.locale === 'ja' || record.locale === 'en' ? record.locale : DEFAULT_APP_SETTINGS.locale
    const theme = record.theme === 'light' || record.theme === 'dark' ? record.theme : DEFAULT_APP_SETTINGS.theme
    const defaultMathSyntax =
      record.defaultMathSyntax === 'typst' || record.defaultMathSyntax === 'latex'
        ? record.defaultMathSyntax
        : DEFAULT_APP_SETTINGS.defaultMathSyntax
    const viewMode =
      record.viewMode === 'editor' || record.viewMode === 'split' ? record.viewMode : DEFAULT_APP_SETTINGS.viewMode
    const splitRatio =
      typeof record.splitRatio === 'number' ? normalizeSplitRatio(record.splitRatio) : DEFAULT_APP_SETTINGS.splitRatio
    const editorZoom = normalizeEditorZoom(record.editorZoom)
    const defaultDocumentSettings = isDocumentSettingsShape(record.defaultDocumentSettings)
      ? record.defaultDocumentSettings
      : DEFAULT_APP_SETTINGS.defaultDocumentSettings
    const documentSettingsDialogItems = isStringArray(record.documentSettingsDialogItems)
      ? record.documentSettingsDialogItems
      : DEFAULT_APP_SETTINGS.documentSettingsDialogItems
    return {
      locale,
      theme,
      defaultMathSyntax,
      viewMode,
      splitRatio,
      editorZoom,
      defaultDocumentSettings,
      documentSettingsDialogItems,
    }
  } catch {
    return DEFAULT_APP_SETTINGS
  }
}

const getStorage = (): Storage | null => {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

const internalError = (message: string): Promise<never> => {
  const error: TepstError = { code: 'INTERNAL', message }
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
  return Promise.reject(error)
}

/** Web 版の PlatformApi を作る */
export const createWebPlatform = (): PlatformApi => {
  const beforeCloseHandlers = new Set<() => boolean | Promise<boolean>>()

  const ignoreRejection = async (promise: Promise<boolean>): Promise<void> => {
    try {
      await promise
    } catch {
      // beforeunload で起動した非同期ハンドラの失敗で未処理の rejection にしない
    }
  }

  const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    for (const handler of [...beforeCloseHandlers]) {
      let result: boolean | Promise<boolean>
      try {
        result = handler()
      } catch {
        event.preventDefault()
        return
      }
      if (result !== true) {
        if (typeof result !== 'boolean') {
          void ignoreRejection(result)
        }
        event.preventDefault()
        return
      }
    }
  }

  return {
    kind: 'web',
    // 文書を開く・保存する・画像を取り込む（File System Access API・ダウンロード）は Phase 2（09）で足す
    capabilities: {
      documentFiles: false,
      images: false,
      overwriteSave: false,
      // 同じ名前で PDF を出力（#555）は Phase 1 では使えない。Web でどう扱うかは Phase 2 で決める
      sameNamePdf: false,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    openDocument: () => notSupported('openDocument'),
    saveDocument: () => notSupported('saveDocument'),
    createAssetStore: () => notSupported('createAssetStore'),
    pickImage: () => notSupported('pickImage'),
    importImage: () => notSupported('importImage'),
    readAsset: () => notSupported('readAsset'),
    listAssets: () => notSupported('listAssets'),
    setAssetsExcluded: () => notSupported('setAssetsExcluded'),
    saveSameNamePdf: () => notSupported('saveSameNamePdf'),
    saveBinary: (data, suggestedName) => {
      download(data, suggestedName)
      // ブラウザは保存先もキャンセルの有無も教えないので、渡した名前をそのまま返す
      return Promise.resolve({ id: suggestedName, name: suggestedName })
    },
    recentFiles: () => Promise.resolve([]),
    openRecentFile: () => notSupported('openRecentFile'),
    getSettings: () => {
      const storage = getStorage()
      return Promise.resolve(parseSettings(storage?.getItem(SETTINGS_STORAGE_KEY) ?? null))
    },
    setSettings: (patch) => {
      const record = patch as Record<string, unknown>
      if (record.locale !== undefined && record.locale !== 'ja' && record.locale !== 'en') {
        return internalError('locale の値が正しくありません')
      }
      if (record.theme !== undefined && record.theme !== 'light' && record.theme !== 'dark') {
        return internalError('theme の値が正しくありません')
      }
      if (
        record.defaultMathSyntax !== undefined &&
        record.defaultMathSyntax !== 'typst' &&
        record.defaultMathSyntax !== 'latex'
      ) {
        return internalError('defaultMathSyntax の値が正しくありません')
      }
      if (record.viewMode !== undefined && record.viewMode !== 'editor' && record.viewMode !== 'split') {
        return internalError('viewMode の値が正しくありません')
      }
      if (
        record.splitRatio !== undefined &&
        (typeof record.splitRatio !== 'number' || !Number.isFinite(record.splitRatio))
      ) {
        return internalError('分割比率は有限の数でなければなりません')
      }
      if (
        record.editorZoom !== undefined &&
        (typeof record.editorZoom !== 'number' || !Number.isFinite(record.editorZoom))
      ) {
        return internalError('エディタの倍率は有限の数でなければなりません')
      }
      if (record.defaultDocumentSettings !== undefined && !isDocumentSettingsShape(record.defaultDocumentSettings)) {
        return internalError('defaultDocumentSettings の値が正しくありません')
      }
      if (record.documentSettingsDialogItems !== undefined && !isStringArray(record.documentSettingsDialogItems)) {
        return internalError('documentSettingsDialogItems の値が正しくありません')
      }
      const storage = getStorage()
      if (storage === null) {
        const error: TepstError = { code: 'IO', message: '設定を保存するストレージを利用できません' }
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
        return Promise.reject(error)
      }
      const current = parseSettings(storage.getItem(SETTINGS_STORAGE_KEY))
      const next: AppSettings = {
        locale: patch.locale ?? current.locale,
        theme: patch.theme ?? current.theme,
        defaultMathSyntax: patch.defaultMathSyntax ?? current.defaultMathSyntax,
        viewMode: patch.viewMode ?? current.viewMode,
        splitRatio: patch.splitRatio === undefined ? current.splitRatio : normalizeSplitRatio(patch.splitRatio),
        editorZoom: patch.editorZoom === undefined ? current.editorZoom : normalizeEditorZoom(patch.editorZoom),
        defaultDocumentSettings: patch.defaultDocumentSettings ?? current.defaultDocumentSettings,
        documentSettingsDialogItems: patch.documentSettingsDialogItems ?? current.documentSettingsDialogItems,
      }
      try {
        storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next))
      } catch (cause: unknown) {
        const error: TepstError = { code: 'IO', message: `設定を保存できません: ${String(cause)}` }
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
        return Promise.reject(error)
      }
      return Promise.resolve()
    },
    setWindowTitle: (title) => {
      if (typeof document !== 'undefined') {
        document.title = title
      }
      return Promise.resolve()
    },
    requestClose: async () => {
      for (const handler of [...beforeCloseHandlers]) {
        const canClose = await handler()
        if (!canClose) return
      }
    },
    onBeforeClose: (handler) => {
      beforeCloseHandlers.add(handler)
      if (beforeCloseHandlers.size === 1 && typeof window !== 'undefined') {
        window.addEventListener('beforeunload', handleBeforeUnload)
      }
      return () => {
        if (!beforeCloseHandlers.delete(handler)) return
        if (beforeCloseHandlers.size === 0 && typeof window !== 'undefined') {
          window.removeEventListener('beforeunload', handleBeforeUnload)
        }
      }
    },
  }
}
