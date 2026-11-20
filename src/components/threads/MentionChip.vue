<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import type { MentionTarget } from '@/app/threads/mock/mentions'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * A mention inside text: an agent with its monogram and color, a member as a person, a layer
 * with its kind's icon. A mention of you stands out the way chat apps mark one.
 */
const { target } = defineProps<{ target: MentionTarget }>()
const store = useEditorStore()

const style = computed(() => {
  if (target.kind === 'agent') return { background: `${target.agent.color}33`, color: '#fff' }
  if (target.kind === 'member' && target.you) return { background: '#f59e0b33', color: '#fcd34d' }
  return {}
})
const title = computed(() => {
  if (target.kind === 'agent') return `エージェント ${target.name}`
  if (target.kind === 'member') return target.you ? 'あなた' : `メンバー ${target.name}`
  return `レイヤー ${target.name}(クリックで選択)`
})

function select() {
  if (target.kind === 'layer') store.select([target.nodeId])
}
</script>

<template>
  <Tip :label="title"
    ><span
      v-bind="$attrs"
      class="mx-px inline-flex translate-y-px items-center gap-1 rounded px-1 align-baseline leading-4 font-medium"
      :class="[
        target.kind === 'member' && !target.you ? 'bg-accent/15 text-primary' : '',
        target.kind === 'layer'
          ? 'cursor-pointer border border-border bg-input text-surface hover:bg-hover'
          : ''
      ]"
      :style="style"
      @click="select"
    >
      <Avatar
        v-if="target.kind === 'agent'"
        :name="target.name"
        :color="target.agent.color"
        ai
        size="sm"
        class="scale-90"
      />
      <span
        v-else-if="target.kind === 'member'"
        class="flex size-3.5 items-center justify-center rounded-full text-[0.5rem] text-white"
        :style="{ background: target.color }"
        >{{ target.name.slice(0, 1).toUpperCase() }}</span
      >
      <icon-lucide-frame
        v-else-if="target.type === 'FRAME' || target.type === 'SECTION'"
        class="size-3 text-muted"
        aria-hidden="true"
      />
      <icon-lucide-component
        v-else-if="target.type === 'COMPONENT' || target.type === 'INSTANCE'"
        class="size-3 text-component"
        aria-hidden="true"
      />
      <icon-lucide-square-dashed v-else class="size-3 text-muted" aria-hidden="true" />
      <span>{{ target.name }}</span>
    </span></Tip
  >
</template>
