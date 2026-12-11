// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25)
import { ACTION_IDS, createAppApi } from '@tepst/app-core'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'

import { MESSAGES } from './i18n'

import type { ErrorCode } from '@tepst/app-core'

/** 入れ子の文言の表を `a.b.c` の形のキーの一覧にする */
const flattenKeys = (messages: object, prefix = ''): string[] =>
  Object.entries(messages).flatMap(([key, value]: [string, unknown]) => {
    const path = `${prefix}${key}`
    return typeof value === 'object' && value !== null ? flattenKeys(value, `${path}.`) : [path]
  })

describe('文言の表', () => {
  it('ja と en のキーが一致する', () => {
    expect(flattenKeys(MESSAGES.en)).toEqual(flattenKeys(MESSAGES.ja))
  })

  it('開発版だけの項目（dev.placeholder.*）の表示名を、文言の表に入れない（本番の JS に入るため。04 §5.5）', () => {
    for (const locale of ['ja', 'en'] as const) {
      expect(flattenKeys(MESSAGES[locale]).filter((key) => key.startsWith('dev.'))).toEqual([])
      expect(JSON.stringify(MESSAGES[locale])).not.toContain('dev.placeholder')
    }
  })

  it('すべてのエラーコードに文言がある', () => {
    expectTypeOf<keyof typeof MESSAGES.ja.error>().toEqualTypeOf<ErrorCode>()
  })

  it('すべての Action の表示名のキーに文言がある', () => {
    const app = createAppApi(
      {
        kind: 'web',
        capabilities: {
          documentFiles: false,
          images: false,
          overwriteSave: false,
          sameNamePdf: false,
          systemFonts: false,
          git: false,
          plugins: false,
        },
        openDocument: vi.fn(),
        saveDocument: vi.fn(),
        createAssetStore: vi.fn().mockResolvedValue({ id: 'assets' }),
        pickImage: vi.fn(),
        importImage: vi.fn(),
        readAsset: vi.fn(),
        listAssets: vi.fn(),
        setAssetsExcluded: vi.fn(),
        saveSameNamePdf: vi.fn(),
        saveBinary: vi.fn(),
        recentFiles: vi.fn().mockResolvedValue([]),
        openRecentFile: vi.fn(),
        getSettings: vi.fn().mockResolvedValue({
          locale: 'ja',
          theme: 'light',
          defaultMathSyntax: 'typst',
          viewMode: 'editor',
          splitRatio: 0.5,
          editorZoom: 100,
        }),
        setSettings: vi.fn().mockResolvedValue(undefined),
        setWindowTitle: vi.fn().mockResolvedValue(undefined),
        requestClose: vi.fn().mockResolvedValue(undefined),
        onBeforeClose: vi.fn().mockReturnValue(() => {}),
      },
      {
        open: vi.fn(),
        openDocument: vi.fn(),
        writeDocument: vi.fn(),
        openMathRenderer: vi.fn(),
        checkMath: vi.fn(),
        engineVersion: vi.fn(),
      },
    )
    const keys = flattenKeys(MESSAGES.ja)

    for (const id of ACTION_IDS) {
      expect(keys).toContain(app.describe(id).labelKey)
    }
  })
})
