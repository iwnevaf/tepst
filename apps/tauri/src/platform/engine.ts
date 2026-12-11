// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)

import { invoke } from '@tauri-apps/api/core'
import { createEngine } from '@tepst/platform'

import type {
  CheckResult,
  EngineApi,
  EngineTransport,
  EngineVersion,
  MathCheckResult,
  MathRenderResult,
  PreviewResult,
  TepstError,
} from '@tepst/platform'

/** Tauri command につなぐ。コマンド名は 03 §5 の表にそろえる */
const transport: EngineTransport = {
  openDocument: (text, format) => invoke('engine_open_document', { text, format }),
  writeDocument: (text, format) => invoke('engine_write_document', { text, format }),
  // Tauri は `null` を引数が無いのと同じに読むので、文字列でない値はここで断る（Electron・WASM と同じく INTERNAL）
  open: async (storeId) => {
    if (storeId === undefined) return invoke<number>('engine_open')
    if (typeof storeId !== 'string') {
      const error: TepstError = { code: 'INTERNAL', message: '画像の置き場の ID が正しくありません' }
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
      throw error
    }
    return invoke<number>('engine_open', { storeId })
  },
  preview: (sessionId, docJson, optsJson) => invoke<PreviewResult>('engine_preview', { sessionId, docJson, optsJson }),
  check: (sessionId, docJson, optsJson) => invoke<CheckResult>('engine_check', { sessionId, docJson, optsJson }),
  // Rust の Response は ArrayBuffer で届く（03 §5.1）
  exportPdf: async (sessionId, docJson, optsJson) =>
    new Uint8Array(await invoke<ArrayBuffer>('engine_export_pdf', { sessionId, docJson, optsJson })),
  close: (sessionId) => invoke<undefined>('engine_close', { sessionId }),
  // 数式の描画はセッションと別の表・別のロックで、ネイティブで動く（03 §5.1）
  openMathRenderer: () => invoke<number>('engine_open_math_renderer'),
  renderMath: (rendererId, requestJson) => invoke<MathRenderResult>('engine_render_math', { rendererId, requestJson }),
  closeMathRenderer: (rendererId) => invoke<undefined>('engine_close_math_renderer', { rendererId }),
  engineVersion: () => invoke<EngineVersion>('engine_version'),
  // 書き方の検査はコンパイルしないので、数式の描画の表を使わない（03 §2.7）
  checkMath: (requestJson) => invoke<MathCheckResult>('engine_check_math', { requestJson }),
}

/** Tauri 版の EngineApi を作る。エンジンは Rust プロセスで動く（03 §5.1） */
export const createTauriEngine = (): EngineApi => createEngine(transport)
