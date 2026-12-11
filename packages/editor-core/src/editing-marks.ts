// 初版: Codex / GPT-6.2 Sol / 2026-11-26 (#377)

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { leadingPunctuation } from './math-punctuation'
import { readAttr } from './tiptap-schema'

import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

/**
 * 改行の記号。キャレットが記号の前（本文のテキスト）に入るように、`side` を正にする。記号の後ろに入ると、変換中のテキストが
 * 記号の後ろに作られ、再描画で取り除かれて変換が途切れる（#468）。CSS では幅 0 の箱にする（箱が無いと、空行で End が次の行へ飛ぶ）
 */
const breakMark = (position: number): Decoration =>
  Decoration.widget(
    position,
    (view) => {
      const element = view.dom.ownerDocument.createElement('span')
      element.className = 'tepst-editing-mark--break'
      element.setAttribute('aria-hidden', 'true')
      return element
    },
    { key: 'editing-mark-break', side: 1 },
  )

/** 段落末の数式。別行数式は、数式と同じ行に移して表示する句読点だけが続く場合も含む */
const endsWithMath = (
  node: ProseMirrorNode,
  next: ProseMirrorNode | null,
  remaining: number,
  punctuation: readonly string[],
): boolean =>
  remaining === 0 || (readAttr(node, 'display') === true && leadingPunctuation(next, punctuation)?.length === remaining)

/**
 * 段落末の記号を、段落のどの疑似要素で描くか。段落の中に要素を置かないのは、キャレットが要素の後ろに入らないようにするため（#468）。
 * 末尾が atom なら、段落ではなく atom に描く
 */
const paragraphEndKind = (last: ProseMirrorNode | null): 'empty' | 'text' | 'break' | undefined => {
  if (last === null) return 'empty'
  if (last.isText) return 'text'
  return last.type.name === 'hardBreak' ? 'break' : undefined
}

const buildDecorations = (doc: ProseMirrorNode, punctuation: readonly string[]): DecorationSet => {
  const decorations: Decoration[] = []
  doc.descendants((block, position) => {
    if (!block.isTextblock) return true
    const start = position + 1
    const end = start + block.content.size
    let shouldMarkParagraphEnd = block.type.name === 'paragraph'
    block.forEach((node, offset, index) => {
      const from = start + offset
      const to = from + node.nodeSize
      if (node.type.name === 'math') {
        const isParagraphEnd =
          shouldMarkParagraphEnd && endsWithMath(node, block.maybeChild(index + 1), end - to, punctuation)
        decorations.push(
          Decoration.node(from, to, {
            class: isParagraphEnd ? 'tepst-editing-math tepst-editing-math--paragraph-end' : 'tepst-editing-math',
          }),
        )
        if (isParagraphEnd) shouldMarkParagraphEnd = false
      } else if (node.type.name === 'hardBreak') {
        decorations.push(breakMark(from))
      } else if (shouldMarkParagraphEnd && node.isAtom && !node.isText && to === end) {
        decorations.push(Decoration.node(from, to, { class: 'tepst-editing-atom--paragraph-end' }))
        shouldMarkParagraphEnd = false
      }
    })
    const kind = shouldMarkParagraphEnd ? paragraphEndKind(block.lastChild) : undefined
    if (kind !== undefined) {
      decorations.push(
        Decoration.node(position, position + block.nodeSize, {
          class: `tepst-editing-paragraph tepst-editing-paragraph--${kind}`,
        }),
      )
    }
    return false
  })
  return DecorationSet.create(doc, decorations)
}

interface EditingMarksState {
  readonly isVisible: boolean
  readonly punctuation: readonly string[]
  readonly decorations: DecorationSet
}

const editingMarksKey = new PluginKey<EditingMarksState>('tepstEditingMarks')

interface EditingMarks {
  readonly extension: AnyExtension
  readonly setVisible: (view: EditorView, isVisible: boolean) => void
}

export const createEditingMarks = (
  isInitiallyVisible: boolean,
  getPunctuation: () => readonly string[],
): EditingMarks => ({
  extension: Extension.create({
    name: 'tepstEditingMarks',
    addProseMirrorPlugins: () => [
      new Plugin<EditingMarksState>({
        key: editingMarksKey,
        state: {
          init: (_config, { doc }) => {
            const punctuation = getPunctuation()
            return {
              isVisible: isInitiallyVisible,
              punctuation,
              decorations: isInitiallyVisible ? buildDecorations(doc, punctuation) : DecorationSet.empty,
            }
          },
          apply: (transaction, previous) => {
            const meta: unknown = transaction.getMeta(editingMarksKey)
            const isVisible = typeof meta === 'boolean' ? meta : previous.isVisible
            const punctuation = getPunctuation()
            if (
              isVisible === previous.isVisible &&
              (!isVisible || (!transaction.docChanged && punctuation === previous.punctuation))
            ) {
              return previous
            }
            return {
              isVisible,
              punctuation,
              decorations: isVisible ? buildDecorations(transaction.doc, punctuation) : DecorationSet.empty,
            }
          },
        },
        props: {
          decorations: (state) => editingMarksKey.getState(state)?.decorations,
        },
      }),
    ],
  }),
  setVisible: (view, isVisible) => {
    if (editingMarksKey.getState(view.state)?.isVisible === isVisible) return
    view.dispatch(view.state.tr.setMeta(editingMarksKey, isVisible))
  },
})
