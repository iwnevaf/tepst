// 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319)
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createTepstUi, TepstMenuBar } from '../index'

import type { TepstMenu } from '../index'

const cleanups: (() => void)[] = []
beforeEach(() => {
  // happy-dom には visualViewport がない（TepstDialog.test.ts と同じ）。VMenu の位置の計算が止まらないように外す
  vi.stubGlobal('visualViewport', undefined)
})
afterEach(() => {
  // 取り外しでも visualViewport を読むので、元に戻す前に取り外す
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const MENUS: readonly TepstMenu[] = [
  {
    label: 'ファイル',
    items: [
      { type: 'item', id: 'new', label: '新規', shortcut: 'Ctrl+N' },
      { type: 'separator' },
      { type: 'item', id: 'save', label: '保存', disabled: true },
      {
        type: 'submenu',
        label: '最近使ったファイル',
        items: [
          { type: 'item', id: 'recent-disabled', label: '古いファイル', disabled: true },
          { type: 'item', id: 'recent-1', label: 'a.tepst' },
        ],
      },
      {
        type: 'submenu',
        label: '無効なサブメニュー',
        disabled: true,
        items: [{ type: 'item', id: 'never', label: '開けない' }],
      },
      {
        type: 'submenu',
        label: '空のサブメニュー',
        items: [{ type: 'item', id: 'empty-only', label: '履歴なし', disabled: true }],
      },
    ],
  },
  {
    label: '表示',
    items: [
      { type: 'item', id: 'preview', label: 'プレビュー', checked: true },
      { type: 'item', id: 'outline', label: 'アウトライン', checked: false },
    ],
  },
  {
    label: 'ヘルプ',
    items: [{ type: 'item', id: 'about', label: 'バージョン情報' }],
  },
]

const start = (menus: readonly TepstMenu[] = MENUS) => {
  const wrapper = mount(TepstMenuBar, {
    props: { label: 'メニュー', menus },
    attachTo: document.body,
    global: { plugins: [createTepstUi({ theme: 'light' })] },
  })
  cleanups.push(() => {
    wrapper.unmount()
  })
  return wrapper
}

const menubar = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>('[role="menubar"]')
  if (el === null) throw new Error('menubar がない')
  return el
}

const topButtons = (): HTMLButtonElement[] => [...menubar().querySelectorAll<HTMLButtonElement>('button')]

const topButton = (label: string): HTMLButtonElement => {
  const found = topButtons().find((button) => button.textContent.trim() === label)
  if (found === undefined) throw new Error(`${label} のボタンがない`)
  return found
}

const menuOf = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[role="menu"][aria-label="${label}"]`)

const pressKey = (target: EventTarget | null | undefined, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  if (target === null || target === undefined) throw new Error(`${key} を送る対象がない`)
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

const openMenu = async (label: string): Promise<HTMLElement> => {
  // VMenu は取り付けの次の tick で起点のボタンにリスナーを付ける
  await nextTick()
  const button = topButton(label)
  button.click()
  await vi.waitFor(() => {
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })
  const list = menuOf(label)
  if (list === null) throw new Error(`${label} のメニューがない`)
  return list
}

const openMenuByKey = async (label: string, key: 'Enter' | ' ' | 'ArrowDown' | 'ArrowUp'): Promise<HTMLElement> => {
  await nextTick()
  const button = topButton(label)
  button.focus()
  pressKey(button, key)
  await vi.waitFor(() => {
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })
  const list = menuOf(label)
  if (list === null) throw new Error(`${label} のメニューがない`)
  return list
}

const itemsOf = (list: HTMLElement): HTMLElement[] =>
  [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement)

const itemByLabel = (list: HTMLElement, label: string): HTMLElement => {
  const found = itemsOf(list).find((item) => item.textContent.includes(label))
  if (found === undefined) throw new Error(`${label} の項目がない`)
  return found
}

describe('TepstMenuBar', () => {
  it('トップレベルのメニューを水平の menubar に並べ、roving tabindex と ARIA 属性を付ける', () => {
    start()
    const bar = menubar()
    expect(bar.getAttribute('aria-label')).toBe('メニュー')
    expect(bar.getAttribute('aria-orientation')).toBe('horizontal')
    expect(topButtons().map((button) => button.textContent.trim())).toEqual(['ファイル', '表示', 'ヘルプ'])
    expect(topButtons().map((button) => button.getAttribute('role'))).toEqual(['menuitem', 'menuitem', 'menuitem'])
    expect(topButtons().map((button) => button.getAttribute('aria-haspopup'))).toEqual(['menu', 'menu', 'menu'])
    expect(topButtons().map((button) => button.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false'])
    expect(topButtons().map((button) => button.getAttribute('tabindex'))).toEqual(['0', '-1', '-1'])
  })

  it('閉じた状態のトップレベルで矢印・Home・End で循環移動できる', async () => {
    start()
    const [file, view, help] = topButtons()
    file?.focus()
    expect(document.activeElement).toBe(file)

    pressKey(document.activeElement, 'ArrowRight')
    await nextTick()
    expect(document.activeElement).toBe(view)
    expect(topButtons().map((button) => button.getAttribute('tabindex'))).toEqual(['-1', '0', '-1'])

    pressKey(document.activeElement, 'ArrowRight')
    expect(document.activeElement).toBe(help)

    pressKey(document.activeElement, 'ArrowRight')
    expect(document.activeElement).toBe(file)

    pressKey(document.activeElement, 'ArrowLeft')
    expect(document.activeElement).toBe(help)

    pressKey(document.activeElement, 'Home')
    expect(document.activeElement).toBe(file)

    pressKey(document.activeElement, 'End')
    expect(document.activeElement).toBe(help)
  })

  it('Enter・Space・ArrowDown で先頭の有効項目に、ArrowUp で末尾の有効項目にフォーカスして開く', async () => {
    start()
    for (const key of ['Enter', ' ', 'ArrowDown'] as const) {
      const list = await openMenuByKey('表示', key)
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(itemByLabel(list, 'プレビュー'))
      })
      pressKey(document.activeElement, 'Escape')
      await vi.waitFor(() => {
        expect(topButton('表示').getAttribute('aria-expanded')).toBe('false')
      })
    }

    const listUp = await openMenuByKey('表示', 'ArrowUp')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(listUp, 'アウトライン'))
    })
  })

  it('開くと、項目・区切り・サブメニュー・ショートカットを並べ、選んだ項目の ID を返す', async () => {
    const wrapper = start()
    const list = await openMenu('ファイル')
    const children = itemsOf(list)
    expect(children.map((child) => child.getAttribute('role'))).toEqual([
      'menuitem',
      'separator',
      'menuitem',
      'menuitem',
      'menuitem',
      'menuitem',
    ])
    expect(children[0]?.querySelector('kbd')?.textContent).toBe('Ctrl+N')
    expect(children[2]?.querySelector('kbd')).toBeNull()
    expect(children[3]?.getAttribute('aria-haspopup')).toBe('menu')

    children[0]?.click()
    expect(wrapper.emitted('select')).toEqual([['new']])
    await vi.waitFor(() => {
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
    })
  })

  it('メニュー内で上下矢印・Home・End で無効項目を含めて循環移動でき、無効項目は実行されない', async () => {
    const wrapper = start()
    const list = await openMenuByKey('ファイル', 'ArrowDown')
    const first = itemByLabel(list, '新規')
    const save = itemByLabel(list, '保存')
    const recent = itemByLabel(list, '最近使ったファイル')
    const disabledSub = itemByLabel(list, '無効なサブメニュー')
    const emptySub = itemByLabel(list, '空のサブメニュー')

    await vi.waitFor(() => {
      expect(document.activeElement).toBe(first)
    })

    // 「保存」(disabled) と「無効なサブメニュー」(disabled) にもフォーカスできる（読み上げ対象）
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(save)
    expect(save.getAttribute('aria-disabled')).toBe('true')
    pressKey(document.activeElement, 'Enter')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')

    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(recent)
    // フォーカスしただけではサブメニューは開かない
    expect(recent.getAttribute('aria-expanded')).toBe('false')
    expect(menuOf('最近使ったファイル')).toBeNull()

    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(disabledSub)
    expect(disabledSub.getAttribute('aria-disabled')).toBe('true')

    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(emptySub)

    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(first)

    pressKey(document.activeElement, 'ArrowUp')
    expect(document.activeElement).toBe(emptySub)

    pressKey(document.activeElement, 'Home')
    expect(document.activeElement).toBe(first)

    pressKey(document.activeElement, 'End')
    expect(document.activeElement).toBe(emptySub)
  })

  it('メニュー内の左右矢印で隣のトップレベルメニューに切り替わり、openChange の順序を保つ', async () => {
    const wrapper = start()
    const fileList = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    })

    pressKey(document.activeElement, 'ArrowRight')
    await vi.waitFor(() => {
      expect(topButton('表示').getAttribute('aria-expanded')).toBe('true')
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
      const viewList = menuOf('表示')
      expect(viewList).not.toBeNull()
      expect(document.activeElement).toBe(viewList === null ? null : itemByLabel(viewList, 'プレビュー'))
    })

    // 切替時は新メニューの true が旧メニューの false より先に通知される
    expect(wrapper.emitted('openChange')).toEqual([
      [0, true],
      [1, true],
      [0, false],
    ])

    pressKey(document.activeElement, 'ArrowLeft')
    await vi.waitFor(() => {
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
      const reloadedFile = menuOf('ファイル')
      expect(reloadedFile).not.toBeNull()
      expect(document.activeElement).toBe(reloadedFile === null ? null : itemByLabel(reloadedFile, '新規'))
    })
  })

  it('サブメニューを ArrowRight・Enter・Space で開いて操作し、ArrowLeft・Escape で親項目に戻る', async () => {
    const wrapper = start()
    const fileList = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    })
    const submenuTrigger = itemByLabel(fileList, '最近使ったファイル')
    pressKey(document.activeElement, 'ArrowDown')
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(submenuTrigger)

    // ArrowRight で開くと先頭項目（無効項目を含む）にフォーカスし、Enter は抑止されて矢印で次の項目に移れる
    pressKey(document.activeElement, 'ArrowRight')
    await vi.waitFor(() => {
      expect(submenuTrigger.getAttribute('aria-expanded')).toBe('true')
      const sub = menuOf('最近使ったファイル')
      expect(sub).not.toBeNull()
      expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '古いファイル'))
    })
    pressKey(document.activeElement, 'Enter')
    expect(wrapper.emitted('select')).toBeUndefined()
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(itemByLabel(menuOf('最近使ったファイル') ?? fileList, 'a.tepst'))

    // ArrowLeft でサブメニューだけを閉じて親のサブメニュー項目に戻る
    pressKey(document.activeElement, 'ArrowLeft')
    await vi.waitFor(() => {
      expect(submenuTrigger.getAttribute('aria-expanded')).toBe('false')
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(submenuTrigger)
    })

    // Enter で開き、Escape で親のサブメニュー項目に戻る
    pressKey(document.activeElement, 'Enter')
    await vi.waitFor(() => {
      const sub = menuOf('最近使ったファイル')
      expect(sub).not.toBeNull()
      expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '古いファイル'))
    })
    pressKey(document.activeElement, 'Escape')
    await vi.waitFor(() => {
      expect(submenuTrigger.getAttribute('aria-expanded')).toBe('false')
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(submenuTrigger)
    })

    // Space で開き、サブメニューの項目で ArrowRight すると次のトップレベルメニューへ移る
    pressKey(document.activeElement, ' ')
    await vi.waitFor(() => {
      const sub = menuOf('最近使ったファイル')
      expect(sub).not.toBeNull()
      expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '古いファイル'))
    })
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(itemByLabel(menuOf('最近使ったファイル') ?? fileList, 'a.tepst'))
    pressKey(document.activeElement, 'ArrowRight')
    await vi.waitFor(() => {
      expect(topButton('表示').getAttribute('aria-expanded')).toBe('true')
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
    })

    // 葉項目を Space で実行するとメニューを閉じて select を発火する
    pressKey(document.activeElement, ' ')
    expect(wrapper.emitted('select')).toEqual([['preview']])
    await vi.waitFor(() => {
      expect(topButton('表示').getAttribute('aria-expanded')).toBe('false')
    })
  })

  it('全項目が無効なサブメニューでも無効項目にフォーカスし、Escape で親項目に戻れる', async () => {
    const wrapper = start()
    const fileList = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    })
    pressKey(document.activeElement, 'End')
    const emptySubTrigger = itemByLabel(fileList, '空のサブメニュー')
    expect(document.activeElement).toBe(emptySubTrigger)

    pressKey(document.activeElement, 'ArrowRight')
    await vi.waitFor(() => {
      const sub = menuOf('空のサブメニュー')
      expect(sub).not.toBeNull()
      expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '履歴なし'))
    })
    expect(document.activeElement?.getAttribute('aria-disabled')).toBe('true')
    pressKey(document.activeElement, 'Enter')
    expect(wrapper.emitted('select')).toBeUndefined()

    pressKey(document.activeElement, 'Escape')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(emptySubTrigger)
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
    })
  })

  it('項目が無いメニューを開いたときはメニュー本体にフォーカスする', async () => {
    start([{ label: '空', items: [] }])
    const emptyList = await openMenuByKey('空', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(emptyList)
    })
  })

  it('ホバーで既に開いているサブメニューと開いているトップレベルへもキーボード操作でフォーカスを移せる', async () => {
    start()
    const fileList = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    })
    const submenuTrigger = itemByLabel(fileList, '最近使ったファイル')
    pressKey(document.activeElement, 'ArrowDown')
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(submenuTrigger)

    // ホバーでサブメニューを開いた直後はフォーカスが親項目に残る
    submenuTrigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await vi.waitFor(() => {
      expect(submenuTrigger.getAttribute('aria-expanded')).toBe('true')
      expect(menuOf('最近使ったファイル')).not.toBeNull()
    })
    expect(document.activeElement).toBe(submenuTrigger)

    // 既に開いた状態のサブメニューへ ArrowRight・Enter・Space で子項目にフォーカスを移せる
    for (const key of ['ArrowRight', 'Enter', ' '] as const) {
      pressKey(submenuTrigger, key)
      await vi.waitFor(() => {
        const sub = menuOf('最近使ったファイル')
        expect(sub).not.toBeNull()
        expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '古いファイル'))
      })
      pressKey(document.activeElement, 'ArrowDown')
      expect(document.activeElement).toBe(itemByLabel(menuOf('最近使ったファイル') ?? fileList, 'a.tepst'))
      submenuTrigger.focus()
    }

    // 開いているトップレベルメニューに対してボタンから ArrowDown・ArrowUp を押しても中へ移る
    const fileButton = topButton('ファイル')
    fileButton.focus()
    pressKey(fileButton, 'ArrowDown')
    expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    fileButton.focus()
    pressKey(fileButton, 'ArrowUp')
    expect(document.activeElement).toBe(itemByLabel(fileList, '空のサブメニュー'))
  })

  it('押せない項目や無効なサブメニューはクリック・Enter・Space・ArrowRight でも実行や展開をしない', async () => {
    const wrapper = start()
    const list = await openMenu('ファイル')
    const save = itemByLabel(list, '保存')
    const disabledSub = itemByLabel(list, '無効なサブメニュー')
    expect(save.getAttribute('aria-disabled')).toBe('true')
    expect(disabledSub.getAttribute('aria-disabled')).toBe('true')

    save.click()
    pressKey(save, 'Enter')
    pressKey(save, ' ')
    disabledSub.click()
    pressKey(disabledSub, 'ArrowRight')
    pressKey(disabledSub, 'Enter')
    await nextTick()

    expect(wrapper.emitted('select')).toBeUndefined()
    expect(menuOf('無効なサブメニュー')).toBeNull()
    expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
  })

  it('サブメニューを開いて中の項目をクリックや Enter で選べる', async () => {
    const wrapper = start()
    const list = await openMenu('ファイル')
    const submenu = itemByLabel(list, '最近使ったファイル')
    await nextTick()
    submenu.click()
    await vi.waitFor(() => {
      expect(menuOf('最近使ったファイル')).not.toBeNull()
    })
    const sub = menuOf('最近使ったファイル')
    if (sub === null) throw new Error('最近使ったファイルのメニューがない')
    const recentItem = itemByLabel(sub, 'a.tepst')
    recentItem.click()
    expect(wrapper.emitted('select')).toEqual([['recent-1']])
    await vi.waitFor(() => {
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
    })
  })

  it('Escape でトップレベルを閉じると起動元のトップレベルボタンにフォーカスが戻る', async () => {
    start()
    const viewList = await openMenuByKey('表示', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(viewList, 'プレビュー'))
    })
    pressKey(document.activeElement, 'Escape')
    await vi.waitFor(() => {
      expect(topButton('表示').getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(topButton('表示'))
    })
  })

  it('Tab と Shift+Tab でメニューを閉じてトップレベルボタンにフォーカスを戻し、ブラウザの Tab を止めない', async () => {
    start()
    const fileList = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(fileList, '新規'))
    })
    const submenuTrigger = itemByLabel(fileList, '最近使ったファイル')
    pressKey(document.activeElement, 'ArrowDown')
    pressKey(document.activeElement, 'ArrowDown')
    expect(document.activeElement).toBe(submenuTrigger)
    pressKey(document.activeElement, 'ArrowRight')
    await vi.waitFor(() => {
      const sub = menuOf('最近使ったファイル')
      expect(sub).not.toBeNull()
      expect(document.activeElement).toBe(sub === null ? null : itemByLabel(sub, '古いファイル'))
    })

    const tabEvent = pressKey(document.activeElement, 'Tab')
    expect(tabEvent.defaultPrevented).toBe(false)
    await vi.waitFor(() => {
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(topButton('ファイル'))
    })

    const viewList = await openMenuByKey('表示', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(viewList, 'プレビュー'))
    })
    const shiftTabEvent = pressKey(document.activeElement, 'Tab', { shiftKey: true })
    expect(shiftTabEvent.defaultPrevented).toBe(false)
    await vi.waitFor(() => {
      expect(topButton('表示').getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(topButton('表示'))
    })
    expect(submenuTrigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('メニューを開いている間に別のトップレベル項目へポインターを移すと切り替わる', async () => {
    start()
    await openMenu('ファイル')
    topButton('ヘルプ').dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await vi.waitFor(() => {
      expect(topButton('ヘルプ').getAttribute('aria-expanded')).toBe('true')
      expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('false')
    })
  })

  it('サブメニューを開く項目も、ほかの項目と同じくキーボードの移動の対象になる', async () => {
    start()
    const list = await openMenu('ファイル')
    const [newFile, , , submenu] = itemsOf(list)
    expect(submenu?.getAttribute('tabindex')).toBe(newFile?.getAttribute('tabindex'))
    expect(submenu?.getAttribute('tabindex')).not.toBeNull()
  })

  it('チェック付きの項目は menuitemcheckbox で、状態が props の変化に追従する', async () => {
    const wrapper = start()
    const list = await openMenu('表示')
    expect(itemsOf(list).map((child) => [child.getAttribute('role'), child.getAttribute('aria-checked')])).toEqual([
      ['menuitemcheckbox', 'true'],
      ['menuitemcheckbox', 'false'],
    ])

    await wrapper.setProps({
      menus: MENUS.map((menu) =>
        menu.label === '表示'
          ? {
              label: '表示',
              items: [
                { type: 'item', id: 'preview', label: 'プレビュー', checked: false },
                { type: 'item', id: 'outline', label: 'アウトライン', checked: true },
              ],
            }
          : menu,
      ),
    })
    expect(itemsOf(list).map((child) => [child.getAttribute('role'), child.getAttribute('aria-checked')])).toEqual([
      ['menuitemcheckbox', 'false'],
      ['menuitemcheckbox', 'true'],
    ])
  })

  it('IME の変換中は矢印・Enter・Escape・Tab に反応しない', async () => {
    const wrapper = start()
    const [file, view] = topButtons()
    file?.focus()
    pressKey(file, 'ArrowRight', { isComposing: true })
    expect(document.activeElement).toBe(file)
    expect(view?.getAttribute('aria-expanded')).toBe('false')

    const list = await openMenuByKey('ファイル', 'ArrowDown')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(itemByLabel(list, '新規'))
    })
    const newItem = document.activeElement
    pressKey(newItem, 'ArrowDown', { isComposing: true })
    pressKey(newItem, 'Enter', { isComposing: true })
    pressKey(newItem, 'Escape', { isComposing: true })
    expect(document.activeElement).toBe(newItem)
    expect(topButton('ファイル').getAttribute('aria-expanded')).toBe('true')
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})
