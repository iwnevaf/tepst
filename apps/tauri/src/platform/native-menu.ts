// 初版: Codex / GPT-6.2 Sol / 2026-11-30 (#474)

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { formatShortcut } from '@tepst/app/shortcut'

import type { NativeMenu, NativeMenuEntry, PlatformApi } from '@tepst/platform'

const SELECTION_EVENT = 'tepst://native-menu-selection'
const RETRY_DELAY_MS = 100

interface MenuSelection {
  readonly session: string
  readonly id: string
}

const toWindowsEntry = (entry: NativeMenuEntry): NativeMenuEntry => {
  if (entry.type === 'submenu') return { ...entry, items: entry.items.map(toWindowsEntry) }
  if (entry.type === 'item' && entry.shortcut !== undefined) {
    return { ...entry, shortcut: formatShortcut(entry.shortcut, 'pc') }
  }
  return entry
}

export const createTauriNativeMenu = (): NonNullable<PlatformApi['nativeMenu']> => {
  const listeners = new Set<(id: string) => void>()
  let session = crypto.randomUUID()
  let revision = 0
  let processed = 0
  let retriedRevision = 0
  let menus: readonly NativeMenu[] = []
  let unlisten: (() => Promise<void>) | undefined
  let isUpdating = false

  const update = async (): Promise<void> => {
    if (isUpdating) return
    isUpdating = true
    try {
      while (processed !== revision) {
        const requested = revision
        const snapshot = menus
        const menuSession = session
        try {
          if (snapshot.length > 0 && unlisten === undefined) {
            const registration = new AbortController()
            const stop: () => void | Promise<void> = await listen<MenuSelection>(SELECTION_EVENT, ({ payload }) => {
              // 反映待ちの間も、表示中のメニューからの選択は同じ購読に届く。
              if (registration.signal.aborted || payload.session !== session || menus.length === 0) return
              for (const listener of listeners) listener(payload.id)
            })
            unlisten = async () => {
              registration.abort()
              // Tauri の解除関数は型では void、実装では非同期。
              await stop()
            }
            if (requested !== revision) continue
          }
          try {
            await invoke('platform_set_native_menu', {
              session: menuSession,
              menus: snapshot.map((menu) => ({ ...menu, items: menu.items.map(toWindowsEntry) })),
            })
          } finally {
            if (snapshot.length === 0) {
              const stop = unlisten
              unlisten = undefined
              await stop?.()
            }
          }
        } catch (error) {
          console.error('OS メニューを更新できませんでした', error)
          // 同一構成は共通側から再送されないので、一時的な失敗を 1 回だけ再試行する。
          if (requested === revision && retriedRevision !== requested) {
            retriedRevision = requested
            setTimeout(() => {
              if (revision !== requested) return
              processed = requested - 1
              void update()
            }, RETRY_DELAY_MS)
          }
        } finally {
          processed = requested
        }
      }
    } finally {
      isUpdating = false
    }
  }

  return {
    setMenus: (snapshot) => {
      menus = snapshot
      revision += 1
      void update()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        if (!listeners.delete(listener) || listeners.size !== 0) return
        session = crypto.randomUUID()
        menus = []
        revision += 1
        void update()
      }
    },
  }
}
