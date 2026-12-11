// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
//
// Tiptap のスキーマを書くための共通の部品（HTML との対応・atom）。ブロック（tiptap-adapter.ts）と
// インライン（tiptap-inline.ts）の両方から使う。#111 で tiptap-adapter.ts に書いたものを移した。

import { Node } from '@tiptap/core'

import {
  ATOM_BLOCK,
  ATOM_INLINE,
  atomClipboardText,
  COPY_ATTR,
  copiedAtomAttrs,
  copyHtmlAttrs,
} from './tiptap-clipboard'

import type { AnyExtension, Attribute, JSONContent, MarkConfig, NodeConfig } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'

export { ATOM_BLOCK, ATOM_INLINE } from './tiptap-clipboard'

/** コードブロックのノードの名前 */
export const CODE_BLOCK = 'codeBlock'
export const LINK_MARK = 'link'

const hasInputRuleTransform = (
  value: unknown,
): value is Readonly<Record<string, unknown>> & {
  readonly transform: Readonly<Record<string, unknown>> & {
    readonly steps: readonly unknown[]
    readonly docs: readonly unknown[]
  }
} =>
  isRecord(value) &&
  isRecord(value.transform) &&
  Array.isArray(value.transform.steps) &&
  Array.isArray(value.transform.docs)

/**
 * 入力規則のトランザクションに後続のトランザクション（`id` 付与や `display` 調整）を足すとき、
 * 入力規則の取り消し記録（`undoInputRule`）を引き継がせる。入力規則のプラグインは `spec.isInputRules` で見分ける。
 * `includeSteps: true` を指定すると、規則の直後の Backspace で後続のステップも一緒に取り消す
 */
export const keepInputRuleUndoable = (
  transactions: readonly Transaction[],
  newState: EditorState,
  tr: Transaction,
  options: { readonly includeSteps?: boolean } = {},
): void => {
  if (!transactions.some((transaction) => transaction.getMeta('inputRule') === true)) {
    return
  }
  const shouldIncludeSteps = options.includeSteps ?? false
  for (const plugin of newState.plugins) {
    const isInputRules: unknown = plugin.spec.isInputRules
    const undoable: unknown = isInputRules === true ? plugin.getState(newState) : undefined
    if (undoable === undefined || undoable === null) {
      continue
    }
    if (shouldIncludeSteps && hasInputRuleTransform(undoable)) {
      tr.setMeta(plugin, {
        ...undoable,
        transform: {
          ...undoable.transform,
          steps: [...undoable.transform.steps, ...tr.steps],
          docs: [...undoable.transform.docs, ...tr.docs],
        },
      })
    } else {
      tr.setMeta(plugin, undoable)
    }
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** ProseMirror のノードの属性を読む。型は呼ぶ側が確かめる */
export const readAttr = (node: ProseMirrorNode, name: string): unknown => {
  const attrs: Readonly<Record<string, unknown>> = node.attrs
  return attrs[name]
}

/** `id` を読む。`id` は編集のたびにブロックの id のプラグインが振るので、欠けない */
export const readId = (node: ProseMirrorNode): string => {
  const id = readAttr(node, 'id')
  if (typeof id !== 'string') {
    throw new Error(`${node.type.name} に id が無い`)
  }
  return id
}

type NodeHtmlSpec = Pick<NodeConfig, 'parseHTML' | 'renderHTML'>
type MarkHtmlSpec = Pick<MarkConfig, 'parseHTML' | 'renderHTML'>
type HtmlAttributeSpec = Pick<Attribute, 'parseHTML' | 'renderHTML'>

/** ノードの HTML との対応。名前が 10 §3.2 の命名に合わないので、ここで 1 回だけ書く */
export const nodeHtmlSpec = (
  parse: NonNullable<NodeHtmlSpec['parseHTML']>,
  render: NonNullable<NodeHtmlSpec['renderHTML']>,
): NodeHtmlSpec =>
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Tiptap の設定の名前
  ({ parseHTML: parse, renderHTML: render })

/** マークの HTML との対応（`nodeHtmlSpec` と同じ理由） */
export const markHtmlSpec = (
  parse: NonNullable<MarkHtmlSpec['parseHTML']>,
  render: NonNullable<MarkHtmlSpec['renderHTML']>,
): MarkHtmlSpec =>
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Tiptap の設定の名前
  ({ parseHTML: parse, renderHTML: render })

/** 属性の HTML との対応。HTML からは読まない（貼り付けた HTML の値を正本に入れない） */
export const htmlAttribute = (render: NonNullable<HtmlAttributeSpec['renderHTML']>): HtmlAttributeSpec =>
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Tiptap の設定の名前
  ({ parseHTML: () => null, renderHTML: render })

/** HTML に書かず、HTML からも読まない属性 */
export const hiddenAttribute = htmlAttribute(() => ({}))

/** 編集できない AST のノードを、元のデータを持つ atom にする */
export const toAtomContent = (name: typeof ATOM_BLOCK | typeof ATOM_INLINE, node: unknown): JSONContent => ({
  type: name,
  attrs: { node },
})

/** atom が持つ元のノード。`toAtomContent` で入れたものなので、オブジェクトであることだけを確かめる */
export const readAtomNode = (node: ProseMirrorNode): Readonly<Record<string, unknown>> & { readonly type: string } => {
  const value = readAttr(node, 'node')
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error(`atom のノードに元のデータが無い（${node.type.name}）`)
  }
  return { ...value, type: value.type }
}

const atomLabel = (node: ProseMirrorNode): string => {
  const value = readAttr(node, 'node')
  return isRecord(value) && typeof value.type === 'string' ? value.type : '?'
}

/** 編集できないノードの atom。貼り付けでは、コピーの記録に一致する印からのみ復元する。 */
export const createAtomNode = (name: typeof ATOM_BLOCK | typeof ATOM_INLINE): AnyExtension => {
  const isInline = name === ATOM_INLINE
  const tag = isInline ? 'span' : 'div'
  return Node.create({
    name,
    group: isInline ? 'inline' : 'block',
    inline: isInline,
    atom: true,
    selectable: true,
    addAttributes: () => ({
      node: { default: null, ...hiddenAttribute },
      copy: { default: null, ...hiddenAttribute },
    }),
    ...nodeHtmlSpec(
      () => [{ tag: `${tag}[${COPY_ATTR}]`, getAttrs: (element) => copiedAtomAttrs(name, element) }],
      ({ node }) => {
        if (typeof readAttr(node, 'copy') === 'string') {
          return [tag, copyHtmlAttrs(node), atomClipboardText(readAttr(node, 'node'))]
        }
        return [
          tag,
          { class: `tepst-atom tepst-atom-${isInline ? 'inline' : 'block'}`, contenteditable: 'false' },
          atomLabel(node),
        ]
      },
    ),
  })
}
