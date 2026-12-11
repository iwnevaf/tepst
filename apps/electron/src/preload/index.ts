// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)
// renderer に公開するのはここで定義する window.tepstElectron だけ（02 §8 の 7）

import { contextBridge, ipcRenderer } from 'electron'

import { IPC_CHANNELS } from '../shared/ipc'

import type { IpcResult, TepstElectronApi } from '../shared/ipc'

const invoke = async <T>(channel: string, ...args: readonly unknown[]): Promise<T> => {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (!result.ok) {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
    throw result.error
  }
  return result.value
}

const api: TepstElectronApi = {
  engine: {
    openDocument: (text, format) => invoke(IPC_CHANNELS.engineOpenDocument, text, format),
    writeDocument: (text, format) => invoke(IPC_CHANNELS.engineWriteDocument, text, format),
    open: (storeId) => invoke(IPC_CHANNELS.engineOpen, storeId),
    preview: (sessionId, docJson, optsJson) => invoke(IPC_CHANNELS.enginePreview, sessionId, docJson, optsJson),
    check: (sessionId, docJson, optsJson) => invoke(IPC_CHANNELS.engineCheck, sessionId, docJson, optsJson),
    exportPdf: (sessionId, docJson, optsJson) => invoke(IPC_CHANNELS.engineExportPdf, sessionId, docJson, optsJson),
    close: (sessionId) => invoke(IPC_CHANNELS.engineClose, sessionId),
    openMathRenderer: () => invoke(IPC_CHANNELS.engineOpenMathRenderer),
    renderMath: (rendererId, requestJson) => invoke(IPC_CHANNELS.engineRenderMath, rendererId, requestJson),
    closeMathRenderer: (rendererId) => invoke(IPC_CHANNELS.engineCloseMathRenderer, rendererId),
    engineVersion: () => invoke(IPC_CHANNELS.engineVersion),
    checkMath: (requestJson) => invoke(IPC_CHANNELS.engineCheckMath, requestJson),
  },
  platform: {
    saveBinary: (data, suggestedName, filters) => invoke(IPC_CHANNELS.platformSaveBinary, data, suggestedName, filters),
    saveSameNamePdf: (file, data, shouldOverwrite) =>
      invoke(IPC_CHANNELS.platformSaveSameNamePdf, file, data, shouldOverwrite),
    openDocument: () => invoke(IPC_CHANNELS.platformOpenDocument),
    openAssociatedFile: () => invoke(IPC_CHANNELS.platformOpenAssociatedFile),
    onAssociatedFilePending: (listener) => {
      const wrapped = (): void => {
        listener()
      }
      ipcRenderer.on(IPC_CHANNELS.platformAssociatedFilePending, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.platformAssociatedFilePending, wrapped)
      }
    },
    saveDocument: (file, target) => invoke(IPC_CHANNELS.platformSaveDocument, file, target),
    createAssetStore: () => invoke(IPC_CHANNELS.platformCreateAssetStore),
    pickImage: (store) => invoke(IPC_CHANNELS.platformPickImage, store),
    importImage: (store, data) => invoke(IPC_CHANNELS.platformImportImage, store, data),
    readAsset: (store, id, maxEdge) => invoke(IPC_CHANNELS.platformReadAsset, store, id, maxEdge),
    listAssets: (store) => invoke(IPC_CHANNELS.platformListAssets, store),
    setAssetsExcluded: (store, ids, isExcluded) =>
      invoke(IPC_CHANNELS.platformSetAssetsExcluded, store, ids, isExcluded),
    recentFiles: () => invoke(IPC_CHANNELS.platformRecentFiles),
    openRecentFile: (id) => invoke(IPC_CHANNELS.platformOpenRecentFile, id),
    getSettings: () => invoke(IPC_CHANNELS.platformGetSettings),
    setSettings: (patch) => invoke(IPC_CHANNELS.platformSetSettings, patch),
    setWindowTitle: (title) => invoke(IPC_CHANNELS.platformSetWindowTitle, title),
    setNativeMenu: (session, menus) => invoke(IPC_CHANNELS.platformSetNativeMenu, session, menus),
    onNativeMenuSelected: (listener) => {
      const wrapped = (_event: unknown, selection: unknown): void => {
        if (
          typeof selection === 'object' &&
          selection !== null &&
          'session' in selection &&
          'id' in selection &&
          typeof selection.session === 'string' &&
          typeof selection.id === 'string'
        ) {
          listener({ session: selection.session, id: selection.id })
        }
      }
      ipcRenderer.on(IPC_CHANNELS.platformNativeMenuSelected, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.platformNativeMenuSelected, wrapped)
      }
    },
    requestClose: () => invoke(IPC_CHANNELS.platformRequestClose),
    isSandboxDisabled: () => invoke(IPC_CHANNELS.platformIsSandboxDisabled),
    setCloseGuard: (isEnabled) => invoke(IPC_CHANNELS.platformSetCloseGuard, isEnabled),
    confirmClose: () => invoke(IPC_CHANNELS.platformConfirmClose),
    onBeforeClose: (listener) => {
      const wrapped = (): void => {
        listener()
      }
      ipcRenderer.on(IPC_CHANNELS.platformBeforeClose, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.platformBeforeClose, wrapped)
      }
    },
  },
}

contextBridge.exposeInMainWorld('tepstElectron', api)
