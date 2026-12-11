// 初版: Claude Code / Opus 5.5 / 2026-11-20 (#284)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createMathPreview,
  isMathSyntax,
  MATH_PREVIEW_MAX_DELAY_MS,
  MATH_PREVIEW_SETTLE_MS,
  MATH_PREVIEW_SLOW_MS,
} from './math-preview'

import type { MathPreviewState } from './app-state'
import type { MathRenderRequest, MathRenderResult, MathStyle } from '@tepst/platform'

const STYLE: MathStyle = { font: ['XITS'], size: '10.5pt', lang: 'ja', leading: '1.0em' }

const rendered = (src: string): MathRenderResult => ({
  type: 'rendered',
  svg: `<svg>${src}</svg>`,
  widthPt: 1,
  heightPt: 2,
  baselinePt: 1.5,
})

/** 結果を後から返す組版。返す順を入れ替えて、古い結果を捨てることを確かめる */
const createDeferredRender = () => {
  const pending: { request: MathRenderRequest; resolve: (result: MathRenderResult) => void }[] = []
  const render = vi.fn(
    (request: MathRenderRequest) =>
      new Promise<MathRenderResult>((resolve) => {
        pending.push({ request, resolve })
      }),
  )
  return { render, pending }
}

const createFixture = (render: (request: MathRenderRequest) => Promise<MathRenderResult>) => {
  const published: MathPreviewState[] = []
  const getStyle = vi.fn(() => STYLE)
  const preview = createMathPreview({
    render,
    getStyle,
    publish: (state) => {
      published.push(state)
    },
  })
  return { preview, published, getStyle }
}

/** Promise の解決を進める（偽のタイマーでは microtask は自動で進まない） */
const settle = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createMathPreview', () => {
  const diagnostics = [{ severity: 'error' as const, message: 'unknown variable', hints: [] }]
  const failed: MathPreviewState = { status: 'failed', diagnostics, errorCode: null }
  const inputOptions = { isComposing: false }
  const openOptions = { isComposing: false, isImmediate: true }
  const typst = (src: string) => ({ src, syntax: 'typst' as const })
  const result = (src: string): MathPreviewState => ({
    status: 'rendered',
    svg: `<svg>${src}</svg>`,
    widthPt: 1,
    heightPt: 2,
    baselinePt: 1.5,
  })
  const sources = (pending: readonly { readonly request: MathRenderRequest }[]): string[] =>
    pending.map(({ request }) => request.src)

  /** 式を開き、組版に `durationMs` かかったことにする */
  const openSlow = async (durationMs: number) => {
    const deferred = createDeferredRender()
    const fixture = createFixture(deferred.render)
    fixture.preview.update(typst('slow'), 'inline', openOptions)
    vi.advanceTimersByTime(durationMs)
    deferred.pending[0]?.resolve(rendered('slow'))
    await settle()
    return { ...fixture, pending: deferred.pending }
  }

  it('組版が速ければ、入力のたびに待たずに組版し、結果をすぐに知らせる', async () => {
    const render = vi.fn((request: MathRenderRequest) => Promise.resolve(rendered(request.src)))
    const { preview, published } = createFixture(render)

    expect(preview.update(typst('x'), 'inline', openOptions)).toEqual({ status: 'pending' })
    await settle()
    for (const src of ['x^', 'x^2']) {
      preview.update(typst(src), 'inline', inputOptions)
      await settle()
    }

    expect(render.mock.calls.map(([request]) => request)).toEqual(
      ['x', 'x^', 'x^2'].map((src) => ({ src, syntax: 'typst', mode: 'inline', style: STYLE })),
    )
    expect(published).toEqual([result('x'), result('x^'), result('x^2')])
  })

  it('同時に走る組版は 1 つまでで、その間の入力は最後の 1 つだけを続けて組版する。古い結果は知らせない', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)

    for (const src of ['a', 'ab', 'abc', 'abcd']) preview.update(typst(src), 'inline', inputOptions)
    await settle()
    expect(sources(pending)).toEqual(['a'])

    pending[0]?.resolve(rendered('a'))
    await settle()
    expect(sources(pending)).toEqual(['a', 'abcd'])
    expect(published).toEqual([])

    pending[1]?.resolve(rendered('abcd'))
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 10)
    await settle()
    expect(sources(pending)).toEqual(['a', 'abcd'])
    expect(published).toEqual([result('abcd')])
  })

  it('実行中の組版が失敗しても、待っている最後の入力を組版する', async () => {
    const render = vi
      .fn<(request: MathRenderRequest) => Promise<MathRenderResult>>()
      .mockRejectedValueOnce(new Error('壊れた'))
      .mockImplementation((request) => Promise.resolve(rendered(request.src)))
    const { preview, published } = createFixture(render)

    preview.update(typst('a'), 'inline', inputOptions)
    preview.update(typst('ab'), 'inline', inputOptions)
    expect(render).toHaveBeenCalledOnce()
    await settle()

    expect(published).toEqual([result('ab')])
  })

  it('組版が遅いとき、途切れた後の入力は待たず、続く入力は最後の入力から待って 1 回だけ組版する', async () => {
    const durationMs = MATH_PREVIEW_SLOW_MS + 50
    const { preview, pending, published } = await openSlow(durationMs)

    vi.advanceTimersByTime(durationMs)
    preview.update(typst('a'), 'inline', inputOptions)
    expect(sources(pending)).toEqual(['slow', 'a'])

    vi.advanceTimersByTime(10)
    preview.update(typst('ab'), 'inline', inputOptions)
    vi.advanceTimersByTime(10)
    preview.update(typst('abc'), 'inline', inputOptions)
    pending[1]?.resolve(rendered('a'))
    await settle()
    vi.advanceTimersByTime(durationMs - 1)
    expect(sources(pending)).toEqual(['slow', 'a'])
    vi.advanceTimersByTime(1)
    expect(sources(pending)).toEqual(['slow', 'a', 'abc'])
    pending[2]?.resolve(rendered('abc'))
    await settle()
    expect(published).toEqual([result('slow'), result('abc')])
  })

  it('結果を捨てる古い入力の組版も、遅ければ次の入力で待つ', async () => {
    const durationMs = MATH_PREVIEW_SLOW_MS + 50
    const { render, pending } = createDeferredRender()
    const { preview } = createFixture(render)
    preview.update(typst('a'), 'inline', inputOptions)
    vi.advanceTimersByTime(MATH_PREVIEW_SLOW_MS)
    preview.update(typst('ab'), 'inline', inputOptions)
    vi.advanceTimersByTime(50)
    pending[0]?.resolve(rendered('a'))
    await settle()
    expect(sources(pending)).toEqual(['a', 'ab'])

    preview.update(typst('abc'), 'inline', inputOptions)
    pending[1]?.resolve(rendered('ab'))
    await settle()
    expect(sources(pending)).toEqual(['a', 'ab'])
    vi.advanceTimersByTime(durationMs)
    expect(sources(pending)).toEqual(['a', 'ab', 'abc'])
  })

  it('IME の変換中の入力も、遅い式で待つかを決める前の入力に数える', async () => {
    const durationMs = MATH_PREVIEW_SLOW_MS + 50
    const { preview, pending } = await openSlow(durationMs)
    vi.advanceTimersByTime(durationMs)
    preview.update(typst('あ'), 'inline', { isComposing: true })
    vi.advanceTimersByTime(10)
    preview.update(typst('亜'), 'inline', inputOptions)
    expect(sources(pending)).toEqual(['slow'])
    vi.advanceTimersByTime(durationMs)
    expect(sources(pending)).toEqual(['slow', '亜'])
  })

  it('しきい値ちょうどの組版は遅いとみなさない', async () => {
    const { preview, pending } = await openSlow(MATH_PREVIEW_SLOW_MS)

    preview.update(typst('a'), 'inline', inputOptions)
    preview.update(typst('ab'), 'inline', inputOptions)
    pending[1]?.resolve(rendered('a'))
    await settle()
    expect(sources(pending)).toEqual(['slow', 'a', 'ab'])
  })

  it('待つ時間には上限があり、待ち終わったときに実行中なら、終わってから最後の入力を組版する', async () => {
    const { preview, pending, published } = await openSlow(MATH_PREVIEW_MAX_DELAY_MS * 10)

    preview.update(typst('a'), 'inline', inputOptions)
    vi.advanceTimersByTime(MATH_PREVIEW_MAX_DELAY_MS - 1)
    preview.update(typst('ab'), 'inline', inputOptions)
    vi.advanceTimersByTime(MATH_PREVIEW_MAX_DELAY_MS)
    expect(sources(pending)).toEqual(['slow', 'a'])

    pending[1]?.resolve(rendered('a'))
    await settle()
    expect(sources(pending)).toEqual(['slow', 'a', 'ab'])
    pending[2]?.resolve(rendered('ab'))
    await settle()
    expect(published.at(-1)).toEqual(result('ab'))
  })

  it('別の式を開いたら、前の式の遅さを持ち越さない（閉じた後に終わった組版の時間も使わない）', async () => {
    const { preview, pending } = await openSlow(1000)
    preview.update(typst('old'), 'inline', inputOptions)
    preview.stop()
    preview.update(typst('b'), 'inline', openOptions)
    vi.advanceTimersByTime(1000)
    pending[1]?.resolve(rendered('old'))
    await settle()
    expect(sources(pending)).toEqual(['slow', 'old', 'b'])

    // `b` の組版中の入力は、待たずに `b` の次に組版する
    preview.update(typst('bc'), 'inline', inputOptions)
    preview.update(typst('bcd'), 'inline', inputOptions)
    pending[2]?.resolve(rendered('b'))
    await settle()
    expect(sources(pending)).toEqual(['slow', 'old', 'b', 'bcd'])
  })

  it('入力の直後は直前の結果を残し、入力が止まっても結果が無ければ組版中にする', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)
    preview.update(typst('a'), 'inline', openOptions)
    pending[0]?.resolve(rendered('a'))
    await settle()

    expect(preview.update(typst('ab'), 'inline', inputOptions)).toEqual(result('a'))
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS - 1)
    expect(preview.update(typst('abc'), 'inline', inputOptions)).toEqual(result('a'))
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS - 1)
    expect(published).toEqual([result('a')])
    vi.advanceTimersByTime(1)
    expect(published).toEqual([result('a'), { status: 'pending' }])
    // 組版中にした後の入力では、古い結果に戻さない
    expect(preview.update(typst('abcd'), 'inline', inputOptions)).toEqual({ status: 'pending' })
  })

  it('入力中の誤りは、入力が止まるまで知らせない。直せば知らせない', async () => {
    const render = vi.fn((request: MathRenderRequest) =>
      Promise.resolve<MathRenderResult>(
        request.src.endsWith('(') ? { type: 'failed', diagnostics } : rendered(request.src),
      ),
    )
    const { preview, published } = createFixture(render)
    preview.update(typst('f'), 'inline', openOptions)
    await settle()

    expect(preview.update(typst('f('), 'inline', inputOptions)).toEqual(result('f'))
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS - 1)
    expect(published).toEqual([result('f')])
    preview.update(typst('f(x)'), 'inline', inputOptions)
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 2)
    expect(published).toEqual([result('f'), result('f(x)')])

    preview.update(typst('f(x)('), 'inline', inputOptions)
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS)
    expect(published).toEqual([result('f'), result('f(x)'), failed])
    // 出した誤りも、次の結果が出るか入力が止まるまで残す
    expect(preview.update(typst('f(x)(('), 'inline', inputOptions)).toEqual(failed)
  })

  it('知らせる前に次の入力が来た誤りは、その入力の結果が無くても知らせない', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)
    preview.update(typst('a'), 'inline', openOptions)
    pending[0]?.resolve(rendered('a'))
    await settle()
    preview.update(typst('a('), 'inline', inputOptions)
    pending[1]?.resolve({ type: 'failed', diagnostics })
    await settle()

    preview.update(typst('a()'), 'inline', inputOptions)
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS)
    expect(published).toEqual([result('a'), { status: 'pending' }])
  })

  it('開いたときの誤りと、入力が止まった後に届いた誤りは、すぐに知らせる', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)

    preview.update(typst('a'), 'inline', openOptions)
    pending[0]?.resolve({ type: 'failed', diagnostics })
    await settle()
    expect(published).toEqual([failed])

    preview.update(typst('ab'), 'inline', inputOptions)
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS)
    pending[1]?.resolve({ type: 'failed', diagnostics })
    await settle()
    expect(published).toEqual([failed, { status: 'pending' }, failed])
  })

  it('IME の変換中は組版を呼ばず、変換の確定で呼ぶ。変換の前に待っていた組版も呼ばない', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)
    preview.update(typst('x'), 'display', inputOptions)
    preview.update(typst('xy'), 'display', inputOptions)

    expect(preview.update(typst('xyあ'), 'display', { isComposing: true })).toEqual({ status: 'pending' })
    pending[0]?.resolve(rendered('x'))
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 10)
    await settle()
    expect(sources(pending)).toEqual(['x'])
    expect(published).toEqual([])

    preview.update(typst('xy亜'), 'display', inputOptions)
    expect(sources(pending)).toEqual(['x', 'xy亜'])
    expect(pending[1]?.request.mode).toBe('display')
  })

  it('遅い式で待っている間に IME の変換を始めたら、待っていた組版を呼ばない', async () => {
    const { preview, pending } = await openSlow(MATH_PREVIEW_MAX_DELAY_MS)
    preview.update(typst('a'), 'inline', inputOptions)
    preview.update(typst('ab'), 'inline', inputOptions)
    preview.update(typst('abあ'), 'inline', { isComposing: true })
    pending[1]?.resolve(rendered('a'))
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_MAX_DELAY_MS * 3)
    await settle()
    expect(sources(pending)).toEqual(['slow', 'a'])
  })

  it('止めた後に届いた結果と、止める前に待っていた組版・表示を捨てる', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)

    preview.update(typst('running'), 'inline', inputOptions)
    preview.update(typst('waiting'), 'inline', inputOptions)
    preview.stop()
    pending[0]?.resolve(rendered('running'))
    await settle()
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 10)
    await settle()

    expect(sources(pending)).toEqual(['running'])
    expect(published).toEqual([])
  })

  it('別の式を開いたら前の式の結果を見せず、残っている組版が終わってから組版する', async () => {
    const { render, pending } = createDeferredRender()
    const { preview, published } = createFixture(render)
    preview.update(typst('a'), 'inline', openOptions)
    pending[0]?.resolve(rendered('a'))
    await settle()
    preview.update(typst('ab'), 'inline', inputOptions)
    preview.stop()

    expect(preview.update(typst('z'), 'inline', openOptions)).toEqual({ status: 'pending' })
    expect(sources(pending)).toEqual(['a', 'ab'])
    pending[1]?.resolve(rendered('ab'))
    await settle()
    expect(sources(pending)).toEqual(['a', 'ab', 'z'])
    pending[2]?.resolve(rendered('z'))
    await settle()
    expect(published).toEqual([result('a'), result('z')])
  })

  it('空の式は組版せず、空にする前の結果も後で見せない', async () => {
    const render = vi.fn((request: MathRenderRequest) => Promise.resolve(rendered(request.src)))
    const { preview, published } = createFixture(render)

    expect(preview.update(typst(''), 'inline', openOptions)).toEqual({ status: 'none' })
    preview.update(typst('a'), 'inline', inputOptions)
    await settle()
    expect(preview.update(typst(''), 'inline', inputOptions)).toEqual({ status: 'none' })
    vi.advanceTimersByTime(MATH_PREVIEW_SETTLE_MS * 2)
    expect(preview.update(typst('b'), 'inline', inputOptions)).toEqual({ status: 'pending' })
    await settle()

    expect(render.mock.calls.map(([request]) => request.src)).toEqual(['a', 'b'])
    expect(published).toEqual([result('a'), result('b')])
  })

  it('式の誤りは診断を、エンジンの失敗はエラーコードを返す。見た目は要求を送るときに読む', async () => {
    const render = vi
      .fn<(request: MathRenderRequest) => Promise<MathRenderResult>>()
      .mockResolvedValueOnce({ type: 'failed', diagnostics })
      .mockRejectedValueOnce(Object.assign(new Error('壊れた'), { code: 'COMPILE' }))
      .mockRejectedValueOnce(new Error('コードの無い失敗'))
    const { preview, published, getStyle } = createFixture(render)

    preview.update(typst('foo'), 'inline', openOptions)
    // 実行中は要求を送らないので、見た目も読まない
    preview.update(typst('foo'), 'inline', openOptions)
    expect(getStyle).toHaveBeenCalledOnce()
    await settle()
    expect(getStyle).toHaveBeenCalledTimes(2)
    preview.update(typst('baz'), 'inline', openOptions)
    await settle()

    expect(published).toEqual([
      { status: 'failed', diagnostics: [], errorCode: 'COMPILE' },
      { status: 'failed', diagnostics: [], errorCode: 'INTERNAL' },
    ])
  })
})

describe('isMathSyntax', () => {
  it('モデルの 3 つの記法だけを受け付ける', () => {
    expect(['typst', 'latex', 'latex-gui'].every(isMathSyntax)).toBe(true)
    expect(['latex-expanded', 'Typst', '', 1, null].some(isMathSyntax)).toBe(false)
  })
})
