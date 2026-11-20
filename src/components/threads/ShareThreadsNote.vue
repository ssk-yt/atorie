<script setup lang="ts">
import { computed } from 'vue'

import { MOCK_THREADS } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/**
 * In the share popover: what goes up to Cloud with the document when sharing starts (threads,
 * their conversations, and the images in them), or that they are shared once it has.
 */
const { shared = false } = defineProps<{ shared?: boolean }>()

const threads = computed(() => MOCK_THREADS.filter((t) => !t.archived).length)
/** Images in messages; the mock adds the screenshots agents took, which it does not keep. */
const SCREENSHOTS_IN_MOCK = 31
const images = computed(
  () =>
    MOCK_THREADS.flatMap((t) => t.lines.flatMap((l) => l.attachments ?? [])).filter(
      (a) => a.kind === 'image'
    ).length + SCREENSHOTS_IN_MOCK
)
</script>

<template>
  <Tip
    label="会話と画像は Cloud に置かれ、共同編集者に同期されます。AI はサーバーでは動かず、各自のマシンで各自のサブスクで動きます。"
    ><div
      v-bind="$attrs"
      class="mb-3 flex items-start gap-2 rounded-md bg-hover px-2 py-1.5 text-2xs text-muted"
    >
      <icon-lucide-messages-square class="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <span v-if="!shared"
        >スレッド {{ threads }} 本と画像 {{ images }} 枚も一緒に共有されます</span
      >
      <span v-else>スレッド {{ threads }} 本を共有中</span>
    </div></Tip
  >
</template>
