// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
// @vitest-environment happy-dom
// 段落の揃えと文書設定の変更（F-02）。揃えの Undo と、数式の見た目に関わる設定を変えたときの再描画を確かめる
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { StructuredEditor } from './structured-editor'
import type { BlockNode, MathRenderRequest, MathRenderResult, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150
const handles: StructuredEditor[] = []

const documentOf = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

const mount = (body: BlockNode[], renderMath?: (request: MathRenderRequest) => Promise<MathRenderResult>) => {
  const store = createDocStore({ document: documentOf(body) })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, renderMath === undefined ? {} : { renderMath })
  handles.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { store, handle, editor }
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.destroy()
  }
  window.document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('段落の揃え（F-02）', () => {
  it('段落の揃えを変更して id を保ち、既定に戻して Undo できる', () => {
    const { store, handle, editor } = mount([
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '段落' }] },
    ])
    editor.commands.setTextSelection(2)

    expect(handle.canRunCommand('alignCenter')).toBe(true)
    expect(handle.runCommand('alignCenter')).toBe(true)
    vi.advanceTimersByTime(600)

    const centered = store.getSnapshot().document.body[0]
    expect(centered !== undefined && isBlock(centered, 'paragraph') && centered.align).toBe('center')
    expect(centered !== undefined && isBlock(centered, 'paragraph') && centered.id).toBe('p-1')

    expect(handle.runCommand('alignDefault')).toBe(true)
    vi.advanceTimersByTime(600)
    const reset = store.getSnapshot().document.body[0]
    expect(reset !== undefined && isBlock(reset, 'paragraph') && reset.align).toBeUndefined()

    expect(handle.runCommand('undo')).toBe(true)
    const undone = store.getSnapshot().document.body[0]
    expect(undone !== undefined && isBlock(undone, 'paragraph') && undone.align).toBe('center')
  })

  it('範囲に含まれる複数の段落をまとめて揃え、見出しだけのときは実行できない', () => {
    const { store, handle, editor } = mount([
      { type: 'heading', id: 'h-1', level: 1, children: [{ type: 'text', text: '見出し' }] },
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '一つ目' }] },
      { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: '二つ目' }] },
    ])

    editor.commands.setTextSelection(2)
    expect(handle.canRunCommand('alignRight')).toBe(false)

    // 2 つの段落にまたがる選択
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7, editor.state.doc.content.size - 1)),
    )
    expect(handle.canRunCommand('alignRight')).toBe(true)
    expect(handle.runCommand('alignRight')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)

    const [, p1, p2] = store.getSnapshot().document.body
    expect(p1 !== undefined && isBlock(p1, 'paragraph') && p1.align).toBe('right')
    expect(p2 !== undefined && isBlock(p2, 'paragraph') && p2.align).toBe('right')
  })

  it('リスト・引用の中の段落、見出しと段落にまたがる選択、空の段落でも揃えを適用できる', () => {
    const { store, handle, editor } = mount([
      { type: 'heading', id: 'h-1', level: 1, children: [{ type: 'text', text: '見出し' }] },
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '本文' }] },
      {
        type: 'blockquote',
        id: 'q-1',
        children: [{ type: 'paragraph', id: 'p-q', children: [{ type: 'text', text: '引用' }] }],
      },
      {
        type: 'bulletList',
        id: 'l-1',
        items: [
          { id: 'i-1', children: [{ type: 'paragraph', id: 'p-l', children: [{ type: 'text', text: '項目' }] }] },
        ],
      },
    ])

    // 見出しと段落にまたがる選択では段落だけが揃い、見出しは変わらない
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2, 8)))
    expect(handle.canRunCommand('alignCenter')).toBe(true)
    expect(handle.runCommand('alignCenter')).toBe(true)

    // 引用とリストの中の段落も揃えられる
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 10, editor.state.doc.content.size - 2)),
    )
    expect(handle.canRunCommand('alignJustify')).toBe(true)
    expect(handle.runCommand('alignJustify')).toBe(true)
    vi.advanceTimersByTime(DELAY_MS)

    const [h1, p1, q1, l1] = store.getSnapshot().document.body
    expect(h1 !== undefined && isBlock(h1, 'heading') && h1.level).toBe(1)
    expect(p1 !== undefined && isBlock(p1, 'paragraph') && p1.align).toBe('center')
    const qChild = q1 !== undefined && isBlock(q1, 'blockquote') ? q1.children[0] : undefined
    expect(qChild !== undefined && isBlock(qChild, 'paragraph') && qChild.align).toBe('justify')
    const lChild = l1 !== undefined && isBlock(l1, 'bulletList') ? l1.items[0]?.children[0] : undefined
    expect(lChild !== undefined && isBlock(lChild, 'paragraph') && lChild.align).toBe('justify')

    // 空の段落でも実行できる
    const emptyMounted = mount([{ type: 'paragraph', id: 'p-empty', children: [] }])
    expect(emptyMounted.handle.canRunCommand('alignLeft')).toBe(true)
    expect(emptyMounted.handle.runCommand('alignLeft')).toBe(true)
  })
})

describe('文書設定変更時の数式再描画と選択範囲の保持（F-02）', () => {
  it('数式の見た目に関わる設定が変わると本文の式を描き直し、Undo で元に戻す', async () => {
    const renderMath = vi.fn<(request: MathRenderRequest) => Promise<MathRenderResult>>().mockResolvedValue({
      type: 'rendered',
      svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      widthPt: 10,
      heightPt: 10,
      baselinePt: 8,
    })
    const { store, editor } = mount(
      [
        {
          type: 'paragraph',
          id: 'p-1',
          children: [
            { type: 'text', text: '式: ' },
            { type: 'math', id: 'm-1', syntax: 'typst', src: 'x^2' },
          ],
        },
      ],
      renderMath,
    )
    editor.commands.setTextSelection(3)
    await vi.advanceTimersByTimeAsync(0)
    expect(renderMath).toHaveBeenCalledTimes(1)
    expect(renderMath.mock.calls[0]?.[0].style.size).toBe('10.5pt')

    const current = store.getSnapshot().document
    store.commit(
      {
        ...current,
        settings: {
          ...current.settings,
          text: {
            ...current.settings.text,
            font: ['DejaVu Sans Mono', 'Noto Sans JP'],
            size: '12pt',
            lang: 'en',
            leading: '1.5em',
          },
        },
      },
      { isIsolated: true },
    )
    await vi.advanceTimersByTimeAsync(0)

    expect(renderMath).toHaveBeenCalledTimes(2)
    expect(renderMath.mock.calls[1]?.[0].style).toEqual({
      font: ['DejaVu Sans Mono', 'Noto Sans JP'],
      size: '12pt',
      lang: 'en',
      leading: '1.5em',
    })
    // 本文が変わっていないので選択範囲を保つ
    expect(editor.state.selection.from).toBe(3)

    store.undo()
    await vi.advanceTimersByTimeAsync(0)

    expect(renderMath).toHaveBeenCalledTimes(3)
    expect(renderMath.mock.calls[2]?.[0].style.size).toBe('10.5pt')
    expect(editor.state.selection.from).toBe(3)

    // 行間だけを変えても描き直す（複数行の式の行の間隔に効く。#266）
    const restored = store.getSnapshot().document
    store.commit(
      { ...restored, settings: { ...restored.settings, text: { ...restored.settings.text, leading: '2.0em' } } },
      { isIsolated: true },
    )
    await vi.advanceTimersByTimeAsync(0)

    expect(renderMath).toHaveBeenCalledTimes(4)
    expect(renderMath.mock.calls[3]?.[0].style.leading).toBe('2.0em')
  })
})
