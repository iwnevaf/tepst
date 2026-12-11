// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
// ダイアログと入力欄（TepstDialog・TepstTextField）
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'

import { createTepstUi } from '../plugin'
import TepstDialog from './TepstDialog.vue'
import TepstTextField from './TepstTextField.vue'

const global = { plugins: [createTepstUi({ theme: 'light' })] }

beforeEach(() => {
  // happy-dom には visualViewport が無い。Vuetify のオーバーレイは、無いときの扱いを持つが、宣言の無い名前は参照できないので undefined を置く
  vi.stubGlobal('visualViewport', undefined)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TepstDialog', () => {
  const mountDialog = (isOpen: boolean) =>
    mount(TepstDialog, {
      props: { open: isOpen, title: 'リンクを設定' },
      slots: { default: () => h('p', { class: 'body' }, '本文'), actions: () => h('button', { class: 'ok' }, 'OK') },
      attachTo: document.body,
      global,
    })

  it('open のときだけ、見出しと本文とボタンを表示する', async () => {
    const wrapper = mountDialog(false)
    await nextTick()
    expect(document.querySelector('.body')).toBeNull()

    await wrapper.setProps({ open: true })

    expect(document.body.textContent).toContain('リンクを設定')
    expect(document.querySelector('.body')?.textContent).toBe('本文')
    expect(document.querySelector('.ok')).not.toBeNull()
    wrapper.unmount()
  })

  it('見出しをダイアログの読み上げの名前にする', async () => {
    const wrapper = mountDialog(true)
    await nextTick()

    const dialog = document.querySelector('[role="dialog"]')
    const labelId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(labelId).not.toBe('')
    expect(document.getElementById(labelId)?.textContent).toBe('リンクを設定')
    wrapper.unmount()
  })

  it('Esc で閉じようとすると close を発生させる（閉じるのは呼ぶ側）', async () => {
    const wrapper = mountDialog(true)
    await nextTick()

    document.querySelector('.body')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()

    expect(wrapper.emitted('close')).toEqual([[]])
    wrapper.unmount()
  })
})

describe('TepstTextField', () => {
  const mountField = () => mount(TepstTextField, { props: { modelValue: 'a', label: 'URL', type: 'url' }, global })

  it('値と名前を表示し、入力を update:modelValue で知らせる', async () => {
    const wrapper = mountField()
    const input = wrapper.get('input')

    expect(input.element.value).toBe('a')
    expect(input.attributes('type')).toBe('url')
    expect(wrapper.text()).toContain('URL')
    await input.setValue('https://example.com')

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['https://example.com'])
  })

  it('Enter で submit を発生させ、IME の確定の Enter では発生させない', async () => {
    const wrapper = mountField()
    const input = wrapper.get('input')

    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    await input.trigger('keydown', { key: 'Enter', keyCode: 229 })
    expect(wrapper.emitted('submit')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('submit')).toEqual([[]])
  })
})
