// 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#307)
import { describe, expect, it, vi } from 'vitest'

import { ACTION_IDS, PALETTE_ACTION_IDS } from './action'
import { createAppApi } from './app-api'
import { resolveShortcutBindings, SHORTCUT_DEFINITIONS } from './shortcuts'

import type { ActionId } from './action'
import type { EngineApi, PlatformApi } from '@tepst/platform'

const SHORTCUT_FORMAT = /^(?:Mod-)?(?:Alt-)?(?:Shift-)?(?:[\da-z,+\-=]|Enter|F(?:[1-9]|1[0-2]))$/u

const PLATFORMS: readonly PlatformApi['kind'][] = ['tauri', 'electron', 'web']
const STYLES = ['pc', 'mac'] as const

const WEB_RESERVED = new Set([
  'Mod-n',
  'Mod-w',
  'Mod-t',
  'Mod-r',
  'Mod-l',
  'Mod-1',
  'Mod-2',
  'Mod-3',
  'Mod-4',
  'Mod-5',
  'Mod-6',
  'Mod-7',
  'Mod-8',
  'Mod-9',
  'Mod-Shift-r',
  'Mod-Shift-j',
  'Mod-Shift-v',
])

const ALWAYS_RESERVED = new Set([
  'Mod-a',
  'Mod-c',
  'Mod-v',
  'Mod-x',
  'Mod-f',
  'Mod-g',
  'Mod-h',
  'Mod-q',
  'Mod-Shift-e',
  'Mod-Shift-u',
  'Mod-m',
  'Mod-Shift-3',
  'Mod-Shift-4',
  'Mod-Shift-5',
  'F8',
  'F11',
])

const createStubApp = (kind: PlatformApi['kind']) =>
  createAppApi(
    {
      kind,
      capabilities: {
        documentFiles: kind !== 'web',
        images: kind !== 'web',
        overwriteSave: kind !== 'web',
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
      engineVersion: vi.fn(),
      checkMath: vi.fn(),
    } satisfies EngineApi,
  )

describe('ショートカットの正本（shortcuts.ts）', () => {
  it('すべての ActionId が正本に定義され、書式が 04 §1.1 に従う', () => {
    expect(Object.keys(SHORTCUT_DEFINITIONS).sort()).toEqual([...ACTION_IDS].sort())

    for (const id of ACTION_IDS) {
      const def = SHORTCUT_DEFINITIONS[id]
      if (def.defaultShortcut !== undefined) {
        expect(def.defaultShortcut, id).toMatch(SHORTCUT_FORMAT)
      }
      if (def.webShortcut !== undefined) {
        expect(def.webShortcut, `${id} (web)`).toMatch(SHORTCUT_FORMAT)
      }
      for (const alias of def.aliases ?? []) {
        expect(alias.shortcut, `${id} alias`).toMatch(SHORTCUT_FORMAT)
      }
    }
  })

  it.each(PLATFORMS)('%s 環境で pc / mac のどちらのスタイルでもショートカットが重複しない', (kind) => {
    const bindings = resolveShortcutBindings(kind)
    for (const style of STYLES) {
      const used = new Map<string, ActionId>()
      for (const binding of bindings) {
        const candidates = [
          ...(binding.shortcut === undefined ? [] : [binding.shortcut]),
          ...binding.aliases
            .filter((alias) => alias.style === undefined || alias.style === style)
            .map((alias) => alias.shortcut),
        ]
        for (const key of candidates) {
          const existing = used.get(key)
          expect(
            existing,
            `${kind}/${style}: ${key} が ${existing ?? ''} と ${binding.actionId} で重複`,
          ).toBeUndefined()
          used.set(key, binding.actionId)
        }
      }
    }
  })

  it('OS・ブラウザ・IME の予約キーと衝突する割り当てを含まない', () => {
    for (const kind of PLATFORMS) {
      const bindings = resolveShortcutBindings(kind)
      for (const binding of bindings) {
        const keys = [
          ...(binding.shortcut === undefined ? [] : [binding.shortcut]),
          ...binding.aliases.map((alias) => alias.shortcut),
        ]
        for (const key of keys) {
          expect(ALWAYS_RESERVED.has(key), `${kind}: ${binding.actionId} -> ${key}`).toBe(false)
          if (kind === 'web') {
            expect(WEB_RESERVED.has(key), `web: ${binding.actionId} -> ${key}`).toBe(false)
          }
        }
      }
    }
  })

  it.each(PLATFORMS)('%s では Mod-Enter を表の行の追加（table.addRowAfter）だけに割り当てる（04 §4.7.8）', (kind) => {
    const bindings = resolveShortcutBindings(kind)
    const used = bindings.filter(({ shortcut }) => shortcut === 'Mod-Enter').map(({ actionId }) => actionId)
    expect(used).toEqual(['table.addRowAfter'])
    expect(bindings.filter(({ aliases }) => aliases.some(({ shortcut }) => shortcut === 'Mod-Enter'))).toEqual([])
  })

  it('変更可能性（customizable）はユーザーが実行できる操作と一致し、文字入力に近いキーと内部 Action は変更不可', () => {
    const customizableSet = new Set<ActionId>([...PALETTE_ACTION_IDS, 'view.openCommandPalette'])
    customizableSet.delete('edit.setHardBreak')

    for (const id of ACTION_IDS) {
      const def = SHORTCUT_DEFINITIONS[id]
      expect(def.customizable, id).toBe(customizableSet.has(id))
    }
    expect(SHORTCUT_DEFINITIONS['edit.setHardBreak'].scope).toBe('editor-native')
  })

  it.each(PLATFORMS)('%s の AppApi.shortcuts と AppApi.describe が正本と一致する', async (kind) => {
    const app = createStubApp(kind)
    const expected = resolveShortcutBindings(kind)
    expect(app.shortcuts).toEqual(expected)

    for (const binding of expected) {
      const info = app.describe(binding.actionId)
      expect(info.shortcut, binding.actionId).toBe(binding.shortcut)
      expect(info.shouldSuppressShortcutDefault ?? false, binding.actionId).toBe(binding.shouldSuppressDefault)
    }

    if (kind === 'web') {
      expect(app.describe('file.new').shortcut).toBe('Mod-Shift-F2')
      expect(app.describe('file.close').shortcut).toBeUndefined()
      expect(app.describe('file.open').shouldSuppressShortcutDefault).toBe(true)
      expect(app.describe('file.save').shouldSuppressShortcutDefault).toBe(true)
      expect(app.describe('view.zoomIn').shouldSuppressShortcutDefault).toBe(true)
      expect(app.describe('view.zoomOut').shouldSuppressShortcutDefault).toBe(true)
      expect(app.describe('view.zoomReset').shouldSuppressShortcutDefault).toBe(true)
    } else {
      expect(app.describe('file.new').shortcut).toBe('Mod-n')
      expect(app.describe('file.close').shortcut).toBe('Mod-w')
      expect(app.describe('file.open').shouldSuppressShortcutDefault).toBeUndefined()
      expect(app.describe('view.zoomIn').shouldSuppressShortcutDefault).toBeUndefined()
      expect(app.describe('view.zoomOut').shouldSuppressShortcutDefault).toBeUndefined()
      expect(app.describe('view.zoomReset').shouldSuppressShortcutDefault).toBeUndefined()
    }

    await app.dispose()
  })

  it.each(PLATFORMS)('%s でエディタのズーム 3 Action のショートカットと長押し・範囲が定義されている', (kind) => {
    const bindings = resolveShortcutBindings(kind)
    const byId = new Map(bindings.map((binding) => [binding.actionId, binding]))
    expect(byId.get('view.zoomIn')).toMatchObject({
      shortcut: 'Mod-+',
      aliases: [{ shortcut: 'Mod-=' }, { shortcut: 'Mod-Shift-+' }],
      customizable: true,
      scope: 'app',
      shouldSuppressDefault: kind === 'web',
      allowRepeat: true,
    })
    expect(byId.get('view.zoomOut')).toMatchObject({
      shortcut: 'Mod--',
      aliases: [],
      customizable: true,
      scope: 'app',
      shouldSuppressDefault: kind === 'web',
      allowRepeat: true,
    })
    expect(byId.get('view.zoomReset')).toMatchObject({
      shortcut: 'Mod-0',
      aliases: [],
      customizable: true,
      scope: 'app',
      shouldSuppressDefault: kind === 'web',
      allowRepeat: false,
    })
  })
})
