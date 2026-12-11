// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#147)
import { describe, expect, it, vi } from 'vitest'

import { loadThirdPartyLicenses } from './licenses'

describe('第三者ライセンス一覧（07 §4）', () => {
  it('本体・同梱フォント・Rust・npm のライセンス一覧を読み込める', async () => {
    const data = await loadThirdPartyLicenses()
    expect(data.app).toMatchObject({
      name: 'Tepst',
      license: 'MIT',
    })
    expect(data.licenseTexts[data.app.licenseTextId]).toContain('MIT License')

    expect(data.fonts.map((font) => font.name)).toEqual([
      'DejaVu Sans Mono',
      'Noto Sans JP',
      'Noto Serif JP',
      'XITS / XITS Math',
    ])
    const xits = data.fonts.find((font) => font.name === 'XITS / XITS Math')
    expect(xits?.license).toContain('OFL-1.1')
    expect(xits?.copyright).toContain('STI Pub Companies')
    expect(xits?.copyright).not.toContain('As a condition for receiving these fonts')

    expect(data.rust.length).toBeGreaterThan(0)
    expect(data.rust.some((entry) => entry.name === 'typst')).toBe(true)
    expect(data.npm.some((entry) => entry.name === 'vue')).toBe(true)
    expect(data.npm.some((entry) => entry.name === 'electron')).toBe(true)

    for (const entry of [...data.fonts, ...data.rust, ...data.npm]) {
      expect(entry.licenseTextIds.length, entry.name).toBeGreaterThan(0)
      for (const id of entry.licenseTextIds) {
        expect(data.licenseTexts[id]).toBeTypeOf('string')
      }
    }

    const serialized = JSON.stringify(data)
    expect(serialized).not.toMatch(/C:\\\\Users\\\\|\/home\/|\/Users\//)
  })

  it('キャッシュにより同じ Promise を返す', () => {
    const first = loadThirdPartyLicenses()
    const second = loadThirdPartyLicenses()
    expect(second).toBe(first)
  })

  it('読み込みに失敗した場合はキャッシュを破棄し、再試行で読み込める', async () => {
    vi.resetModules()
    try {
      vi.doMock('./licenses/third-party-licenses.json', () => {
        throw new Error('mock load error')
      })
      const { loadThirdPartyLicenses: loadFresh } = await import('./licenses')
      const firstPromise = loadFresh()
      await expect(firstPromise).rejects.toThrow()

      vi.doUnmock('./licenses/third-party-licenses.json')
      const secondPromise = loadFresh()
      expect(secondPromise).not.toBe(firstPromise)
      const retried = await secondPromise
      expect(retried.app.name).toBe('Tepst')
    } finally {
      vi.doUnmock('./licenses/third-party-licenses.json')
      vi.resetModules()
    }
  })
})
