// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283)

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import { createTepstUi, mathSourceEditor, TepstMathSourceEditor } from '../index'
import { createMathEditorContractTests } from './math-editor-contract'

import type { MathEdit, MathValue } from '../index'
import type { MathEditorTestDriver } from './math-editor-contract'

const LABELS = {
  source: '数式ソース',
  submit: '確定',
  preview: '組版結果',
  previewPending: '組版中',
  previewFailed: '組版に失敗しました',
}

const global = { plugins: [createTepstUi({ theme: 'light' })] }

const mountEditor = (value: MathValue, extraProps?: Partial<InstanceType<typeof TepstMathSourceEditor>['$props']>) =>
  mount(mathSourceEditor.component, {
    props: { ...value, labels: LABELS, ...extraProps },
    attachTo: document.body,
    global,
  })

enableAutoUnmount(afterEach)

createMathEditorContractTests((value): MathEditorTestDriver => {
  const edits: MathEdit[] = []
  let submitCount = 0
  let cancelCount = 0
  const wrapper = mountEditor(value, {
    onEdit: (edit: MathEdit) => {
      edits.push(edit)
    },
    onSubmit: () => {
      submitCount += 1
    },
    onCancel: () => {
      cancelCount += 1
    },
  })
  const input = wrapper.get('textarea')
  return {
    input: async (src) => {
      input.element.value = src
      await input.trigger('input')
    },
    startComposition: async () => input.trigger('compositionstart'),
    finishComposition: async () => input.trigger('compositionend'),
    keydown: async (init) => input.trigger('keydown', init),
    edits,
    get submitCount() {
      return submitCount
    },
    get cancelCount() {
      return cancelCount
    },
    unmount: () => {
      wrapper.unmount()
    },
  }
})

describe('数式のソース編集部品', () => {
  const value = { src: '  x\r\n + y \r\n', syntax: 'latex-gui' }

  it('公開した部品はどの構文でも開け、表示時に複数行の入力欄へフォーカスする', () => {
    expect(mathSourceEditor.component).toBe(TepstMathSourceEditor)
    for (const syntax of ['typst', 'latex', 'latex-gui', 'future']) {
      expect(mathSourceEditor.canOpen({ src: value.src, syntax })).toBe(true)
    }
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    expect(document.activeElement).toBe(input.element)
    expect(input.element.value.replaceAll('\r\n', '\n')).toBe('  x\n + y \n')
  })

  it('Enter で改行でき、Ctrl/Cmd+Enter とボタンで確定する', async () => {
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.element.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()

    await input.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await input.trigger('keydown', { key: 'Enter', metaKey: true })
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('submit')).toHaveLength(3)
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('入力がない IME の開始と終了では編集を通知しない', async () => {
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    await input.trigger('compositionend')
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('IME の確定後に同じ値の input が来ても、確定の通知は 1 回にする', async () => {
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    input.element.value = 'にほ'
    await input.trigger('input')
    input.element.value = '日本'
    await input.trigger('compositionend')
    await input.trigger('input')
    expect(wrapper.emitted('edit')).toEqual([
      [{ src: 'にほ', syntax: 'latex-gui', isComposing: true }],
      [{ src: '日本', syntax: 'latex-gui', isComposing: false }],
    ])
  })

  it('数式の途中を編集しても、それ以外の位置の CRLF と LF を保つ', async () => {
    const wrapper = mountEditor({ ...value, src: 'x\r\ny\nz\r\n' })
    const input = wrapper.get('textarea')
    input.element.value = 'x\ny+1\nz\n'
    await input.trigger('input')
    expect(wrapper.emitted('edit')).toEqual([[{ src: 'x\r\ny+1\nz\r\n', syntax: 'latex-gui', isComposing: false }]])
  })

  it.each([
    { src: 'a\r\na\nb', start: 0, end: 2, inputType: 'deleteContentForward' },
    { src: 'a\r\n\nb', start: 2, end: 2, inputType: 'deleteContentBackward' },
  ])('削除した範囲にある CRLF を残った LF に取り違えない ($inputType)', ({ src, start, end, inputType }) => {
    const wrapper = mountEditor({ ...value, src })
    const input = wrapper.get('textarea').element
    input.setSelectionRange(start, end)
    input.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true }))
    input.value = 'a\nb'
    input.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
    expect(wrapper.emitted('edit')).toEqual([[{ src: 'a\nb', syntax: 'latex-gui', isComposing: false }]])
  })

  it('CRLF の数式に改行を入力すると、既存の改行と同じ形式で通知する', async () => {
    const wrapper = mountEditor({ ...value, src: 'x\r\ny\r\n' })
    const input = wrapper.get('textarea')
    input.element.value = 'x\nz\ny\n'
    await input.trigger('input')
    expect(wrapper.emitted('edit')).toEqual([[{ src: 'x\r\nz\r\ny\r\n', syntax: 'latex-gui', isComposing: false }]])
  })

  it('貼り付け時はクリップボードに入っている改行形式を保つ', () => {
    const wrapper = mountEditor({ ...value, src: 'x\r\ny\n' })
    const input = wrapper.get('textarea')
    input.element.setSelectionRange(2, 3)
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '  a\nb\r\nc ')
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    input.element.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(false)
    input.element.value = 'x\n  a\nb\nc \n'
    input.element.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }))
    expect(wrapper.emitted('edit')).toEqual([[{ src: 'x\r\n  a\nb\r\nc \n', syntax: 'latex-gui', isComposing: false }]])
  })

  it('IME の確定直後に同じ文字列を貼り付けても、改行形式の変更を通知する', async () => {
    const wrapper = mountEditor({ ...value, src: 'x\ny' })
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    input.element.value = 'x\nz'
    await input.trigger('input')
    await input.trigger('compositionend')

    input.element.setSelectionRange(0, 3)
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'x\r\nz')
    input.element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
    input.element.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }))
    expect(wrapper.emitted('edit')?.at(-1)).toEqual([{ src: 'x\r\nz', syntax: 'latex-gui', isComposing: false }])
  })

  it('親が preview を更新しても、変換中の入力を上書きしない', async () => {
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    input.element.value = 'にほ'
    await input.trigger('input')
    await wrapper.setProps({ src: 'に', preview: { type: 'pending' } })
    expect(input.element.value).toBe('にほ')
    input.element.value = '日本'
    await input.trigger('compositionend')
    expect(input.element.value).toBe('日本')
    expect(wrapper.emitted('edit')?.at(-1)).toEqual([{ src: '日本', syntax: 'latex-gui', isComposing: false }])
  })

  it('編集せずに変換を終えたら、変換中に受け取った src を反映する', async () => {
    const wrapper = mountEditor(value)
    const input = wrapper.get('textarea')
    await input.trigger('compositionstart')
    await wrapper.setProps({ src: '新しい式' })
    expect(input.element.value).toBe('  x\n + y \n')
    await input.trigger('compositionend')
    expect(input.element.value).toBe('新しい式')
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('組版結果を画像として読み込み、状態が変わったら古い画像を外す', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>&amp;</text></svg>'
    const wrapper = mountEditor(value, { preview: { type: 'rendered', svg } })
    expect(wrapper.get('img').attributes('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    expect(wrapper.get('img').attributes('alt')).toBe(value.src)
    expect(wrapper.find('svg text').exists()).toBe(false)
    await wrapper.setProps({ preview: { type: 'pending' } })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain(LABELS.previewPending)
    await wrapper.setProps({ preview: { type: 'failed', messages: ['式が閉じられていません'] } })
    expect(wrapper.text()).toContain(LABELS.previewFailed)
    expect(wrapper.text()).toContain('式が閉じられていません')
    // 確定前の式の診断はステータスバーに出ないので、コピーできるようにする（#306）
    expect(wrapper.get('li').element.closest('.tepst-selectable')).not.toBeNull()
    expect(wrapper.text()).not.toContain(LABELS.previewPending)
  })

  it('組版に失敗したときだけ、同じライブリージョンに失敗の文言と診断を入れる', async () => {
    const wrapper = mountEditor(value)
    const result = wrapper.get('.tepst-math-source-editor__result')
    const live = result.get('[aria-live="polite"]')
    expect(live.attributes('aria-atomic')).toBe('true')
    expect(live.text()).toBe('')

    await wrapper.setProps({ preview: { type: 'pending' } })
    expect(wrapper.text()).toContain(LABELS.previewPending)
    expect(live.text()).toBe('')
    await wrapper.setProps({ labels: { ...LABELS, previewPending: '変換を確定すると組版します' } })
    expect(wrapper.text()).toContain('変換を確定すると組版します')
    expect(live.text()).toBe('')

    const diagnostic = '式が閉じられていません'
    await wrapper.setProps({ preview: { type: 'failed', messages: [diagnostic] } })
    expect(result.get('[aria-live="polite"]').element).toBe(live.element)
    expect(live.text()).toContain(LABELS.previewFailed)
    expect(live.get('li').text()).toBe(diagnostic)

    await wrapper.setProps({ preview: { type: 'pending' } })
    expect(live.text()).toBe('')
    await wrapper.setProps({ src: 'x + y', preview: { type: 'rendered', svg: '<svg />' } })
    expect(live.text()).toBe('')
    expect(live.find('img').exists()).toBe(false)
    expect(wrapper.get('img').attributes('alt')).toBe('x + y')
  })

  it('入力欄は部品ライブラリの複数行入力で、属性と expose が仕様どおりに動く', () => {
    const wrapper = mount(mathSourceEditor.component, {
      props: { ...value, labels: LABELS },
      attrs: { 'aria-describedby': 'math-help', variant: 'outlined' },
      attachTo: document.body,
      global,
    })
    const input = wrapper.get('textarea')
    expect(input.element.closest('.v-textarea')).not.toBeNull()
    expect(input.attributes('rows')).toBe('4')
    expect(input.attributes('spellcheck')).toBe('false')
    expect(input.attributes('aria-describedby')).toBe('math-help')
    expect(wrapper.find('.v-field--variant-outlined').exists()).toBe(false)
    expect(wrapper.get('.v-field label').text()).toBe(LABELS.source)
    const exposed = wrapper.vm as unknown as { textareaElement: () => HTMLTextAreaElement | null }
    expect(exposed.textareaElement()).toBe(input.element)
  })
})
