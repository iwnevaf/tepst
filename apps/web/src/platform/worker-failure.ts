// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#26)

import type { EngineTransport, TepstError } from '@tepst/platform'

/**
 * Worker そのものが失敗したら、`transport` の呼び出しも失敗させる。
 *
 * Comlink は応答の `message` しか待たないので、Worker の読み込みに失敗すると
 * （再デプロイで古くなったタブの 404、CSP など）呼び出しの Promise が終わらなくなる。
 */
export const rejectOnWorkerFailure = (
  worker: Pick<Worker, 'addEventListener'>,
  transport: EngineTransport,
): EngineTransport => {
  const failed = new Promise<never>((_resolve, reject) => {
    const fail = (): void => {
      const error: TepstError = { code: 'INTERNAL', message: 'エンジンの Worker を起動できません' }
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 境界のエラーは Error ではなく { code, message } で渡す（02 §8 の 8）
      reject(error)
    }
    worker.addEventListener('error', fail)
    worker.addEventListener('messageerror', fail)
  })
  // eslint-disable-next-line promise/prefer-await-to-then -- 呼び出しの前に失敗しても未処理の拒否にしない
  failed.catch(() => undefined)

  return {
    openDocument: (text, format) => Promise.race([transport.openDocument(text, format), failed]),
    writeDocument: (text, format) => Promise.race([transport.writeDocument(text, format), failed]),
    open: (storeId) => Promise.race([storeId === undefined ? transport.open() : transport.open(storeId), failed]),
    preview: (sessionId, docJson, optsJson) => Promise.race([transport.preview(sessionId, docJson, optsJson), failed]),
    check: (sessionId, docJson, optsJson) => Promise.race([transport.check(sessionId, docJson, optsJson), failed]),
    exportPdf: (sessionId, docJson, optsJson) =>
      Promise.race([transport.exportPdf(sessionId, docJson, optsJson), failed]),
    close: (sessionId) => Promise.race([transport.close(sessionId), failed]),
    openMathRenderer: () => Promise.race([transport.openMathRenderer(), failed]),
    renderMath: (rendererId, requestJson) => Promise.race([transport.renderMath(rendererId, requestJson), failed]),
    engineVersion: () => Promise.race([transport.engineVersion(), failed]),
    checkMath: (requestJson) => Promise.race([transport.checkMath(requestJson), failed]),
    closeMathRenderer: (rendererId) => Promise.race([transport.closeMathRenderer(rendererId), failed]),
  }
}
