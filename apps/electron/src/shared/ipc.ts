// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)
// main・preload・renderer で共有する IPC の定義。チャンネル名は 03 §5 の表にそろえる

import type { EngineTransport, NativeMenu, PlatformApi, TepstError, Unsubscribe } from '@tepst/platform'

export const IPC_CHANNELS = {
  engineOpenDocument: 'engine:openDocument',
  engineWriteDocument: 'engine:writeDocument',
  engineOpen: 'engine:open',
  enginePreview: 'engine:preview',
  engineCheck: 'engine:check',
  engineExportPdf: 'engine:exportPdf',
  engineClose: 'engine:close',
  engineOpenMathRenderer: 'engine:openMathRenderer',
  engineRenderMath: 'engine:renderMath',
  engineCloseMathRenderer: 'engine:closeMathRenderer',
  engineCheckMath: 'engine:checkMath',
  engineVersion: 'engine:version',
  platformSaveBinary: 'platform:saveBinary',
  platformSaveSameNamePdf: 'platform:saveSameNamePdf',
  platformOpenDocument: 'platform:openDocument',
  platformOpenAssociatedFile: 'platform:openAssociatedFile',
  platformAssociatedFilePending: 'platform:associatedFilePending',
  platformSaveDocument: 'platform:saveDocument',
  platformCreateAssetStore: 'platform:createAssetStore',
  platformPickImage: 'platform:pickImage',
  platformImportImage: 'platform:importImage',
  platformReadAsset: 'platform:readAsset',
  platformListAssets: 'platform:listAssets',
  platformSetAssetsExcluded: 'platform:setAssetsExcluded',
  platformRecentFiles: 'platform:recentFiles',
  platformOpenRecentFile: 'platform:openRecentFile',
  platformGetSettings: 'platform:getSettings',
  platformSetSettings: 'platform:setSettings',
  platformSetWindowTitle: 'platform:setWindowTitle',
  platformSetNativeMenu: 'platform:setNativeMenu',
  platformNativeMenuSelected: 'platform:nativeMenuSelected',
  platformRequestClose: 'platform:requestClose',
  platformIsSandboxDisabled: 'platform:isSandboxDisabled',
  platformSetCloseGuard: 'platform:setCloseGuard',
  platformConfirmClose: 'platform:confirmClose',
  platformBeforeClose: 'platform:beforeClose',
} as const

/** OS メニュー項目が選択されたときに main から renderer へ送る通知 */
export interface NativeMenuSelectionPayload {
  readonly session: string
  readonly id: string
}

/**
 * IPC の戻り値。`ipcMain.handle` で投げた値は renderer に届くまでに文字列になり `code` が失われるので、
 * 失敗も値として返し、preload で投げ直す。
 */
export type IpcResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: TepstError }

/** preload が `window.tepstElectron` で公開する API */
export interface TepstElectronApi {
  readonly engine: EngineTransport
  readonly platform: Pick<
    PlatformApi,
    | 'saveBinary'
    | 'saveSameNamePdf'
    | 'openDocument'
    | 'saveDocument'
    | 'createAssetStore'
    | 'pickImage'
    | 'importImage'
    | 'readAsset'
    | 'listAssets'
    | 'setAssetsExcluded'
    | 'recentFiles'
    | 'openRecentFile'
    | 'getSettings'
    | 'setSettings'
    | 'setWindowTitle'
    | 'requestClose'
  > & {
    isSandboxDisabled(): Promise<boolean>
    openAssociatedFile(): ReturnType<NonNullable<PlatformApi['associatedFiles']>['openNext']>
    onAssociatedFilePending(listener: () => void): Unsubscribe
    setNativeMenu(session: string, menus: readonly NativeMenu[]): Promise<void>
    onNativeMenuSelected(listener: (selection: NativeMenuSelectionPayload) => void): Unsubscribe
    setCloseGuard(enabled: boolean): Promise<void>
    confirmClose(): Promise<void>
    onBeforeClose(listener: () => void): Unsubscribe
  }
}
