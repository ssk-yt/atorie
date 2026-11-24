<script setup lang="ts">
import { computed } from 'vue'

import type { ThreadAccess, ThreadVisibility } from '@open-pencil/cloud/contract'

import Tip from '@/components/ui/overlay/Tip.vue'
import SegmentedControl from '@/components/ui/select/SegmentedControl.vue'

/**
 * In a Cloud document's share dialog: who reads its threads (05 §9.4, 06 §2.0), its editors
 * only or its viewers too, guests on its link among them. Only someone who may edit it changes it.
 */
const { access } = defineProps<{ access: ThreadAccess | null }>()
const emit = defineEmits<{ change: [visibility: ThreadVisibility] }>()

const LABELS: Record<ThreadVisibility, string> = {
  editors: '編集できる人だけ',
  viewers: '閲覧できる人も'
}
const options = computed(() =>
  (['editors', 'viewers'] as const).map((value) => ({
    value,
    label: LABELS[value],
    disabled: !access?.canChange
  }))
)

function choose(value: string) {
  if (value === 'editors' || value === 'viewers') emit('change', value)
}
</script>

<template>
  <section v-if="access" aria-labelledby="share-threads-heading" data-test-id="share-threads">
    <h3 id="share-threads-heading" class="mb-2 text-2xs font-semibold text-muted">
      スレッドを見られる人
    </h3>
    <Tip label="閲覧できる人も選ぶと、リンクで見に来たゲストも AI との会話を読めます"
      ><div class="flex items-center gap-3">
        <SegmentedControl
          :model-value="access.visibility"
          :options="options"
          label="スレッドを見られる人"
          @update:model-value="choose"
        />
        <span v-if="!access.canChange" class="text-2xs text-muted"
          >変えられるのは、この文書を編集できる人です</span
        >
      </div></Tip
    >
  </section>
</template>
