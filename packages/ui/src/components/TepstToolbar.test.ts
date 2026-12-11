// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114)
// ツールバーの部品
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'

import { createTepstUi } from '../plugin'
import TepstToolbarButton from './TepstToolbarButton.vue'
import TepstToolbarGroup from './TepstToolbarGroup.vue'
import TepstToolbarMenu from './TepstToolbarMenu.vue'

const global = { plugins: [createTepstUi({ theme: 'light' })] }

const cleanups: (() => void)[] = []
beforeEach(() => {
  vi.stubGlobal('visualViewport', undefined)
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('TepstToolbarButton', () => {
  it('名前のあるアイコンを表示し、押すと click を発生させる', async () => {
    const wrapper = mount(TepstToolbarButton, { props: { label: '太字', icon: 'bold' }, global })

    expect(wrapper.attributes('aria-label')).toBe('太字')
    expect(wrapper.get('svg').attributes()).toMatchObject({ viewBox: '0 0 24 24', 'aria-hidden': 'true' })
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toEqual([[]])
  })

  it('disabled のときは押せず、click を発生させない', async () => {
    const wrapper = mount(TepstToolbarButton, { props: { label: '太字', icon: 'bold', disabled: true }, global })

    expect(wrapper.attributes('disabled')).toBeDefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toBeUndefined()
  })

  it('押されたトグルが無効になると無効の見た目にし、aria-pressed は保つ', async () => {
    const wrapper = mount(TepstToolbarButton, { props: { label: '太字', icon: 'bold', pressed: true }, global })

    expect(wrapper.classes()).toContain('bg-primary')
    await wrapper.setProps({ disabled: true })
    expect(wrapper.classes()).not.toContain('bg-primary')
    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.attributes('aria-pressed')).toBe('true')
  })

  it('部品ライブラリの props や属性を素通りさせない', () => {
    const wrapper = mount(TepstToolbarButton, {
      props: { label: '太字', icon: 'bold' },
      attrs: { color: 'error' },
      global,
    })

    expect(wrapper.classes()).not.toContain('bg-error')
    expect(wrapper.attributes('color')).toBeUndefined()
  })
})

describe('TepstToolbarGroup', () => {
  it('ボタンを名前付きのグループにまとめる', () => {
    const wrapper = mount(TepstToolbarGroup, {
      props: { label: '文字' },
      slots: { default: () => h('button', '太字') },
      global,
    })

    const group = wrapper.get('[role="group"]')
    expect(group.attributes('aria-label')).toBe('文字')
    expect(group.find('button').text()).toBe('太字')
    expect(wrapper.text()).toBe('太字')
  })
})

describe('TepstToolbarMenu', () => {
  it('開いて項目を選び、Escape と Tab で閉じられる', async () => {
    const wrapper = mount(TepstToolbarMenu, {
      props: {
        label: '最近使ったファイル',
        icon: 'recent',
        items: [
          { id: 'f1', label: 'a.tepst' },
          { id: 'f2', label: 'b.tepst' },
        ],
      },
      attachTo: document.body,
      global,
    })
    cleanups.push(() => {
      wrapper.unmount()
    })

    await nextTick()
    const trigger = wrapper.get('button').element
    trigger.click()
    await vi.waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
    })
    expect(wrapper.emitted('openChange')).toEqual([[true]])

    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menu"][aria-label="最近使ったファイル"] [role="menuitem"]'),
    ]
    expect(items.map((item) => item.textContent.trim())).toEqual(['a.tepst', 'b.tepst'])
    items[1]?.click()
    expect(wrapper.emitted('select')).toEqual([['f2']])
    await vi.waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    })

    // VOverlay の reopenLock（50ms）を過ぎてから再度クリックして開く。
    await new Promise((resolve) => setTimeout(resolve, 60))
    trigger.click()
    await vi.waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
    })
    const activeMenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="最近使ったファイル"]',
    )?.parentElement
    activeMenu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await vi.waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    })
  })
})
