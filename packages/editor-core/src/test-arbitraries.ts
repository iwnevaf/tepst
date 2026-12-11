// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
// fast-check の生成器（テストからだけ使う。08 §2.2）。
//
// `rawDocumentArbitrary` は正規形とは限らない文書（空のテキスト・並びの乱れたマーク・結合できる隣り合うノードを含む）を、
// `normalDocumentArbitrary` はそれを正規化した正規形の文書を作る。正規形の文書は空の文字ブロックを持たない（正規化で落ちる。#193 の決定 5）。
// 正規形とは限らない文書は、落とす規則を確かめるために空の段落・見出し・表題・コードブロックも作る。
// ブロックの種類を足すときは、`BLOCK_ARBITRARIES` に生成器を 1 つ足す。入れ子のブロックは
// `tie('blocks')` で子のブロックの並びを得る。ブロックの `id` は仮の値で作り、`assignBlockIds` が入れ子とリストの項目まで振り直す。
// 入れ子のブロック（引用・箇条書きリスト・番号付きリスト）は、編集できる形のほかに、Tiptap の標準のスキーマに合わない形（atom になる形。
// 空の引用・`items: []`・空の項目・先頭が段落でない項目）も作る（#112 の決定 1）。

import fc from 'fast-check'

import { TEXT_MARK_ORDER, isBlock, isInline } from './ast-nodes'
import { createTestDocument } from './test-document'
import { normalizeDocument } from './tiptap-adapter'

import type { BlockNode, InlineNode, ListItem, TableBlock, TepstDocument } from '@tepst/platform'
import type { Arbitrary, LetrecTypedTie } from 'fast-check'

// `fc.letrec` の型引数は `Record<string, unknown>` に代入できる必要があり、interface では暗黙の索引シグネチャが無いので type で書く
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- 上の理由
type Tree = {
  readonly inline: InlineNode
  readonly inlines: InlineNode[]
  readonly block: BlockNode
  readonly blocks: BlockNode[]
}

type Tie = LetrecTypedTie<Tree>

/** 結合や並べ替えが起きやすいように、文字とマークの種類を絞る */
const textArbitrary: Arbitrary<string> = fc.string({
  unit: fc.constantFrom('a', 'b', 'あ', ' ', '#', '*'),
  maxLength: 3,
})

const marksArbitrary = fc.array(fc.constantFrom(...TEXT_MARK_ORDER), { maxLength: TEXT_MARK_ORDER.length })

/** URL は同じものが隣り合いやすいように 3 つから選ぶ。空の URL は Typst ではエラーだが、AST には置ける（#166） */
const urlArbitrary = fc.constantFrom('https://a.example/', 'https://b.example/', '')

// テキスト。`marks` を省いたもの・空の `marks` を持つものの両方を作る
const textNodeArbitrary: Arbitrary<InlineNode> = fc
  .record({ text: textArbitrary, marks: fc.option(marksArbitrary, { nil: undefined }) })
  .map(({ text, marks }) => (marks === undefined ? { type: 'text', text } : { type: 'text', text, marks }))

/** 仮の `id`。文書にするとき、`assignBlockIds` が振り直す */
const PLACEHOLDER_ID = 'placeholder'

const formulaFields = {
  type: fc.constant('math'),
  id: fc.constant(PLACEHOLDER_ID),
  syntax: fc.constantFrom('typst', 'latex', 'latex-gui'),
  src: fc.string({ unit: fc.constantFrom('a', 'b', 'あ', ' ', '#', '*', '+', '\n'), maxLength: 8 }),
} as const

const inlineMathArbitrary: Arbitrary<InlineNode> = fc.record(
  { ...formulaFields, display: fc.constant(false) },
  { requiredKeys: ['type', 'id', 'syntax', 'src'] },
)
const displayMathArbitrary: Arbitrary<InlineNode> = fc.record({ ...formulaFields, display: fc.constant(true) })

/**
 * インラインの生成器と、選ばれやすさ（`fc.oneof` の重み）。どれも `tie` から子の並びを得る。
 * テキストと、テキストだけのリンク（Tiptap のマークで表せて、隣と結合できるもの）を選ばれやすくする
 */
const INLINE_ARBITRARIES: readonly { readonly weight: number; readonly create: (tie: Tie) => Arbitrary<InlineNode> }[] =
  [
    { weight: 4, create: () => textNodeArbitrary },
    { weight: 1, create: () => fc.constant({ type: 'hardBreak' }) },
    { weight: 1, create: () => inlineMathArbitrary },
    {
      weight: 3,
      create: () =>
        fc.record({
          type: fc.constant('link'),
          url: urlArbitrary,
          children: fc.array(textNodeArbitrary, { minLength: 1, maxLength: 3 }),
        }),
    },
    {
      weight: 1,
      create: (tie) => fc.record({ type: fc.constant('link'), url: urlArbitrary, children: tie('inlines') }),
    },
    { weight: 1, create: (tie) => fc.record({ type: fc.constant('footnote'), content: tie('inlines') }) },
    {
      weight: 1,
      create: (tie) =>
        fc.record(
          {
            type: fc.constant('pluginInline'),
            plugin: fc.constant('theorem-box'),
            node: fc.constant('ref'),
            attrs: fc.constantFrom({}, { label: 'x' }),
            children: tie('inlines'),
          },
          { requiredKeys: ['type', 'plugin', 'node'] },
        ),
    },
    // 未知のノード（将来の版のノードなど）
    {
      weight: 1,
      create: () => fc.record({ type: fc.constant('futureInline'), payload: fc.integer({ min: 0, max: 9 }) }),
    },
  ]

const paragraphChildrenArbitrary = (tie: Tie): Arbitrary<InlineNode[]> =>
  fc.array(fc.oneof({ weight: 4, arbitrary: tie('inline') }, { weight: 2, arbitrary: displayMathArbitrary }), {
    maxLength: 5,
    depthIdentifier: 'inline',
  })

const paragraphArbitrary = (tie: Tie): Arbitrary<BlockNode> =>
  fc.record(
    {
      type: fc.constant('paragraph'),
      id: fc.constant(PLACEHOLDER_ID),
      align: fc.constantFrom('left', 'center', 'right', 'justify'),
      children: paragraphChildrenArbitrary(tie),
    },
    { requiredKeys: ['type', 'id', 'children'] },
  )

/** コードブロックの中身。改行・空白・Markdown の記号を含む（コードブロックの中は文字列のまま保たれる） */
const codeArbitrary: Arbitrary<string> = fc.string({
  unit: fc.constantFrom('a', 'あ', ' ', '\n', '\t', '#', '`', '*'),
  maxLength: 6,
})

/**
 * リストの項目。多くは編集できる形（先頭が段落）にし、ときどき子のブロックの並びをそのまま使う
 * （空の項目・先頭が段落でない項目になり、リストごと atom になる）
 */
const listItemArbitrary = (tie: Tie): Arbitrary<ListItem> =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.record({
        id: fc.constant(PLACEHOLDER_ID),
        children: fc.tuple(paragraphArbitrary(tie), tie('blocks')).map(([first, rest]) => [first, ...rest]),
      }),
    },
    { weight: 1, arbitrary: fc.record({ id: fc.constant(PLACEHOLDER_ID), children: tie('blocks') }) },
  )

/** リストの生成器。項目の無いリスト（atom になる）も作る */
const listArbitrary = (type: 'bulletList' | 'orderedList', tie: Tie): Arbitrary<BlockNode> =>
  fc.record({
    type: fc.constant(type),
    id: fc.constant(PLACEHOLDER_ID),
    items: fc.array(listItemArbitrary(tie), { maxLength: 3, depthIdentifier: 'block' }),
  })

type Table = TableBlock & { type: 'table' }
const isTable = (block: BlockNode): block is Table => block.type === 'table' && Array.isArray(block.rows)

const plainRectangleArbitrary = (children: Arbitrary<BlockNode[]>, sideLength: Arbitrary<number>): Arbitrary<Table> =>
  fc.tuple(sideLength, sideLength).chain(([height, width]) =>
    fc
      .tuple(
        fc.array(fc.array(children, { minLength: width, maxLength: width }), { minLength: height, maxLength: height }),
        fc.integer({ min: 0, max: height }),
        fc.integer({ min: 0, max: width }),
      )
      .map(([rows, headerRows, headerColumns]): Table => ({
        type: 'table',
        id: PLACEHOLDER_ID,
        ...(headerRows > 0 ? { headerRows } : {}),
        ...(headerColumns > 0 ? { headerColumns } : {}),
        rows: rows.map((cells) => ({
          id: PLACEHOLDER_ID,
          cells: cells.map((children) => ({ id: PLACEHOLDER_ID, children })),
        })),
      })),
  )

const rectangleArbitrary = (children: Arbitrary<BlockNode[]>, sideLength: Arbitrary<number>): Arbitrary<Table> =>
  fc.tuple(sideLength, sideLength).chain(([height, width]) =>
    fc
      .tuple(
        fc.array(fc.array(children, { minLength: width, maxLength: width }), { minLength: height, maxLength: height }),
        fc.integer({ min: 0, max: height }),
        fc.integer({ min: 0, max: width }),
        fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 2 * height * width, maxLength: 2 * height * width }),
      )
      .map(([grid, headerRows, headerColumns, picks]): Table => {
        const occupied = Array.from({ length: height }, () => Array.from({ length: width }, () => false))
        let pickIndex = 0
        const nextPick = (max: number): number => {
          if (max <= 1) return 1
          const roll = picks[pickIndex] ?? 0
          pickIndex += 1
          // 1 を多めにしつつ、結合セル（2 以上）も適度に生成する
          return roll < 65 ? 1 : 2 + (roll % (max - 1))
        }
        const rows = grid.map((gridRow, y) => {
          const cells: TableBlock['rows'][number]['cells'] = []
          const rowLimit = y < headerRows ? headerRows : height
          for (let x = 0; x < width; x += 1) {
            if (occupied[y]?.[x] === true) continue
            let maxColSpan = 1
            while (x + maxColSpan < width && occupied[y]?.[x + maxColSpan] === false) {
              maxColSpan += 1
            }
            const colSpan = nextPick(maxColSpan)
            let maxRowSpan = 1
            while (
              y + maxRowSpan < rowLimit &&
              Array.from({ length: colSpan }, (_, dx) => occupied[y + maxRowSpan]?.[x + dx]).every(
                (isUsed) => isUsed === false,
              )
            ) {
              maxRowSpan += 1
            }
            const rowSpan = nextPick(maxRowSpan)
            for (let dy = 0; dy < rowSpan; dy += 1) {
              for (let dx = 0; dx < colSpan; dx += 1) {
                const rowOccupied = occupied[y + dy]
                if (rowOccupied !== undefined) {
                  rowOccupied[x + dx] = true
                }
              }
            }
            cells.push({
              id: PLACEHOLDER_ID,
              ...(colSpan > 1 ? { colSpan } : {}),
              ...(rowSpan > 1 ? { rowSpan } : {}),
              children: gridRow[x] ?? [],
            })
          }
          return { id: PLACEHOLDER_ID, cells }
        })
        return {
          type: 'table',
          id: PLACEHOLDER_ID,
          ...(headerRows > 0 ? { headerRows } : {}),
          ...(headerColumns > 0 ? { headerColumns } : {}),
          rows,
        }
      }),
  )

/** ブロックの生成器。先頭は子のブロックを持たないもの（入れ子が深くなると選ばれやすくなる） */
const BLOCK_ARBITRARIES: readonly ((tie: Tie) => Arbitrary<BlockNode>)[] = [
  paragraphArbitrary,
  // 引用。中が空の引用（atom になる）も作る
  (tie) => fc.record({ type: fc.constant('blockquote'), id: fc.constant(PLACEHOLDER_ID), children: tie('blocks') }),
  (tie) => listArbitrary('bulletList', tie),
  (tie) => listArbitrary('orderedList', tie),
  // 見出し。階層が範囲外のもの（0・7。atom になる）も作る
  (tie) =>
    fc.record({
      type: fc.constant('heading'),
      id: fc.constant(PLACEHOLDER_ID),
      level: fc.oneof(
        { weight: 9, arbitrary: fc.integer({ min: 1, max: 6 }) },
        { weight: 1, arbitrary: fc.constantFrom(0, 7) },
      ),
      children: tie('inlines'),
    }),
  // 表題。個数と位置は制限しない
  (tie) =>
    fc.record({
      type: fc.constant('title'),
      id: fc.constant(PLACEHOLDER_ID),
      children: tie('inlines'),
    }),
  // コードブロック。`language` を省いたもの・空のものも作る
  () =>
    fc.record(
      {
        type: fc.constant('codeBlock'),
        id: fc.constant(PLACEHOLDER_ID),
        language: fc.constantFrom('rust', 'typ', ''),
        src: codeArbitrary,
      },
      { requiredKeys: ['type', 'id', 'src'] },
    ),
  () => fc.record({ type: fc.constant('horizontalRule'), id: fc.constant(PLACEHOLDER_ID) }),
  () => fc.record({ type: fc.constant('pageBreak'), id: fc.constant(PLACEHOLDER_ID) }),
  // 図。`width` の無いもの・既定値の `align`（`center`。正規形では書かない）・規則に合わない `width`・`assets/` の直下でない `asset`・
  // 空のキャプション（`[]`・空のテキスト・改行だけ）も作る。未知のキーを持つ図は atom になる
  (tie) =>
    fc.record(
      {
        type: fc.constant('figure'),
        id: fc.constant(PLACEHOLDER_ID),
        asset: fc.constantFrom('assets/a.png', 'assets/sub/b.jpg', 'c.svg', ''),
        width: fc.constantFrom('50%', '100%', '30mm', '12.5pt', 'abc', ''),
        align: fc.constantFrom('left', 'center', 'right'),
        caption: fc.oneof(
          { weight: 3, arbitrary: tie('inlines') },
          {
            weight: 1,
            arbitrary: fc.constantFrom<InlineNode[]>([], [{ type: 'text', text: '' }], [{ type: 'hardBreak' }]),
          },
        ),
        future: fc.boolean(),
      },
      { requiredKeys: ['type', 'id', 'asset', 'caption'] },
    ),
  // エディタで atom として往復するブロック（表・パネルで編集する RawTypst・プラグインのブロック）
  // エディタの各ブロック境界で文書を作り直す性質テストでは、小さい表にして複数のブロックを組み合わせる。
  (tie) =>
    rectangleArbitrary(
      fc.oneof(
        { weight: 3, arbitrary: fc.constant<BlockNode[]>([]) },
        { weight: 1, arbitrary: tie('block').map((block) => [block]) },
      ),
      fc.integer({ min: 1, max: 2 }),
    ),
  () => fc.record({ type: fc.constant('rawTypst'), id: fc.constant(PLACEHOLDER_ID), src: codeArbitrary }),
  () =>
    fc.record({
      type: fc.constant('pluginBlock'),
      id: fc.constant(PLACEHOLDER_ID),
      plugin: fc.constant('theorem-box'),
      node: fc.constant('theorem'),
    }),
  // 未知のブロック
  () => fc.record({ type: fc.constant('futureBlock'), id: fc.constant(PLACEHOLDER_ID), payload: fc.boolean() }),
]

const tree = fc.letrec<Tree>((tie) => ({
  // 深さが増えるほど先頭の生成器（テキスト。子を持たない）を選びやすくし、入れ子を有限にする
  inline: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    ...INLINE_ARBITRARIES.map(({ weight, create }) => ({ weight, arbitrary: create(tie) })),
  ),
  inlines: fc.array(tie('inline'), { maxLength: 5, depthIdentifier: 'inline' }),
  // 入れ子のブロックも、深さが増えるほど先頭の生成器（段落）を選びやすくし、深さ 3 からは段落だけにする
  block: fc.oneof(
    { depthSize: 'small', maxDepth: 3, depthIdentifier: 'block', withCrossShrink: true },
    ...BLOCK_ARBITRARIES.map((create) => create(tie)),
  ),
  blocks: fc.array(tie('block'), { maxLength: 4, depthIdentifier: 'block' }),
}))

/**
 * ブロックとリストの項目の `id` を、文書の順（親が子より先）に振り直す。生成した文書の `id` を重複させない（05 §2）。
 * `id` を持たない未知のブロックには振らない
 */
const assignBlockIds = (body: readonly BlockNode[]): BlockNode[] => {
  let count = 0
  const nextId = (): string => {
    const id = `019a3000-0000-7000-8000-${String(count).padStart(12, '0')}`
    count += 1
    return id
  }
  const assignInline = (node: InlineNode): InlineNode => {
    if (isInline(node, 'math')) {
      return { ...node, id: nextId() }
    }
    if (isInline(node, 'link')) {
      return { ...node, children: node.children.map(assignInline) }
    }
    if (isInline(node, 'footnote')) {
      return { ...node, content: node.content.map(assignInline) }
    }
    if (isInline(node, 'pluginInline') && node.children !== undefined) {
      return { ...node, children: node.children.map(assignInline) }
    }
    return node
  }
  const isInlineRecord = (value: unknown): value is InlineNode =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof Reflect.get(value, 'type') === 'string'
  const assign = (block: BlockNode): BlockNode => {
    const withId: BlockNode = typeof block.id === 'string' ? { ...block, id: nextId() } : block
    if (isBlock(withId, 'paragraph') || isBlock(withId, 'heading') || isBlock(withId, 'title')) {
      return { ...withId, children: withId.children.map(assignInline) }
    }
    if (withId.type === 'figure') {
      const caption: unknown = withId.caption
      if (Array.isArray(caption)) {
        const items: readonly unknown[] = caption
        return { ...withId, caption: items.filter(isInlineRecord).map(assignInline) }
      }
    }
    if (withId.type === 'table' && isTable(withId)) {
      return {
        ...withId,
        rows: withId.rows.map(({ cells }) => ({
          id: nextId(),
          cells: cells.map((cell) => ({ ...cell, id: nextId(), children: cell.children.map(assign) })),
        })),
      }
    }
    if (isBlock(withId, 'blockquote')) {
      return { ...withId, children: withId.children.map(assign) }
    }
    if (isBlock(withId, 'bulletList') || isBlock(withId, 'orderedList')) {
      return { ...withId, items: withId.items.map((item) => ({ id: nextId(), children: item.children.map(assign) })) }
    }
    return withId
  }
  return body.map(assign)
}

/** 正規形とは限らないインラインの並び */
export const rawInlinesArbitrary: Arbitrary<InlineNode[]> = tree.inlines

/** 正規形とは限らない文書 */
export const rawDocumentArbitrary: Arbitrary<TepstDocument> = tree.blocks.map((blocks): TepstDocument => ({
  ...createTestDocument([]),
  body: assignBlockIds(blocks),
}))

/** 正規形の文書（`normalizeDocument` で作る）。空の文字ブロックを持たない。atom になるブロックの中は生成したまま */
export const normalDocumentArbitrary: Arbitrary<TepstDocument> = rawDocumentArbitrary.map(normalizeDocument)

/** 表の各行とセルには本文と同じ規則で一意な ID を振る */
export const tableArbitrary: Arbitrary<Table> = rectangleArbitrary(tree.blocks, fc.integer({ min: 2, max: 4 })).map(
  (table) => {
    const [assigned] = assignBlockIds([table])
    if (assigned === undefined || !isTable(assigned)) {
      throw new Error('表が無い')
    }
    return assigned
  },
)

export const malformedTableArbitrary: Arbitrary<Table> = plainRectangleArbitrary(
  tree.blocks,
  fc.integer({ min: 2, max: 4 }),
)
  .map((table) => {
    const [assigned] = assignBlockIds([table])
    if (assigned === undefined || !isTable(assigned)) {
      throw new Error('表が無い')
    }
    return assigned
  })
  .chain((table) => {
    const [firstRow, secondRow, ...otherRows] = table.rows
    const firstCell = firstRow?.cells[0]
    const secondCell = firstRow?.cells[1]
    const lowerCell = secondRow?.cells[0]
    if (
      firstRow === undefined ||
      secondRow === undefined ||
      firstCell === undefined ||
      secondCell === undefined ||
      lowerCell === undefined
    ) {
      throw new Error('不正な表を作るための行とセルが無い')
    }
    const first = (cells: typeof firstRow.cells): Table => ({
      ...table,
      rows: [{ ...firstRow, cells }, secondRow, ...otherRows],
    })
    const second = (cells: typeof secondRow.cells): Table => ({
      ...table,
      rows: [firstRow, { ...secondRow, cells }, ...otherRows],
    })
    return fc.constantFrom(
      { ...table, rows: [] },
      { ...table, rows: table.rows.map((row) => ({ ...row, cells: [] })) },
      first([]),
      second(secondRow.cells.slice(1)),
      first([{ ...firstCell, colSpan: 0 }, ...firstRow.cells.slice(1)]),
      first([{ ...firstCell, rowSpan: 0 }, ...firstRow.cells.slice(1)]),
      first([{ ...firstCell, rowSpan: table.rows.length + 1 }, ...firstRow.cells.slice(1)]),
      { ...table, headerRows: table.rows.length + 1 },
      { ...table, headerColumns: firstRow.cells.length + 1 },
      { ...first([{ ...firstCell, rowSpan: 2 }, ...firstRow.cells.slice(1)]), headerRows: 1 },
      {
        ...table,
        headerRows: 0,
        rows: [
          { ...firstRow, cells: [firstCell, { ...secondCell, rowSpan: 2 }, ...firstRow.cells.slice(2)] },
          { ...secondRow, cells: [{ ...lowerCell, colSpan: 2 }, ...secondRow.cells.slice(2)] },
          ...otherRows,
        ],
      },
    )
  })
