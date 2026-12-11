// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#128)

import { describe, expect, it, vi } from 'vitest'

import { createCachedMathRenderer } from './math-renderer'

import type { MathRenderer, MathRenderRequest, MathRenderResult } from '@tepst/platform'

const request: MathRenderRequest = {
  src: 'x',
  syntax: 'typst',
  mode: 'inline',
  style: { font: ['XITS', 'Noto Serif JP'], size: '10.5pt', lang: 'ja', leading: '1.0em' },
}

const rendered: MathRenderResult = { type: 'rendered', svg: '<svg/>', widthPt: 1, heightPt: 1, baselinePt: 1 }

const fixture = () => {
  const render = vi.fn<MathRenderer['render']>().mockResolvedValue(rendered)
  const close = vi.fn<MathRenderer['close']>().mockResolvedValue(undefined)
  const open = vi.fn<() => Promise<MathRenderer>>().mockResolvedValue({ render, close })
  return { ...createCachedMathRenderer(open), engineRender: render, engineClose: close, open }
}

describe('本文の数式のキャッシュ', () => {
  it('要求全体で区別し、同じ式の処理中と完了後の要求をまとめる', async () => {
    const { render, engineRender, open, close, engineClose } = fixture()
    expect(open).not.toHaveBeenCalled()
    await Promise.all([
      render(request),
      render({
        style: { leading: '1.0em', lang: 'ja', font: ['XITS', 'Noto Serif JP'], size: '10.5pt' },
        mode: 'inline',
        syntax: 'typst',
        src: 'x',
      }),
    ])
    await render(request)
    expect(engineRender).toHaveBeenCalledExactlyOnceWith(request)

    const different: MathRenderRequest[] = [
      { ...request, src: 'y' },
      { ...request, syntax: 'latex' },
      { ...request, mode: 'display' },
      { ...request, style: { ...request.style, font: request.style.font.toReversed() } },
      { ...request, style: { ...request.style, size: '21pt' } },
      { ...request, style: { ...request.style, lang: 'en' } },
      { ...request, style: { ...request.style, leading: '2.0em' } },
    ]
    await Promise.all(different.map(render))
    expect(engineRender.mock.calls.map(([arg]) => arg)).toEqual([request, ...different])
    expect(open).toHaveBeenCalledOnce()
    await close()
    await close()
    expect(engineClose).toHaveBeenCalledOnce()
  })

  it('式の失敗を保持し、INTERNAL の後には同じ要求を描き直せる', async () => {
    const { render, engineRender, open, close, engineClose } = fixture()
    const failed: MathRenderResult = { type: 'failed', diagnostics: [] }
    const error = { code: 'INTERNAL', message: '失敗' }
    engineRender.mockResolvedValueOnce(failed).mockRejectedValueOnce(error)
    expect(await render(request)).toBe(failed)
    expect(await render(request)).toBe(failed)
    const next = { ...request, src: 'y' }
    await expect(render(next)).rejects.toEqual(error)
    expect(await render(next)).toBe(rendered)
    expect(engineRender).toHaveBeenCalledTimes(3)
    expect(open).toHaveBeenCalledTimes(2)
    await close()
    expect(engineClose).toHaveBeenCalledTimes(2)
  })

  it('キャッシュの容量を超えると最後に使われてから長い結果を外す', async () => {
    const { render, engineRender, close } = fixture()
    engineRender.mockResolvedValue({ ...rendered, svg: 'x'.repeat(1024 * 1024) })
    const second = { ...request, src: '2' }
    await render(request)
    await render(second)
    await render({ ...request, src: '3' })
    await render(request)
    await render({ ...request, src: '4' })
    await render(request)
    expect(engineRender).toHaveBeenCalledTimes(4)
    await render(second)
    expect(engineRender).toHaveBeenCalledTimes(5)
    await close()
  })

  it('小さい式でも 513 件目を保存すると、参照の古い結果を外す', async () => {
    const { render, engineRender, close } = fixture()
    const early = { ...request, src: 'early' }
    await render(request)
    await render(early)
    for (let index = 0; index < 510; index += 1) {
      await render({ ...request, src: `x_${String(index)}` })
    }
    await render(request)
    expect(engineRender).toHaveBeenCalledTimes(512)
    await render({ ...request, src: 'new' })
    await render(request)
    expect(engineRender).toHaveBeenCalledTimes(513)
    await render(early)
    expect(engineRender).toHaveBeenCalledTimes(514)
    await close()
  })

  it('開いている途中で終了すると描画せず、開いた描画器だけを閉じる', async () => {
    const { render, open, close, engineClose, engineRender } = fixture()
    let finishOpening: (() => void) | undefined
    open.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOpening = () => {
          resolve({ render: engineRender, close: engineClose })
        }
      }),
    )
    const drawing = expect(render(request)).rejects.toThrow('数式の描画を終了しました')
    await Promise.resolve()
    expect(open).toHaveBeenCalledOnce()
    const queued = expect(render({ ...request, src: 'y' })).rejects.toThrow('数式の描画を終了しました')
    const closing = close()
    finishOpening?.()
    await Promise.all([drawing, queued, closing])
    expect(engineRender).not.toHaveBeenCalled()
    expect(engineClose).toHaveBeenCalledOnce()
  })
})
