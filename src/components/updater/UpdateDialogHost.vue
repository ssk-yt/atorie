<script setup lang="ts">
import { watch } from 'vue'

import { offeredUpdate } from '@/app/shell/updater/check'
import { createTauriUpdaterBackend, createUpdaterSession } from '@/app/shell/updater/session'

import UpdateDialog from './UpdateDialog.vue'

const { state, offer, install, cancel, restart, retry, dismiss } = createUpdaterSession(
  createTauriUpdaterBackend()
)

watch(
  offeredUpdate,
  (update) => {
    if (!update) return
    offeredUpdate.value = null
    void offer(update)
  },
  { immediate: true }
)
</script>

<template>
  <UpdateDialog
    :state="state"
    @install="install"
    @cancel="cancel"
    @restart="restart"
    @retry="retry"
    @dismiss="dismiss"
  />
</template>
