<script setup lang="ts">
import { computed, useTemplateRef, watchEffect } from 'vue'

import { anim, isAnimTab } from '@/app/threads/mock/anim'
import { dockIds, mockUI, type DockDropZone } from '@/app/threads/mock/store'

/**
 * While a floating window is dragged over the right panel, shows where it would dock: the whole
 * panel as a tab, or the upper or lower part as a split. Writes the zone back for the drop.
 */
const root = useTemplateRef<HTMLElement>('root')

const zone = computed<DockDropZone | null>(() => {
  const drag = mockUI.windowDrag
  const el = root.value
  if (!drag || !el) return null
  const rect = el.getBoundingClientRect()
  const inside =
    drag.clientX >= rect.left &&
    drag.clientX <= rect.right &&
    drag.clientY >= rect.top &&
    drag.clientY <= rect.bottom
  if (!inside) return null
  // A console drops into the animations dock, a chat into the chats'.
  const dock = isAnimTab(drag.threadId) ? anim.dock : mockUI.dock
  const others = dockIds(dock).filter((id) => id !== drag.threadId)
  if (others.length === 0) return 'center'
  const y = (drag.clientY - rect.top) / rect.height
  if (y < 0.25) return 'top'
  if (y > 0.75) return 'bottom'
  return 'center'
})

watchEffect(() => {
  mockUI.dockDropZone = zone.value
})
</script>

<template>
  <div ref="root" class="pointer-events-none absolute inset-0 z-40">
    <div
      v-if="zone"
      class="absolute inset-x-2 rounded-lg border-2 border-dashed border-accent/70 bg-accent/10"
      :class="
        zone === 'center' ? 'inset-y-2' : zone === 'top' ? 'top-2 bottom-1/2' : 'top-1/2 bottom-2'
      "
    />
  </div>
</template>
