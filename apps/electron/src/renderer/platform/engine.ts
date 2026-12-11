// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#27)

import { createEngine } from '@tepst/platform'

import type { EngineApi } from '@tepst/platform'

/** Electron 版の EngineApi を作る。エンジンは main プロセスで動く（03 §5.2） */
export const createElectronEngine = (): EngineApi => createEngine(window.tepstElectron.engine)
