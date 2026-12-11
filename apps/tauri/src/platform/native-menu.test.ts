// 初版: Codex / GPT-6.2 Sol / 2026-11-30 (#474)

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createTauriPlatform } from './platform'

import type { NativeMenu } from '@tepst/platform'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))

const invokeMock = vi.mocked(invoke)
const listenMock = vi.mocked(listen)
const selectionEvent = 'tepst://native-menu-selection'

const menus = (label: string, isChecked = false): [NativeMenu] => [
  {
    label,
    items: [
      { type: 'item', id: 'view.preview', label: 'Preview', checked: isChecked, shortcut: 'Mod-Shift-p' },
      { type: 'separator' },
      { type: 'submenu', label: 'Recent', items: [{ type: 'item', id: 'recent:1', label: 'A & B.tepst' }] },
      { type: 'item', id: 'file.save', label: 'Save', disabled: true },
      { type: 'item', id: 'action:file.close', label: 'Close' },
    ],
  },
]

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const updateAt = (index: number): { session: string; menus: NativeMenu[] } => {
  const call = invokeMock.mock.calls.filter(([command]) => command === 'platform_set_native_menu')[index]
  if (call === undefined) throw new Error('OS メニューの更新がありません')
  return call[1] as { session: string; menus: NativeMenu[] }
}

const choose = (session: string, id: string): void => {
  const handler = listenMock.mock.calls[0]?.[1]
  if (handler === undefined) throw new Error('OS メニューの購読がありません')
  handler({ event: selectionEvent, id: 1, payload: { session, id } })
}

describe('Tauri の OS メニュー', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    listenMock.mockReset()
  })

  it('項目 ID を購読者へ渡し、購読者から閉じる要求を呼べる。最後の解除でメニューを取り外す', async () => {
    const unlisten = vi.fn()
    listenMock.mockResolvedValue(unlisten)
    const platform = createTauriPlatform()
    const menu = platform.nativeMenu
    if (menu === undefined) throw new Error('Tauri の OS メニューがありません')
    const first = vi.fn((id: string) => {
      if (id === 'action:file.close') void platform.requestClose()
    })
    const second = vi.fn()
    const stopFirst = menu.subscribe(first)
    const stopSecond = menu.subscribe(second)

    menu.setMenus(menus('表示'))
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1)
    })
    const initial = updateAt(0)
    expect(initial.menus).toEqual([
      {
        label: '表示',
        items: [{ ...menus('表示')[0].items[0], shortcut: 'Ctrl+Shift+P' }, ...menus('表示')[0].items.slice(1)],
      },
    ])

    choose(initial.session, 'recent:1')
    expect(first).toHaveBeenCalledExactlyOnceWith('recent:1')
    expect(second).toHaveBeenCalledExactlyOnceWith('recent:1')
    stopSecond()
    expect(unlisten).not.toHaveBeenCalled()

    menu.setMenus(menus('View', true))
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(2)
    })
    const updated = updateAt(1)
    expect(updated.menus[0]?.label).toBe('View')
    expect(updated.menus[0]?.items[0]).toMatchObject({ checked: true })
    expect(listenMock).toHaveBeenCalledTimes(1)

    expect(updated.session).toBe(initial.session)
    choose(updated.session, 'action:file.close')
    expect(first.mock.calls).toEqual([['recent:1'], ['action:file.close']])
    expect(second).toHaveBeenCalledTimes(1)
    expect(invokeMock).toHaveBeenCalledWith('platform_request_close')

    stopFirst()
    choose(updated.session, 'action:file.close')
    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalledTimes(1)
    })
    expect(updateAt(2).menus).toEqual([])
    expect(first).toHaveBeenCalledTimes(2)
  })

  it('更新が進行中なら後続をまとめ、失敗後も最新の構成を反映する', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    listenMock.mockResolvedValue(vi.fn())
    const finish = deferred<undefined>()
    invokeMock.mockReturnValueOnce(finish.promise)
    const menu = createTauriPlatform().nativeMenu
    if (menu === undefined) throw new Error('Tauri の OS メニューがありません')
    const onSelection = vi.fn()
    const stop = menu.subscribe(onSelection)

    try {
      menu.setMenus(menus('初期'))
      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledTimes(1)
      })
      menu.setMenus(menus('中間'))
      menu.setMenus(menus('最後', true))
      expect(invokeMock).toHaveBeenCalledTimes(1)

      const failure = new Error('更新失敗')
      finish.reject(failure)
      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledTimes(2)
      })
      expect(errorLog).toHaveBeenCalledWith('OS メニューを更新できませんでした', failure)
      expect(updateAt(1).menus[0]?.label).toBe('最後')
      expect(updateAt(1).session).toBe(updateAt(0).session)
    } finally {
      stop()
      errorLog.mockRestore()
    }
  })

  it('新しい反映を待つ間も表示中のメニューの選択を受け取る', async () => {
    listenMock.mockResolvedValue(vi.fn())
    const finish = deferred<undefined>()
    invokeMock.mockResolvedValueOnce(undefined).mockReturnValueOnce(finish.promise)
    const menu = createTauriPlatform().nativeMenu
    if (menu === undefined) throw new Error('Tauri の OS メニューがありません')
    const onSelection = vi.fn()
    const stop = menu.subscribe(onSelection)

    menu.setMenus(menus('表示'))
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1)
    })
    menu.setMenus(menus('View', true))
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(2)
    })
    choose(updateAt(0).session, 'action:file.close')
    expect(onSelection).toHaveBeenCalledExactlyOnceWith('action:file.close')

    finish.resolve(undefined)
    stop()
    const afterDetach = vi.fn()
    const stopAfterDetach = menu.subscribe(afterDetach)
    menu.setMenus(menus('再表示'))
    choose(updateAt(0).session, 'action:file.close')
    expect(afterDetach).not.toHaveBeenCalled()
    stopAfterDetach()
  })

  it('状態が変わらなくても一時的な失敗後に最後の構成を再試行する', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const unlisten = vi.fn()
    listenMock.mockResolvedValue(unlisten)
    invokeMock.mockRejectedValueOnce(new Error('一時的なエラー')).mockResolvedValue(undefined)
    const menu = createTauriPlatform().nativeMenu
    if (menu === undefined) throw new Error('Tauri の OS メニューがありません')
    const stop = menu.subscribe(vi.fn())

    try {
      menu.setMenus(menus('最後'))
      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledTimes(2)
      })
      expect(updateAt(1)).toEqual(updateAt(0))
      expect(errorLog).toHaveBeenCalledTimes(1)
    } finally {
      stop()
      errorLog.mockRestore()
    }
    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalledTimes(1)
    })
  })

  it('購読登録が完了する前に解除したら、保留中のメニューを表示しない', async () => {
    const registration = deferred<() => void>()
    const unlisten = vi.fn()
    listenMock.mockReturnValueOnce(registration.promise)
    const menu = createTauriPlatform().nativeMenu
    if (menu === undefined) throw new Error('Tauri の OS メニューがありません')
    const stop = menu.subscribe(vi.fn())

    menu.setMenus(menus('初期'))
    stop()
    registration.resolve(unlisten)

    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalledTimes(1)
    })
    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(updateAt(0).menus).toEqual([])
  })
})
