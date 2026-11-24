<script setup lang="ts">
import { onClickOutside, useElementBounding, useWindowSize } from '@vueuse/core'
import { ref, useTemplateRef } from 'vue'

import { threadsLive } from '@/app/threads/enabled'
import { refreshInbox, useLiveInbox } from '@/app/threads/live/inbox'
import { inboxUnread } from '@/app/threads/mock/inbox'
import Tip from '@/components/ui/overlay/Tip.vue'

import InboxList from './InboxList.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/** Trial placement 1: a bell beside Share, with the unread count, opening the list below it. */
const open = ref(false)
const button = useTemplateRef<HTMLElement>('button')
const popover = useTemplateRef<HTMLElement>('popover')
const rect = useElementBounding(button)
const { width: windowWidth } = useWindowSize()
onClickOutside(popover, () => (open.value = false), { ignore: [button] })
if (threadsLive) useLiveInbox()

function toggle() {
  open.value = !open.value
  // Opened: what came since the last look, at once.
  if (open.value && threadsLive) void refreshInbox()
}
</script>

<template>
  <Tip label="受信箱"
    ><button
      v-bind="$attrs"
      aria-label="受信箱"
      ref="button"
      type="button"
      class="relative rounded p-1.5 text-muted hover:bg-hover hover:text-surface data-[on]:bg-hover data-[on]:text-surface"
      :data-on="open || undefined"
      @click="toggle"
    >
      <icon-lucide-bell class="size-4" aria-hidden="true" />
      <span
        v-if="inboxUnread"
        class="absolute -inset-e-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-0.5 text-[0.55rem] font-semibold text-white ring-2 ring-panel"
        >{{ inboxUnread }}</span
      >
    </button></Tip
  >
  <!-- Teleported: the side panel's `contain: paint` would clip it -->
  <Teleport to="body">
    <div
      v-if="open"
      ref="popover"
      class="fixed z-[900] flex w-96 flex-col overflow-hidden rounded-lg border border-border bg-panel shadow-2xl"
      :style="{ top: `${rect.bottom.value + 6}px`, right: `${windowWidth - rect.right.value}px` }"
    >
      <InboxList variant="popover" @opened="open = false" />
    </div>
  </Teleport>
</template>
