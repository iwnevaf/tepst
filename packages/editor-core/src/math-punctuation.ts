// 初版: Claude Code / Opus 5.5 / 2026-11-23 (#351)
//
// 別行数式の直後の句読点（ADR-0011 の決定 7・04 §4.4・試作 S9 の D1）。
// - 表示: 別行数式の直後のテキストの先頭の 1 字が文書の `settings.math.trailingPunctuation` に含まれるとき、
//   その字を Decoration で隠し、NodeView の右端に同じ字を描く。テキストとキャレットの位置は変えない。
// - 確定: 式の `src` の末尾の句読点を、式の外（直後のテキスト）へ移すための分解（`splitTrailingPunctuation`）。

import { Extension } from '@tiptap/core'
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { LINK_MARK, readAttr } from './tiptap-schema'

import type { AnyExtension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** `StructuredEditor.updateMath` の追加の指定 */
export interface MathUpdateOptions {
  /** 末尾の句読点を式の外へ移すか。式に誤りが無いと分かっているときだけ `true` にする（ADR-0011 の決定 7） */
  readonly shouldMoveTrailingPunctuation?: boolean
  /**
   * 現在の選択を保つか。`false`（既定）なら、式がまだ選ばれているときだけ、キャレットを式の後ろ（直後に句読点があれば
   * その後ろ）へ移す（`caretAfterMath`。#639）。別の編集を開くなど、確定の後に別の操作を行うときと、本文のクリックで
   * 確定するときは `true` にする
   */
  readonly shouldPreserveSelection?: boolean
  /**
   * 本文のクリックでの確定か。`true` で、式がまだ選ばれていて本文のクリックの途中なら、文書を替えた後にキャレットを
   * クリックした位置へ置く（文書を替えると、ブラウザが置いたキャレットが失われるため）。`shouldPreserveSelection` と
   * 一緒に渡す。ほかの確定では、残っている押下の記録を使わない（#639）
   */
  readonly shouldPlaceAtClick?: boolean
}

/**
 * 式（`position` の数式ノード）の後ろのキャレットの位置。直後のテキストの先頭が句読点（`punctuation`。文書の
 * `settings.math.trailingPunctuation`）なら、その字の後ろにする。確定で外へ移した句読点も、移した後の文書で同じく扱う
 * （04 §4.4 の「確定後のキャレット」。iwnevaf 決定 / 2026-12-11 / 会話、#639）
 */
export const caretAfterMath = (doc: ProseMirrorNode, position: number, punctuation: readonly string[]): number => {
  const node = doc.nodeAt(position)
  const after = position + (node?.nodeSize ?? 0)
  const character = leadingPunctuation(doc.resolve(after).nodeAfter, punctuation)
  return after + (character?.length ?? 0)
}

/** 本文で隠す句読点の字に付けるクラス。見た目は画面の CSS が決める */
export const HIDDEN_PUNCTUATION_CLASS = 'tepst-math-punctuation--hidden'
/** 幅のない句読点をブラウザが飛ばしたり止まったりしても、左右キーでその 1 字分を移動する。 */
export const moveAcrossProjectedPunctuation = (view: EditorView, direction: -1 | 1): boolean => {
  const { state } = view
  const { selection } = state
  if (!(selection instanceof TextSelection) || !selection.empty || view.composing) return false
  const { $head } = selection
  const start = direction === 1 ? $head.pos : $head.pos - ($head.nodeBefore?.text?.length ?? 0)
  const projected = punctuationKey
    .getState(state)
    ?.decorations.find(start, start, isPunctuationSpec)
    .find((decoration) => decoration.to === start)
  const spec: unknown = projected?.spec
  if (!isPunctuationSpec(spec)) return false
  const end = start + spec.tepstPunctuation.length
  if (direction === -1 && $head.pos !== end) return false
  const destination = direction === 1 ? end : start
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, destination)).scrollIntoView())
  return true
}

/** 範囲選択に、隠した句読点が含まれる別行数式に付けるクラス。NodeView に描いた字を強調する */
export const SELECTED_PUNCTUATION_CLASS = 'tepst-math--punctuation-selected'

/** 別行数式のノードの Decoration の spec。NodeView はここから描く字を読む */
interface PunctuationSpec {
  readonly tepstPunctuation: string
}

const isPunctuationSpec = (spec: unknown): spec is PunctuationSpec =>
  typeof spec === 'object' && spec !== null && typeof Reflect.get(spec, 'tepstPunctuation') === 'string'

/** NodeView が右端に描く句読点。無ければ `undefined` */
export const projectedPunctuation = (decorations: readonly Decoration[]): string | undefined => {
  for (const decoration of decorations) {
    if (isPunctuationSpec(decoration.spec)) return decoration.spec.tepstPunctuation
  }
  return undefined
}

/**
 * `src` の末尾（後ろの空白を除く）の 1 字が `punctuation` に含まれ、直前が `\` でなければ、式の本体と句読点に分ける。
 * `\` を除くのは、LaTeX の `\,`（細い空白）や Typst のエスケープを壊さないためである（04 §4.4）。
 * 句読点を除くと本体が空白だけになる式は分けない（句読点だけの式を空の式にしないため）
 */
export const splitTrailingPunctuation = (
  src: string,
  punctuation: readonly string[],
): { readonly body: string; readonly punctuation: string } | undefined => {
  const trimmed = src.trimEnd()
  const last = Array.from(trimmed).at(-1)
  if (last === undefined || !punctuation.includes(last)) return undefined
  const body = trimmed.slice(0, trimmed.length - last.length)
  if (body.endsWith('\\') || body.trim() === '') return undefined
  return { body, punctuation: last }
}

/**
 * 別行数式の直後のノードから、同じ行に表示する句読点を取る。変換（03 §2.7）と同じく、直後のインラインがテキストのときだけで、
 * マークの有無は問わない。リンクのマークを持つ字は対象にしない（AST ではリンクはノードで、変換は移さないため）
 */
export const leadingPunctuation = (
  next: ProseMirrorNode | null,
  punctuation: readonly string[],
): string | undefined => {
  if (next?.isText !== true || next.marks.some((mark) => mark.type.name === LINK_MARK)) return undefined
  const first = Array.from(next.text ?? '')[0]
  return first !== undefined && punctuation.includes(first) ? first : undefined
}

const buildDecorations = (doc: ProseMirrorNode, punctuation: readonly string[]): DecorationSet => {
  if (punctuation.length === 0) return DecorationSet.empty
  const decorations: Decoration[] = []
  doc.descendants((node, position) => {
    if (!node.isTextblock) return true
    // 別行数式を置けるのは段落の直下だけ（ほかの場所の式は、プラグインがインラインに直す。04 §4.4）
    if (node.type.name !== 'paragraph') return false
    node.forEach((child, offset, index) => {
      if (child.type.name !== 'math' || readAttr(child, 'display') !== true) return
      const character = leadingPunctuation(node.maybeChild(index + 1), punctuation)
      if (character === undefined) return
      const from = position + 1 + offset
      const after = from + child.nodeSize
      decorations.push(Decoration.inline(after, after + character.length, { class: HIDDEN_PUNCTUATION_CLASS }))
      decorations.push(Decoration.node(from, after, {}, { tepstPunctuation: character } satisfies PunctuationSpec))
    })
    return false
  })
  return DecorationSet.create(doc, decorations)
}

interface PunctuationState {
  readonly punctuation: readonly string[]
  readonly decorations: DecorationSet
}

const punctuationKey = new PluginKey<PunctuationState>('tepstMathPunctuation')

/** 範囲選択が、隠した句読点の字をすべて含む別行数式に印を付ける（NodeView に描いた字を選択の色にする） */
const selectionDecorations = (state: EditorState, decorations: DecorationSet): DecorationSet => {
  const { selection, doc } = state
  if (selection.empty || selection instanceof NodeSelection) return decorations
  const selected: Decoration[] = []
  for (const { $from, $to } of selection.ranges) {
    for (const decoration of decorations.find($from.pos, $to.pos, isPunctuationSpec)) {
      const spec: unknown = decoration.spec
      if (!isPunctuationSpec(spec)) continue
      if ($from.pos <= decoration.to && $to.pos >= decoration.to + spec.tepstPunctuation.length) {
        selected.push(Decoration.node(decoration.from, decoration.to, { class: SELECTED_PUNCTUATION_CLASS }))
      }
    }
  }
  return selected.length === 0 ? decorations : decorations.add(doc, selected)
}

const isSameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

interface MathPunctuation {
  readonly extension: AnyExtension
  /** 文書の設定（`settings.math.trailingPunctuation`）が替わったら描き直す */
  readonly setPunctuation: (view: EditorView, punctuation: readonly string[]) => void
}

export const createMathPunctuation = (initial: readonly string[]): MathPunctuation => ({
  extension: Extension.create({
    name: 'tepstMathPunctuation',
    addProseMirrorPlugins: () => [
      new Plugin<PunctuationState>({
        key: punctuationKey,
        state: {
          init: (_config, { doc }) => ({ punctuation: initial, decorations: buildDecorations(doc, initial) }),
          apply: (transaction, value) => {
            const next: unknown = transaction.getMeta(punctuationKey)
            const punctuation = Array.isArray(next)
              ? next.filter((item) => typeof item === 'string')
              : value.punctuation
            if (!transaction.docChanged && punctuation === value.punctuation) return value
            return { punctuation, decorations: buildDecorations(transaction.doc, punctuation) }
          },
        },
        props: {
          decorations: (state) => {
            const value = punctuationKey.getState(state)
            return value === undefined ? DecorationSet.empty : selectionDecorations(state, value.decorations)
          },
        },
      }),
    ],
  }),
  setPunctuation: (view, punctuation) => {
    const current = punctuationKey.getState(view.state)?.punctuation
    if (current !== undefined && isSameList(current, punctuation)) return
    view.dispatch(view.state.tr.setMeta(punctuationKey, [...punctuation]))
  },
})
