// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { findAppUpdate } from '@tepst/platform'

import { createElectronNativeMenu } from './native-menu'

import type { PlatformApi, Unsubscribe } from '@tepst/platform'

/** Electron 版の PlatformApi を作る */
export const createElectronPlatform = (releasesApiUrl?: string): PlatformApi => {
  const beforeCloseHandlers = new Set<() => boolean | Promise<boolean>>()
  let unsubscribeMain: Unsubscribe | undefined
  let isCheckingClose = false

  const handleBeforeCloseEvent = async (): Promise<void> => {
    if (isCheckingClose) return
    isCheckingClose = true
    try {
      for (const handler of [...beforeCloseHandlers]) {
        const canClose = await handler()
        if (!canClose) return
      }
      await window.tepstElectron.platform.confirmClose()
    } catch {
      // 確認ハンドラや confirmClose の失敗で未処理の rejection にしない（ウィンドウは開いたまま残る）
    } finally {
      isCheckingClose = false
    }
  }

  const setCloseGuardSafe = async (isEnabled: boolean): Promise<void> => {
    try {
      await window.tepstElectron.platform.setCloseGuard(isEnabled)
    } catch {
      // ガード設定の失敗で未処理の rejection にしない
    }
  }

  return {
    kind: 'electron',
    ...(releasesApiUrl === undefined
      ? {}
      : { checkForAppUpdate: (version, signal) => findAppUpdate(releasesApiUrl, version, signal) }),
    nativeMenu: createElectronNativeMenu(window.tepstElectron.platform),
    capabilities: {
      documentFiles: true,
      images: true,
      overwriteSave: true,
      sameNamePdf: true,
      systemFonts: false,
      git: false,
      plugins: false,
    },
    // ダイアログは main で出し、パスは main だけが持つ。renderer には不透明なトークンが返る（03 §5.2）
    openDocument: window.tepstElectron.platform.openDocument,
    associatedFiles: {
      openNext: () => window.tepstElectron.platform.openAssociatedFile(),
      subscribe: (listener) => {
        const unsubscribe = window.tepstElectron.platform.onAssociatedFilePending(listener)
        listener()
        return unsubscribe
      },
    },
    saveDocument: window.tepstElectron.platform.saveDocument,
    createAssetStore: window.tepstElectron.platform.createAssetStore,
    pickImage: window.tepstElectron.platform.pickImage,
    importImage: window.tepstElectron.platform.importImage,
    readAsset: window.tepstElectron.platform.readAsset,
    listAssets: window.tepstElectron.platform.listAssets,
    setAssetsExcluded: window.tepstElectron.platform.setAssetsExcluded,
    saveBinary: window.tepstElectron.platform.saveBinary,
    saveSameNamePdf: window.tepstElectron.platform.saveSameNamePdf,
    recentFiles: window.tepstElectron.platform.recentFiles,
    openRecentFile: window.tepstElectron.platform.openRecentFile,
    getSettings: window.tepstElectron.platform.getSettings,
    setSettings: window.tepstElectron.platform.setSettings,
    setWindowTitle: window.tepstElectron.platform.setWindowTitle,
    requestClose: window.tepstElectron.platform.requestClose,
    isSandboxDisabled: () => window.tepstElectron.platform.isSandboxDisabled(),
    onBeforeClose: (handler) => {
      beforeCloseHandlers.add(handler)
      if (beforeCloseHandlers.size === 1) {
        unsubscribeMain = window.tepstElectron.platform.onBeforeClose(() => {
          void handleBeforeCloseEvent()
        })
        void setCloseGuardSafe(true)
      }
      return () => {
        if (!beforeCloseHandlers.delete(handler)) return
        if (beforeCloseHandlers.size === 0) {
          unsubscribeMain?.()
          unsubscribeMain = undefined
          void setCloseGuardSafe(false)
        }
      }
    },
  }
}
