<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { mentionTargets, splitMentions } from '@/app/threads/mock/mentions'

import MentionChip from './MentionChip.vue'

/** Text with its mentions drawn as chips. */
const { text } = defineProps<{ text: string }>()
const store = useEditorStore()
const segments = computed(() => splitMentions(text, mentionTargets(store)))
</script>

<template>
  <template v-for="(segment, i) in segments" :key="i">
    <MentionChip v-if="'target' in segment" :target="segment.target" />
    <template v-else>{{ segment.text }}</template>
  </template>
</template>
