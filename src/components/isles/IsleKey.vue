<script setup lang="ts">
/** The digit that jumps to an isle, drawn as a key. */
const { digit } = defineProps<{ digit: string }>()
</script>

<template>
  <kbd
    class="grid size-4.5 shrink-0 place-items-center rounded border border-b-2 border-border bg-input font-sans text-2xs font-semibold text-surface"
  >
    {{ digit }}
  </kbd>
</template>
