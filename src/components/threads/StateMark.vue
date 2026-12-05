<script setup lang="ts">
import { mockUI, STATE_LABEL, type MockThreadState } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * A thread's state as a mark with no words: running spins, waiting pulses, done and failed take
 * the mark set chosen in the scene bar so the sets can be compared side by side.
 */
const { state } = defineProps<{ state: MockThreadState }>()
</script>

<template>
  <Tip :label="STATE_LABEL[state]"
    ><span v-bind="$attrs" class="inline-flex size-4 shrink-0 items-center justify-center">
      <icon-lucide-loader-circle
        v-if="state === 'active'"
        class="size-3.5 animate-spin text-surface/70"
        aria-hidden="true"
      />
      <icon-lucide-hand
        v-else-if="state === 'awaitingInput'"
        class="size-3.5 animate-pulse text-surface/70"
        aria-hidden="true"
      />
      <icon-lucide-clock
        v-else-if="state === 'pending'"
        class="size-3.5 text-muted"
        aria-hidden="true"
      />
      <icon-lucide-lock
        v-else-if="state === 'readOnly'"
        class="size-3.5 text-muted"
        aria-hidden="true"
      />
      <icon-lucide-archive
        v-else-if="state === 'closed'"
        class="size-3.5 text-muted"
        aria-hidden="true"
      />
      <icon-lucide-circle-minus
        v-else-if="state === 'stopped'"
        class="size-3.5 text-warning"
        aria-hidden="true"
      />
      <template v-else-if="state === 'complete'">
        <icon-lucide-circle-check
          v-if="mockUI.markSet === 'A'"
          class="size-3.5 text-success"
          aria-hidden="true"
        />
        <icon-lucide-check
          v-else-if="mockUI.markSet === 'B'"
          class="size-3.5 text-success"
          aria-hidden="true"
        />
        <span v-else class="size-2 rounded-full bg-success-fill" />
      </template>
      <template v-else-if="state === 'error'">
        <icon-lucide-circle-x
          v-if="mockUI.markSet === 'A'"
          class="size-3.5 text-error"
          aria-hidden="true"
        />
        <icon-lucide-triangle-alert
          v-else-if="mockUI.markSet === 'B'"
          class="size-3.5 text-error"
          aria-hidden="true"
        />
        <span v-else class="size-2 rounded-full bg-error-fill" />
      </template> </span
  ></Tip>
</template>
