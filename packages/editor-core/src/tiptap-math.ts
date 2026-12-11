// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#128)

import { Extension, Node } from '@tiptap/core'
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { AttrStep } from '@tiptap/pm/transform'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { projectedPunctuation } from './math-punctuation'
import { COPY_ATTR, copiedAtomAttrs, copyHtmlAttrs, MATH_NAME, mathClipboardText } from './tiptap-clipboard'
import { CODE_BLOCK, LINK_MARK, hiddenAttribute, keepInputRuleUndoable, nodeHtmlSpec, readAttr } from './tiptap-schema'

import type { MathMode, MathRenderRequest, MathRenderResult, MathStyle, MathSyntax } from '@tepst/platform'
import type { AnyExtension, Attribute } from '@tiptap/core'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { EditorView, NodeView } from '@tiptap/pm/view'

type RenderMath = (request: MathRenderRequest) => Promise<MathRenderResult>

export const canPlaceDisplayMath = (parent: ProseMirrorNode, marks: readonly Mark[] = []): boolean =>
  parent.type.name === 'paragraph' && !marks.some((mark) => mark.type.name === LINK_MARK)

export const readMathAttrs = (
  node: ProseMirrorNode,
): { readonly display: boolean; readonly src: string; readonly syntax: MathSyntax } => {
  const display = readAttr(node, 'display')
  const src = readAttr(node, 'src')
  const syntax = readAttr(node, 'syntax')
  if (
    typeof display !== 'boolean' ||
    typeof src !== 'string' ||
    (syntax !== 'typst' && syntax !== 'latex' && syntax !== 'latex-gui')
  ) {
    throw new Error('数式ノードの属性が不正です')
  }
  return { display, src, syntax }
}

const changedDocRanges = (transactions: readonly Transaction[]): { readonly from: number; readonly to: number }[] => {
  let ranges: { readonly from: number; readonly to: number }[] = []
  for (const transaction of transactions) {
    for (const step of transaction.steps) {
      const map = step.getMap()
      ranges = ranges.map(({ from, to }) => ({ from: map.map(from, -1), to: map.map(to, 1) }))
      map.forEach((_oldStart, _oldEnd, from, to) => {
        ranges.push({ from, to })
      })
      if (step instanceof AttrStep && step.attr === 'display') {
        ranges.push({ from: step.pos, to: step.pos + 1 })
      }
    }
  }
  return ranges
}

export const createMathNode = (extraAttrs: () => Record<string, Partial<Attribute>> = () => ({})): AnyExtension =>
  Node.create({
    name: MATH_NAME,
    group: 'inline',
    inline: true,
    atom: true,
    addAttributes: () => ({
      ...extraAttrs(),
      display: { default: false, ...hiddenAttribute },
      src: { default: '', ...hiddenAttribute },
      syntax: { default: 'typst', ...hiddenAttribute },
      copy: { default: null, ...hiddenAttribute },
    }),
    ...nodeHtmlSpec(
      () => [
        {
          tag: `span[${COPY_ATTR}]`,
          getAttrs: (element) => copiedAtomAttrs(MATH_NAME, element),
        },
      ],
      ({ node }) => {
        const attrs = readMathAttrs(node)
        if (typeof readAttr(node, 'copy') === 'string') return ['span', copyHtmlAttrs(node), mathClipboardText(attrs)]
        return ['span', { contenteditable: 'false' }, attrs.src]
      },
    ),
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey('tepstMathDisplayPlacement'),
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((transaction) => transaction.docChanged)) {
            return null
          }
          const { tr } = newState
          const size = newState.doc.content.size
          const checkedPositions = new Set<number>()
          for (const { from, to } of changedDocRanges(transactions)) {
            newState.doc.nodesBetween(Math.max(0, from), Math.min(size, to), (node, position) => {
              if (node.type.name === 'paragraph' || node.type.name === CODE_BLOCK || node.isAtom) {
                return false
              }
              if (node.isTextblock) {
                if (!checkedPositions.has(position)) {
                  checkedPositions.add(position)
                  node.forEach((child, offset) => {
                    if (child.type.name === 'math' && readMathAttrs(child).display) {
                      tr.setNodeAttribute(position + 1 + offset, 'display', false)
                    }
                  })
                }
                return false
              }
              return true
            })
          }
          if (!tr.docChanged) {
            return null
          }
          keepInputRuleUndoable(transactions, newState, tr, { includeSteps: true })
          return tr
        },
      }),
    ],
  })

// 10.5 pt の既定の組版サイズを、エディタの 1 em に合わせる。
const BODY_SIZE_PT = 10.5
const MAX_SVG_LENGTH = 1024 * 1024
const MAX_DIMENSION_PT = 10_000
const em = (pt: number): string => `${String(pt / BODY_SIZE_PT)}em`

const isUsableImage = (result: Extract<MathRenderResult, { type: 'rendered' }>): boolean => {
  const { svg, widthPt, heightPt, baselinePt } = result
  return (
    svg.length > 0 &&
    svg.length <= MAX_SVG_LENGTH &&
    [widthPt, heightPt, baselinePt].every(Number.isFinite) &&
    widthPt >= 0 &&
    widthPt <= MAX_DIMENSION_PT &&
    heightPt >= 0 &&
    heightPt <= MAX_DIMENSION_PT &&
    baselinePt >= 0 &&
    baselinePt <= heightPt
  )
}

interface MathNodeViews {
  readonly extension: AnyExtension
  readonly setStyle: (style: MathStyle) => void
  readonly disconnect: () => void
}

/** 範囲選択に含まれる式は、SVG 画像や空の式でも選択を見分けられるようにする。 */
const mathRangeDecorations = ({ doc, selection }: EditorState): DecorationSet => {
  if (selection.empty || selection instanceof NodeSelection) return DecorationSet.empty

  const decorations: Decoration[] = []
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.type.name === 'math') {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'tepst-math--range-selected' }))
      }
    })
  }
  return DecorationSet.create(doc, decorations)
}

/**
 * 別行数式の右端に描く句読点の要素（試作 S9 の D1）。本文の字は隠しているので、この字のクリックで、本文の字の前後に
 * キャレットを置く（字の左半分なら前、右半分なら後。Shift を押していれば選択を広げる）
 */
const createProjectedPunctuation = (
  document: Document,
  view: EditorView,
  getPos: () => number | undefined,
  nodeSize: () => number,
): { readonly render: (decorations: readonly Decoration[], dom: HTMLElement) => void } => {
  const element = document.createElement('span')
  element.className = 'tepst-math__punctuation'
  element.setAttribute('aria-hidden', 'true')
  element.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || view.composing) return
    event.preventDefault()
    event.stopPropagation()
    const box = element.getBoundingClientRect()
    const isAfter = event.clientX >= box.left + box.width / 2
    const isExtending = event.shiftKey
    // フォーカスを移すと数式の編集の確定で文書が替わりうるので、位置はその後に読む
    view.focus()
    const position = getPos()
    const character = element.textContent
    if (position === undefined || character === '') return
    const { doc, selection, tr } = view.state
    const caret = position + nodeSize() + (isAfter ? character.length : 0)
    if (caret > doc.content.size) return
    const anchor = isExtending ? selection.anchor : caret
    view.dispatch(tr.setSelection(TextSelection.create(doc, anchor, caret)))
  })
  return {
    render: (decorations, dom) => {
      const character = projectedPunctuation(decorations)
      if (character === undefined) {
        element.remove()
        return
      }
      element.textContent = character
      if (element.parentNode !== dom) dom.append(element)
    },
  }
}

/** 表示領域に入った式から描く。文書の設定が変わったときだけ、再利用された NodeView も描き直す。 */
export const createMathNodeViews = (
  document: Document,
  initialStyle: MathStyle,
  renderMath?: RenderMath,
): MathNodeViews => {
  let style = initialStyle
  const refreshViews = new Set<() => void>()
  const waiting = new Map<Element, () => void>()
  const intersectionObserver = document.defaultView?.IntersectionObserver
  const observer =
    intersectionObserver === undefined
      ? undefined
      : new intersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) waiting.get(entry.target)?.()
          }
        })

  const createView = (
    node: ProseMirrorNode,
    view: EditorView,
    getPos: () => number | undefined,
    decorations: readonly Decoration[],
  ): NodeView => {
    const { display: isDisplay, src, syntax } = readMathAttrs(node)
    const mode: MathMode = isDisplay ? 'display' : 'inline'
    const dom = document.createElement('span')
    dom.className = `tepst-math tepst-math--${mode}`
    const isEmpty = src === ''
    dom.classList.toggle('tepst-math--empty', isEmpty)
    dom.contentEditable = 'false'
    // 式の表示（ソースの文字列か組版結果の画像）。別行数式の直後の句読点は、その右に別の要素で描く（math-punctuation.ts）
    const content = document.createElement('span')
    content.className = 'tepst-math__content'
    dom.append(content)
    let currentNode = node
    const punctuation = createProjectedPunctuation(document, view, getPos, () => currentNode.nodeSize)
    punctuation.render(decorations, dom)

    let revision = 0
    const stopWaiting = (): void => {
      observer?.unobserve(dom)
      waiting.delete(dom)
    }
    const fallback = (): void => {
      dom.classList.remove('tepst-math--failed')
      dom.removeAttribute('title')
      content.textContent = src
    }
    const fail = (message?: string): void => {
      dom.classList.add('tepst-math--failed')
      if (message !== undefined) dom.title = message
    }
    const refresh = (): void => {
      fallback()
      if (isEmpty || renderMath === undefined) return
      const current = ++revision
      const draw = async (): Promise<void> => {
        if (revision !== current) return
        try {
          const result = await renderMath({ src, syntax, mode, style })
          if (revision !== current) return
          if (result.type === 'failed') {
            fail(result.diagnostics[0]?.message)
            return
          }
          if (!isUsableImage(result)) {
            fail()
            return
          }
          // SVG は画像コンテキストで読む。文書の DOM に展開せず、script や外部リソースも実行させない。
          const image = document.createElement('img')
          image.className = 'tepst-math__image'
          image.draggable = false
          image.alt = src
          image.style.width = em(result.widthPt)
          image.style.height = em(result.heightPt)
          // 式のベースラインを本文のベースラインにそろえる。別行数式も、右端に描く句読点（本文の字）と高さをそろえるため（#638）
          image.style.verticalAlign = em(result.baselinePt - result.heightPt)
          image.addEventListener(
            'load',
            () => {
              if (revision === current) content.replaceChildren(image)
            },
            { once: true },
          )
          image.addEventListener(
            'error',
            () => {
              if (revision === current) fail()
            },
            { once: true },
          )
          image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`
        } catch {
          if (revision === current) fail()
        }
      }
      if (observer === undefined) {
        queueMicrotask(() => {
          void draw()
        })
      } else {
        waiting.set(dom, () => {
          stopWaiting()
          void draw()
        })
        observer.observe(dom)
      }
    }

    refreshViews.add(refresh)
    refresh()
    return {
      dom,
      // 属性・マークが同じなら作り直さない（句読点の Decoration だけが替わったときに、組版結果の画像を保つ）
      update: (next, nextDecorations) => {
        if (!next.sameMarkup(currentNode)) return false
        currentNode = next
        punctuation.render(nextDecorations, dom)
        return true
      },
      destroy: () => {
        revision += 1
        stopWaiting()
        refreshViews.delete(refresh)
      },
    }
  }

  return {
    extension: Extension.create({
      name: 'tepstMathView',
      addProseMirrorPlugins: () => [
        new Plugin({
          props: {
            nodeViews: { math: createView },
            decorations: mathRangeDecorations,
          },
        }),
      ],
    }),
    setStyle: (next: MathStyle): void => {
      if (
        next.size === style.size &&
        next.lang === style.lang &&
        next.leading === style.leading &&
        next.font.length === style.font.length &&
        next.font.every((font, index) => font === style.font[index])
      )
        return
      style = next
      for (const refresh of refreshViews) refresh()
    },
    disconnect: (): void => observer?.disconnect(),
  }
}
