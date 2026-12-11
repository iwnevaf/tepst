// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283)

import { describe, expect, it } from 'vitest'

import type { MathEdit, MathValue } from './math-editor'

/** 各実装の実際の入力操作とイベントを契約テストにつなぐ */
export interface MathEditorTestDriver {
  readonly input: (src: string) => Promise<void>
  readonly startComposition: () => Promise<void>
  readonly finishComposition: () => Promise<void>
  readonly keydown: (init: KeyboardEventInit) => Promise<void>
  readonly edits: readonly MathEdit[]
  readonly submitCount: number
  readonly cancelCount: number
  readonly unmount: () => void
}

export const createMathEditorContractTests = (mountEditor: (value: MathValue) => MathEditorTestDriver): void => {
  const value = { src: '  x\r\n + y \r\n', syntax: 'latex-gui' }

  describe('数式編集部品の契約', () => {
    it('開いて確定しても、編集がなければ空白と末尾の CRLF を含む元の値を置き換えない', async () => {
      const editor = mountEditor(value)
      expect(editor.edits).toEqual([])
      await editor.keydown({ key: 'Enter', ctrlKey: true })
      editor.unmount()
      expect(editor.submitCount).toBe(1)
      expect(editor.edits).toEqual([])
      expect(value).toEqual({ src: '  x\r\n + y \r\n', syntax: 'latex-gui' })
    })

    it('入力した値を前後の空白と末尾の改行を含めて通知する', async () => {
      const editor = mountEditor({ ...value, src: '  x\n + y \n' })
      const src = '  z\n + w \n'
      await editor.input(src)
      expect(editor.edits).toEqual([{ src, syntax: value.syntax, isComposing: false }])
      editor.unmount()
    })

    it('IME の入力と変換の確定を区別する', async () => {
      const editor = mountEditor(value)
      await editor.startComposition()
      await editor.input('にほ')
      expect(editor.edits).toEqual([{ src: 'にほ', syntax: value.syntax, isComposing: true }])
      await editor.finishComposition()
      expect(editor.edits).toEqual([
        { src: 'にほ', syntax: value.syntax, isComposing: true },
        { src: 'にほ', syntax: value.syntax, isComposing: false },
      ])
      editor.unmount()
    })

    it('変換を確定する Enter で submit を出さない', async () => {
      const editor = mountEditor(value)
      await editor.keydown({ key: 'Enter', isComposing: true })
      await editor.keydown({ key: 'Enter', ctrlKey: true, isComposing: true })
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari が IME 変換の確定で送る値を再現する
      await editor.keydown({ key: 'Enter', metaKey: true, keyCode: 229 })
      expect(editor.submitCount).toBe(0)
      editor.unmount()
    })

    it('取り消しでは編集を通知しない', async () => {
      const editor = mountEditor(value)
      await editor.keydown({ key: 'Escape' })
      expect(editor.cancelCount).toBe(1)
      expect(editor.edits).toEqual([])
      editor.unmount()
    })
  })
}
