// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
//
// インライン（テキスト・マーク・リンク・改行）の Tiptap のスキーマと、AST との変換（04 §4.1・05 §4.2）。
//
// - テキストのマークは `TEXT_MARK_DEFINITIONS` の 1 か所で定義する。マークを足すときは、ここに 1 つ足す。
//   スキーマ・AST との対応・HTML・キーはその定義から作る。並び順は `TEXT_MARK_ORDER`（05 §4.2）で決まる。
// - リンクは AST ではノード（`{ type: 'link', url, children }`）、Tiptap ではマークなので、変換で付け替える。
// - マークで表せない形（中身が空のリンク・テキスト以外を含むリンク・未知のマークのテキストなど）は、
//   編集できない atom として元のデータを保つ。未知のマークのテキストを含むリンクは、リンクごと atom になる。
//   AST の型にあって表に無いマークのテキストだけは、テキストだけのリンクを子ごとに分けて、その子だけを atom にする（今は通らない備えの枝）。

import { Extension, Mark, Node, markInputRule } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { AddMarkStep, AddNodeMarkStep, RemoveMarkStep, RemoveNodeMarkStep } from '@tiptap/pm/transform'

import { isInline, isTextMark } from './ast-nodes'
import { isMergeableLink, normalizeInlines, normalizeMarks, textNode } from './normal-form'
import { canPlaceDisplayMath, createMathNode, readMathAttrs } from './tiptap-math'
import {
  ATOM_INLINE,
  LINK_MARK,
  createAtomNode,
  hiddenAttribute,
  markHtmlSpec,
  nodeHtmlSpec,
  readAtomNode,
  readId,
  toAtomContent,
} from './tiptap-schema'

import type { InlineOf } from './ast-nodes'
import type { InlineNode, TextMark } from '@tepst/platform'
import type { AnyExtension, Attribute, InputRuleMatch, JSONContent } from '@tiptap/core'
import type { Mark as ProseMirrorMark, Node as ProseMirrorNode, ParseRule } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'

/** テキストのマーク 1 つ分の定義 */
interface TextMarkDefinition {
  /** AST のマークの名前。Tiptap のマークの名前も同じにする */
  readonly name: TextMark
  /** 表示する HTML の要素 */
  readonly tag: string
  /** 貼り付けた HTML からこのマークを読む規則 */
  readonly parseRules: readonly ParseRule[]
  /**
   * 同時に付けられないマーク（ProseMirror の `excludes`）。省略すると同じマークどうしだけを排他にする。
   * `code` は `""` にして、ほかのマークと組み合わせられるようにする（#112 の決定 2）
   */
  readonly excludes?: string
  /** コードのマークか（ProseMirror の `code`。Tiptap の入力規則がコードの中では働かなくなる） */
  readonly code?: boolean
  /** Markdown 風の入力規則。Tiptap の標準の拡張（3.32.2）と同じ正規表現を使う。標準の拡張が持たないマークは空にする */
  readonly inputRules?: readonly (RegExp | ((text: string) => InputRuleMatch | null))[]
}

/** バッククォートで囲んだコードの入力規則（`@tiptap/extension-code` の `inputRegexMatch` と同じ） */
const codeInputMatch = (text: string): InputRuleMatch | null => {
  const match = /`([^`]+)`(?!`)$/u.exec(text)
  if (match === null || (match.index > 0 && text[match.index - 1] === '`')) {
    return null
  }
  return { index: match.index, text: match[0], replaceWith: match[1] ?? '' }
}

/** 編集できるテキストのマーク。並びは `TEXT_MARK_ORDER` に合わせる（テストで確かめる） */
export const TEXT_MARK_DEFINITIONS: readonly TextMarkDefinition[] = [
  {
    name: 'bold',
    tag: 'strong',
    // Tiptap の `@tiptap/extension-bold` と同じ読み方。Google ドキュメントは本文全体を `<b style="font-weight:normal">` で包む
    parseRules: [
      { tag: 'strong' },
      { tag: 'b', getAttrs: (element) => (element.style.fontWeight === 'normal' ? false : null) },
      { style: 'font-weight=400', clearMark: (mark) => mark.type.name === 'bold' },
      { style: 'font-weight', getAttrs: (value) => (/^(?:bold(?:er)?|[5-9]\d{2})$/u.test(value) ? null : false) },
    ],
    inputRules: [
      /(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/u,
      /(?:^|\s)(__(?!\s+__)((?:[^_]+))__(?!\s+__))$/u,
    ],
  },
  {
    name: 'italic',
    tag: 'em',
    parseRules: [
      { tag: 'em' },
      { tag: 'i', getAttrs: (element) => (element.style.fontStyle === 'normal' ? false : null) },
      { style: 'font-style=normal', clearMark: (mark) => mark.type.name === 'italic' },
      { style: 'font-style=italic' },
    ],
    inputRules: [/(?:^|\s)(\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*))$/u, /(?:^|\s)(_(?!\s+_)((?:[^_]+))_(?!\s+_))$/u],
  },
  {
    // Tiptap の標準の拡張は Markdown 風の入力規則を持たない
    name: 'underline',
    tag: 'u',
    parseRules: [
      { tag: 'u' },
      { style: 'text-decoration', consuming: false, getAttrs: (value) => (value.includes('underline') ? {} : false) },
    ],
  },
  {
    name: 'strike',
    tag: 's',
    parseRules: [
      { tag: 's' },
      { tag: 'del' },
      { tag: 'strike' },
      {
        style: 'text-decoration',
        consuming: false,
        getAttrs: (value) => (value.includes('line-through') ? {} : false),
      },
    ],
    inputRules: [/(?:^|\s)(~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~))$/u],
  },
  {
    name: 'code',
    tag: 'code',
    parseRules: [{ tag: 'code' }],
    // 他のマークとの組み合わせを許す（#112 の決定 2。Tiptap の標準は `_`）
    excludes: '',
    code: true,
    inputRules: [codeInputMatch],
  },
]

const EDITABLE_TEXT_MARKS: ReadonlySet<string> = new Set(TEXT_MARK_DEFINITIONS.map((definition) => definition.name))

const createTextMark = (definition: TextMarkDefinition): AnyExtension =>
  Mark.create({
    name: definition.name,
    ...(definition.excludes === undefined ? {} : { excludes: definition.excludes }),
    ...(definition.code === true ? { code: true } : {}),
    ...markHtmlSpec(
      () => [...definition.parseRules],
      (props) => [definition.tag, props.HTMLAttributes, 0],
    ),
    addInputRules() {
      return (definition.inputRules ?? []).map((find) => markInputRule({ find, type: this.type }))
    },
  })

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    tepstLink: {
      /** 選択範囲をリンクにする。`toAllowedUrl` が受け付けない URL なら何もせず `false` を返す */
      setLink: (url: string) => ReturnType
    }
  }
}

const readMarkAttr = (mark: ProseMirrorMark, name: string): unknown => {
  const attrs: Readonly<Record<string, unknown>> = mark.attrs
  return attrs[name]
}

/**
 * エディタの入力の経路（貼り付けた HTML・`setLink`）でリンクにしてよい URL のスキーム（小文字）。
 * iwnevaf 決定 / 2026-11-06 / 会話（#166、実装は PR #188）。スキームを足すときは 1 行足す
 */
const ALLOWED_URL_SCHEMES: ReadonlySet<string> = new Set([
  'http', // ウェブ
  'https', // ウェブ
  'mailto', // メール
  'tel', // 電話
  'sms', // SMS
])

/** C0 制御文字（U+0000〜U+001F）か空白（U+0020）か */
const isControlOrSpace = (char: string | undefined): boolean => char !== undefined && char <= ' '

/** 前後の C0 制御文字と空白を除く（WHATWG URL の解釈と同じ。`String.prototype.trim` は制御文字を除かない） */
const trimControlsAndSpaces = (value: string): string => {
  let start = 0
  let end = value.length
  while (start < end && isControlOrSpace(value[start])) {
    start += 1
  }
  while (end > start && isControlOrSpace(value[end - 1])) {
    end -= 1
  }
  return value.slice(start, end)
}

/** URL のスキーム（RFC 3986 の `scheme ":"`） */
const URL_SCHEME = /^([a-z][\d+.a-z-]*):/iu

/**
 * エディタの入力の経路で受け付ける URL なら、整えた URL を返す。受け付けなければ `undefined` を返す。
 * ブラウザが URL を解釈するときと同じく、前後の空白と制御文字を除き、途中のタブと改行を除いてからスキームを見る
 * （`JaVa\tScript:` も `javascript:` として扱う）。相対パス・スキームの無い値・`#` で始まる値（文書内リンクは別の表現にする）・
 * 空の URL（#166）は受け付けない。ファイルを開くときの読み込みでは使わない（外部のツールで書いた文書を開けなくしないため）
 */
export const toAllowedUrl = (value: string): string | undefined => {
  const url = trimControlsAndSpaces(value).replaceAll(/[\t\n\r]/gu, '')
  const scheme = URL_SCHEME.exec(url)?.[1]?.toLowerCase()
  return scheme !== undefined && ALLOWED_URL_SCHEMES.has(scheme) ? url : undefined
}

/** 貼り付けた HTML の URL を読む。受け付けない URL ならリンクを作らず、テキストだけを残す */
const urlAttrs = (value: string | null): { readonly url: string } | false => {
  const url = value === null ? undefined : toAllowedUrl(value)
  return url === undefined ? false : { url }
}

const linkMark = Mark.create({
  name: LINK_MARK,
  // リンクの末尾で打った文字をリンクに入れない（Tiptap のリンクと同じ）
  inclusive: false,
  addAttributes: () => ({ url: { default: null, ...hiddenAttribute } }),
  addCommands() {
    return {
      setLink:
        (url) =>
        ({ commands }) => {
          const allowed = toAllowedUrl(url)
          return allowed === undefined ? false : commands.setMark(this.name, { url: allowed })
        },
    }
  },
  ...markHtmlSpec(
    () => [
      { tag: 'a[data-tepst-url]', getAttrs: (element) => urlAttrs(element.getAttribute('data-tepst-url')) },
      { tag: 'a[href]', getAttrs: (element) => urlAttrs(element.getAttribute('href')) },
    ],
    // `href` は書かない。編集の画面でリンク先に移らないようにし、`javascript:` などの URL を DOM に置かないため
    (props) => {
      const url = readMarkAttr(props.mark, 'url')
      return ['a', { class: 'tepst-link', 'data-tepst-url': url, title: url }, 0]
    },
  ),
})

const textExtension = Node.create({
  name: 'text',
  group: 'inline',
})

const hardBreakExtension = Node.create({
  name: 'hardBreak',
  group: 'inline',
  inline: true,
  selectable: false,
  // コードブロック（`whitespace: pre`）と段落の間で型を替える・結合するとき、ProseMirror が改行ノードと文字の `\n` を
  // 互いに置き換える（Tiptap の標準の `HardBreak` と同じ。#187）
  linebreakReplacement: true,
  ...nodeHtmlSpec(
    () => [{ tag: 'br' }],
    () => ['br'],
  ),
  renderText: () => '\n',
  addKeyboardShortcuts() {
    const insertHardBreak = (): boolean => this.editor.commands.insertContent({ type: this.name })
    return { 'Shift-Enter': insertHardBreak }
  },
})

/** 範囲（ProseMirror の文書の中の位置） */
interface Range {
  readonly from: number
  readonly to: number
}

/**
 * `transactions` が変えた範囲を、最後の文書の位置で返す。マークの付け外しは位置の対応（`StepMap`）に
 * 現れないので、マークのステップは自分の範囲を足す
 */
const changedRanges = (transactions: readonly Transaction[]): Range[] => {
  let ranges: Range[] = []
  for (const transaction of transactions) {
    for (const step of transaction.steps) {
      const map = step.getMap()
      ranges = ranges.map(({ from, to }) => ({ from: map.map(from, -1), to: map.map(to, 1) }))
      map.forEach((_oldStart, _oldEnd, from, to) => {
        ranges.push({ from, to })
      })
      if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        ranges.push({ from: step.from, to: step.to })
      } else if (step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep) {
        ranges.push({ from: step.pos, to: step.pos + 1 })
      }
    }
  }
  return ranges
}

/** AST に置けないマークか。改行・atom のマークと、URL の無いリンクのマーク */
const isStrayMark = (node: ProseMirrorNode, mark: ProseMirrorMark): boolean =>
  !node.isText || (mark.type.name === LINK_MARK && typeof readMarkAttr(mark, 'url') !== 'string')

/**
 * AST に置けないマークを外す。AST の改行と atom はマークを持たず、リンクは URL を持つので、
 * 範囲に太字を付けたときや、属性なしで `setMark('link')` を呼んだときなどに付いたマークを残すと、表示と正本が食い違うため。
 * 打鍵ごとに文書全体をたどらないように、変わった範囲だけを見る
 */
const inlineMarksExtension = Extension.create({
  name: 'tepstInlineMarks',
  addProseMirrorPlugins: () => [
    new Plugin({
      key: new PluginKey('tepstInlineMarks'),
      appendTransaction: (transactions, _oldState, newState) => {
        if (!transactions.some((transaction) => transaction.docChanged)) {
          return null
        }
        const { tr } = newState
        const size = newState.doc.content.size
        for (const { from, to } of changedRanges(transactions)) {
          newState.doc.nodesBetween(Math.max(0, from), Math.min(size, to), (node, position) => {
            for (const mark of node.marks.filter((candidate) => isStrayMark(node, candidate))) {
              tr.removeMark(position, position + node.nodeSize, mark)
            }
          })
        }
        return tr.docChanged ? tr : null
      },
    }),
  ],
})

/** インラインの Tiptap の拡張。リンクを先に置き、表示でリンクがほかのマークを外から包むようにする */
export const inlineExtensions = (
  extraMathAttrs: () => Record<string, Partial<Attribute>> = () => ({}),
): AnyExtension[] => [
  linkMark,
  ...TEXT_MARK_DEFINITIONS.map(createTextMark),
  textExtension,
  hardBreakExtension,
  createMathNode(extraMathAttrs),
  createAtomNode(ATOM_INLINE),
  inlineMarksExtension,
]

// ---------------------------------------------------------------------------
// AST → ProseMirror
// ---------------------------------------------------------------------------

/** Tiptap のテキストで表せるテキスト。空のテキストは ProseMirror に置けない */
const isEditableText = (node: InlineNode): node is InlineOf<'text'> =>
  isInline(node, 'text') && node.text !== '' && (node.marks ?? []).every((mark) => EDITABLE_TEXT_MARKS.has(mark))

const toTextContent = (node: InlineOf<'text'>, url?: string): JSONContent => {
  const marks = [
    ...(url === undefined ? [] : [{ type: LINK_MARK, attrs: { url } }]),
    ...(node.marks ?? []).map((mark) => ({ type: mark })),
  ]
  return { type: 'text', text: node.text, ...(marks.length > 0 ? { marks } : {}) }
}

const toInlineNodeContent = (node: InlineNode): JSONContent[] => {
  if (isEditableText(node)) {
    return [toTextContent(node)]
  }
  if (isInline(node, 'hardBreak')) {
    return [{ type: 'hardBreak' }]
  }
  if (isInline(node, 'math')) {
    return [
      { type: 'math', attrs: { id: node.id, display: node.display === true, src: node.src, syntax: node.syntax } },
    ]
  }
  // テキストだけのリンクは、子ごとに分ける。編集できるテキストにはリンクのマークを付け、表に無いマーク（AST の型にはあるが、まだ編集できないもの。今は無い）のテキストは
  // 1 つずつ同じ URL のリンクの atom にする。リンク全体を atom にすると、隣で同じ URL のリンクにした編集できるテキストまで
  // 取り込まれるためである。AST に戻すと、どれも同じ URL のテキストだけのリンクなので `normalizeInlines` が 1 つに結合する
  if (isMergeableLink(node)) {
    return node.children.map((child) =>
      isEditableText(child)
        ? toTextContent(child, node.url)
        : toAtomContent(ATOM_INLINE, { type: 'link', url: node.url, children: [child] }),
    )
  }
  return [toAtomContent(ATOM_INLINE, node)]
}

/** インラインの並びを Tiptap の内容にする。先に正規化するので、正規形でない並びも受け付ける */
export const toInlineContent = (
  inlines: readonly InlineNode[],
  options: { readonly allowDisplay?: boolean } = {},
): JSONContent[] => normalizeInlines(inlines, options).flatMap(toInlineNodeContent)

// ---------------------------------------------------------------------------
// ProseMirror → AST
// ---------------------------------------------------------------------------

const fromTextNode = (node: ProseMirrorNode): InlineNode => {
  let url: string | undefined
  const marks: TextMark[] = []
  for (const mark of node.marks) {
    const name = mark.type.name
    if (name === LINK_MARK) {
      const value = readMarkAttr(mark, 'url')
      // URL の無いリンクのマークは `inlineMarksExtension` が外すが、念のため読まない
      url = typeof value === 'string' ? value : undefined
    } else if (isTextMark(name)) {
      marks.push(name)
    }
  }
  const text = textNode(node.text ?? '', normalizeMarks(marks))
  // テキストごとにリンクを作り、隣り合う同じ URL のリンクは `normalizeInlines` が結合する
  return url === undefined ? text : { type: 'link', url, children: [text] }
}

const fromInlineNode = (node: ProseMirrorNode, parent: ProseMirrorNode): InlineNode => {
  if (node.isText) {
    return fromTextNode(node)
  }
  switch (node.type.name) {
    case 'hardBreak':
      // 改行に付いたマークは AST に無いので読まない（`inlineMarksExtension` が外すが、念のため）
      return { type: 'hardBreak' }
    case 'math': {
      const { display: isDisplay, src, syntax } = readMathAttrs(node)
      const shouldDisplay = isDisplay && canPlaceDisplayMath(parent, node.marks)
      return { type: 'math', id: readId(node), ...(shouldDisplay ? { display: true } : {}), src, syntax }
    }
    case ATOM_INLINE:
      return readAtomNode(node)
    default:
      throw new Error(`インラインに変換できないノード（${node.type.name}）`)
  }
}

/** ProseMirror のノードの中身（インライン）を、正規形のインラインの並びにする */
export const fromInlineContent = (parent: ProseMirrorNode): InlineNode[] => {
  const inlines: InlineNode[] = []
  parent.forEach((child) => {
    inlines.push(fromInlineNode(child, parent))
  })
  return normalizeInlines(inlines, { allowDisplay: parent.type.name === 'paragraph' })
}
