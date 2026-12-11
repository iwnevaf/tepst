// 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24)
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { useTheme } from 'vuetify'

import { createTepstUi, TOKEN_STYLE_ID } from './plugin'
import { COLOR_SCHEMES } from './tokens/color'

import type { ThemeInstance } from 'vuetify'

/** Vuetify のテーマのインスタンスを取り出す */
const mountWithTheme = (options: Parameters<typeof createTepstUi>[0] = {}) => {
  let theme: ThemeInstance | undefined
  const probe = defineComponent({
    setup: () => {
      theme = useTheme()
      return () => h('div')
    },
  })
  mount(probe, { global: { plugins: [createTepstUi(options)] } })
  if (theme === undefined) {
    throw new Error('テーマを取り出せなかった')
  }
  return theme
}

afterEach(() => {
  document.head.innerHTML = ''
})

describe('createTepstUi', () => {
  it('Vuetify のテーマの色をデザイントークンから作る', () => {
    const theme = mountWithTheme({ theme: 'dark' })
    expect(theme.name.value).toBe('dark')
    const { light, dark } = theme.themes.value
    expect(light?.dark).toBe(false)
    expect(light?.colors.primary).toBe(COLOR_SCHEMES.light.primary)
    expect(light?.colors['on-primary-container']).toBe(COLOR_SCHEMES.light.onPrimaryContainer)
    expect(dark?.dark).toBe(true)
    expect(dark?.colors.surface).toBe(COLOR_SCHEMES.dark.surface)
    expect(dark?.colors['surface-light']).toBe(COLOR_SCHEMES.dark.surfaceContainerHighest)
  })

  it('Vuetify の surface-variant（Tooltip・Snackbar の背景）には MD3 の inverse surface を割り当てる', () => {
    const { light, dark } = mountWithTheme().themes.value
    expect(light?.colors['surface-variant']).toBe(COLOR_SCHEMES.light.inverseSurface)
    expect(light?.colors['on-surface-variant']).toBe(COLOR_SCHEMES.light.inverseOnSurface)
    expect(dark?.colors['surface-variant']).toBe(COLOR_SCHEMES.dark.inverseSurface)
    expect(dark?.colors['on-surface-variant']).toBe(COLOR_SCHEMES.dark.inverseOnSurface)
  })

  it('テーマを省略すると OS の設定に従う', () => {
    expect(mountWithTheme().isSystem.value).toBe(true)
  })

  it('デザイントークンの <style> を 1 つだけ入れ、nonce を付ける', () => {
    mountWithTheme({ cspNonce: 'abc' })
    mountWithTheme({ cspNonce: 'abc' })
    const styles = document.head.querySelectorAll(`style#${TOKEN_STYLE_ID}`)
    expect(styles).toHaveLength(1)
    const style = styles[0]
    expect(style?.textContent).toContain('--tepst-sys-color-primary')
    expect(style?.getAttribute('nonce')).toBe('abc')
  })
})
