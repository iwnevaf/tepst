// 初版: Claude Code / Opus 5.5 / 2026-11-30 (#468)

import { expect, test } from './fixtures'

import type { CDPSession, Locator, Page } from '@playwright/test'

interface Scene {
  readonly name: string
  /** 空の段落から、キャレットを試す位置に置く */
  readonly prepare: (window: Page) => Promise<void>
  /** 段落のテキスト。`|` は変換する位置 */
  readonly text: string
}

const press = async (window: Page, ...keys: string[]): Promise<void> => {
  for (const key of keys) await window.keyboard.press(key)
}

const insertMath = async (window: Page): Promise<void> => {
  await window.getByRole('button', { name: /^(インライン数式|Inline (math|equation))/ }).click()
  const input = window.locator('.main-screen textarea').first()
  await input.fill('x')
  await input.press('ControlOrMeta+Enter')
  await expect(window.locator('.ProseMirror .tepst-math__image')).toHaveCount(1)
  await press(window, 'End')
}

const scenes: readonly Scene[] = [
  {
    name: '空の段落',
    prepare: () => Promise.resolve(),
    text: '|',
  },
  { name: '文字の後', prepare: (window) => window.keyboard.insertText('abc）'), text: 'abc）|' },
  {
    name: 'リストの項目',
    prepare: async (window) => {
      await window.keyboard.type('- ')
      await window.keyboard.insertText('abc')
    },
    text: 'abc|',
  },
  {
    name: '改行の直前',
    prepare: async (window) => {
      await window.keyboard.insertText('abc')
      await press(window, 'Shift+Enter')
      await window.keyboard.insertText('def')
      await press(window, 'ArrowUp', 'End')
    },
    text: 'abc|⏎def',
  },
  {
    name: '改行だけの行',
    prepare: async (window) => {
      await window.keyboard.insertText('abc')
      await press(window, 'Shift+Enter', 'Shift+Enter')
      await window.keyboard.insertText('def')
      await press(window, 'ArrowUp')
    },
    text: 'abc⏎|⏎def',
  },
  {
    name: '段落末の改行の後',
    prepare: async (window) => {
      await window.keyboard.insertText('abc')
      await press(window, 'Shift+Enter')
    },
    text: 'abc⏎|',
  },
  {
    name: '数式の後',
    prepare: async (window) => {
      await window.keyboard.insertText('abc')
      await insertMath(window)
    },
    text: 'abc〔式〕|',
  },
]

/** 本文の最初の段落のテキスト。改行は `⏎`、数式は `〔式〕` にし、記号の要素や ProseMirror の補助の要素は読まない */
const readParagraph = (editor: Locator): Promise<string> =>
  editor
    .locator('p')
    .first()
    .evaluate((paragraph) =>
      [...paragraph.childNodes]
        .map((node) => {
          if (node.nodeType === 3) return node.textContent ?? ''
          const { className, nodeName } = node as unknown as { className: string; nodeName: string }
          if (nodeName === 'BR') return className.includes('ProseMirror') ? '' : '⏎'
          return className.includes('tepst-math') ? '〔式〕' : ''
        })
        .join(''),
    )

const compose = async (cdp: CDPSession, text: string): Promise<void> => {
  await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
}

for (const { name, prepare, text } of scenes) {
  test(`編集記号の表示中も、${name}で変換・カーソル移動・削除ができる`, async ({ window }) => {
    const editor = window.locator('.ProseMirror')
    const toggle = window.getByRole('button', { name: /^(編集記号|Editing marks)/ })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await editor.click()
    await prepare(window)
    const at = (inserted: string): string => text.replace('|', inserted)
    await expect.poll(() => readParagraph(editor)).toBe(at(''))

    const cdp = await window.context().newCDPSession(window)
    try {
      for (const value of ['ｋ', 'か', 'かｎ']) {
        await compose(cdp, value)
        await expect.poll(() => readParagraph(editor)).toBe(at(value))
      }
      await cdp.send('Input.insertText', { text: '缶' })
      await expect.poll(() => readParagraph(editor)).toBe(at('缶'))
      // 続けて始めた変換も、前の変換の文字を巻き込まない
      await compose(cdp, 'さ')
      await cdp.send('Input.insertText', { text: 'さ' })
      await expect.poll(() => readParagraph(editor)).toBe(at('缶さ'))
    } finally {
      await cdp.detach()
    }

    await press(window, 'ArrowLeft')
    await window.keyboard.insertText('1')
    await expect.poll(() => readParagraph(editor)).toBe(at('缶1さ'))
    await press(window, 'End', 'Backspace')
    await expect.poll(() => readParagraph(editor)).toBe(at('缶1'))
    await press(window, 'Backspace', 'Backspace')
    await expect.poll(() => readParagraph(editor)).toBe(at(''))
    // 何も無い行でも、End で次の行へ飛ばない
    await press(window, 'End')
    await window.keyboard.insertText('2')
    await expect.poll(() => readParagraph(editor)).toBe(at('2'))
  })
}
