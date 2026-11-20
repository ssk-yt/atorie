<script setup lang="ts">
import { computed } from 'vue'

import { appRuntimeConfig } from '@/app/runtime/config'
import { mentionTargetForAccount } from '@/app/threads/mock/mentions'
import MentionChip from '@/components/threads/MentionChip.vue'

import { comments } from './ui'

/** The `comment-mention` element `mentionPlugin` makes of a mention link: someone it names. */
const { target } = defineProps<{ target: string }>()

defineSlots<{ default?(): unknown }>()

const ui = comments()
// The threads mock draws its agents and members as chips.
const mock = computed(() => (appRuntimeConfig.mockThreads ? mentionTargetForAccount(target) : null))
</script>

<template>
  <MentionChip v-if="mock" :target="mock" />
  <span v-else data-slot="comment-mention" :data-account="target" :class="ui.mention()"
    ><slot
  /></span>
</template>
