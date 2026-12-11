// 初版: Antigravity / Gemini 4 Neon / 2026-11-27 (#431)

import { Node } from '@tiptap/core'

import { hiddenAttribute, nodeHtmlSpec, readAttr } from './tiptap-schema'

import type { AnyExtension, Attribute } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/** RawTypst ブロックのノード名（AST の `type` と同じ） */
export const RAW_TYPST = 'rawTypst'

/**
 * RawTypst ノードの属性を読む。型が壊れていれば例外を投げる。
 */
export const readRawTypstAttrs = (node: ProseMirrorNode): { readonly src: string } => {
  const src = readAttr(node, 'src')
  if (typeof src !== 'string') {
    throw new Error('RawTypst ノードの属性が不正です')
  }
  return { src }
}

/**
 * 本文に直接書く Typst ソースのブロック（`rawTypst`。F-16・04 §4.1）を作る。
 * atom ノードとして保ち、内容は app-core 経由の等幅入力欄で編集する。
 */
export const createRawTypstNode = (extraAttrs: () => Record<string, Partial<Attribute>> = () => ({})): AnyExtension =>
  Node.create({
    name: RAW_TYPST,
    group: 'block',
    atom: true,
    selectable: true,
    addAttributes: () => ({
      ...extraAttrs(),
      src: { default: '', ...hiddenAttribute },
    }),
    ...nodeHtmlSpec(
      () => [],
      ({ node }) => [
        'div',
        { class: 'tepst-raw-typst', contenteditable: 'false', 'data-tepst-raw-typst': '' },
        readRawTypstAttrs(node).src,
      ],
    ),
    addNodeView: () => {
      return ({ node }) => {
        const document = globalThis.document
        const dom = document.createElement('div')
        dom.className = 'tepst-raw-typst'
        dom.contentEditable = 'false'
        dom.dataset.tepstRawTypst = ''

        const badge = document.createElement('span')
        badge.className = 'tepst-raw-typst__badge'
        badge.setAttribute('aria-hidden', 'true')
        badge.textContent = 'Typst'

        const source = document.createElement('pre')
        source.className = 'tepst-raw-typst__source'

        const sync = (current: ProseMirrorNode): void => {
          const { src } = readRawTypstAttrs(current)
          source.textContent = src
          dom.classList.toggle('tepst-raw-typst--empty', src === '')
        }

        dom.append(badge, source)
        sync(node)

        return {
          dom,
          update: (nextNode) => {
            if (nextNode.type.name !== RAW_TYPST) return false
            sync(nextNode)
            return true
          },
        }
      }
    },
  })
