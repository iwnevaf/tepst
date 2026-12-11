<!-- 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25) -->
<!--
  画面の骨格（04 §5）。上からアイコンツールバー・エディタ（任意でプレビュー）・ステータスバー。
  数式の編集中は、エディタとステータスバーの間に編集部品を出す（04 §4.4）
-->
<script setup lang="ts">
import { SELECTABLE_CLASS, TepstButton, TepstToast } from '@tepst/ui'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import AboutDialog from './AboutDialog.vue'
import CommandPalette from './CommandPalette.vue'
import DiscardDialog from './DiscardDialog.vue'
import DocumentSettingsDialog from './DocumentSettingsDialog.vue'
import DocumentSettingsMismatchDialog from './DocumentSettingsMismatchDialog.vue'
import EditorContextMenu from './EditorContextMenu.vue'
import FigureEditingPanel from './FigureEditingPanel.vue'
import { installFileDropGuard } from './file-drop-guard'
import LinkDialog from './LinkDialog.vue'
import MainMenuBar from './MainMenuBar.vue'
import MainToolbar from './MainToolbar.vue'
import MathEditingPanel from './MathEditingPanel.vue'
import PreviewPane from './PreviewPane.vue'
import RawTypstEditingPanel from './RawTypstEditingPanel.vue'
import RemoveUnusedImagesDialog from './RemoveUnusedImagesDialog.vue'
import SameNamePdfConflictDialog from './SameNamePdfConflictDialog.vue'
import SettingsDialog from './SettingsDialog.vue'
import { useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, eventToShortcut, isImeKeyboardEvent, matchesShortcut } from '../shortcut'

import type { Diagnostic } from '@tepst/app-core'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const diagnosticMessageId = useId()
const diagnosticIds = new WeakMap<Diagnostic, string>()
let nextDiagnosticId = 0
const diagnosticRows = computed(
  () =>
    state.value.typesetting.diagnostics?.map((diagnostic) => {
      // 結果が入れ替わっても、位置が同じ別の診断へボタンのフォーカスを移さない。
      const id = diagnosticIds.get(diagnostic) ?? `${diagnosticMessageId}-${String(++nextDiagnosticId)}`
      diagnosticIds.set(diagnostic, id)
      return { diagnostic, id }
    }) ?? [],
)

// エディタ（Tiptap の DOM）は AppApi が取り付ける。画面は取り付ける要素を渡すだけにする（ADR-0007）
const editorHost = useTemplateRef<HTMLElement>('editorHost')
const body = useTemplateRef<HTMLElement>('body')
const notificationArea = useTemplateRef<HTMLElement>('notificationArea')
const editorContextMenu = ref<ReturnType<typeof app.editorContextMenu>>(undefined)
const closeEditorContextMenu = (): void => {
  editorContextMenu.value = undefined
}
const openMenus = reactive(new Set<number | 'recentFiles'>())
const updateOpenMenu = (menu: number | 'recentFiles', isOpen: boolean): void => {
  if (isOpen) openMenus.add(menu)
  else openMenus.delete(menu)
}
const isMenuOpen = (): boolean => openMenus.size > 0 || editorContextMenu.value !== undefined
const hasOpenPopup = computed(() => isMenuOpen() || state.value.dialog !== null || state.value.commandPaletteOpen)

let shouldSkipMenuFocusRestore = false
let skipMenuFocusRestoreTimer: ReturnType<typeof globalThis.setTimeout> | undefined

const clearSkipMenuFocusRestore = (): void => {
  shouldSkipMenuFocusRestore = false
  if (skipMenuFocusRestoreTimer !== undefined) {
    globalThis.clearTimeout(skipMenuFocusRestoreTimer)
    skipMenuFocusRestoreTimer = undefined
  }
}

const markMenuTabLeave = (event: KeyboardEvent): void => {
  if (
    event.key === 'Tab' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !isImeKeyboardEvent(event) &&
    openMenus.size > 0 &&
    editorContextMenu.value === undefined &&
    state.value.dialog === null &&
    !state.value.commandPaletteOpen
  ) {
    clearSkipMenuFocusRestore()
    shouldSkipMenuFocusRestore = true
    skipMenuFocusRestoreTimer = globalThis.setTimeout(clearSkipMenuFocusRestore, 0)
  }
}

const restoreEditorFocus = (): void => {
  if (hasOpenPopup.value) return
  const host = editorHost.value
  const selection = host?.ownerDocument.getSelection()
  // メニューの外をダブルクリックして閉じた場合も、ステータスバーなどで作った範囲の選択を保つ。
  const anchor = selection?.anchorNode
  if (selection?.isCollapsed === false && anchor?.isConnected === true && host?.contains(anchor) !== true) return
  app.focusEditor()
}

watch(hasOpenPopup, async (isOpen) => {
  if (isOpen) {
    clearSkipMenuFocusRestore()
    return
  }
  const shouldSkip = shouldSkipMenuFocusRestore
  clearSkipMenuFocusRestore()
  if (shouldSkip) return
  // メニューの部品が起点のボタンへ戻す処理まで待つ。パレットから別のダイアログに移る場合もここで判定する。
  await nextTick()
  restoreEditorFocus()
})

const isSplit = computed(() => state.value.settings.viewMode === 'split')
let dragPointerId: number | null = null
const dragRatio = ref<number | null>(null)
const splitRatio = computed(() => dragRatio.value ?? state.value.settings.splitRatio)

const updateDrag = (event: PointerEvent): void => {
  if (dragPointerId !== event.pointerId || !(event.currentTarget instanceof HTMLElement) || body.value === null) return
  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
  const { left, right, width } = body.value.getBoundingClientRect()
  if (width === 0) return
  const isRtl = globalThis.getComputedStyle(body.value).direction === 'rtl'
  dragRatio.value = Math.min(0.8, Math.max(0.2, (isRtl ? right - event.clientX : event.clientX - left) / width))
}

const beginDrag = (event: PointerEvent): void => {
  if (dragPointerId !== null || !event.isPrimary || event.button !== 0 || !(event.currentTarget instanceof HTMLElement))
    return
  event.currentTarget.setPointerCapture(event.pointerId)
  dragPointerId = event.pointerId
  updateDrag(event)
}

const resetDrag = (): void => {
  dragPointerId = null
  dragRatio.value = null
}

const cancelDrag = (event: PointerEvent): void => {
  if (dragPointerId === event.pointerId) resetDrag()
}

const endDrag = (event: PointerEvent): void => {
  if (dragPointerId !== event.pointerId) return
  updateDrag(event)
  if (dragRatio.value !== null) void app.run('view.setSplitRatio', dragRatio.value)
  resetDrag()
}

const resizeWithKeyboard = (event: KeyboardEvent): void => {
  const isRtl = body.value !== null && globalThis.getComputedStyle(body.value).direction === 'rtl'
  const step = isRtl ? -0.05 : 0.05
  switch (event.key) {
    case 'ArrowRight':
      void app.run('view.setSplitRatio', splitRatio.value + step)
      break
    case 'ArrowLeft':
      void app.run('view.setSplitRatio', splitRatio.value - step)
      break
    case 'Home':
      void app.run('view.setSplitRatio', 0.2)
      break
    case 'End':
      void app.run('view.setSplitRatio', 0.8)
      break
    default:
      return
  }
  event.preventDefault()
}

watch(isSplit, resetDrag)
let unmountEditor: (() => void) | undefined
let uninstallFileDropGuard: (() => void) | undefined
let bodyResizeObserver: ResizeObserver | undefined
let bodyHeight = 0

// ファイル名と未保存の印をウィンドウのタイトルに出す（04 §5）
const windowTitle = computed(() => {
  const name = state.value.document.fileName ?? t('window.untitled')
  return state.value.document.isDirty ? t('window.titleDirty', { name }) : t('window.title', { name })
})

watch(
  windowTitle,
  (title) => {
    void app.run('view.setWindowTitle', title)
  },
  { immediate: true },
)

const EDITABLE_SELECTOR = '[contenteditable]:not([contenteditable="false"])'

const isInNonEditorInput = (target: Element | null): boolean => {
  if (target?.closest('dialog, [role="dialog"], input, textarea, select')) return true
  const editable = target?.closest(EDITABLE_SELECTOR)
  return editable !== null && editable !== undefined && editable !== editorHost.value?.querySelector('.ProseMirror')
}

const canDispatchAppShortcut = (event: KeyboardEvent): boolean => {
  if (hasOpenPopup.value) return false
  const target = event.target instanceof Element ? event.target : null
  return !isInNonEditorInput(target)
}

const canDispatchEditorShortcut = (event: KeyboardEvent): boolean => {
  if (hasOpenPopup.value) return false
  const target = event.target instanceof Element ? event.target : null
  const proseMirror = editorHost.value?.querySelector('.ProseMirror')
  if (proseMirror === null || proseMirror === undefined || target === null || !proseMirror.contains(target)) {
    return false
  }
  if (target.closest('dialog, [role="dialog"], input, textarea, select')) return false
  return target.closest(EDITABLE_SELECTOR) === proseMirror
}

const canOpenEditorContextMenu = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('.ProseMirror') === editorHost.value?.querySelector('.ProseMirror') &&
  !isInNonEditorInput(target) &&
  openMenus.size === 0 &&
  state.value.dialog === null &&
  !state.value.commandPaletteOpen &&
  state.value.mathEditing === null &&
  state.value.rawTypstEditing === null &&
  state.value.figureEditing === null &&
  !app.isEditorComposing()

const retainEditorContextSelection = (event: MouseEvent): void => {
  const isMenuButton = event.button === 2 || (event.button === 0 && event.ctrlKey && detectShortcutStyle() === 'mac')
  // 右ボタンを押した時点でブラウザが選択を変えないようにする。対象の選択は contextmenu の時点で決める。
  if (isMenuButton && canOpenEditorContextMenu(event.target)) event.preventDefault()
}

const openEditorContextMenu = (event: MouseEvent): void => {
  if (event.defaultPrevented || !canOpenEditorContextMenu(event.target)) return
  const menu = app.editorContextMenu({ left: event.clientX, top: event.clientY })
  if (menu === undefined) return
  event.preventDefault()
  editorContextMenu.value = menu
}

const isContextMenuKey = (event: KeyboardEvent): boolean =>
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  ((event.key === 'ContextMenu' && !event.shiftKey) || (event.key === 'F10' && event.shiftKey))

const runShortcut = (event: KeyboardEvent): void => {
  // IME の確定や他のショートカットには割り込まない。
  if (event.defaultPrevented || isImeKeyboardEvent(event)) return

  // メニューを表示する途中でまだ本文にフォーカスがあるときも閉じられるようにする。
  if (event.key === 'Escape' && editorContextMenu.value !== undefined) {
    event.preventDefault()
    closeEditorContextMenu()
    return
  }

  if (isContextMenuKey(event) && canOpenEditorContextMenu(event.target)) {
    event.preventDefault()
    if (!event.repeat) editorContextMenu.value = app.editorContextMenu()
    return
  }

  if (event.key === 'F8' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    if (
      event.repeat ||
      hasOpenPopup.value ||
      state.value.mathEditing !== null ||
      state.value.rawTypstEditing !== null ||
      state.value.figureEditing !== null
    )
      return
    const button = notificationArea.value?.querySelector('button')
    if (button === undefined || button === null) return
    event.preventDefault()
    button.focus()
    return
  }

  const style = detectShortcutStyle()
  const pressed = eventToShortcut(event, style)
  if (pressed === undefined) return

  const binding = app.shortcuts.find(
    (entry) => entry.scope !== 'editor-native' && matchesShortcut(entry, pressed, style),
  )
  if (binding === undefined) return

  const info = app.describe(binding.actionId)
  if (binding.scope === 'global') {
    const canRunGlobal = !isMenuOpen() && info.canRun
    if (canRunGlobal || (event.repeat && state.value.commandPaletteOpen)) {
      event.preventDefault()
      if (!event.repeat && canRunGlobal) void app.run(binding.actionId)
    }
    return
  }

  const canDispatch = binding.scope === 'app' ? canDispatchAppShortcut(event) : canDispatchEditorShortcut(event)
  if (canDispatch || binding.shouldSuppressDefault) event.preventDefault()
  if (canDispatch && (binding.allowRepeat || !event.repeat) && info.canRun) {
    void app.run(binding.actionId)
  }
}

const retainFocusDuringComposition = (event: PointerEvent): void => {
  if (event.button !== 0 || hasOpenPopup.value || !app.isEditorComposing()) return
  const host = editorHost.value
  const target = event.target
  if (host?.contains(host.ownerDocument.activeElement) !== true || !(target instanceof Node)) return
  if (target === host || !host.contains(target)) {
    // 無効なボタンからは mousedown が届かないこともあるので、フォーカス移動を pointerdown で止める。
    event.preventDefault()
  }
}

const preventToolbarClickDuringComposition = (event: MouseEvent): void => {
  const host = editorHost.value
  if (!app.isEditorComposing() || host?.contains(host.ownerDocument.activeElement) !== true) return
  // pointerdown を止めても click は届き、メニューやダイアログが変換中の本文からフォーカスを移せる。
  event.preventDefault()
  event.stopPropagation()
}

const focusEditorAfterClick = (event: MouseEvent): void => {
  const target = event.target
  if (event.button !== 0 || !(target instanceof Element)) return
  if (target !== editorHost.value && editorHost.value?.contains(target) === true) return
  if (notificationArea.value?.contains(target) === true && target.closest('button') !== null) return
  restoreEditorFocus()
}

/**
 * 数式・RawTypst・図の編集中に本文へフォーカスが移ったら、編集を確定して閉じる（LyX と同じく、外へ出たら確定。04 §4.1・§4.4）。
 * 図の幅に誤りがあるときは確定できないので、パネルを開いたまま残す（04 §4.3.1）。
 * 本文での操作（ブロックの削除・本文のキーでの Undo）は Action を通らず、編集中の値を捨てて閉じるので、その前に確定しておく。
 * 本文の別の式や RawTypst ブロックをクリックしたときも、ここで確定してから、editor-core の通知で次の編集を開く
 */
const handleEditorFocusIn = (): void => {
  if (state.value.mathEditing !== null) void app.run('math.commit', 'editor-focus')
  if (state.value.rawTypstEditing !== null) void app.run('rawTypst.commit')
  if (state.value.figureEditing !== null) void app.run('figure.commit')
}

/**
 * 編集中の式や RawTypst ブロックが編集部品に隠れないよう、本文をスクロールして見せる。
 */
const revealEditingTarget = (): void => {
  if (state.value.mathEditing === null && state.value.rawTypstEditing === null && state.value.figureEditing === null)
    return
  const selected = editorHost.value?.querySelector('.ProseMirror-selectednode')
  if (selected instanceof HTMLElement) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

watch(
  () => state.value.mathEditing?.target ?? state.value.rawTypstEditing?.target ?? state.value.figureEditing?.target,
  async (target) => {
    if (target === undefined) return
    await nextTick()
    revealEditingTarget()
  },
)

onMounted(() => {
  globalThis.document.addEventListener('keydown', markMenuTabLeave, true)
  globalThis.document.addEventListener('keydown', runShortcut)
  // 本文の外へのファイルのドロップで、画面がファイルへ移動しないようにする（#493）
  uninstallFileDropGuard = installFileDropGuard(globalThis.document)

  if (editorHost.value !== null) {
    unmountEditor = app.mountEditor(editorHost.value, isMenuOpen)
  }
  // 編集部品の高さが伸びる・ウィンドウが縮むと本文の見える範囲が狭まるので、対象を見せ直す。
  // 広がったときは隠れないので動かさない（ユーザーが本文をスクロールして読んでいる位置を、むやみに引き戻さない）
  const bodyElement = body.value
  if (bodyElement !== null && typeof ResizeObserver !== 'undefined') {
    bodyHeight = bodyElement.clientHeight
    bodyResizeObserver = new ResizeObserver(() => {
      const height = bodyElement.clientHeight
      if (height < bodyHeight) revealEditingTarget()
      bodyHeight = height
    })
    bodyResizeObserver.observe(bodyElement)
  }
})
onBeforeUnmount(() => {
  globalThis.document.removeEventListener('keydown', markMenuTabLeave, true)
  globalThis.document.removeEventListener('keydown', runShortcut)
  uninstallFileDropGuard?.()
  clearSkipMenuFocusRestore()
  bodyResizeObserver?.disconnect()
  unmountEditor?.()
})

// ステータスバーは最後の組版結果を表示し、未取得と古い値を区別する（04 §5）
const typesettingMessage = computed(() => {
  const result = state.value.typesetting
  const unknown = t('status.typesetting.unknown')
  const diagnostics = result.diagnostics
  return [
    t('status.typesetting.pages', { count: result.pageCount ?? unknown }),
    diagnostics === null
      ? t('status.typesetting.diagnosticsUnknown')
      : t('status.typesetting.diagnostics', {
          errors: diagnostics.filter((d) => d.severity === 'error').length,
          warnings: diagnostics.filter((d) => d.severity === 'warning').length,
        }),
    t('status.typesetting.elapsed', { time: result.elapsedMs ?? unknown }),
    result.isStale ? t('status.typesetting.stale') : '',
    result.isRunning ? t('status.typesetting.running') : '',
    result.errorCode === null ? '' : t(`error.${result.errorCode}`),
  ]
    .filter(Boolean)
    .join(' · ')
})

const pdfExportMessage = computed(() => {
  const { pdfExport } = state.value
  switch (pdfExport.status) {
    case 'idle':
      return ''
    case 'running':
      return t('status.pdfExport.running')
    case 'succeeded':
      return ''
    case 'failed':
      return pdfExport.errorCode === 'COMPILE' ? t('error.COMPILE') : ''
  }
})

const fileMessage = computed(() => {
  const operation = state.value.fileOperation
  switch (operation.status) {
    case 'idle':
      return ''
    case 'running':
      return t('status.file.running')
    case 'saved':
      return t('status.file.saved', { fileName: operation.fileName })
    case 'failed':
      return ''
  }
})

/** 操作の失敗の文言。保存の IO と、画像の挿入の形式・上限の誤りは、専用の文言にする */
const operationFailedText = ({
  operation,
  errorCode,
}: Extract<(typeof state.value.notifications)[number], { kind: 'operationFailed' }>): string => {
  if (errorCode === 'IO' && (operation === 'save' || operation === 'saveAs')) return t(`notification.${operation}Io`)
  // 取り込めない画像（形式・拡張子と中身の不一致・1 枚と合計の上限。PlatformApi.pickImage）。文書の誤りではないので、一般の文言（文書の内容が正しくない）にしない
  if (errorCode === 'INVALID_DOCUMENT' && operation === 'insertImage') return t('notification.insertImageInvalid')
  return t('notification.operationFailed', {
    operation: t(`notification.operation.${operation}`),
    error: t(`error.${errorCode}`),
  })
}

const toastMessages = computed(() =>
  state.value.notifications.map((notification) => {
    const { id, severity } = notification
    switch (notification.kind) {
      case 'pdfSaved':
        return { id, severity, text: t('notification.pdfSaved', { fileName: notification.fileName }) }
      case 'appUpdateAvailable':
        return { id, severity, text: t('notification.appUpdateAvailable', { version: notification.version }) }
      case 'sandboxDisabled':
        return { id, severity, text: t('notification.sandboxDisabled') }
      case 'externalTool':
        return { id, severity, text: t('notification.externalTool') }
      case 'tableInCell':
        return { id, severity, text: t('notification.tableInCell') }
      case 'tableRepairTooLarge':
        return { id, severity, text: t('notification.tableRepairTooLarge') }
      case 'unusedImagesRemoved':
        return { id, severity, text: t('notification.unusedImagesRemoved', { count: notification.count }) }
      case 'noUnusedImages':
        return { id, severity, text: t('notification.noUnusedImages') }
      case 'unusedImagesNotChecked':
        return { id, severity, text: t('notification.unusedImagesNotChecked') }
      case 'unusedImagesChanged':
        return { id, severity, text: t('notification.unusedImagesChanged') }
      case 'unusedImagesKept':
        return { id, severity, text: t('notification.unusedImagesKept') }
      case 'sameNamePdfNotWritten':
        return { id, severity, text: t('notification.sameNamePdfNotWritten', { fileName: notification.fileName }) }
      case 'notImplemented':
        return { id, severity, text: t('notification.notImplemented', { label: notification.label }) }
      case 'devMessage':
        // 開発版だけの通知（#322）。開発者向けの文言なので翻訳しない
        return { id, severity, text: notification.text }
      case 'operationFailed':
        return { id, severity, text: operationFailedText(notification) }
    }
  }),
)
</script>

<template>
  <div class="main-screen" @pointerdown.capture="retainFocusDuringComposition" @click="focusEditorAfterClick">
    <header class="main-screen__toolbar" @click.capture="preventToolbarClickDuringComposition">
      <MainMenuBar v-if="app.showsInScreenMenu" @open-change="updateOpenMenu" />
      <MainToolbar @menu-open-change="updateOpenMenu('recentFiles', $event)" />
    </header>
    <main
      ref="body"
      class="main-screen__body"
      :style="
        isSplit ? { gridTemplateColumns: `minmax(0, ${splitRatio}fr) auto minmax(0, ${1 - splitRatio}fr)` } : undefined
      "
      @scroll.capture="closeEditorContextMenu"
    >
      <div id="main-editor-pane" class="main-screen__editor-pane">
        <div
          ref="editorHost"
          class="main-screen__editor"
          :class="{
            'main-screen__editor--math-editing': state.mathEditing !== null,
            'main-screen__editor--raw-typst-editing': state.rawTypstEditing !== null,
            'main-screen__editor--figure-editing': state.figureEditing !== null,
          }"
          :style="{ fontSize: `${state.settings.editorZoom}%` }"
          @focusin="handleEditorFocusIn"
          @mousedown.capture="retainEditorContextSelection"
          @contextmenu="openEditorContextMenu"
        />
        <EditorContextMenu :menu="editorContextMenu ?? null" @close="closeEditorContextMenu" />
      </div>
      <div
        v-if="isSplit"
        class="main-screen__separator"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-controls="main-editor-pane"
        :aria-label="t('menu.view.setSplitRatio')"
        :aria-valuenow="Math.round(splitRatio * 100)"
        :aria-valuemin="20"
        :aria-valuemax="80"
        @pointerdown="beginDrag"
        @pointermove="updateDrag"
        @pointerup="endDrag"
        @pointercancel="cancelDrag"
        @lostpointercapture="cancelDrag"
        @keydown="resizeWithKeyboard"
      />
      <PreviewPane v-if="isSplit" :pages="state.previewPages" />
    </main>
    <!-- 通知は、この中の一番上（編集パネルがあればその上）に出す（04 §5.1。#545） -->
    <div class="main-screen__bottom">
      <MathEditingPanel />
      <RawTypstEditingPanel />
      <FigureEditingPanel />
      <footer class="main-screen__status-bar" :class="SELECTABLE_CLASS">
        <ul v-if="diagnosticRows.length > 0" class="main-screen__diagnostics">
          <li v-for="{ diagnostic, id } in diagnosticRows" :key="id">
            <span :id="id">
              {{ t(`status.typesetting.${diagnostic.severity}`) }}: {{ diagnostic.message }}
              <span v-for="(hint, hintIndex) in diagnostic.hints" :key="hintIndex"> — {{ hint }}</span>
            </span>
            <span
              v-if="app.canOpenTypesettingDiagnostic(diagnostic)"
              class="main-screen__diagnostic-action"
              @click.stop
            >
              <TepstButton
                inline
                variant="text"
                :described-by="id"
                @click="app.run('rawTypst.openDiagnostic', diagnostic)"
              >
                {{ t('menu.rawTypst.openDiagnostic') }}
              </TepstButton>
            </span>
          </li>
        </ul>
        <ul v-if="state.pdfDiagnostics?.length" class="main-screen__diagnostics">
          <li v-for="(diagnostic, index) in state.pdfDiagnostics" :key="index">
            {{ t('status.typesetting.pdf') }} — {{ t(`status.typesetting.${diagnostic.severity}`) }}:
            {{ diagnostic.message }}
          </li>
        </ul>
        <p class="main-screen__status" role="status">{{ pdfExportMessage }}</p>
        <p class="main-screen__status main-screen__typesetting" role="status">{{ typesettingMessage }}</p>
        <p v-if="fileMessage" class="main-screen__status" role="status">{{ fileMessage }}</p>
        <div ref="notificationArea" role="group" :aria-label="t('notification.title')" aria-keyshortcuts="F8">
          <TepstToast
            :messages="toastMessages"
            :dismiss-label="(text) => t('notification.dismissMessage', { text })"
            @dismiss="app.run('notification.dismiss', $event)"
            @restore-focus="app.focusEditor"
          />
        </div>
      </footer>
    </div>
    <CommandPalette />
    <LinkDialog />
    <DiscardDialog />
    <RemoveUnusedImagesDialog />
    <SameNamePdfConflictDialog />
    <DocumentSettingsDialog />
    <DocumentSettingsMismatchDialog />
    <SettingsDialog />
    <AboutDialog />
  </div>
</template>

<style scoped>
.main-screen {
  display: flex;
  flex-direction: column;
  height: 100vh;
  color: var(--tepst-sys-color-on-surface);
  background-color: var(--tepst-sys-color-surface);
}

.main-screen__toolbar {
  flex: none;
}

/* エディタとプレビューは別々にスクロールする。 */
.main-screen__body {
  display: grid;
  flex: 1 1 auto;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  min-height: 0;
}

.main-screen__editor-pane {
  container-type: inline-size;
  overflow: auto;
}

.main-screen__separator {
  width: 0.5rem;
  touch-action: none;
  cursor: col-resize;
  background-color: var(--tepst-sys-color-surface-container);
  border-inline: 1px solid var(--tepst-sys-color-outline-variant);
}

.main-screen__separator:hover,
.main-screen__separator:focus-visible {
  border-color: var(--tepst-sys-color-primary);
}

.main-screen__editor {
  position: relative;
  box-sizing: border-box;
  max-width: 48rem;
  min-height: 100%;
  padding: 1.5rem;
  margin: 0 auto;
}

.main-screen__editor :deep(.ProseMirror) {
  min-height: 100%;
  outline: none;
}

/* 別行数式の前後では、補助のキャレットが表示されている間だけブラウザのキャレットを隠す。 */
.main-screen__editor:has(> :deep(.tepst-math-caret:not([hidden]))) :deep(.ProseMirror-focused) {
  caret-color: transparent;
}

.main-screen__editor :deep(.tepst-math-caret) {
  position: absolute;
  width: 1px;
  pointer-events: none;
  background-color: currentcolor;
}

/* 本文のフォーカスが外れたときも選択範囲は保ち、ハイライトだけを消す。 */
.main-screen__editor :deep(.ProseMirror::selection),
.main-screen__editor :deep(.ProseMirror ::selection) {
  color: currentcolor;
  background-color: transparent;
}

.main-screen__editor :deep(.ProseMirror-focused:not(.ProseMirror-hideselection)::selection),
.main-screen__editor :deep(.ProseMirror-focused:not(.ProseMirror-hideselection) ::selection) {
  color: var(--tepst-sys-selection-foreground);
  background-color: var(--tepst-sys-selection-background);
}

.main-screen__editor :deep(.ProseMirror-selectednode),
.main-screen__editor :deep(.tepst-math--range-selected) {
  outline: 2px dashed var(--tepst-sys-selection-outline-inactive);
  outline-offset: 1px;
}

.main-screen__editor :deep(.ProseMirror-focused .ProseMirror-selectednode),
.main-screen__editor :deep(.ProseMirror-focused .tepst-math--range-selected),
.main-screen__editor--math-editing :deep(.tepst-math.ProseMirror-selectednode),
.main-screen__editor--raw-typst-editing :deep(.tepst-raw-typst.ProseMirror-selectednode) {
  outline-color: var(--tepst-sys-selection-outline);
  outline-style: solid;
}

/*
 * カーソルがある段落の範囲（04 §5.6。#378）。本文にフォーカスがある間と、数式の編集パネルを操作している間だけ薄く色を付ける
 * （選択した式の枠と同じ）。別行数式とその前後の文が同じ段落なら一続きに、段落が切り替われば別の範囲に見える。
 * 余白は変えず（レイアウトを動かさない）、背景だけを左右に少し広げる。
 */
.main-screen__editor :deep(.ProseMirror-focused .tepst-current-paragraph),
.main-screen__editor--math-editing :deep(.tepst-current-paragraph) {
  background-color: var(--tepst-sys-current-paragraph-background);
  border-radius: var(--tepst-sys-shape-corner-extra-small);
  box-shadow:
    -0.25rem 0 0 var(--tepst-sys-current-paragraph-background),
    0.25rem 0 0 var(--tepst-sys-current-paragraph-background);
}

/* 表（04 §4.7.2）。中央に揃え、セルの文字の揃えは変えない。長い語や URL も折り返して、本文の幅に収める。 */
.main-screen__editor :deep(.ProseMirror table) {
  margin-block: 1em;
  margin-inline: auto;
  overflow-wrap: anywhere;
  border-collapse: collapse;
}

.main-screen__editor :deep(.ProseMirror td) {
  min-width: 4em;
  padding: 0.375em 0.5em;
  vertical-align: top;
  border: var(--tepst-sys-table-border-width) solid var(--tepst-sys-table-border-color);
}

/* 見出しのセル。組版（03 §2.6）と同じく太字にする。背景の色は保留（04 §4.7.2） */
.main-screen__editor :deep(.tepst-table-cell--header) {
  font-weight: bold;
}

/* 組版の出力ではないソースの表示は太字にしない（数式の右の句読点は本文の字なので太字のまま）。 */
.main-screen__editor :deep(.tepst-table-cell--header .tepst-math__content),
.main-screen__editor :deep(.tepst-table-cell--header .tepst-raw-typst) {
  font-weight: normal;
}

/* セルの端では、段落などの前後の空きを余白に重ねない。 */
.main-screen__editor :deep(.ProseMirror td > :first-child) {
  margin-block-start: 0;
}

.main-screen__editor :deep(.ProseMirror td > :last-child) {
  margin-block-end: 0;
}

/*
 * セルの中の別行数式は、式の幅を列の最小の幅にして、隣の長い文章に押されて切れないようにする。
 * 本文の幅から 10rem（ほかの列の分）を引いた幅を超える式だけを、式の中で横にスクロールさせ、表が本文の幅に収まるようにする。
 * 100cqi はエディタのペインの幅で、48rem と 3rem は .main-screen__editor の最大の幅と左右の余白。
 */
.main-screen__editor :deep(.ProseMirror td .tepst-math--display) {
  display: inline-grid;
  grid-template-columns: minmax(min-content, max-content);
  grid-auto-flow: column;
  align-items: last baseline;
  justify-content: center;
}

.main-screen__editor :deep(.ProseMirror td .tepst-math--display > .tepst-math__content) {
  max-width: max(8rem, min(100cqi, 48rem) - 3rem - 10rem);
  overflow: auto hidden;
}

/*
 * セルの範囲の選択（04 §4.7.2・§4.7.7）。ブラウザの選択は隠れる（ProseMirror-hideselection）ので、選んだセルを塗る。
 * 本文の選択と同じく、フォーカスが外れたら塗らずに枠だけにする。枠は罫線と見分けられるように、罫線から離して内側に描く。
 */
.main-screen__editor :deep(.tepst-table-cell--selected) {
  outline: 2px dashed var(--tepst-sys-selection-outline-inactive);
  outline-offset: calc(-2px - var(--tepst-sys-table-border-width));
}

.main-screen__editor :deep(.ProseMirror-focused .tepst-table-cell--selected) {
  color: var(--tepst-sys-selection-foreground);
  background-color: var(--tepst-sys-selection-background);
  outline: none;
}

/* 表題。組版（Typst の title 要素と中央揃え。03 §2.9）の大きさ・太さ・空きに合わせる */
.main-screen__editor :deep(.tepst-title) {
  margin-block: 1.125em 0.75em;
  font-size: 1.7em;
  font-weight: bold;
  line-height: 1.3;
  text-align: center;
}

.main-screen__editor :deep(.tepst-raw-typst) {
  display: grid;
  gap: 0.25rem;
  padding: 0.5rem 0.75rem;
  margin-block: 0.5rem;
  background-color: var(--tepst-sys-color-surface-container-low);
  border: 1px solid var(--tepst-sys-color-outline-variant);
  border-radius: 0.375rem;
}

.main-screen__editor :deep(.tepst-raw-typst__badge) {
  font-size: var(--tepst-sys-typescale-label-small-size);
  line-height: var(--tepst-sys-typescale-label-small-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
  user-select: none;
}

.main-screen__editor :deep(.tepst-raw-typst__source) {
  margin: 0;
  font-family: monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.main-screen__editor :deep(.tepst-raw-typst--empty .tepst-raw-typst__source) {
  min-block-size: 1.25em;
}

/*
 * 図（04 §4.3.1・§5.1。#492）。幅と配置は NodeView が枠（.tepst-figure__frame）の style に書く。
 * 選択の枠は、本文の幅いっぱいの figure ではなく、画像の枠に描く（色と線は共通の選択の枠と同じ）
 */
.main-screen__editor :deep(.tepst-figure) {
  margin-block: 0.75rem;
  margin-inline: 0;
}

.main-screen__editor :deep(.tepst-figure__frame) {
  box-sizing: border-box;
}

.main-screen__editor :deep(.tepst-figure__image) {
  block-size: auto;
}

.main-screen__editor :deep(.tepst-figure__placeholder) {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  min-block-size: 6rem;
  padding: 0.5rem;
  font-size: var(--tepst-sys-typescale-label-small-size);
  line-height: var(--tepst-sys-typescale-label-small-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
  text-align: center;
  user-select: none;
  background-color: var(--tepst-sys-color-surface-container-low);
  border: 1px dashed var(--tepst-sys-color-outline-variant);
  border-radius: 0.375rem;
}

/* display を指定したので、hidden 属性が効くように戻す */
.main-screen__editor :deep(.tepst-figure__placeholder[hidden]) {
  display: none;
}

.main-screen__editor :deep(.tepst-figure__captions) {
  margin-block-start: 0.375rem;
}

.main-screen__editor :deep(.tepst-figure__caption) {
  margin: 0;
}

.main-screen__editor :deep(.ProseMirror .tepst-figure.ProseMirror-selectednode) {
  outline: none;
}

.main-screen__editor :deep(.ProseMirror .tepst-figure.ProseMirror-selectednode > .tepst-figure__frame) {
  outline: 2px dashed var(--tepst-sys-selection-outline-inactive);
  outline-offset: 1px;
}

/* 本文にフォーカスがあるときと、編集パネルで編集している図（本文のフォーカスが外れている）は、選択の枠を実線にする */
.main-screen__editor :deep(.ProseMirror-focused .tepst-figure.ProseMirror-selectednode > .tepst-figure__frame),
.main-screen__editor--figure-editing :deep(.ProseMirror .tepst-figure.ProseMirror-selectednode > .tepst-figure__frame) {
  outline-color: var(--tepst-sys-selection-outline);
  outline-style: solid;
}

/* ProseMirror がリスト項目用に作る別の枠を消し、選択枠を共通にする。 */
.main-screen__editor :deep(li.ProseMirror-selectednode::after) {
  content: none;
}

.main-screen__editor :deep(.tepst-math) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.main-screen__editor :deep(.tepst-math--display) {
  display: inline-block;
  box-sizing: border-box;
  width: 100%;
  min-height: 1em;
  padding: 2px;
  overflow-x: auto;
  text-align: center;
}

/* 誤りの印は式の表示だけに付け、右端に描いた句読点（.tepst-math__punctuation）には付けない。 */
.main-screen__editor :deep(.tepst-math--failed > .tepst-math__content) {
  color: var(--tepst-sys-color-error);
  text-decoration: underline wavy;
}

.main-screen__editor :deep(.tepst-math--failed > .tepst-math__content::after) {
  padding-inline-start: 0.25em;
  content: '⚠';
}

/*
 * 別行数式の直後の句読点（04 §4.4・試作 S9）。本文の字は大きさを 0 にして隠し、同じ字を数式の右端に描く。
 * 本文の字は残るので、キャレット・選択・コピーは本文の字で行う。
 */
.main-screen__editor :deep(.tepst-math-punctuation--hidden) {
  font-size: 0;
  color: transparent;
}

.main-screen__editor :deep(.tepst-math__punctuation) {
  cursor: text;
}

.main-screen__editor :deep(.tepst-math--punctuation-selected .tepst-math__punctuation) {
  color: var(--tepst-sys-selection-foreground);
  background-color: var(--tepst-sys-selection-background);
}

.main-screen__editor :deep(.tepst-math__image) {
  filter: var(--tepst-sys-math-image-filter);
}

/*
 * 段落末の記号は、本文の DOM を増やさないように疑似要素で描く。キャレットの前後に要素を置くと、
 * 段落末のキャレットがその後ろに入り、日本語入力の変換が途切れる（#468）。
 * 記号は幅を持たず、position: relative は記号を本文と一緒にスクロールさせるために要る。
 */
.main-screen__editor :deep(.tepst-editing-mark--break),
.main-screen__editor :deep(.tepst-editing-paragraph),
.main-screen__editor :deep(.tepst-math--inline.tepst-editing-math--paragraph-end),
.main-screen__editor :deep(.tepst-editing-atom--paragraph-end) {
  position: relative;
}

.main-screen__editor :deep(.tepst-editing-mark--break::before),
.main-screen__editor :deep(.tepst-editing-paragraph--empty::before),
.main-screen__editor :deep(.tepst-editing-paragraph--text::after),
.main-screen__editor :deep(.tepst-editing-paragraph--break::after),
.main-screen__editor :deep(.tepst-editing-math--paragraph-end::after),
.main-screen__editor :deep(.tepst-editing-atom--paragraph-end::after) {
  position: absolute;
  font-weight: normal;
  color: var(--tepst-sys-editing-mark-color);
  pointer-events: none;
  user-select: none;
}

/* 箱が無いと、空行で End キーが次の行の末尾へ飛ぶ（#468）。 */
.main-screen__editor :deep(.tepst-editing-mark--break) {
  display: inline-block;
  inline-size: 0;
  block-size: 1em;
  line-height: 1;
  vertical-align: text-bottom;
}

.main-screen__editor :deep(.tepst-editing-mark--break::before) {
  content: '↵' / '';
}

.main-screen__editor :deep(.tepst-editing-paragraph--empty::before),
.main-screen__editor :deep(.tepst-editing-paragraph--text::after),
.main-screen__editor :deep(.tepst-editing-paragraph--break::after),
.main-screen__editor :deep(.tepst-editing-math--paragraph-end::after),
.main-screen__editor :deep(.tepst-editing-atom--paragraph-end::after) {
  margin-inline-start: 0.15em;
  content: '¶' / '';
}

/* 段落末の改行の後の行には文字が無く、::after はさらに次の行の位置になるので、1 行戻す。 */
.main-screen__editor :deep(.tepst-editing-paragraph--break::after) {
  margin-block-start: -1lh;
}

/* 別行数式の記号は、横スクロールの幅に含める。 */
.main-screen__editor :deep(.tepst-math--display.tepst-editing-math--paragraph-end::after) {
  position: static;
}

.main-screen__editor :deep(.tepst-editing-math > .tepst-math__content) {
  display: inline-block;
  min-inline-size: 0.25em;
  min-block-size: 0.75em;

  /*
   * 枠にも場所を取らせて、隣の文字・句読点や上下の行の数式と重ならないようにする。
   * 行送りから枠の分を引き、低い式では行の高さが変わらないようにする。
   */
  box-sizing: content-box;
  line-height: calc(1lh - 2 * var(--tepst-sys-editing-mark-frame-width));
  border: var(--tepst-sys-editing-mark-frame-width) solid var(--tepst-sys-editing-mark-color);
}

.main-screen__editor :deep(.tepst-math--empty > .tepst-math__content) {
  display: inline-block;
  min-inline-size: 0.75em;
  min-block-size: 0.75em;
}

.main-screen__editor :deep(.tepst-math--empty:not(.tepst-editing-math) > .tepst-math__content) {
  box-shadow: inset 0 0 0 1px var(--tepst-sys-editing-mark-color);
}

/*
 * 数式・句読点・段落記号を同じ行に並べ、句読点と記号も横スクロールの幅に含める。
 * 本文の幅より広い式の画像でも、句読点を次の行へ送らない（#638。画像の枠を inline-block にしないと、Chromium は画像の後ろで
 * 折り返す）。式のソースの表示（組版の前・失敗）は折り返し、句読点はその最後の行に続ける。
 */
.main-screen__editor :deep(.tepst-math--display) {
  white-space: nowrap;
}

.main-screen__editor :deep(.tepst-math--display > .tepst-math__content) {
  white-space: pre-wrap;
}

.main-screen__editor :deep(.tepst-math--display > .tepst-math__content:has(> .tepst-math__image)) {
  display: inline-block;
}

/*
 * 編集パネルとステータスバーをまとめ、通知（TepstToast）の位置の基準にする。
 * 通知はこの上端より上に出るので、編集パネルのボタンに重ならない（#545）。
 * ステータスバーなど、この中で通知を囲む要素に position を付けると基準が替わり、重なりが再発する。
 */
.main-screen__bottom {
  position: relative;
  flex: none;
}

.main-screen__status-bar {
  padding: 0.25rem 1rem;
  font-size: var(--tepst-sys-typescale-body-small-size);
  line-height: var(--tepst-sys-typescale-body-small-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
  background-color: var(--tepst-sys-color-surface-container);
  border-block-start: 1px solid var(--tepst-sys-color-outline-variant);
}

.main-screen__diagnostics {
  max-height: 6rem;
  padding-inline-start: 1.5rem;
  margin: 0;
  overflow: auto;
}

.main-screen__diagnostic-action {
  margin-inline-start: 0.5em;
}

/* 文言が無いときも高さを保つ */
.main-screen__status {
  min-height: var(--tepst-sys-typescale-body-small-line-height);
  margin: 0;
}
</style>
