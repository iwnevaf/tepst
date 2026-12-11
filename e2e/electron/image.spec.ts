// 初版: Claude Code / Opus 5.5 / 2026-12-05 (#495)

/// <reference lib="dom" />
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { expect, test } from './fixtures'
import { readZipEntries } from './tepst-zip'

import type { ElectronApplication, Locator, Page } from '@playwright/test'

// 画像の挿入から開き直しまで（08 §2.4 のシナリオ 2、#131 の完了条件）。OS のダイアログの返答だけを差し替え、取り込み・保存・
// 読み込み・組版は製品の処理を通す。OS からの D&D・画面の写しの貼り付けは、合成したイベント（ブラウザが渡す `DataTransfer` と
// 同じ形）で確かめ、OS のファイルマネージャー・クリップボードとのやり取りは手動で確かめる（#495 の PR の一覧）。

const assetsDir = join(import.meta.dirname, '../../fixtures/assets')
/** 16×12 の PNG（ファイル名はこの中身の SHA-256） */
const pngPath = join(assetsDir, '20d31718e3eda244e797a60f6e9da45981d0c7956d9be5ca49ad81a6a9ad222c.png')
/** SVG（ファイル名はこの中身の SHA-256） */
const svgPath = join(assetsDir, '898dfe6729a5f9c0e7a9444dd57653f364ac895dcca7578bddb295fd9e3da09d.svg')

const editorSelector = '.ProseMirror[contenteditable="true"]'

/** ファイル選択の返答を差し替える。画像の選択（拡張子の絞り込みに png がある）と文書の選択・保存の先を分ける */
const answerDialogs = (
  electronApp: ElectronApplication,
  paths: { image?: string; tepst: string; pdf: string },
): Promise<void> =>
  electronApp.evaluate(({ dialog }, answer) => {
    dialog.showOpenDialog = (...args: unknown[]) => {
      const isImage = JSON.stringify(args).includes('"png"')
      const path = isImage ? answer.image : answer.tepst
      return Promise.resolve(
        path === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [path] },
      )
    }
    dialog.showSaveDialog = (...args: unknown[]) => {
      const isPdf = JSON.stringify(args).includes('"pdf"')
      return Promise.resolve({ canceled: false, filePath: isPdf ? answer.pdf : answer.tepst })
    }
  }, paths)

/** PDF を出力し、各ページの文字を返す */
const exportPdfText = async (window: Page, pdfPath: string, fileName: string): Promise<string[]> => {
  await window.getByRole('button', { name: /^(PDF に出力|Export to PDF)$/ }).click()
  await expect(window.locator('.tepst-toast__live[aria-live="polite"]')).toContainText(fileName)
  const pdf = getDocument({ data: new Uint8Array(await readFile(pdfPath)), stopAtErrors: true })
  try {
    const document = await pdf.promise
    const pages: string[] = []
    for (let index = 1; index <= document.numPages; index += 1) {
      const { items } = await (await document.getPage(index)).getTextContent()
      pages.push(items.flatMap((item) => ('str' in item ? [item.str] : [])).join(''))
    }
    return pages
  } finally {
    await pdf.destroy()
  }
}

/** 図の画像が読み込まれて見えている */
const expectImageShown = async (figure: Locator): Promise<void> => {
  await expect(figure).toHaveAttribute('data-state', 'loaded')
  const image = figure.locator('.tepst-figure__image')
  await expect(image).toHaveJSProperty('complete', true)
  await expect(image).not.toHaveJSProperty('naturalWidth', 0)
}

/** 画面の中で、`files` を持つ `DataTransfer` を作り、イベントを送る。返り値は既定の動作を止めたか */
const dispatchFiles = (
  window: Page,
  params: {
    readonly event: 'paste' | 'drop'
    readonly target: string
    readonly files: readonly { name: string; type: string; base64: string }[]
    readonly text?: string
  },
): Promise<boolean> =>
  window.evaluate(({ event, target, files, text }) => {
    const element = document.querySelector(target)
    if (element === null) throw new Error(`送り先がありません: ${target}`)
    const data = new DataTransfer()
    for (const file of files) {
      const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0))
      data.items.add(new File([bytes], file.name, { type: file.type }))
    }
    if (text !== undefined) data.setData('text/plain', text)
    let dispatched: Event
    if (event === 'paste') {
      dispatched = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    } else {
      // 本文の中ほど（最初の段落の上）に落とす
      const rect = element.getBoundingClientRect()
      dispatched = new DragEvent('drop', {
        dataTransfer: data,
        bubbles: true,
        cancelable: true,
        clientX: rect.left + Math.min(rect.width / 2, 40),
        clientY: rect.top + Math.min(rect.height / 2, 10),
      })
    }
    return !element.dispatchEvent(dispatched)
  }, params)

/**
 * 画面の中で、`files` を持つ `DataTransfer` で `dragover` を送る。本物のドラッグでは、`dragover` の既定の動作を止めると
 * ドロップを受け取る側になり、止めないとブラウザの既定の動作（ファイルへの移動）になる。既定の動作を止めたかと、
 * `DataTransfer` の `types` を返す。Chromium は、本物のドラッグの外で作った `DataTransfer` の `dropEffect` への書き込みを無視する
 * （常に `none` のまま）ので、ガードが付ける `dropEffect: none`（受け取れないカーソル）は確かめられない。手動の確認に回す
 */
const dragOverFiles = (
  window: Page,
  params: { readonly target: string; readonly files: readonly { name: string; type: string; base64: string }[] },
): Promise<{ isPrevented: boolean; types: string[] }> =>
  window.evaluate(({ target, files }) => {
    const element = document.querySelector(target)
    if (element === null) throw new Error(`送り先がありません: ${target}`)
    const data = new DataTransfer()
    for (const file of files) {
      const bytes = Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0))
      data.items.add(new File([bytes], file.name, { type: file.type }))
    }
    const rect = element.getBoundingClientRect()
    const event = new DragEvent('dragover', {
      dataTransfer: data,
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(rect.width / 2, 40),
      clientY: rect.top + Math.min(rect.height / 2, 10),
    })
    const isPrevented = !element.dispatchEvent(event)
    return { isPrevented, types: Array.from(data.types) }
  }, params)

const fileOf = async (
  path: string,
  name: string,
  type: string,
): Promise<{ name: string; type: string; base64: string }> => ({
  name,
  type,
  base64: (await readFile(path)).toString('base64'),
})

test('ファイル選択で入れた図のキャプション・幅・配置を、保存して開き直しても保つ', async ({
  electronApp,
  window,
}, testInfo) => {
  const tepstPath = testInfo.outputPath('image.tepst')
  const pdfPath = testInfo.outputPath('image.pdf')
  await answerDialogs(electronApp, { image: pngPath, tepst: tepstPath, pdf: pdfPath })

  const editor = window.locator(editorSelector)
  await editor.click()
  await window.keyboard.insertText('Tepst image')
  await window.getByRole('button', { name: /^(画像…|Image…)$/ }).click()
  const figure = editor.locator('.tepst-figure')
  await expect(figure).toHaveCount(1)
  await expectImageShown(figure)
  await expect(figure.locator('.tepst-figure__captions')).toBeHidden()

  // キャプションの無い図には番号を付けない（#505）
  const withoutCaption = await exportPdfText(window, pdfPath, 'image.pdf')
  expect(withoutCaption).toEqual(['Tepst image'])

  // 画像のクリックで編集パネルを開き、幅・配置を変えて、キャプションを足す（足すと確定する）
  await figure.locator('.tepst-figure__image').click()
  const panel = window.locator('.figure-editing-panel')
  await expect(panel).toBeVisible()
  await panel.getByRole('combobox', { name: /^(幅|Width)$/ }).press('Enter')
  await window.getByRole('option', { name: /^(本文の幅に対する割合|Percentage of text width)/ }).click()
  const percent = panel.getByRole('textbox', { name: /^(割合（%）|Percentage \(%\))$/ })
  await percent.fill('30')
  await panel.getByRole('combobox', { name: /^(配置|Alignment)$/ }).press('Enter')
  await window.getByRole('option', { name: /^(右|Right)$/ }).click()
  // PDF の出力の通知が残ったままでも、編集パネルのボタンを押せる（通知がボタンに重ならない。#545 の回帰テスト）
  await expect(window.locator('.tepst-toast__message').filter({ hasText: 'image.pdf' })).toBeVisible()
  await panel.getByRole('button', { name: /^(キャプションを追加|Add caption)$/ }).click()
  await expect(panel).toHaveCount(0)
  await window.keyboard.insertText('Tepst caption')
  await expect(figure.locator('.tepst-figure__captions')).toHaveText('Tepst caption')
  await expect(figure).toHaveAttribute('data-align', 'right')
  expect(await figure.locator('.tepst-figure__frame').evaluate((frame: HTMLElement) => frame.style.width)).toBe('30%')

  await window.getByRole('button', { name: /^(名前を付けて保存|Save as)$/i }).click()
  await expect(window.locator('.main-screen__status-bar')).toContainText('image.tepst')

  // 保存した ZIP: 画像の名前は中身の SHA-256 ＋形式の拡張子（05 §4.1）で、document.json の図がその名前を指す
  const pngBytes = await readFile(pngPath)
  const expectedAsset = `assets/${createHash('sha256').update(pngBytes).digest('hex')}.png`
  const entries = readZipEntries(await readFile(tepstPath))
  expect([...entries.keys()].filter((name) => name.startsWith('assets/'))).toEqual([expectedAsset])
  expect(entries.get(expectedAsset)?.equals(pngBytes)).toBe(true)
  const saved = JSON.parse(entries.get('document.json')?.toString('utf8') ?? 'null') as {
    body: { type: string; asset?: string; width?: string; align?: string; caption?: { text?: string }[] }[]
  }
  const savedFigures = saved.body.filter((block) => block.type === 'figure')
  expect(savedFigures).toHaveLength(1)
  expect(savedFigures[0]).toMatchObject({ asset: expectedAsset, width: '30%', align: 'right' })
  expect(savedFigures[0]?.caption?.map((inline) => inline.text ?? '').join('')).toBe('Tepst caption')

  await window.getByRole('button', { name: /^(新規|New)$/ }).click()
  await expect(figure).toHaveCount(0)

  await window.getByRole('button', { name: /^(開く|Open)$/ }).click()
  await expect(figure).toHaveCount(1)
  await expectImageShown(figure)
  await expect(figure.locator('.tepst-figure__captions')).toHaveText('Tepst caption')
  await expect(figure).toHaveAttribute('data-align', 'right')
  expect(await figure.locator('.tepst-figure__frame').evaluate((frame: HTMLElement) => frame.style.width)).toBe('30%')

  // 開き直した文書も組版でき、キャプションのある図には番号が付く
  const withCaption = await exportPdfText(window, pdfPath, 'image.pdf')
  expect(withCaption).toHaveLength(1)
  expect(withCaption[0]).toContain('Tepst image')
  expect(withCaption[0]).toMatch(/(図|Figure)\s*1.*Tepst caption/u)
})

test('画像だけの貼り付けで図が入り、文字のある貼り付けでは文字が入る', async ({ window }) => {
  const editor = window.locator(editorSelector)
  await editor.click()
  const png = await fileOf(pngPath, 'image.png', 'image/png')

  // 文字と画像を一緒に載せた貼り付け（表計算など）は、画像を採らない（04 §4.6）
  await dispatchFiles(window, { event: 'paste', target: editorSelector, files: [png], text: 'Tepst pasted' })
  await expect(editor).toContainText('Tepst pasted')
  const figure = editor.locator('.tepst-figure')
  await expect(figure).toHaveCount(0)

  // 画面の写し・ブラウザの「画像をコピー」と同じく、画像だけを載せた貼り付け
  expect(await dispatchFiles(window, { event: 'paste', target: editorSelector, files: [png] })).toBe(true)
  await expect(figure).toHaveCount(1)
  await expectImageShown(figure)
  await expect(editor).toContainText('Tepst pasted')
})

test('画像のファイルのドロップで、選んだ順に図が入り、画像でないファイルは無視する', async ({ window }) => {
  const editor = window.locator(editorSelector)
  await editor.click()
  await window.keyboard.insertText('Tepst drop')
  const png = await fileOf(pngPath, 'first.png', 'image/png')
  const svg = await fileOf(svgPath, 'second.svg', 'image/svg+xml')

  expect(await dispatchFiles(window, { event: 'drop', target: editorSelector, files: [png, svg] })).toBe(true)
  const figures = editor.locator('.tepst-figure')
  await expect(figures).toHaveCount(2)
  for (const figure of await figures.all()) await expectImageShown(figure)
  // 順序: 1 枚目が PNG（16×12）、2 枚目が SVG
  const sizes = await figures
    .locator('.tepst-figure__image')
    .evaluateAll((images: HTMLImageElement[]) => images.map((image) => image.naturalWidth))
  expect(sizes[0]).toBe(16)
  expect(sizes[1]).not.toBe(16)

  const pdf = { name: 'document.pdf', type: 'application/pdf', base64: Buffer.from('%PDF-1.7\n').toString('base64') }
  // 画像でないファイルのドラッグ: 本文の外では file-drop-guard.ts が、本文では本文（ProseMirror）が、`dragover` の既定の動作を止める
  // （`types` に `Files` があれば、`dragover` の間は `files` が空でも止める）
  expect(await dragOverFiles(window, { target: '.main-screen__status-bar', files: [pdf] })).toEqual({
    isPrevented: true,
    types: ['Files'],
  })
  expect(await dragOverFiles(window, { target: editorSelector, files: [pdf] })).toEqual({
    isPrevented: true,
    types: ['Files'],
  })
  // 画像でないファイルのドロップ: 本文でも本文の外でも、既定の動作（ファイルへの移動）を止め、図は増えない
  expect(await dispatchFiles(window, { event: 'drop', target: editorSelector, files: [pdf] })).toBe(true)
  expect(await dispatchFiles(window, { event: 'drop', target: '.main-screen__status-bar', files: [pdf] })).toBe(true)
  await expect(figures).toHaveCount(2)
})

test('ファイル選択で入れた図は、本文の下の方でも見える位置に出て、画像を読み込む', async ({
  electronApp,
  window,
}, testInfo) => {
  await answerDialogs(electronApp, {
    image: pngPath,
    tepst: testInfo.outputPath('unused.tepst'),
    pdf: testInfo.outputPath('unused.pdf'),
  })
  const editor = window.locator(editorSelector)
  await editor.click()
  // 最後の行の末尾で入れる（図は段落の後ろに入り、入れる前には見えていない位置になる）
  for (let line = 0; line < 60; line += 1) {
    if (line > 0) await window.keyboard.press('Enter')
    await window.keyboard.insertText(`Tepst line ${String(line)}`)
  }
  await window.getByRole('button', { name: /^(画像…|Image…)$/ }).click()
  const figure = editor.locator('.tepst-figure')
  await expect(figure).toHaveCount(1)
  await expect(figure).toBeInViewport()
  await expectImageShown(figure)
})
