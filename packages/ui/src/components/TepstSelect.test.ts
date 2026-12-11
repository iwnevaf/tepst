// 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133)
// 選択欄（TepstSelect）とスイッチ（TepstSwitch）の単体テスト
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref } from 'vue'

import { createTepstUi } from '../plugin'
import TepstDialog from './TepstDialog.vue'
import TepstSelect from './TepstSelect.vue'
import TepstSwitch from './TepstSwitch.vue'
import TepstTextField from './TepstTextField.vue'

const global = { plugins: [createTepstUi({ theme: 'light' })] }
const options = [
  { value: 'a4', label: 'A4' },
  { value: 'a5', label: 'A5' },
]

beforeEach(() => {
  // happy-dom には visualViewport が無い（TepstDialog.test.ts と同じ）
  vi.stubGlobal('visualViewport', undefined)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const comboboxOf = (root: ParentNode, labelText: string): HTMLInputElement => {
  const label = [...root.querySelectorAll('label')].find((candidate) => candidate.textContent.trim() === labelText)
  const control = label?.control
  if (!(control instanceof HTMLInputElement) || control.getAttribute('role') !== 'combobox') {
    throw new Error(`選択欄「${labelText}」が無い`)
  }
  return control
}
const key = async (target: Element, name: string): Promise<void> => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  await nextTick()
  await nextTick()
}
const optionsOf = (control: HTMLInputElement): HTMLElement[] => [
  ...(document
    .getElementById(control.getAttribute('aria-controls') ?? '')
    ?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
]

describe('TepstSelect', () => {
  it('autofocus を付けると、表示したときに選択欄へフォーカスを当てる（#494）', async () => {
    mount(TepstSelect, {
      props: { modelValue: 'a4', label: '用紙サイズ', options, autofocus: true },
      attachTo: document.body,
      global,
    })
    await nextTick()
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(comboboxOf(document.body, '用紙サイズ'))
    })
  })

  it('部品ライブラリの選択欄で、名前・選んだ値・補足を出し、生の select を使わない（#365）', () => {
    const wrapper = mount(TepstSelect, {
      props: { modelValue: 'a4', label: '用紙サイズ', hint: '既定は A4', options },
      attachTo: document.body,
      global,
    })

    expect(document.querySelector('select, option')).toBeNull()
    expect(document.querySelector('.v-select')).not.toBeNull()
    const control = comboboxOf(document.body, '用紙サイズ')
    expect(control.value).toBe('A4')
    expect(wrapper.text()).toContain('既定は A4')
    expect(document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent).toContain('既定は A4')
    wrapper.unmount()
  })

  it('error を指定すると、補足の代わりに誤りを出す', () => {
    const wrapper = mount(TepstSelect, {
      props: { modelValue: 'a4', label: '用紙サイズ', hint: '既定は A4', error: '選べない用紙', options },
      attachTo: document.body,
      global,
    })

    expect(wrapper.text()).toContain('選べない用紙')
    expect(wrapper.text()).not.toContain('既定は A4')
    expect(document.querySelector('.v-input--error')).not.toBeNull()
    expect(comboboxOf(document.body, '用紙サイズ').getAttribute('aria-invalid')).toBe('true')
    wrapper.unmount()
  })

  it('キーボードでメニューを開いて選ぶと、update:modelValue で知らせる', async () => {
    const wrapper = mount(TepstSelect, {
      props: { modelValue: 'a4', label: '用紙サイズ', options },
      attachTo: document.body,
      global,
    })
    const control = comboboxOf(document.body, '用紙サイズ')
    control.focus()

    await key(control, 'Enter')
    expect(control.getAttribute('aria-expanded')).toBe('true')
    expect(optionsOf(control).map((option) => option.textContent.trim())).toEqual(['A4', 'A5'])
    optionsOf(control)[1]?.click()
    await nextTick()

    expect(wrapper.emitted('update:modelValue')).toEqual([['a5']])
    wrapper.unmount()
  })

  it('ダイアログの中で選ぶと、メニューを閉じてフォーカスを選択欄へ戻す（ダイアログの外へ出さない）', async () => {
    const paper = ref('a4')
    const wrapper = mount(
      {
        render: () =>
          h(
            TepstDialog,
            { open: true, title: '文書設定' },
            {
              default: () =>
                h(TepstSelect, {
                  modelValue: paper.value,
                  label: '用紙サイズ',
                  options,
                  // eslint-disable-next-line @typescript-eslint/naming-convention -- Vue の v-model のイベントの名前
                  'onUpdate:modelValue': (value: string) => {
                    paper.value = value
                  },
                }),
            },
          ),
      },
      { attachTo: document.body, global },
    )
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('ダイアログが無い')
    const control = comboboxOf(dialog, '用紙サイズ')
    control.focus()
    await key(control, 'Enter')
    const option = optionsOf(control)[1]
    if (option === undefined) throw new Error('選択肢が無い')
    // ユーザーが選択肢にフォーカスした状態（キーボードで移動した・マウスで押した）で選ぶ
    option.focus()
    option.click()

    await vi.waitFor(() => {
      expect(document.activeElement).toBe(control)
    })
    expect(paper.value).toBe('a5')
    expect(control.getAttribute('aria-expanded')).toBe('false')
    expect(dialog.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })

  // ダイアログの中に、選択欄とテキスト欄を置く
  const mountInDialog = async () => {
    const paper = ref('a4')
    const wrapper = mount(
      {
        render: () =>
          h(
            TepstDialog,
            { open: true, title: '文書設定' },
            {
              default: () => [
                h(TepstSelect, {
                  modelValue: paper.value,
                  label: '用紙サイズ',
                  options,
                  // eslint-disable-next-line @typescript-eslint/naming-convention -- Vue の v-model のイベントの名前
                  'onUpdate:modelValue': (value: string) => {
                    paper.value = value
                  },
                }),
                h(TepstTextField, { modelValue: '11pt', label: '文字サイズ' }),
              ],
            },
          ),
      },
      { attachTo: document.body, global },
    )
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    if (dialog === null) throw new Error('ダイアログが無い')
    const control = comboboxOf(dialog, '用紙サイズ')
    const textField = dialog.querySelector<HTMLInputElement>('input:not([role]):not([type="hidden"])')
    if (textField === null) throw new Error('テキスト欄が無い')
    return { wrapper, dialog, control, textField, paper }
  }

  it('ダイアログの中で、メニューを Esc で閉じると、フォーカスを選択欄へ戻し、ダイアログは閉じない', async () => {
    const { wrapper, dialog, control, paper } = await mountInDialog()
    control.focus()
    await key(control, 'Enter')
    const option = optionsOf(control)[1]
    if (option === undefined) throw new Error('選択肢が無い')
    option.focus()
    // Vuetify は、どのオーバーレイが一番上かを setTimeout の後で更新する。それまでは、Esc をダイアログも自分宛てとみなす
    // （人の操作では、開いてから Esc を押すまでに必ず更新される）
    await new Promise((resolve) => setTimeout(resolve, 0))
    await key(option, 'Escape')

    await vi.waitFor(() => {
      expect(document.activeElement).toBe(control)
    })
    expect(control.getAttribute('aria-expanded')).toBe('false')
    expect(paper.value).toBe('a4')
    expect(dialog.isConnected).toBe(true)
    expect(wrapper.findComponent(TepstDialog).emitted('close')).toBeUndefined()
    wrapper.unmount()
  })

  it('ダイアログの中で、メニューを開いたまま別の欄をクリックすると、その欄からフォーカスを奪わない', async () => {
    const { wrapper, control, textField, paper } = await mountInDialog()
    control.focus()
    await key(control, 'Enter')
    expect(control.getAttribute('aria-expanded')).toBe('true')

    // 別の欄を押す（押した欄にフォーカスが移る）。メニューの外のクリックで、メニューが閉じる
    textField.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    textField.focus()
    textField.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await vi.waitFor(() => {
      expect(control.getAttribute('aria-expanded')).toBe('false')
    })
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(document.activeElement).toBe(textField)
    expect(paper.value).toBe('a4')
    wrapper.unmount()
  })

  it('disabled のときはメニューを開かず、選べない', async () => {
    const wrapper = mount(TepstSelect, {
      props: { modelValue: 'a4', label: '用紙サイズ', options, disabled: true },
      attachTo: document.body,
      global,
    })
    const control = comboboxOf(document.body, '用紙サイズ')
    expect(control.disabled).toBe(true)

    await key(control, 'Enter')
    expect(control.getAttribute('aria-expanded')).toBe('false')
    expect(optionsOf(control)).toEqual([])
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('TepstSwitch', () => {
  it('部品ライブラリのスイッチで、名前と状態を出し、切り替えを update:modelValue で知らせる', async () => {
    const wrapper = mount(TepstSwitch, {
      props: { modelValue: true, label: '両端揃え' },
      attachTo: document.body,
      global,
    })

    expect(document.querySelector('.v-switch')).not.toBeNull()
    const label = [...document.querySelectorAll('label')].find((element) => element.textContent.trim() === '両端揃え')
    const input = label?.control
    if (!(input instanceof HTMLInputElement)) throw new Error('スイッチが無い')
    expect(input.getAttribute('role')).toBe('switch')
    expect(input.type).toBe('checkbox')
    expect(input.checked).toBe(true)

    input.click()
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  it('disabled のときは切り替えられない', async () => {
    const wrapper = mount(TepstSwitch, {
      props: { modelValue: false, label: '両端揃え', disabled: true },
      attachTo: document.body,
      global,
    })

    const input = document.querySelector<HTMLInputElement>('input[role="switch"]')
    expect(input?.disabled).toBe(true)
    input?.click()
    await nextTick()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})
