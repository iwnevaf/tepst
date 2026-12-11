// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import { createEngine } from '@tepst/platform'
import { wrap } from 'comlink'

import { rejectOnWorkerFailure } from './worker-failure'

import type { EngineApi, EngineTransport } from '@tepst/platform'

/** Web Worker を起動し、その中の WASM のエンジンにつなぐ（03 §5.3） */
const connectWorker = (): EngineTransport => {
  const worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' })
  return rejectOnWorkerFailure(worker, wrap<EngineTransport>(worker))
}

/** Web 版の EngineApi を作る */
export const createWebEngine = (): EngineApi => createEngine(connectWorker())
