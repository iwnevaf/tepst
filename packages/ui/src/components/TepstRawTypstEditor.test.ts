// 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431)

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTepstUi, TepstRawTypstEditor } from '../index'

const LABELS = {
  source: 'Typst ソース',
  submit: '確定',
}

const global = { plugins: [createTepstUi({ theme: 'light' })] }

const mountEditor = (src: string, extraProps?: Partial<InstanceType<typeof TepstRawTypstEditor>['$props']>) =>
  mount(TepstRawTypstEditor, {
    props: { src, labels: LABELS, ...extraProps },
    attachTo: document.body,
    global,
  })

enableAutoUnmount(afterEach)

describe('RawTypst ソース編集部品', () => {
  it('表示時に複数行の入力欄へフォーカスし、前後の空白・改行・# を保って入力を通知する', async () => {
    const initial = '  #let a = 1\r\n#a  '
    const wrapper = mountEditor(initial)
    const input = wrapper.get('textarea')
    expect(document.activeElement).toBe(input.element)
    expect(input.element.value.replaceAll('\r\n', '\n')).toBe('  #let a = 1\n#a  ')

    input.element.value = '  #let a = 2\n#a  '
    await input.trigger('input')
    expect(wrapper.emitted('edit')).toEqual([[{ src: '  #let a = 2\r\n#a  ', isComposing: false }]])
  })

  it('Enter で改行でき、Ctrl/Cmd+Enter と確定ボタンで確定し、Esc で取り消す', async () => {
    const wrapper = mountEditor('#lorem(3)')
    const input = wrapper.get('textarea')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.element.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await input.trigger('keydown', { key: 'Enter', metaKey: true })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('submit')).toHaveLength(3)

    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('画面外の診断位置を選び、入力欄の中に表示する', async () => {
    const prefix = '前の行\n'.repeat(150)
    const target = 'unknown_fn'
    const wrapper = mountEditor(`${prefix}${target}\n${'後ろの行\n'.repeat(150)}`)
    const input = wrapper.get('textarea').element
    Object.defineProperties(input, {
      clientWidth: { value: 300 },
      clientHeight: { value: 84 },
      scrollHeight: { value: 6004 },
    })
    input.scrollTop = 5920
    const measure = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 3000, 0, 20))
    try {
      await wrapper.setProps({
        diagnosticSelection: { range: { start: prefix.length, end: prefix.length + target.length } },
      })
      expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(target)
      expect(input.scrollTop).toBe(2968)
    } finally {
      measure.mockRestore()
    }
  })

  it('IME の変換中は親の更新で上書きせず、変換確定を 1 回だけ通知する', async () => {
    const wrapper = mountEditor('#text[a]')
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    input.element.value = 'にほ'
    await input.trigger('input')
    await wrapper.setProps({ src: '外からの値' })
    expect(input.element.value).toBe('にほ')
    input.element.value = '日本'
    await input.trigger('compositionend')
    await input.trigger('input')
    expect(wrapper.emitted('edit')).toEqual([
      [{ src: 'にほ', isComposing: true }],
      [{ src: '日本', isComposing: false }],
    ])
  })
})
