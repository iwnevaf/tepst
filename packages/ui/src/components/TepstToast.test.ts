// 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#317)

import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'

import TepstToast from './TepstToast.vue'
import { createTepstUi } from '../plugin'

it('読み上げ領域を残し、情報と警告は丁寧に、エラーは即時に知らせる', async () => {
  const toast = mount(TepstToast, {
    props: { messages: [], dismissLabel: (text: string) => `通知を閉じる — ${text}` },
    global: { plugins: [createTepstUi({ theme: 'light' })] },
  })
  const polite = toast.get('[aria-live="polite"]').element
  const assertive = toast.get('[aria-live="assertive"]').element

  await toast.setProps({
    messages: [
      { id: 1, severity: 'info', text: 'PDF を保存しました' },
      { id: 2, severity: 'warning', text: '外部ツールの印があります' },
      { id: 3, severity: 'error', text: '保存できませんでした' },
    ],
  })

  expect(toast.get('[aria-live="polite"]').element).toBe(polite)
  expect(toast.get('[aria-live="assertive"]').element).toBe(assertive)
  expect(polite.textContent).toBe('PDF を保存しました外部ツールの印があります')
  expect(assertive.textContent).toBe('保存できませんでした')
  const dismiss = toast.get('button[aria-label="通知を閉じる — 外部ツールの印があります"]')
  await dismiss.trigger('keydown', { key: 'Escape', isComposing: true })
  expect(toast.emitted('dismiss')).toBeUndefined()
  await dismiss.trigger('click')
  expect(toast.emitted('dismiss')).toEqual([[2]])
  toast.unmount()
})

it('閉じたボタンの隣に移り、復元先が取り除かれたら画面に復元を依頼する', async () => {
  const origin = document.createElement('button')
  document.body.append(origin)
  const first = { id: 1, severity: 'info', text: 'PDF' } as const
  const second = { id: 2, severity: 'warning', text: '外部ツール' } as const
  const toast = mount(TepstToast, {
    attachTo: document.body,
    props: { messages: [first, second], dismissLabel: (text: string) => text },
    global: { plugins: [createTepstUi({ theme: 'light' })] },
  })
  try {
    origin.focus()
    const firstButton = toast.get('button[aria-label="PDF"]')
    const secondButton = toast.get('button[aria-label="外部ツール"]')
    if (!(firstButton.element instanceof HTMLButtonElement)) throw new Error('閉じるボタンが見つからない')
    firstButton.element.focus()
    await firstButton.trigger('keydown', { key: 'Escape' })
    expect(document.activeElement).toBe(secondButton.element)
    expect(toast.emitted('dismiss')).toEqual([[1]])
    await toast.setProps({ messages: [second] })
    origin.remove()
    await secondButton.trigger('click')
    expect(toast.emitted('restoreFocus')).toEqual([[]])
    expect(toast.emitted('dismiss')).toEqual([[1], [2]])
  } finally {
    toast.unmount()
    origin.remove()
  }
})
