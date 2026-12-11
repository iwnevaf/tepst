// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { createTepstUi } from '../plugin'
import TepstButton from './TepstButton.vue'

import type { TepstButtonProps } from './tepst-button'

const mountButton = (props: TepstButtonProps = {}, attrs: Record<string, unknown> = {}) =>
  mount(TepstButton, {
    props,
    attrs,
    slots: { default: () => '保存' },
    global: { plugins: [createTepstUi({ theme: 'light' })] },
  })

describe('TepstButton', () => {
  it('slot の文言を表示する', () => {
    const wrapper = mountButton()
    expect(wrapper.text()).toBe('保存')
    expect(wrapper.find('button').exists()).toBe(true)
  })

  it('押すと click を発生させる', async () => {
    const wrapper = mountButton()
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toEqual([[]])
  })

  it('disabled のときは押せず、click を発生させない', async () => {
    const wrapper = mountButton({ disabled: true })
    expect(wrapper.attributes('disabled')).toBeDefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it.each([
    ['filled', 'v-btn--variant-flat', 'bg-primary'],
    ['tonal', 'v-btn--variant-flat', 'bg-secondary-container'],
    ['outlined', 'v-btn--variant-outlined', 'text-primary'],
    ['text', 'v-btn--variant-text', 'text-primary'],
  ] as const)('variant が %s のときは MD3 の種類に合った見た目にする', (variant, variantClass, colorClass) => {
    const wrapper = mountButton({ variant })
    expect(wrapper.classes()).toContain(variantClass)
    expect(wrapper.classes()).toContain(colorClass)
  })

  it('variant を省略すると filled になる', () => {
    expect(mountButton().classes()).toContain('bg-primary')
  })

  it('部品ライブラリの props や属性を素通りさせない', () => {
    const wrapper = mountButton({}, { color: 'error', class: 'extra' })
    expect(wrapper.classes()).not.toContain('bg-error')
    expect(wrapper.classes()).not.toContain('extra')
    expect(wrapper.attributes('color')).toBeUndefined()
  })
})
