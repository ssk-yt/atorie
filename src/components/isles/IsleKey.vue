<script setup lang="ts">
/** The number that jumps to an isle, drawn as a key. */
const { number } = defineProps<{ number: string }>()
</script>

<template>
  <kbd
    class="grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded border border-b-2 border-border bg-input px-0.5 font-sans text-2xs font-semibold text-surface"
  >
    {{ number }}
  </kbd>
</template>
