// 初版: Claude Code / claude-opus-5-5 / 2026-11-03 (#111)
import { describe, expect, it, vi } from 'vitest'

import { createDocStore, toSavedDocument } from './doc-store'
import { createTestDocument } from './test-document'

import type { DocStoreOptions } from './doc-store'

const createFixture = (overrides: Partial<DocStoreOptions> = {}) => {
  let time = 0
  const initial = createTestDocument(['最初'])
  const store = createDocStore({ document: initial, now: () => time, ...overrides })
  const advance = (ms: number): void => {
    time += ms
  }
  return { store, initial, advance }
}

describe('createDocStore', () => {
  it('最初の状態は未保存でなく、Undo/Redo できない', () => {
    const { store, initial } = createFixture()

    expect(store.getSnapshot()).toEqual({
      document: initial,
      selection: undefined,
      file: null,
      assets: null,
      isDirty: false,
      canUndo: false,
      canRedo: false,
    })
  })

  it('commit で文書と選択範囲が替わり、未保存になり、購読者に通知する', () => {
    const { store } = createFixture()
    const listener = vi.fn()
    store.subscribe(listener)
    const next = createTestDocument(['次'])

    store.commit(next, { selection: { anchor: 2, head: 2 } })

    expect(store.getSnapshot()).toMatchObject({
      document: next,
      selection: { anchor: 2, head: 2 },
      isDirty: true,
      canUndo: true,
      canRedo: false,
    })
    expect(listener).toHaveBeenCalledOnce()
  })

  it('markAssetsChanged は文書を変えずに未保存にし、Undo では戻らず、保存・読み込みで外れる（#503）', () => {
    const { store, initial } = createFixture()
    const listener = vi.fn()
    store.subscribe(listener)
    const file = { id: 'token', name: 'a.tepst' }
    const assets = { id: 'store' }

    store.markAssetsChanged()
    expect(store.getSnapshot()).toMatchObject({ document: initial, isDirty: true, canUndo: false })
    expect(listener).toHaveBeenCalledOnce()
    store.commit(createTestDocument(['次']))
    store.undo()
    expect(store.getSnapshot()).toMatchObject({ document: initial, isDirty: true })

    store.markSaved(file, toSavedDocument(initial), assets)
    expect(store.getSnapshot().isDirty).toBe(false)
    store.markAssetsChanged()
    store.load(initial, file, assets)
    expect(store.getSnapshot().isDirty).toBe(false)
  })

  it('同じ文書の commit は無視する', () => {
    const { store, initial } = createFixture()
    const listener = vi.fn()
    store.subscribe(listener)

    store.commit(initial)

    expect(listener).not.toHaveBeenCalled()
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('Undo で前の文書と、取り消した段の編集前の選択範囲に戻り、Redo で編集後の選択範囲に戻る', () => {
    const { store, initial, advance } = createFixture()
    const first = createTestDocument(['1'])
    const second = createTestDocument(['2'])
    store.commit(first, { selection: { anchor: 1, head: 1 }, selectionBefore: { anchor: 5, head: 7 } })
    advance(1000)
    store.commit(second, { selection: { anchor: 3, head: 3 }, selectionBefore: { anchor: 2, head: 2 } })

    store.undo()
    expect(store.getSnapshot()).toMatchObject({ document: first, selection: { anchor: 2, head: 2 }, canRedo: true })

    store.undo()
    expect(store.getSnapshot()).toMatchObject({
      document: initial,
      selection: { anchor: 5, head: 7 },
      isDirty: false,
      canUndo: false,
    })

    store.redo()
    expect(store.getSnapshot()).toMatchObject({ document: first, selection: { anchor: 1, head: 1 } })
    store.redo()
    expect(store.getSnapshot()).toMatchObject({ document: second, selection: { anchor: 3, head: 3 }, canRedo: false })
  })

  it('まとめた段は最初の commit の selectionBefore を保ち、Redo は最後の commit の selection に戻す', () => {
    const { store, initial, advance } = createFixture()
    store.commit(createTestDocument(['あ']), {
      selection: { anchor: 2, head: 2 },
      selectionBefore: { anchor: 1, head: 1 },
    })
    advance(200)
    store.commit(createTestDocument(['あい']), {
      selection: { anchor: 3, head: 3 },
      selectionBefore: { anchor: 2, head: 2 },
    })

    store.undo()
    expect(store.getSnapshot()).toMatchObject({ document: initial, selection: { anchor: 1, head: 1 } })
    store.redo()
    expect(store.getSnapshot().selection).toEqual({ anchor: 3, head: 3 })
  })

  it('isolated の段は前の段とまとめず、それぞれの selectionBefore を持つ', () => {
    const { store, advance } = createFixture()
    const first = createTestDocument(['あ'])
    store.commit(first, { selection: { anchor: 2, head: 2 }, selectionBefore: { anchor: 1, head: 1 } })
    advance(10)
    store.commit(createTestDocument(['あい']), {
      selection: { anchor: 3, head: 3 },
      selectionBefore: { anchor: 2, head: 2 },
      isIsolated: true,
    })

    store.undo()
    expect(store.getSnapshot()).toMatchObject({ document: first, selection: { anchor: 2, head: 2 } })
    store.undo()
    expect(store.getSnapshot().selection).toEqual({ anchor: 1, head: 1 })
  })

  it('selectionBefore の無い段の Undo は選択範囲を持たない（エディタは選択を動かさない）。load は選択範囲を捨てる', () => {
    const { store } = createFixture()
    store.commit(createTestDocument(['あ']), { selection: { anchor: 2, head: 2 } })

    store.undo()
    expect(store.getSnapshot().selection).toBeUndefined()
    store.redo()
    expect(store.getSnapshot().selection).toEqual({ anchor: 2, head: 2 })

    store.load(createTestDocument(['開いた']), null, null)
    expect(store.getSnapshot().selection).toBeUndefined()
  })

  it('短い間隔の commit は Undo の 1 段にまとめる', () => {
    const { store, initial, advance } = createFixture()
    store.commit(createTestDocument(['あ']))
    advance(200)
    store.commit(createTestDocument(['あい']))
    advance(200)
    store.commit(createTestDocument(['あいう']))

    store.undo()

    expect(store.getSnapshot().document).toBe(initial)
  })

  it('間隔が空いた commit は別の段にする', () => {
    const { store, advance } = createFixture()
    const first = createTestDocument(['あ'])
    store.commit(first)
    advance(500)
    store.commit(createTestDocument(['あい']))

    store.undo()

    expect(store.getSnapshot().document).toBe(first)
  })

  it('isIsolated の commit は前後とまとめない（IME の確定 1 回を 1 段にする）', () => {
    const { store, advance } = createFixture()
    const typed = createTestDocument(['a'])
    const composed = createTestDocument(['a日本'])
    store.commit(typed)
    advance(100)
    store.commit(composed, { isIsolated: true })
    advance(100)
    store.commit(createTestDocument(['a日本b']))

    store.undo()
    expect(store.getSnapshot().document).toBe(composed)
    store.undo()
    expect(store.getSnapshot().document).toBe(typed)
  })

  it('commit すると Redo の履歴を捨てる', () => {
    const { store } = createFixture()
    store.commit(createTestDocument(['1']))
    store.undo()

    store.commit(createTestDocument(['2']))

    expect(store.getSnapshot().canRedo).toBe(false)
  })

  it('Undo の段の数には上限がある', () => {
    const { store, advance } = createFixture()
    for (let index = 0; index < 150; index += 1) {
      advance(1000)
      store.commit(createTestDocument([String(index)]))
    }

    let count = 0
    while (store.getSnapshot().canUndo) {
      store.undo()
      count += 1
    }

    expect(count).toBe(100)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['49']))
  })

  it('保存を記録すると未保存でなくなり、Undo で保存した状態に戻ると未保存でなくなる', () => {
    const { store } = createFixture()
    const saved = createTestDocument(['保存した'])
    store.commit(saved)
    store.markSaved({ id: 'file-1', name: 'a.tepst' }, saved, { id: 'assets' })
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, file: { id: 'file-1', name: 'a.tepst' } })

    // 保存した直後の変更は、保存した状態とまとめない
    store.commit(createTestDocument(['保存した後']))
    expect(store.getSnapshot().isDirty).toBe(true)
    store.undo()

    expect(store.getSnapshot()).toMatchObject({ document: saved, isDirty: false })
    store.redo()
    expect(store.getSnapshot().isDirty).toBe(true)
  })

  it('表を補正して保存した後は未保存でなく、次の編集は未保存になる', () => {
    const initial = {
      ...createTestDocument([]),
      body: [
        {
          type: 'table',
          id: 't',
          rows: [
            {
              id: 'r1',
              cells: [
                { id: 'a', children: [] },
                { id: 'b', children: [] },
              ],
            },
            { id: 'r2', cells: [{ id: 'c', children: [] }] },
          ],
        },
      ],
    }
    const store = createDocStore({ document: initial })
    const saved = toSavedDocument(store.getSnapshot().document)
    expect(toSavedDocument(store.getSnapshot().document)).toEqual(saved)
    store.markSaved({ id: 'file-1', name: 'saved.tepst' }, saved, { id: 'assets' })
    expect(store.getSnapshot().isDirty).toBe(false)

    store.commit({ ...saved, body: [...saved.body, ...createTestDocument(['編集']).body] })
    expect(store.getSnapshot().isDirty).toBe(true)
    store.undo()
    expect(store.getSnapshot().isDirty).toBe(false)
  })

  it('未保存の判定は正規形で比べる。打って消しただけの文書・空のブロックだけが違う文書は未保存でない（#193 の決裁 7）', () => {
    const opened = {
      ...createTestDocument(['開いた']),
      body: [
        { type: 'paragraph', id: 'p-0', children: [] },
        {
          type: 'paragraph',
          id: 'p-1',
          children: [
            { type: 'text', text: '開い' },
            { type: 'text', text: 'た' },
          ],
        },
      ],
    }
    const { store } = createFixture({ document: opened })

    store.commit(createTestDocument(['開いたx']))
    expect(store.getSnapshot().isDirty).toBe(true)
    // 内容は開いた文書と同じ（空の段落が落ち、テキストが結合されただけ）で、参照は違う
    store.commit({
      ...createTestDocument([]),
      body: [{ type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '開いた' }] }],
    })

    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: true })
  })

  it('書き出しを待つ間に入った編集は、保存を記録しても未保存のまま残る', () => {
    const { store, advance } = createFixture()
    const written = createTestDocument(['書き出した'])
    store.commit(written)
    // 保存の手順: flush → 文書を得る → 非同期で書き出す → markSaved
    store.flush()
    const snapshot = store.getSnapshot().document
    advance(100)
    const typedWhileSaving = createTestDocument(['書き出した後に打った'])
    store.commit(typedWhileSaving)

    store.markSaved({ id: 'file-1', name: 'a.tepst' }, snapshot, { id: 'assets' })

    expect(store.getSnapshot()).toMatchObject({ document: typedWhileSaving, isDirty: true })
    store.undo()
    expect(store.getSnapshot()).toMatchObject({ document: written, isDirty: false })
  })

  it('置き場は文書に結び付き、編集・Undo・保存では変わらず、読み込みで替わる', () => {
    expect(
      createDocStore({ document: createTestDocument(['a']), assets: { id: 'first' } }).getSnapshot().assets,
    ).toEqual({ id: 'first' })
    const store = createDocStore({ document: createTestDocument(['a']) })
    expect(store.getSnapshot().assets).toBeNull()

    const assets = { id: 'assets-1' }
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    store.setAssets(assets)
    expect(store.getSnapshot()).toEqual({ ...before, assets })
    // エディタに文書を読み直させない
    expect(listener.mock.calls).toEqual([[undefined]])

    store.commit(createTestDocument(['b']))
    store.undo()
    expect(store.getSnapshot().assets).toBe(assets)

    // ファイルと置き場は、書き出したときの組で記録する
    const savedAssets = { id: 'assets-2' }
    store.markSaved({ id: 'file-1', name: 'a.tepst' }, store.getSnapshot().document, savedAssets)
    expect(store.getSnapshot().assets).toBe(savedAssets)

    store.load(createTestDocument(['c']), null, null)
    expect(store.getSnapshot().assets).toBeNull()
    store.load(createTestDocument(['d']), { id: 'file-2', name: 'b.tepst' }, assets)
    expect(store.getSnapshot().assets).toBe(assets)
  })

  it('load で文書とファイルを替え、履歴を捨てて未保存でない状態にする', () => {
    const { store } = createFixture()
    store.commit(createTestDocument(['編集']))
    const opened = createTestDocument(['開いた'])

    store.load(opened, { id: 'file-2', name: 'b.tepst' }, { id: 'assets' })

    expect(store.getSnapshot()).toEqual({
      document: opened,
      selection: undefined,
      file: { id: 'file-2', name: 'b.tepst' },
      assets: { id: 'assets' },
      isDirty: false,
      canUndo: false,
      canRedo: false,
    })
  })

  it('Undo・Redo・load・flush の前に、エディタが待っている変更を入れさせる', () => {
    const { store } = createFixture()
    const pending = createTestDocument(['待っていた'])
    const flushPending = vi.fn(() => {
      store.commit(pending)
    })
    const detach = store.attachEditor(flushPending)

    store.undo()
    expect(flushPending).toHaveBeenCalledOnce()
    expect(store.getSnapshot().canRedo).toBe(true)

    store.flush()
    store.redo()
    store.load(createTestDocument([]), null, null)
    expect(flushPending).toHaveBeenCalledTimes(4)

    detach()
    store.flush()
    expect(flushPending).toHaveBeenCalledTimes(4)
  })

  it('購読を解除すると通知しない', () => {
    const { store } = createFixture()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    unsubscribe()
    store.commit(createTestDocument(['次']))

    expect(listener).not.toHaveBeenCalled()
  })
})
