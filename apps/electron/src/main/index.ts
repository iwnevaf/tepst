// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)
// main プロセス。napi のアドオンを読み込み、IPC で応える

import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'

import { createDocumentFileHandlers, DOCUMENT_FILTERS, IMAGE_FILTERS, type DocumentDialogs } from './document-files'
import { createEngineTransport } from './engine'
import { toIpcResult } from './ipc-result'
import { loadNative } from './native'
import { createNativeMenuController, registerNativeMenuIpc, type NativeMenuController } from './native-menu'
import { IPC_CHANNELS } from '../shared/ipc'

import type { AppSettings, DocumentFormat, FileFilter, FileHandle } from '@tepst/platform'
import type { WebContents } from 'electron'

interface WindowCloseState {
  guarded: boolean
  allowClose: boolean
}

const associatedPaths: string[] = []

/** URL はローカルの file: だけを受け取る。相対パスは起動元の作業ディレクトリで解決する。 */
const associatedPath = (arg: string): string | undefined => {
  if (arg.startsWith('-')) return undefined
  const urlScheme = /^[a-z][\w+.-]*:/iu.exec(arg)
  let path = arg
  if (urlScheme !== null && !isAbsolute(arg)) {
    try {
      path = fileURLToPath(arg)
    } catch {
      return undefined
    }
  }
  if (extname(path).toLowerCase() !== '.tepst') return undefined
  if (process.platform === 'win32') return resolve(path)
  if (isAbsolute(path)) return path
  // POSIX ではリンクの後ろにある「..」を OS が解決するまで残す。
  const cwd = process.cwd()
  return `${cwd}${cwd.endsWith('/') ? '' : '/'}${path}`
}

const closeStates = new WeakMap<BrowserWindow, WindowCloseState>()

const getCloseState = (window: BrowserWindow): WindowCloseState => {
  let state = closeStates.get(window)
  if (state === undefined) {
    state = { guarded: false, allowClose: false }
    closeStates.set(window, state)
  }
  return state
}

/** IPC を送ってきた窓を親にしたダイアログ。親の窓を渡してモーダルにする */
const documentDialogs = (sender: WebContents): DocumentDialogs => {
  const window = BrowserWindow.fromWebContents(sender)
  const toFilters = (filters: readonly FileFilter[]): Electron.FileFilter[] =>
    filters.map(({ name, extensions }) => ({ name, extensions: [...extensions] }))
  const filters = toFilters(DOCUMENT_FILTERS)
  const pickFile = async (fileFilters: Electron.FileFilter[]): Promise<string | null> => {
    const options = { properties: ['openFile' as const], filters: fileFilters }
    const result = await (window === null ? dialog.showOpenDialog(options) : dialog.showOpenDialog(window, options))
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }
  return {
    pickOpenPath: () => pickFile(filters),
    pickImagePath: () => pickFile(toFilters(IMAGE_FILTERS)),
    pickSavePath: async (suggestedName) => {
      const options = { defaultPath: suggestedName, filters }
      const result = await (window === null ? dialog.showSaveDialog(options) : dialog.showSaveDialog(window, options))
      return result.canceled ? null : result.filePath
    },
  }
}

/**
 * 同梱フォントのディレクトリ（03 §3.3）。配布物では electron-builder の `extraResources` が `resources/fonts/` を
 * `resources/fonts/` に写す。開発中はリポジトリの正本を読む（`app.getAppPath()` は `apps/electron`）
 */
const fontsDir = (): string =>
  app.isPackaged ? join(process.resourcesPath, 'fonts') : join(app.getAppPath(), '..', '..', 'resources', 'fonts')

/**
 * `@preview` パッケージのキャッシュ先（03 §3.2・02 §7.2 の 1）。
 * Electron の `app.getPath` には `'cache'` が無い（Electron 45）ため、Linux は XDG キャッシュ仕様に従い、
 * それ以外の開発環境では `sessionData` 配下を使う。
 */
const packagesCacheDir = (): string => {
  if (process.platform === 'linux') {
    const xdgCacheHome = process.env.XDG_CACHE_HOME
    if (xdgCacheHome !== undefined && xdgCacheHome !== '' && isAbsolute(xdgCacheHome)) {
      return join(xdgCacheHome, 'tepst', 'packages')
    }
    return join(app.getPath('home'), '.cache', 'tepst', 'packages')
  }
  return join(app.getPath('sessionData'), 'packages')
}

const registerIpcHandlers = (nativeMenu: NativeMenuController): void => {
  const native = loadNative()
  // 開いた文書のパスと作業ディレクトリは main（napi）だけが持つ（03 §5.2）
  const files = native.DocumentFiles.create()
  // 設定と最近使ったファイルの保存先は Electron の userData を渡す（02 §7.2 の 1）
  const storageDir = app.getPath('userData')
  const settings = native.SettingsStore.open(storageDir)
  const recent = native.RecentFilesStore.open(storageDir)
  const engine = createEngineTransport(native, files, fontsDir(), packagesCacheDir())
  const documents = createDocumentFileHandlers(native, files, recent)
  app.on('will-quit', () => {
    files.removeWorkDirs()
  })

  ipcMain.handle(IPC_CHANNELS.engineOpenDocument, (_event, text: string, format: DocumentFormat) =>
    toIpcResult(() => engine.openDocument(text, format)),
  )
  ipcMain.handle(IPC_CHANNELS.engineWriteDocument, (_event, text: string, format: DocumentFormat) =>
    toIpcResult(() => engine.writeDocument(text, format)),
  )
  // storeId は renderer から届くので unknown で受け、transport が形を確かめる
  ipcMain.handle(IPC_CHANNELS.engineOpen, (_event, storeId: unknown) =>
    toIpcResult(() => engine.open(storeId as string | undefined)),
  )
  ipcMain.handle(IPC_CHANNELS.enginePreview, (_event, sessionId: number, docJson: string, optsJson: string) =>
    toIpcResult(() => engine.preview(sessionId, docJson, optsJson)),
  )
  ipcMain.handle(IPC_CHANNELS.engineCheck, (_event, sessionId: number, docJson: string, optsJson: string) =>
    toIpcResult(() => engine.check(sessionId, docJson, optsJson)),
  )
  ipcMain.handle(IPC_CHANNELS.engineExportPdf, (_event, sessionId: number, docJson: string, optsJson: string) =>
    toIpcResult(() => engine.exportPdf(sessionId, docJson, optsJson)),
  )
  ipcMain.handle(IPC_CHANNELS.engineClose, (_event, sessionId: number) => toIpcResult(() => engine.close(sessionId)))
  ipcMain.handle(IPC_CHANNELS.engineOpenMathRenderer, () => toIpcResult(() => engine.openMathRenderer()))
  ipcMain.handle(IPC_CHANNELS.engineRenderMath, (_event, rendererId: number, requestJson: string) =>
    toIpcResult(() => engine.renderMath(rendererId, requestJson)),
  )
  ipcMain.handle(IPC_CHANNELS.engineCloseMathRenderer, (_event, rendererId: number) =>
    toIpcResult(() => engine.closeMathRenderer(rendererId)),
  )
  ipcMain.handle(IPC_CHANNELS.engineVersion, () => toIpcResult(() => engine.engineVersion()))
  ipcMain.handle(IPC_CHANNELS.engineCheckMath, (_event, requestJson: string) =>
    toIpcResult(() => engine.checkMath(requestJson)),
  )
  // 保存先は main のダイアログで選ぶ。renderer からパスを受け取らないので、任意のパスには書けない
  ipcMain.handle(
    IPC_CHANNELS.platformSaveBinary,
    (event, data: Uint8Array, suggestedName: string, filters: readonly FileFilter[]) =>
      toIpcResult(async (): Promise<FileHandle | null> => {
        const options = {
          defaultPath: suggestedName,
          filters: filters.map(({ name, extensions }) => ({ name, extensions: [...extensions] })),
        }
        // 親の窓を渡してモーダルにする
        const window = BrowserWindow.fromWebContents(event.sender)
        const result = await (window === null ? dialog.showSaveDialog(options) : dialog.showSaveDialog(window, options))
        if (result.canceled) {
          return null
        }
        await native.writeBinary(result.filePath, data)
        return { id: result.filePath, name: basename(result.filePath) }
      }),
  )
  // renderer から受け取るのは `.tepst` のトークンと PDF だけ。書く場所は Rust がトークンから決める（#555）
  ipcMain.handle(IPC_CHANNELS.platformSaveSameNamePdf, (_event, file: unknown, data: unknown, overwrite: unknown) =>
    toIpcResult(() => documents.saveSameNamePdf(file, data, overwrite)),
  )
  ipcMain.handle(IPC_CHANNELS.platformOpenDocument, (event) =>
    toIpcResult(() => documents.openDocument(documentDialogs(event.sender))),
  )
  ipcMain.handle(IPC_CHANNELS.platformOpenAssociatedFile, (event) =>
    toIpcResult(async () => {
      const path = associatedPaths.shift()
      if (associatedPaths.length > 0) event.sender.send(IPC_CHANNELS.platformAssociatedFilePending)
      return path === undefined ? null : documents.openPath(path)
    }),
  )
  // renderer から受け取るのは文書とトークンだけ。形は main で確かめる
  ipcMain.handle(IPC_CHANNELS.platformSaveDocument, (event, file: unknown, target: unknown) =>
    toIpcResult(() => documents.saveDocument(documentDialogs(event.sender), file, target)),
  )
  ipcMain.handle(IPC_CHANNELS.platformCreateAssetStore, () => toIpcResult(() => documents.createAssetStore()))
  ipcMain.handle(IPC_CHANNELS.platformPickImage, (event, store: unknown) =>
    toIpcResult(() => documents.pickImage(documentDialogs(event.sender), store)),
  )
  ipcMain.handle(IPC_CHANNELS.platformImportImage, (_event, store: unknown, data: unknown) =>
    toIpcResult(() => documents.importImage(store, data)),
  )
  ipcMain.handle(IPC_CHANNELS.platformReadAsset, (_event, store: unknown, id: unknown, maxEdge: unknown) =>
    toIpcResult(() => documents.readAsset(store, id, maxEdge)),
  )
  ipcMain.handle(IPC_CHANNELS.platformListAssets, (_event, store: unknown) =>
    toIpcResult(() => documents.listAssets(store)),
  )
  ipcMain.handle(IPC_CHANNELS.platformSetAssetsExcluded, (_event, store: unknown, ids: unknown, excluded: unknown) =>
    toIpcResult(() => documents.setAssetsExcluded(store, ids, excluded)),
  )
  ipcMain.handle(IPC_CHANNELS.platformRecentFiles, () => toIpcResult(() => Promise.resolve(documents.recentFiles())))
  // AppImage の AppRun は、ユーザー名前空間を使えない環境で --no-sandbox を足して起動する。止められないので、画面で警告する
  // （02 §8 の 7 の例外。07 §4.1）
  ipcMain.handle(IPC_CHANNELS.platformIsSandboxDisabled, () =>
    toIpcResult(() => Promise.resolve(app.commandLine.hasSwitch('no-sandbox'))),
  )
  ipcMain.handle(IPC_CHANNELS.platformOpenRecentFile, (_event, id: unknown) =>
    toIpcResult(() => documents.openRecentFile(id)),
  )
  ipcMain.handle(IPC_CHANNELS.platformGetSettings, () =>
    toIpcResult(() => Promise.resolve(JSON.parse(settings.get()) as AppSettings)),
  )
  ipcMain.handle(IPC_CHANNELS.platformSetSettings, (_event, patch: unknown) =>
    toIpcResult(() => {
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw { code: 'INTERNAL', message: '設定の更新内容が正しくありません' }
      }
      const record = patch as Record<string, unknown>
      if (
        record.splitRatio !== undefined &&
        (typeof record.splitRatio !== 'number' || !Number.isFinite(record.splitRatio))
      ) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw { code: 'INTERNAL', message: '分割比率は有限の数でなければなりません' }
      }
      if (
        record.editorZoom !== undefined &&
        (typeof record.editorZoom !== 'number' || !Number.isFinite(record.editorZoom))
      ) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw { code: 'INTERNAL', message: 'エディタの倍率は有限の数でなければなりません' }
      }
      settings.set(JSON.stringify(patch))
      return Promise.resolve()
    }),
  )
  ipcMain.handle(IPC_CHANNELS.platformSetWindowTitle, (event, title: unknown) =>
    toIpcResult(() => {
      if (typeof title !== 'string') {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは { code, message } で渡す（02 §8 の 8）
        throw { code: 'INTERNAL', message: 'タイトルは文字列でなければなりません' }
      }
      BrowserWindow.fromWebContents(event.sender)?.setTitle(title)
      return Promise.resolve()
    }),
  )
  registerNativeMenuIpc(ipcMain, nativeMenu)
  ipcMain.handle(IPC_CHANNELS.platformSetCloseGuard, (event, enabled: unknown) =>
    toIpcResult(() => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (window !== null) {
        const state = getCloseState(window)
        state.guarded = enabled === true
        if (!state.guarded) state.allowClose = false
      }
      return Promise.resolve()
    }),
  )
  ipcMain.handle(IPC_CHANNELS.platformConfirmClose, (event) =>
    toIpcResult(() => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (window !== null) {
        const state = getCloseState(window)
        state.allowClose = true
        try {
          window.close()
        } catch (error) {
          state.allowClose = false
          throw error
        }
      }
      return Promise.resolve()
    }),
  )
  ipcMain.handle(IPC_CHANNELS.platformRequestClose, (event) =>
    toIpcResult(() => {
      BrowserWindow.fromWebContents(event.sender)?.close()
      return Promise.resolve()
    }),
  )
}

const createWindow = async (nativeMenu: NativeMenuController): Promise<void> => {
  const window = new BrowserWindow({
    width: 1024,
    height: 768,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      // 02 §8 の 7
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  nativeMenu.registerWindow(window)
  // ファイルのドロップなどで、画面がファイル（別のページ）へ移動しないようにする（#493。04 §4.6）。renderer でも既定の動作を
  // 止めるが（packages/app の file-drop-guard.ts）、漏れても移らない。読み込み（loadFile・loadURL）と再読み込みはここを通らない
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  window.on('close', (event) => {
    const state = getCloseState(window)
    if (state.allowClose) {
      state.allowClose = false
      return
    }
    if (state.guarded) {
      event.preventDefault()
      window.webContents.send(IPC_CHANNELS.platformBeforeClose)
    }
  })
  // 既定のメニューの開発者ツールが無くなるので、開発時だけ環境変数で開けるようにする
  if (!app.isPackaged && process.env.TEPST_DEVTOOLS === '1') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  // 配布物が環境変数で別のページを読まないように、開発時だけ見る
  const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  await (devServerUrl === undefined
    ? window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    : window.loadURL(devServerUrl))
}

app.on('window-all-closed', () => {
  app.quit()
})

const start = async (): Promise<void> => {
  try {
    await app.whenReady()
    // renderer から Tepst のメニューが届くまで既定のメニューバーを一瞬も出さない（#299・#475）。
    // macOS はアプリケーションメニューが無いと標準のショートカットに影響するので別途扱う。
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null)
    }
    const nativeMenu = createNativeMenuController({
      buildFromTemplate: (template) => Menu.buildFromTemplate(template),
      fromWebContents: (sender) => BrowserWindow.fromWebContents(sender),
      platform: process.platform,
    })
    registerIpcHandlers(nativeMenu)
    await createWindow(nativeMenu)
  } catch (error: unknown) {
    // アドオンが読めないときなど。窓が出ないまま動き続けないように、見せてから終わる
    dialog.showErrorBox('Tepst を起動できません', String(error))
    app.exit(1)
  }
}

// 転送する引数は Chromium が加工する前の値を使い、起動した側で絶対パスにする。
const launchPaths = process.argv.slice(process.defaultApp ? 2 : 1).flatMap((arg) => associatedPath(arg) ?? [])
if (app.requestSingleInstanceLock({ paths: launchPaths })) {
  associatedPaths.push(...launchPaths)
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (typeof data === 'object' && data !== null && 'paths' in data && Array.isArray(data.paths)) {
      for (const path of data.paths) {
        if (typeof path === 'string' && isAbsolute(path) && extname(path).toLowerCase() === '.tepst') {
          associatedPaths.push(path)
        }
      }
    }
    const window = BrowserWindow.getAllWindows()[0]
    if (window !== undefined) {
      if (window.isMinimized()) window.restore()
      window.focus()
      if (associatedPaths.length > 0) window.webContents.send(IPC_CHANNELS.platformAssociatedFilePending)
    }
  })
  void start()
} else {
  app.quit()
}
