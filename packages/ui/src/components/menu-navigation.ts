// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#473)
//
// 画面内メニューのキー操作とフォーカス移動の補助（packages/ui 内部専用）。

import type { InjectionKey } from 'vue'

export type MenuFocusTarget = 'content' | 'menu' | 'first' | 'last' | 'none'

export interface MenubarController {
  readonly moveTopMenu: (step: -1 | 1) => void
  readonly closeByEscape: () => void
  readonly closeByTab: () => void
  readonly closeBySelect: () => void
}

export const MENUBAR_CONTROLLER_KEY: InjectionKey<MenubarController> = Symbol('tepst-menubar-controller')

/** IME の変換中や確定のキー入力かどうか */
export const isMenuImeEvent = (event: KeyboardEvent): boolean =>
  event.isComposing ||
  event.key === 'Process' ||
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  event.keyCode === 229

const MENU_ITEM_ROLES: ReadonlySet<string> = new Set(['menuitem', 'menuitemcheckbox', 'menuitemradio'])

/**
 * メニュー要素の直接の子のうち、フォーカスできるメニュー項目（無効項目を含む）を返す。
 * 入れ子のサブメニュー内の項目を拾わないため、直接の子だけを見る。
 */
const directMenuItems = (menu: HTMLElement): HTMLElement[] =>
  [...menu.children].filter((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false
    const role = child.getAttribute('role')
    return role !== null && MENU_ITEM_ROLES.has(role)
  })

/** メニューを開いたときの初期フォーカスを移す。項目が無い場合はメニュー本体へ移す */
export const focusMenuEntry = (menu: HTMLElement, target: 'menu' | 'first' | 'last'): void => {
  if (target === 'menu') {
    menu.focus({ preventScroll: true })
    return
  }
  const items = directMenuItems(menu)
  const item = target === 'first' ? items[0] : items.at(-1)
  ;(item ?? menu).focus({ preventScroll: true })
}

/** メニュー内の矢印・Home・End に応じてフォーカスを移す */
export const moveMenuFocus = (
  menu: HTMLElement,
  current: EventTarget | null,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): boolean => {
  const items = directMenuItems(menu)
  if (items.length === 0) return false
  const currentEl = current instanceof Element ? current.closest<HTMLElement>('[role^="menuitem"]') : null
  const index = currentEl?.parentElement === menu ? items.indexOf(currentEl) : -1
  let targetIndex = 0
  switch (key) {
    case 'ArrowDown':
      targetIndex = index === -1 ? 0 : (index + 1) % items.length
      break
    case 'ArrowUp':
      targetIndex = index <= 0 ? items.length - 1 : index - 1
      break
    case 'Home':
      targetIndex = 0
      break
    case 'End':
      targetIndex = items.length - 1
      break
  }
  const target = items[targetIndex]
  if (target === undefined) return false
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'nearest' })
  return true
}
