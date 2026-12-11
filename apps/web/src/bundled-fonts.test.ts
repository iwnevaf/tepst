// 初版: Codex / GPT-6.2 Sol / 2026-12-02 (#123)

import { readdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, expect, it, vi } from 'vitest'

import { createBundledFontLoader } from './bundled-fonts'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('先読みと並行する要求で取得を共有し、通信復旧後に読み直す', async () => {
  const fontDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../resources/fonts')
  const names = (await readdir(fontDir)).filter((name) => /\.(otf|ttf|otc|ttc)$/iu.test(name)).sort()
  expect(names).not.toEqual([])

  let status = 503
  const fetch = vi.fn((url: string) => {
    const path = new URL(url, 'http://localhost').pathname
    return Promise.resolve(new Response(decodeURIComponent(path.split('/').at(-1) ?? path), { status }))
  })
  vi.stubGlobal('fetch', fetch)
  const load = vi.fn((files: Uint8Array[]) => ({ files }))
  const getFonts = createBundledFontLoader(Promise.resolve(), load)

  const preload = getFonts()
  expect(getFonts()).toBe(preload)
  await expect(preload).rejects.toMatchObject({ code: 'IO' })
  expect(load).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(names.length)

  status = 200
  const retry = getFonts()
  expect(getFonts()).toBe(retry)
  const fonts = await retry
  expect(await getFonts()).toBe(fonts)
  expect(fetch).toHaveBeenCalledTimes(names.length * 2)
  expect(load).toHaveBeenCalledOnce()
  const decoder = new TextDecoder()
  expect(fonts.files.map((file) => decoder.decode(file))).toEqual(names)
})
