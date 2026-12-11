// 初版: Codex / GPT-6.2 Sol / 2026-11-30 (#472)

import type { ActionInfo } from './action'
import type { AppState } from './app-state'
import type { Menu, MenuActionId, MenuItem, MenuLabel } from './menu'
import type { NativeMenu, NativeMenuEntry } from '@tepst/platform'

export const ACTION = 'action:'
export const PLACEHOLDER = 'placeholder:'
export const RECENT = 'recent:'

export const describeMenu = (
  menus: readonly Menu[],
  snapshot: AppState,
  describe: (id: MenuActionId | 'file.openRecent') => ActionInfo,
  translate: (key: string) => string,
): readonly NativeMenu[] => {
  const labelOf = (label: MenuLabel): string => ('labelKey' in label ? translate(label.labelKey) : label.text)
  const toEntry = (item: MenuItem): NativeMenuEntry => {
    switch (item.type) {
      case 'action': {
        const { labelKey, canRun, pressed: isPressed, shortcut } = describe(item.id)
        return {
          type: 'item',
          id: `${ACTION}${item.id}`,
          label: translate(labelKey),
          disabled: !canRun,
          ...(isPressed === undefined ? {} : { checked: isPressed }),
          ...(shortcut === undefined ? {} : { shortcut }),
        }
      }
      case 'recentFiles': {
        const isDisabled = !describe('file.openRecent').canRun
        return {
          type: 'submenu',
          label: translate('menu.file.openRecent'),
          disabled: isDisabled,
          items:
            snapshot.recentFiles.length === 0
              ? [{ type: 'item', id: RECENT, label: translate('menu.bar.recentFilesEmpty'), disabled: true }]
              : snapshot.recentFiles.map(({ id, name }) => ({
                  type: 'item',
                  id: `${RECENT}${id}`,
                  label: name,
                  disabled: isDisabled,
                })),
        }
      }
      case 'placeholder':
        return { type: 'item', id: `${PLACEHOLDER}${item.id}`, label: item.label }
      case 'separator':
        return item
      case 'submenu':
        return { type: 'submenu', label: labelOf(item.label), items: item.items.map(toEntry) }
    }
  }

  return menus.map(({ label, items }) => ({ label: labelOf(label), items: items.map(toEntry) }))
}
