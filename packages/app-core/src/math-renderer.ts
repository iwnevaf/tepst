// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#128)

import { isTepstError } from '@tepst/platform'

import type { EngineApi, MathRenderer, MathRenderRequest, MathRenderResult } from '@tepst/platform'

interface CachedMathRenderer {
  readonly render: MathRenderer['render']
  readonly close: MathRenderer['close']
}

const MAX_ENTRIES = 512
const MAX_CODE_UNITS = 4 * 1024 * 1024

/** アプリに 1 つの描画器を遅延して開く。未処理の要求をまとめ、同時にエンジンへ渡す式は 1 つにする。 */
export const createCachedMathRenderer = (open: EngineApi['openMathRenderer']): CachedMathRenderer => {
  const cache = new Map<string, { result: MathRenderResult; size: number }>()
  const pending = new Map<string, Promise<MathRenderResult>>()
  let cacheSize = 0
  let last: Promise<void> = Promise.resolve()
  let renderer: MathRenderer | undefined
  let closing: Promise<void> | undefined
  let isDisposed = false

  const remember = (key: string, result: MathRenderResult): void => {
    const size = key.length + (result.type === 'rendered' ? result.svg.length : JSON.stringify(result).length)
    if (size > MAX_CODE_UNITS || isDisposed) return
    cache.set(key, { result, size })
    cacheSize += size
    for (const [oldKey, old] of cache) {
      if (cache.size <= MAX_ENTRIES && cacheSize <= MAX_CODE_UNITS) break
      cache.delete(oldKey)
      cacheSize -= old.size
    }
  }

  const closeRenderer = async (): Promise<void> => {
    const current = renderer
    renderer = undefined
    try {
      await current?.close()
    } catch {
      // 破棄時の失敗で、画面の終了や後続の描画を止めない。
    }
  }

  const ensureOpen = (): void => {
    if (isDisposed) throw new Error('数式の描画を終了しました')
  }

  const renderAfter = async (
    previous: Promise<void>,
    key: string,
    request: MathRenderRequest,
  ): Promise<MathRenderResult> => {
    await previous
    try {
      ensureOpen()
      renderer ??= await open()
      ensureOpen()
      try {
        const result = await renderer.render(request)
        remember(key, result)
        return result
      } catch (error: unknown) {
        // panic 後は同じ描画器で INTERNAL が続く。次の要求で新しく開く。
        if (isTepstError(error) && error.code === 'INTERNAL') {
          await closeRenderer()
        }
        throw error
      }
    } finally {
      pending.delete(key)
    }
  }

  const waitForRender = async (rendering: Promise<MathRenderResult>): Promise<void> => {
    try {
      await rendering
    } catch {
      // 失敗は要求元に返る。後続の要求はそのまま処理する。
    }
  }

  const closeAfter = async (previous: Promise<void>): Promise<void> => {
    await previous
    await closeRenderer()
  }

  return {
    render: async (request) => {
      ensureOpen()
      const {
        src,
        syntax,
        mode,
        style: { font, size, lang, leading },
      } = request
      const normalized: MathRenderRequest = { src, syntax, mode, style: { font: [...font], size, lang, leading } }
      const key = JSON.stringify(normalized)
      const cached = cache.get(key)
      if (cached !== undefined) {
        cache.delete(key)
        cache.set(key, cached)
        return cached.result
      }
      const existing = pending.get(key)
      if (existing !== undefined) return existing
      const next = renderAfter(last, key, normalized)
      pending.set(key, next)
      last = waitForRender(next)
      return next
    },
    close: () => {
      isDisposed = true
      cache.clear()
      cacheSize = 0
      closing ??= closeAfter(last)
      return closing
    },
  }
}
