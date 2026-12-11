// 初版: Antigravity / Gemini 4 Neon / 2026-11-30 (#475)

import type { TepstElectronApi } from '../../shared/ipc'
import type { NativeMenu, PlatformApi, Unsubscribe } from '@tepst/platform'

const RETRY_DELAY_MS = 100

type ElectronNativeMenuIpc = Pick<TepstElectronApi['platform'], 'setNativeMenu' | 'onNativeMenuSelected'>

/** renderer から main の OS メニューを更新し、選択された項目 ID を購読者へ通知する */
export const createElectronNativeMenu = (api: ElectronNativeMenuIpc): NonNullable<PlatformApi['nativeMenu']> => {
  const listeners = new Set<(id: string) => void>()
  let session = crypto.randomUUID()
  let revision = 0
  let processed = 0
  let retriedRevision = 0
  let menus: readonly NativeMenu[] = []
  let unsubscribeSelection: Unsubscribe | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let isUpdating = false

  const clearRetryTimer = (): void => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }

  const update = async (): Promise<void> => {
    if (isUpdating) return
    isUpdating = true
    try {
      while (processed !== revision) {
        const requested = revision
        const snapshot = menus
        const menuSession = session
        try {
          await api.setNativeMenu(menuSession, snapshot)
        } catch (error) {
          console.error('OS メニューを更新できませんでした', error)
          // 同一構成は共通側から再送されないので、一時的な失敗を 1 回だけ再試行する。
          if (requested === revision && retriedRevision !== requested) {
            retriedRevision = requested
            retryTimer = setTimeout(() => {
              retryTimer = undefined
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
      clearRetryTimer()
      revision += 1
      void update()
    },
    subscribe: (listener) => {
      if (listeners.size === 0 && unsubscribeSelection === undefined) {
        unsubscribeSelection = api.onNativeMenuSelected((selection) => {
          // 次の更新の反映待ちでも、現在表示中のメニューと同じセッションからの選択は受け取る。
          if (selection.session !== session || menus.length === 0) return
          for (const target of [...listeners]) {
            if (listeners.has(target)) target(selection.id)
          }
        })
      }
      listeners.add(listener)
      return () => {
        if (!listeners.delete(listener) || listeners.size !== 0) return
        const stopSelection = unsubscribeSelection
        unsubscribeSelection = undefined
        clearRetryTimer()
        session = crypto.randomUUID()
        menus = []
        revision += 1
        void update()
        stopSelection?.()
      }
    },
  }
}
