// 初版: Codex / GPT-6.2 Sol / 2026-12-02 (#123)

import { expect, it, vi } from 'vitest'

import type { EngineTransport } from '@tepst/platform'

const { expose } = vi.hoisted(() => ({ expose: vi.fn<(transport: EngineTransport) => void>() }))

vi.mock('comlink', () => ({ expose }))
vi.mock('tepst-wasm', () => ({ default: () => Promise.resolve() }))

it('フォントの取得が遅延または失敗しても、画像の置き場の ID は INTERNAL になる', async () => {
  let failFetch = () => {}
  const response = new Promise<Response>((resolve) => {
    failFetch = () => {
      resolve(new Response(null, { status: 503 }))
    }
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response),
  )

  try {
    await import('./worker')
    const transport = expose.mock.calls[0]?.[0]
    if (transport === undefined) {
      throw new Error('Worker の通路が公開されていません')
    }
    await expect(transport.open('token')).rejects.toMatchObject({ code: 'INTERNAL' })

    const opening = transport.open()
    failFetch()
    await expect(opening).rejects.toMatchObject({ code: 'IO' })
    await expect(transport.open('token')).rejects.toMatchObject({ code: 'INTERNAL' })
  } finally {
    vi.unstubAllGlobals()
  }
})
