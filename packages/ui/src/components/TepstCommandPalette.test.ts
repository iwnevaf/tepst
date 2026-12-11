// 初版: Codex / Sol 6.1 / 2026-11-17 (#136)
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createTepstUi } from '../plugin'
import TepstCommandPalette from './TepstCommandPalette.vue'

const cleanups: (() => void)[] = []
beforeEach(() => {
  // happy-dom には visualViewport がない（TepstDialog.test.ts と同じ）。
  vi.stubGlobal('visualViewport', undefined)
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
const start = async (onSelect?: (id: string) => void) => {
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.focus()
  const wrapper = mount(TepstCommandPalette, {
    props: {
      open: false,
      title: '操作',
      searchLabel: '検索',
      emptyLabel: 'なし',
      unavailableLabel: '実行不可',
      closeLabel: '閉じる',
      items: [
        { id: 'disabled', name: 'edit.undo', label: '戻す', disabled: true },
        { id: 'bold', name: 'edit.toggleBold', label: '太字', disabled: false },
      ],
      ...(onSelect === undefined ? {} : { onSelect }),
    },
    attachTo: document.body,
    // test-utils は既定で Transition をスタブにする。スタブは VDialog のスクリムの参照を包んでしまい、外のクリックを判定できないので、本物を使う
    global: { plugins: [createTepstUi({ theme: 'light' })], stubs: { transition: false } },
  })
  cleanups.push(() => {
    wrapper.unmount()
  })
  await wrapper.setProps({ open: true })
  await nextTick()
  const input = document.querySelector('input')
  if (input === null) throw new Error('入力欄がない')
  const key = async (name: string, options: KeyboardEventInit = {}) => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }))
    await nextTick()
  }
  return { wrapper, input, key, trigger }
}
describe('コマンドパレット', () => {
  it('各候補に ASCII の名前を小さく表示し、ショートカットがあるときだけ表示する（#308・#309）', async () => {
    const { wrapper } = await start()
    await wrapper.setProps({
      items: [
        { id: 'bold', name: 'edit.toggleBold', label: '太字', disabled: false, shortcut: 'Ctrl+B' },
        { id: 'link', name: 'edit.openLinkDialog', label: 'リンク', disabled: false },
      ],
    })
    const options = [...document.querySelectorAll('[role="dialog"] [role="option"]')]
    expect(options.map((option) => option.querySelector('.palette__name')?.textContent)).toEqual([
      'edit.toggleBold',
      'edit.openLinkDialog',
    ])
    expect(options.map((option) => option.querySelector('kbd')?.textContent ?? null)).toEqual(['Ctrl+B', null])
  })
  it('ダイアログと候補の列は部品ライブラリの部品で、生の dialog・ul・li を使わない（#366）', async () => {
    await start()
    expect(document.querySelector('dialog, ul, li')).toBeNull()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.classList.contains('v-dialog')).toBe(true)
    expect(document.getElementById(dialog?.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('操作')
    const list = document.querySelector('[role="listbox"]')
    expect(list?.classList.contains('v-list')).toBe(true)
    const options = [...document.querySelectorAll('[role="option"]')]
    expect(options.every((option) => option.classList.contains('v-list-item'))).toBe(true)
    // 一覧も項目もフォーカスを受け取らない（フォーカスは入力欄に固定する）
    expect([list, ...options].map((element) => element?.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1'])
  })
  it('選んだ操作を知らせる前に、開く前の要素へフォーカスを戻す（04 §6）', async () => {
    let focused: Element | null = null
    const { wrapper, key, trigger } = await start(() => {
      focused = document.activeElement
    })
    await key('ArrowDown')
    await key('Enter')
    expect(wrapper.emitted('select')).toEqual([['bold']])
    expect(focused).toBe(trigger)
    // 閉じる（open が false になる）までの間に、入力欄へフォーカスを奪い返さない
    await nextTick()
    expect(document.activeElement).toBe(trigger)
  })
  it('閉じるアイコンに名前があり、クリックで閉じる', async () => {
    const { wrapper } = await start()
    const dialog = document.querySelector('[role="dialog"]')
    const close = dialog?.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')
    if (close === undefined || close === null) throw new Error('閉じるボタンがない')
    expect(close.querySelector('svg[aria-hidden="true"], [aria-hidden="true"] svg')).not.toBeNull()
    close.click()
    expect(wrapper.emitted('close')).toEqual([[]])
  })
  it('入力欄は部品ライブラリのテキスト入力で、名前と combobox の属性を持つ', async () => {
    const { input } = await start()
    expect(input.closest('.v-text-field')).not.toBeNull()
    expect(input.getAttribute('role')).toBe('combobox')
    expect(document.querySelector('[role="dialog"] label')?.textContent).toBe('検索')
  })
  it('開いている間は、どの操作でもフォーカスが入力欄に残る', async () => {
    const { input, key } = await start()
    const dialog = document.querySelector('[role="dialog"]')
    const close = dialog?.querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')
    const option = document.querySelector<HTMLElement>('[role="option"]')
    if (close === undefined || close === null || option === null) throw new Error('要素がない')
    // フォーカスが入力欄から外れた状態で、他の要素に focusin が来ても入力欄へ戻す。
    for (const target of [close, option]) {
      input.blur()
      expect(document.activeElement).not.toBe(input)
      target.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      expect(document.activeElement).toBe(input)
    }
    close.focus()
    expect(document.activeElement).toBe(input)
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    input.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    close.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await key('ArrowDown')
    expect(document.activeElement).toBe(input)
  })
  it('パレットの外で押して外で離したときだけ閉じる（中のクリックや、中から外へのドラッグでは閉じない）', async () => {
    const { wrapper, input } = await start()
    const scrim = document.querySelector('.v-overlay__scrim')
    const option = document.querySelector('[role="option"]')
    if (scrim === null || option === null) throw new Error('スクリムか候補がない')
    // VDialog は外のクリックを setTimeout で知らせるので、その後まで待つ
    const mouse = async (type: string, target: EventTarget) => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    // 中のクリック（無効な候補なので実行もしない）
    await mouse('mousedown', option)
    await mouse('click', option)
    expect(wrapper.emitted('close')).toBeUndefined()
    // 入力欄の中で押し、外で離す（文字選択のドラッグ）
    await mouse('mousedown', input)
    await mouse('click', scrim)
    expect(wrapper.emitted('close')).toBeUndefined()
    // 外で押して外で離す
    await mouse('mousedown', scrim)
    await mouse('click', scrim)
    expect(wrapper.emitted('close')).toEqual([[]])
  })
  it('スクリムで押してもフォーカスを外さず、右クリック・中クリックでは閉じない', async () => {
    const { wrapper, input } = await start()
    const scrim = document.querySelector('.v-overlay__scrim')
    const card = document.querySelector('.palette__card')
    if (scrim === null || card === null) throw new Error('スクリムかパレットがない')
    const fire = async (type: string, target: EventTarget, init: MouseEventInit = {}) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      await new Promise((resolve) => setTimeout(resolve, 0))
      return event
    }
    // スクリムで押してパレットの中で離す: 押下の既定の動き（フォーカスを外す）を止める。happy-dom はフォーカスを外す動きを再現しないので、
    // preventDefault されたことで確かめる
    expect((await fire('mousedown', scrim)).defaultPrevented).toBe(true)
    await fire('click', card)
    expect(document.activeElement).toBe(input)
    expect(wrapper.emitted('close')).toBeUndefined()
    // 右クリック・中クリック
    await fire('mousedown', scrim, { button: 2 })
    await fire('contextmenu', scrim, { button: 2 })
    await fire('mousedown', scrim, { button: 1 })
    await fire('auxclick', scrim, { button: 1 })
    expect(wrapper.emitted('close')).toBeUndefined()
  })
  it('IME の変換中は検索せず、確定したときに検索する', async () => {
    const { wrapper, input } = await start()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    input.value = 'ふ'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(wrapper.emitted('search')).toEqual([['']])
    input.value = '太'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await nextTick()
    expect(wrapper.emitted('search')).toEqual([[''], ['太']])
  })
  it('入力欄に combobox の補助属性（aria-autocomplete・autocomplete）が届く', async () => {
    const { input } = await start()
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.getAttribute('autocomplete')).toBe('off')
  })
  it('入力欄にフォーカスし、無効な項目を表示して実行を防ぎ、矢印と Enter で選ぶ', async () => {
    const { wrapper, input, key } = await start()
    expect(document.activeElement).toBe(input)
    expect(document.querySelector('[aria-disabled="true"]')?.textContent).toContain('実行不可')
    await key('Enter')
    expect(wrapper.emitted('select')).toBeUndefined()
    await key('ArrowDown')
    const selected = input.getAttribute('aria-activedescendant') ?? ''
    expect(document.getElementById(selected)?.textContent).toContain('太字')
    await key('Enter')
    expect(wrapper.emitted('select')).toEqual([['bold']])
  })
  it('候補の更新と並べ替えで同じ Action を選び続け、無効化・削除の後は別の操作を実行しない', async () => {
    const { wrapper, input, key } = await start()
    await key('ArrowDown')
    await wrapper.setProps({
      items: [
        { id: 'bold', name: 'edit.toggleBold', label: '太字', disabled: true },
        { id: 'disabled', name: 'edit.undo', label: '戻す', disabled: false },
      ],
    })
    expect(document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent).toContain('太字')
    await key('Enter')
    expect(wrapper.emitted('select')).toBeUndefined()
    await wrapper.setProps({ items: [{ id: 'disabled', name: 'edit.undo', label: '戻す', disabled: false }] })
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    await key('Enter')
    expect(wrapper.emitted('select')).toBeUndefined()
    await key('ArrowDown')
    await key('Enter')
    expect(wrapper.emitted('select')).toEqual([['disabled']])
  })
  it('IME 変換中と Safari の確定キーで実行・閉じる・移動をしない', async () => {
    const { wrapper, input, key } = await start()
    const initial = input.getAttribute('aria-activedescendant')
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await key('ArrowDown')
    await key('Enter')
    await key('Escape')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await key('ArrowDown', { isComposing: true })
    await key('Escape', { keyCode: 229 })
    expect(input.getAttribute('aria-activedescendant')).toBe(initial)
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()
  })
  it('Esc で閉じると元の要素へ戻り、再表示は検索と選択をリセットする', async () => {
    const { wrapper, input, key, trigger } = await start()
    await key('ArrowDown')
    input.value = '検索語'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent).toContain('戻す')
    await key('Escape')
    expect(wrapper.emitted('close')).toEqual([[]])
    await wrapper.setProps({ open: false })
    expect(document.activeElement).toBe(trigger)
    await wrapper.setProps({ open: true })
    await nextTick()
    const reopened = document.querySelector('input')
    expect(reopened?.value).toBe('')
    expect(document.activeElement).toBe(reopened)
  })
  it('空の結果で矢印や Enter を押しても実行せず、取り外すとフォーカスを戻す', async () => {
    const { wrapper, key, trigger } = await start()
    await wrapper.setProps({ items: [] })
    await key('ArrowUp')
    await key('Enter')
    expect(document.querySelector('[role="status"]')?.textContent).toBe('なし')
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
    expect(document.activeElement).toBe(trigger)
  })
})
