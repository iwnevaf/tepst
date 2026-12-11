// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import type {
  NativeDocumentFiles,
  NativeEngine,
  NativeFonts,
  NativeMathRenderer,
  NativeModule,
  NativePackages,
} from './native'
import type {
  CheckResult,
  EngineTransport,
  EngineVersion,
  MathCheckResult,
  MathRenderResult,
  OpenedDocument,
  PreviewResult,
  TepstError,
} from '@tepst/platform'

/** ID の表から取り出す。無ければ `{ code: 'INTERNAL' }` を投げる */
const lookup = <T>(table: ReadonlyMap<number, T>, id: number, name: string): T => {
  const value = table.get(id)
  if (value === undefined) {
    const error: TepstError = { code: 'INTERNAL', message: `${name} ${String(id)} は開かれていません` }
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
    throw error
  }
  return value
}

/**
 * napi の `Engine` をセッション ID で、`MathRenderer` を描画の ID で扱えるようにする
 * （Tauri の `State` と同じ役割。03 §5.1・§5.2）。
 * `fontsDir` は同梱フォントのディレクトリで、初めてセッションか数式の描画を開くときに 1 回だけ読み、
 * すべてのセッションと数式の描画で共有する（03 §3.3）。読めなければ開くたびに読み直し、その誤りを返す
 */
export const createEngineTransport = (
  native: Pick<
    NativeModule,
    'Fonts' | 'Packages' | 'Engine' | 'MathRenderer' | 'openDocument' | 'writeDocument' | 'checkMath' | 'engineVersion'
  >,
  files: NativeDocumentFiles,
  fontsDir: string,
  packagesCacheDir: string,
): EngineTransport => {
  const sessions = new Map<number, NativeEngine>()
  const renderers = new Map<number, NativeMathRenderer>()
  let nextSessionId = 1
  let nextRendererId = 1
  let fonts: NativeFonts | undefined
  let packages: NativePackages | undefined
  const bundledFonts = (): NativeFonts => (fonts ??= native.Fonts.load(fontsDir))
  const packageCache = (): NativePackages => (packages ??= native.Packages.open(packagesCacheDir))

  const sessionOf = (sessionId: number): NativeEngine => lookup(sessions, sessionId, 'セッション')
  const rendererOf = (rendererId: number): NativeMathRenderer => lookup(renderers, rendererId, '数式の描画')

  return {
    openDocument: async (text, format) =>
      JSON.parse(await native.openDocument(text, JSON.stringify(format))) as OpenedDocument,
    writeDocument: (text, format) => native.writeDocument(text, JSON.stringify(format)),
    // eslint-disable-next-line @typescript-eslint/require-await -- 同期の例外も reject で返す
    open: async (storeId) => {
      // renderer から届く値なので、形を確かめる（文字列でなければ INTERNAL）
      if (storeId !== undefined && typeof storeId !== 'string') {
        const error: TepstError = { code: 'INTERNAL', message: '画像の置き場の ID が正しくありません' }
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
        throw error
      }
      // 置き場があれば、その画像を読む（03 §5.2）
      const engine =
        storeId === undefined
          ? native.Engine.open(bundledFonts(), packageCache())
          : native.Engine.openWithAssets(bundledFonts(), packageCache(), files, storeId)
      const sessionId = nextSessionId
      nextSessionId += 1
      sessions.set(sessionId, engine)
      return sessionId
    },
    // napi は結果を JSON の文字列で返す（03 §5.2）。形は Rust の型（ts-rs で生成）と同じ
    preview: async (sessionId, docJson, optsJson) =>
      JSON.parse(await sessionOf(sessionId).preview(docJson, optsJson)) as PreviewResult,
    check: async (sessionId, docJson, optsJson) =>
      JSON.parse(await sessionOf(sessionId).check(docJson, optsJson)) as CheckResult,
    exportPdf: async (sessionId, docJson, optsJson) => {
      // IPC で渡すので、Buffer を Uint8Array にしておく
      return new Uint8Array(await sessionOf(sessionId).exportPdf(docJson, optsJson))
    },
    close: async (sessionId) => {
      const session = sessionOf(sessionId)
      sessions.delete(sessionId)
      await session.close()
    },
    // eslint-disable-next-line @typescript-eslint/require-await -- 同期の例外も reject で返す
    openMathRenderer: async () => {
      const renderer = native.MathRenderer.open(bundledFonts())
      const rendererId = nextRendererId
      nextRendererId += 1
      renderers.set(rendererId, renderer)
      return rendererId
    },
    renderMath: async (rendererId, requestJson) =>
      JSON.parse(await rendererOf(rendererId).render(requestJson)) as MathRenderResult,
    // eslint-disable-next-line @typescript-eslint/require-await -- 同期の例外も reject で返す
    closeMathRenderer: async (rendererId) => {
      const renderer = rendererOf(rendererId)
      try {
        renderer.close()
      } finally {
        renderers.delete(rendererId)
      }
    },
    // 版を返す API がない古いアドオンや、文字列だけを返す古いアドオンも、ほかの操作に影響せず ping の失敗として扱う。
    engineVersion: async () => Promise.resolve(JSON.parse(native.engineVersion()) as EngineVersion),
    checkMath: async (requestJson) => JSON.parse(await native.checkMath(requestJson)) as MathCheckResult,
  }
}
