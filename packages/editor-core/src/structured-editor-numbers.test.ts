// 初版: Claude Code / Opus 5.5 / 2026-12-07 (#544)
// @vitest-environment happy-dom
// 未知のノードとプラグインのノードの数（05 §4.2 の保証する範囲。#156）: 開いた文書を DocStore に読み込み、ProseMirror を経て
// toSavedDocument で保存用の文書に戻しても、数が JS の値として変わらないこと。数の並びは napi・WASM の契約テストの
// NUMBER_INPUTS と同じにする（表記はエンジンが決めるので、ここでは JS の値だけを比べる）。
// 今の実装では、未知のノードとプラグインのノードは、ブロックもインラインも atom の `attrs.node` に元のオブジェクトを持ち
// （tiptap-schema.ts の toAtomContent）、AST に戻すときもそれを返す（readAtomNode）ので、数は作り直されない。
// このテストは、atom の中身を JSON などで写し直す変更（`-0` が `0` になる）が入ったときに気づくためのものである。
// 編集しない場合は、ProseMirror から AST に戻す変換を通らないこともあるので、編集した場合と分けて確かめる
import { Editor } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore, toSavedDocument } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { StructuredEditor } from './structured-editor'
import type { TepstDocument } from '@tepst/platform'

/** apps/electron/src/main/engine.contract.test.ts・apps/web/src/engine.contract.test.ts の NUMBER_INPUTS と同じ */
const NUMBER_INPUTS = [
  '1',
  '1.0',
  '1e2',
  '-0',
  '0.000001',
  '1e16',
  '1.4000000000000001',
  '9007199254740991',
  '9007199254740993',
  '18446744073709551617',
  '1e-400',
]
const NUMBERS = `[${NUMBER_INPUTS.join(', ')}]`
const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000000'

/**
 * 未知のブロック・未知のインライン・プラグインのブロック・プラグインのインラインに、数の並びを持つ文書。
 * アプリと同じく、エンジンが返した JSON の文字列を `JSON.parse` して JS の値にする（05 §4.2 のアプリの経路）
 */
const documentWithNumbers = (): TepstDocument => {
  const base = createTestDocument(['a'])
  const body = `[
    { "type": "paragraph", "id": "${PARAGRAPH_ID}", "children": [
      { "type": "text", "text": "a" },
      { "type": "ext.sample.inline", "v": ${NUMBERS} },
      { "type": "pluginInline", "plugin": "p", "node": "n", "attrs": { "v": ${NUMBERS} } }
    ] },
    { "type": "ext.sample.block", "id": "u", "v": ${NUMBERS}, "nested": { "w": ${NUMBERS} } },
    { "type": "pluginBlock", "id": "b", "plugin": "p", "node": "n", "attrs": { "v": ${NUMBERS} } }
  ]`
  return { ...base, body: JSON.parse(body) as TepstDocument['body'] }
}

/** 文書の中の、`v`・`w` の数の並びを、文書の順に集める */
const numberArrays = (value: unknown, found: unknown[][] = []): unknown[][] => {
  if (Array.isArray(value)) {
    for (const item of value) numberArrays(item, found)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'v' || key === 'w') && Array.isArray(item)) found.push(item)
      else numberArrays(item, found)
    }
  }
  return found
}

/** `JSON.parse` した値と、`-0` も区別して同じか。toEqual の比べ方に頼らない */
const sameValues = (actual: readonly unknown[], expected: readonly number[]): boolean =>
  actual.length === expected.length && actual.every((item, index) => Object.is(item, expected[index]))

const EXPECTED = JSON.parse(NUMBERS) as number[]

const editors: StructuredEditor[] = []

const mount = (document: TepstDocument) => {
  const store = createDocStore({ document })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { createBlockId: () => 'new' })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { store, editor }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('未知のノードとプラグインのノードの数（#544）', () => {
  it('前提: JS の値は -0・2^53 を超える整数・小さすぎる数を JSON.parse の時点で決める', () => {
    expect(Object.is(EXPECTED[3], -0)).toBe(true)
    expect(EXPECTED[8]).toBe(9007199254740992)
    expect(EXPECTED[10]).toBe(0)
  })

  it('ProseMirror を経て編集して保存しても、数は JS の値として変わらない', () => {
    const { store, editor } = mount(documentWithNumbers())
    // 段落を編集して、ProseMirror から AST に戻す変換を通す
    editor.view.dispatch(editor.state.tr.insertText('b', 2))
    vi.advanceTimersByTime(1000)
    store.flush()

    const saved = toSavedDocument(store.getSnapshot().document)
    expect(saved.body[0]).toMatchObject({
      type: 'paragraph',
      children: expect.arrayContaining([{ type: 'text', text: 'ab' }]) as unknown,
    })
    const arrays = numberArrays(saved.body)
    // 未知のインライン・プラグインのインライン・未知のブロック（v と入れ子の w）・プラグインのブロック
    expect(arrays).toHaveLength(5)
    for (const values of arrays) {
      expect(sameValues(values, EXPECTED), JSON.stringify(values)).toBe(true)
    }
  })

  it('編集せずに保存しても、数は JS の値として変わらない', () => {
    const { store } = mount(documentWithNumbers())
    vi.advanceTimersByTime(1000)
    store.flush()

    const arrays = numberArrays(toSavedDocument(store.getSnapshot().document).body)
    expect(arrays).toHaveLength(5)
    for (const values of arrays) {
      expect(sameValues(values, EXPECTED), JSON.stringify(values)).toBe(true)
    }
  })
})
