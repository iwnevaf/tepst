<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298) -->
<script setup lang="ts">
import { useId } from 'vue'
import { VList, VListItem } from 'vuetify/components/VList'

import TepstButton from './TepstButton.vue'
import TepstMenuPopup from './TepstMenuPopup.vue'

import type { TepstToolbarMenuEmits, TepstToolbarMenuProps } from './tepst-toolbar-menu'

defineOptions({ inheritAttrs: false })

const props = defineProps<TepstToolbarMenuProps>()
const emit = defineEmits<TepstToolbarMenuEmits>()
const buttonId = useId()
</script>

<template>
  <TepstButton
    :id="buttonId"
    toolbar
    variant="text"
    :icon="{ name: props.icon, label: props.label }"
    :disabled="props.disabled"
  />
  <TepstMenuPopup :activator="`#${buttonId}`" :disabled="props.disabled" @open-change="emit('openChange', $event)">
    <VList :aria-label="props.label" density="compact" role="menu">
      <VListItem
        v-for="item in props.items"
        :key="item.id"
        role="menuitem"
        :title="item.label"
        @click="emit('select', item.id)"
      />
    </VList>
  </TepstMenuPopup>
</template>
