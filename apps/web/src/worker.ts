// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)
// WASM のエンジンを動かす Web Worker。型変換の橋渡しだけを行う（02 §8 の 2）

import { toTepstError } from '@tepst/platform'
import { expose, transfer } from 'comlink'
import init, { Engine, Fonts, MathRenderer, checkMath, engineVersion, openDocument, writeDocument } from 'tepst-wasm'

import { createBundledFontLoader } from './bundled-fonts'

import type { EngineTransport, TepstError } from '@tepst/platform'

const wasmReady = init()
// Worker の起動と同時に読み、すべてのセッションと数式の描画で使い回す。
const getFonts = createBundledFontLoader(wasmReady, (files) => Fonts.load(files))
void getFonts()
const sessions = new Map<number, Engine>()
// 数式の描画もこの Worker で動くので、プレビューとは直列になる（03 §5.3）
const renderers = new Map<number, MathRenderer>()
let nextSessionId = 1
let nextRendererId = 1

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

const sessionOf = (sessionId: number): Engine => lookup(sessions, sessionId, 'セッション')
const rendererOf = (rendererId: number): MathRenderer => lookup(renderers, rendererId, '数式の描画')

/** WASM の初期化の失敗や panic も含めて、どの失敗も `{ code, message, detail? }` で返す（02 §8 の 8） */
const bridge = async <T>(run: () => T | Promise<T>): Promise<T> => {
  try {
    return await run()
  } catch (error: unknown) {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
    throw toTepstError(error)
  }
}

const transport: EngineTransport = {
  openDocument: (text, format) =>
    bridge(async () => {
      await wasmReady
      return openDocument(text, format)
    }),
  writeDocument: (text, format) =>
    bridge(async () => {
      await wasmReady
      return writeDocument(text, format)
    }),
  open: (storeId) =>
    bridge(async () => {
      // Web は Phase 2 まで画像の置き場を持たない。フォント取得の成否にかかわらず拒否する。
      if (storeId !== undefined) {
        const error: TepstError = {
          code: 'INTERNAL',
          message: 'Web 版では画像の置き場に結び付いたセッションを開けません',
        }
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
        throw error
      }
      const fonts = await getFonts()
      const engine = Engine.open(fonts)
      const sessionId = nextSessionId
      nextSessionId += 1
      sessions.set(sessionId, engine)
      return sessionId
    }),
  preview: (sessionId, docJson, optsJson) => bridge(() => sessionOf(sessionId).preview(docJson, optsJson)),
  check: (sessionId, docJson, optsJson) => bridge(() => sessionOf(sessionId).check(docJson, optsJson)),
  exportPdf: (sessionId, docJson, optsJson) =>
    bridge(() => {
      const pdf = sessionOf(sessionId).exportPdf(docJson, optsJson)
      // 大きなバイト列をコピーしないように、ArrayBuffer ごと渡す（02 §3）
      return transfer(pdf, [pdf.buffer])
    }),
  close: (sessionId) =>
    bridge(() => {
      sessionOf(sessionId).close()
      sessions.delete(sessionId)
    }),
  openMathRenderer: () =>
    bridge(async () => {
      const fonts = await getFonts()
      const rendererId = nextRendererId
      nextRendererId += 1
      renderers.set(rendererId, MathRenderer.open(fonts))
      return rendererId
    }),
  renderMath: (rendererId, requestJson) => bridge(() => rendererOf(rendererId).render(requestJson)),
  closeMathRenderer: (rendererId) =>
    bridge(() => {
      rendererOf(rendererId).close()
      renderers.delete(rendererId)
    }),
  engineVersion: () =>
    bridge(async () => {
      await wasmReady
      return engineVersion()
    }),
  checkMath: (requestJson) =>
    bridge(async () => {
      await wasmReady
      return checkMath(requestJson)
    }),
}

expose(transport)
