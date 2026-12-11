// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#378)
//
// カーソルがある段落の範囲を示す（04 §5.6）。別行数式は段落の中に置く（ADR-0011）ので、行間の差だけでは、別行数式の前後の文が
// 同じ段落か分かりにくい。選択の先端（head）がある段落に、ProseMirror の Decoration でクラス `tepst-current-paragraph` を付け、
// 画面（packages/app）が控えめに色を付ける。保存やコピーには含めない。
//
// - 対象は段落（`paragraph`）だけである。見出し・表題・コードブロックには付けない。
// - 選択の先端で決める（範囲を選んでいれば、動かしている側の端の段落）。段落の中の数式を選んだときは、その段落にする。
//   ブロックの選択（図・RawTypst など）・セルの範囲の選択・文書全体の選択では付けない。
// - 段落の DOM の属性だけを変え、中身は作り直さない。IME の変換中も、変換している段落は替わらないので、表示は変わらない。

import { Extension } from '@tiptap/core'
import { AllSelection, NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import type { AnyExtension } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'

/** カーソルがある段落に付けるクラス */
const CURRENT_PARAGRAPH_CLASS = 'tepst-current-paragraph'

/** 選択の先端がある段落の位置。段落の中に無ければ `undefined` */
const currentParagraphPosition = (state: EditorState): number | undefined => {
  const { selection } = state
  if (selection instanceof CellSelection || selection instanceof AllSelection) return undefined
  if (selection instanceof NodeSelection && !selection.node.isInline) return undefined
  // 段落の中の数式の選択は `$from` が段落の中にある。文字の選択は動かしている側の端で決める
  const $pos = selection instanceof NodeSelection ? selection.$from : selection.$head
  if ($pos.depth === 0 || $pos.parent.type.name !== 'paragraph') return undefined
  return $pos.before()
}

const currentParagraphKey = new PluginKey('tepstCurrentParagraph')

/** カーソルがある段落に Decoration を付ける拡張 */
export const createCurrentParagraphExtension = (): AnyExtension =>
  Extension.create({
    name: 'tepstCurrentParagraph',
    addProseMirrorPlugins: () => [
      new Plugin({
        key: currentParagraphKey,
        props: {
          // 段落を 1 つ探すだけなので、毎回作る（文書の大きさによらない）。同じ段落なら ProseMirror は DOM を触らない
          decorations: (state) => {
            const position = currentParagraphPosition(state)
            const paragraph = position === undefined ? null : state.doc.nodeAt(position)
            if (position === undefined || paragraph === null) return DecorationSet.empty
            return DecorationSet.create(state.doc, [
              Decoration.node(position, position + paragraph.nodeSize, { class: CURRENT_PARAGRAPH_CLASS }),
            ])
          },
        },
      }),
    ],
  })
