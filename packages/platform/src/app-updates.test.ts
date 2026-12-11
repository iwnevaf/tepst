// 初版: Codex / GPT-6.2 Sol / 2026-12-10 (#139)

import { afterEach, describe, expect, it, vi } from 'vitest'

import { findAppUpdate } from './app-updates'

const endpoint = 'https://api.github.com/repos/example/app/releases'
const TAG_NAME = 'tag_name'
const release = (tag: string, isDraft = false) => ({ [TAG_NAME]: tag, draft: isDraft })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('更新版の取得', () => {
  it('公開済みのアルファ版を数値で比べ、タグの新しい順に並んでいなくても最大の版を返す', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          Response.json([
            release('v1.0.0-alpha.9'),
            release('v1.0.0-alpha.10'),
            release('v2.0.0', true),
            release('v3.0.0-other.1'),
            { draft: null },
            null,
          ]),
        ),
      )
    vi.stubGlobal('fetch', fetchMock)
    const { signal } = new AbortController()

    await expect(findAppUpdate(endpoint, '1.0.0-alpha.2', signal)).resolves.toBe('1.0.0-alpha.10')
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${endpoint}?per_page=100&page=1`), {
      signal,
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
    })
  })

  it('ページをまたいで比較し、同じ X.Y.Z の正式版を優先する', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(Array.from({ length: 100 }, () => release('v1.0.0-alpha.8'))))
      .mockResolvedValueOnce(Response.json([release('v1.0.0')]))
    vi.stubGlobal('fetch', fetchMock)

    await expect(findAppUpdate(endpoint, '1.0.0-alpha.1', new AbortController().signal)).resolves.toBe('1.0.0')
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(new URL(`${endpoint}?per_page=100&page=2`))
  })

  it('同じ版と古い版に通知候補を返さない', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json([release('v1.0.0'), release('v1.0.0-alpha.9')])),
    )
    await expect(findAppUpdate(endpoint, '1.0.0', new AbortController().signal)).resolves.toBeNull()
  })

  it('正式版には、新しいアルファ版が公開されていても正式版を知らせる', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json([release('v1.2.0-alpha.1'), release('v1.1.0')])),
    )
    await expect(findAppUpdate(endpoint, '1.0.0', new AbortController().signal)).resolves.toBe('1.1.0')
  })

  it.each([
    ['https://api.github.com/repositories/42/releases', '1.1.0'],
    ['https://example.com/releases', null],
  ])('リダイレクト後の URL が %s のとき、同じオリジンの応答だけを受け入れる', async (url, expected) => {
    const response = Response.json([release('v1.1.0')])
    vi.spyOn(response, 'redirected', 'get').mockReturnValue(true)
    vi.spyOn(response, 'url', 'get').mockReturnValue(url)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))

    await expect(findAppUpdate(endpoint, '1.0.0', new AbortController().signal)).resolves.toBe(expected)
  })

  it('未公開のリポジトリと想定外の応答に通知候補を返さない', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ message: 'unexpected' }))
    vi.stubGlobal('fetch', fetchMock)
    const { signal } = new AbortController()

    await expect(findAppUpdate(endpoint, '1.0.0', signal)).resolves.toBeNull()
    await expect(findAppUpdate(endpoint, '1.0.0', signal)).resolves.toBeNull()
  })
})
