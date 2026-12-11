// 初版: Claude Code / Opus 5.5 / 2026-12-04 (#493)
// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'

import { installFileDropGuard } from './file-drop-guard'

const uninstalls: (() => void)[] = []

afterEach(() => {
  for (const uninstall of uninstalls.splice(0)) uninstall()
  document.body.replaceChildren()
})

/** `types` に `Files` を持つ（ファイルをドラッグしている）か、文字だけのドラッグのイベントを送る */
const dispatchDrag = (
  target: EventTarget,
  type: 'dragover' | 'drop',
  { hasFileItems, onTarget }: { readonly hasFileItems: boolean; readonly onTarget?: (event: Event) => void },
) => {
  const data = new DataTransfer()
  if (hasFileItems) data.items.add(new File(['x'], 'a.pdf', { type: 'application/pdf' }))
  else data.setData('text/plain', 'x')
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: data })
  if (onTarget !== undefined) target.addEventListener(type, onTarget, { once: true })
  target.dispatchEvent(event)
  return { event, data }
}

describe('ファイルのドロップの既定の動作を止める（#493）', () => {
  it('本文の外へのファイルのドロップは、既定の動作を止め、受け取れないことを示す', () => {
    uninstalls.push(installFileDropGuard(document))
    const outside = document.createElement('div')
    document.body.append(outside)
    const over = dispatchDrag(outside, 'dragover', { hasFileItems: true })
    expect(over.event.defaultPrevented).toBe(true)
    expect(over.data.dropEffect).toBe('none')
    expect(dispatchDrag(outside, 'drop', { hasFileItems: true }).event.defaultPrevented).toBe(true)
  })

  it('文字のドラッグ（入力欄へのドロップ）には触れない', () => {
    uninstalls.push(installFileDropGuard(document))
    const input = document.createElement('input')
    document.body.append(input)
    expect(dispatchDrag(input, 'dragover', { hasFileItems: false }).event.defaultPrevented).toBe(false)
    expect(dispatchDrag(input, 'drop', { hasFileItems: false }).event.defaultPrevented).toBe(false)
  })

  it('本文が受け取った（既定の動作を止めた）ドラッグの表示は変えない', () => {
    uninstalls.push(installFileDropGuard(document))
    const editor = document.createElement('div')
    document.body.append(editor)
    const over = dispatchDrag(editor, 'dragover', {
      hasFileItems: true,
      onTarget: (event) => {
        event.preventDefault()
        const data: unknown = Reflect.get(event, 'dataTransfer')
        if (data instanceof DataTransfer) data.dropEffect = 'copy'
      },
    })
    expect(over.data.dropEffect).toBe('copy')
  })

  it('外した後は触れない', () => {
    installFileDropGuard(document)()
    expect(dispatchDrag(document.body, 'drop', { hasFileItems: true }).event.defaultPrevented).toBe(false)
  })
})
