<script setup lang="ts">
import { onMounted } from 'vue'

import { randomHex } from '@open-pencil/std/random'

import { useCollabIdentity } from '@/app/collab/identity'
import { companionRuntime, startCompanion } from '@/app/threads/companion/runtime'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * The threads tab outside the mock, until threads are wired (07 §3, phase 0): whether this
 * machine's Companion answers, and what it found of Claude Code.
 */
const identity = useCollabIdentity()

onMounted(() => {
  void startCompanion({ peerId: randomHex(8), userName: identity.name.value })
})

const STATUS_LABEL = {
  idle: '未接続',
  connecting: '接続中…',
  connected: '接続済み',
  unavailable: '接続できません',
  mismatch: '版が合いません'
} as const
</script>

<template>
  <div class="flex flex-col gap-2 px-3 py-3 text-xs" data-test-id="companion-status">
    <div class="flex items-center gap-2">
      <span class="text-muted">Companion</span>
      <Tip :label="companionRuntime.reason ?? undefined" :disabled="!companionRuntime.reason">
        <span class="ms-auto text-surface">{{ STATUS_LABEL[companionRuntime.status] }}</span>
      </Tip>
    </div>
    <template v-if="companionRuntime.hello">
      <div class="flex items-center gap-2">
        <span class="text-muted">Claude Code</span>
        <span class="ms-auto text-surface">
          <template v-if="!companionRuntime.hello.clis.claude.found">見つかりません</template>
          <template v-else-if="!companionRuntime.hello.clis.claude.loggedIn"
            >ログインしていません</template
          >
          <template v-else
            >{{ companionRuntime.hello.clis.claude.version }} ·
            {{ companionRuntime.hello.clis.claude.plan }}</template
          >
        </span>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-muted">同時に動かす上限</span>
        <span class="ms-auto text-surface tabular-nums">{{
          companionRuntime.hello.limits.maxParallel
        }}</span>
      </div>
    </template>
  </div>
</template>
