<script setup lang="ts">
import { PopoverContent, PopoverPortal, PopoverTrigger } from 'reka-ui'

import AppPopoverRoot from '@/components/ui/overlay/AppPopoverRoot.vue'
import { usePopoverUI } from '@/components/ui/overlay/popover'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * A menu of the composer's that is taller than a thread's window may be: it stands over the
 * window, which cuts off what goes past its edge.
 */
const { label } = defineProps<{ label: string }>()
const open = defineModel<boolean>('open', { default: false })

// Above the threads' windows.
const cls = usePopoverUI({ content: 'z-[900] w-80 max-w-[calc(100vw-1rem)] text-2xs' })
</script>

<template>
  <div>
    <AppPopoverRoot v-model:open="open">
      <Tip :label="label" :disabled="open">
        <PopoverTrigger as-child><slot name="trigger" /></PopoverTrigger>
      </Tip>
      <PopoverPortal>
        <PopoverContent
          side="top"
          align="start"
          :side-offset="4"
          :collision-padding="8"
          :aria-label="label"
          :class="cls.content"
          @open-auto-focus.prevent
          @close-auto-focus.prevent
        >
          <slot />
        </PopoverContent>
      </PopoverPortal>
    </AppPopoverRoot>
  </div>
</template>
