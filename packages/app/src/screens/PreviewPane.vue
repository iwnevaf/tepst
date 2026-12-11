<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#125) -->
<script setup lang="ts">
import { TepstButton } from '@tepst/ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import type { PreviewPage } from '@tepst/app-core'

const props = defineProps<{ pages: readonly PreviewPage[] }>()
const { t } = useI18n()
const viewport = useTemplateRef<HTMLElement>('viewport')
const viewportWidth = ref(0)
const viewportHeight = ref(0)
const scrollTop = ref(0)
const zoom = ref(100)
const gap = 16
const dimensions = new WeakMap<PreviewPage, { width: number; height: number }>()
let resizeObserver: ResizeObserver | undefined

const pageSize = (page: PreviewPage): { width: number; height: number } => {
  const cached = dimensions.get(page)
  if (cached !== undefined) return cached
  const startTag = page.svg.slice(0, page.svg.indexOf('>'))
  const box = /\bviewBox="([^"]+)"/.exec(startTag)?.[1]?.trim().split(/\s+/).map(Number)
  const width = box?.[2]
  const height = box?.[3]
  // Typst の viewBox を使い、画像を挿入する前に縦横の大きさを決める。
  const size =
    width !== undefined &&
    height !== undefined &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
      ? { width, height }
      : { width: 595, height: 842 }
  dimensions.set(page, size)
  return size
}

const layout = computed(() => {
  const pages = props.pages.map((page) => ({ page, ...pageSize(page) }))
  const widest = pages.reduce((max, page) => Math.max(max, page.width), 1)
  const scale = (Math.max(1, viewportWidth.value - gap * 2) / widest) * (zoom.value / 100)
  let top = gap
  const positions = pages.map(({ page, width, height }) => {
    const position = { page, top, width: width * scale, height: height * scale }
    top += position.height + gap
    return position
  })
  return { positions, height: top, width: widest * scale + gap * 2 }
})

// ページの下端は昇順なので、表示の先頭を二分探索してから見える範囲だけをたどる。
const firstVisible = computed(() => {
  const { positions } = layout.value
  let start = 0
  let end = positions.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    const position = positions[middle]
    if (position === undefined || position.top + position.height <= scrollTop.value) start = middle + 1
    else end = middle
  }
  return start
})

const visible = computed(() => {
  if (viewportHeight.value <= 0) return []
  const { positions } = layout.value
  const bottom = scrollTop.value + viewportHeight.value
  const pages = []
  for (let index = firstVisible.value; index < positions.length; index += 1) {
    const position = positions[index]
    if (position === undefined || position.top >= bottom) break
    pages.push(position)
  }
  return pages
})

// 画面の外に出たページの URI を手放す。一方で、スクロールだけで同じ画像を再エンコードしない。
let imageSources = new Map<PreviewPage, string>()
const visibleImages = computed(() => {
  const sources = new Map<PreviewPage, string>()
  const images = visible.value.map((position) => {
    const { page } = position
    const src = imageSources.get(page) ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(page.svg)}`
    sources.set(page, src)
    return { ...position, src }
  })
  imageSources = sources
  return images
})

const currentPage = computed(() => Math.min(firstVisible.value, props.pages.length - 1))

const updateViewport = (): void => {
  const element = viewport.value
  if (element === null) return
  viewportWidth.value = element.clientWidth
  viewportHeight.value = element.clientHeight
  scrollTop.value = element.scrollTop
}

const goToPage = (index: number): void => {
  const position = layout.value.positions[index]
  if (viewport.value === null || position === undefined) return
  viewport.value.scrollTop = index === 0 ? 0 : position.top - gap / 2
  updateViewport()
}

const changeZoom = async (step: number): Promise<void> => {
  const index = currentPage.value
  zoom.value = Math.min(200, Math.max(50, zoom.value + step))
  await nextTick()
  goToPage(index)
}

onMounted(() => {
  updateViewport()
  if (viewport.value !== null && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateViewport)
    resizeObserver.observe(viewport.value)
  }
})
onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <section class="preview-pane" :aria-label="t('preview.label')">
    <div class="preview-pane__controls">
      <TepstButton :disabled="currentPage <= 0" variant="text" @click="goToPage(currentPage - 1)">
        {{ t('preview.previous') }}
      </TepstButton>
      <span>{{ t('preview.position', { page: currentPage + 1, total: pages.length }) }}</span>
      <TepstButton :disabled="currentPage >= pages.length - 1" variant="text" @click="goToPage(currentPage + 1)">
        {{ t('preview.next') }}
      </TepstButton>
      <TepstButton :disabled="zoom <= 50" variant="text" @click="changeZoom(-25)">
        {{ t('preview.zoomOut') }}
      </TepstButton>
      <span>{{ zoom }}%</span>
      <TepstButton :disabled="zoom >= 200" variant="text" @click="changeZoom(25)">
        {{ t('preview.zoomIn') }}
      </TepstButton>
    </div>
    <div ref="viewport" class="preview-pane__viewport" @scroll="updateViewport">
      <div
        class="preview-pane__pages"
        :style="{
          width: `${Math.max(viewportWidth, layout.width)}px`,
          height: `${Math.max(layout.height, (layout.positions.at(-1)?.top ?? 0) - gap / 2 + viewportHeight)}px`,
        }"
      >
        <!-- SVG を画像として読み込み、ページ内部の ID とその参照をページごとに隔離する。 -->
        <img
          v-for="{ page, top, width, height, src } in visibleImages"
          :key="page.index"
          class="preview-pane__page"
          :alt="t('preview.page', { page: page.index + 1 })"
          :src="src"
          :style="{ top: `${top}px`, width: `${width}px`, height: `${height}px` }"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.preview-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--tepst-sys-color-surface-container);
}

.preview-pane__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.125rem;
  font-size: var(--tepst-sys-typescale-body-small-size);
  border-block-end: 1px solid var(--tepst-sys-color-outline-variant);
}

.preview-pane__viewport {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.preview-pane__pages {
  position: relative;
}

.preview-pane__page {
  position: absolute;
  inset-inline: 0;
  margin-inline: auto;
  background: white;
  box-shadow: 0 1px 3px rgb(0 0 0 / 25%);
}
</style>
