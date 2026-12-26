<script setup lang="ts">
import { tv } from 'tailwind-variants'

import { useI18n } from '@open-pencil/vue/i18n'

import { availableUpdate, checkForAppUpdate } from '@/app/shell/updater/check'
import Tip from '@/components/ui/overlay/Tip.vue'
import tabUpdateTheme from '@/theme/tabs/update'

// Fork (docs/07 §9.1): the desktop app looks for an update at launch and every hour after, and names one
// here until it is installed. Pressing checks again, for the newest, and opens the update dialog.
const { updates } = useI18n()
const styles = tv(tabUpdateTheme)()
const openUpdate = () => checkForAppUpdate({ messages: updates })
</script>

<template>
  <Tip
    v-if="availableUpdate"
    :label="updates.updateButtonTip({ version: availableUpdate })"
    side="bottom"
  >
    <button
      type="button"
      data-test-id="tabbar-update"
      :aria-label="updates.updateButtonTip({ version: availableUpdate })"
      :class="styles.root()"
      @click="openUpdate"
    >
      <icon-lucide-circle-arrow-down :class="styles.icon()" />
      <span>{{ updates.updateButton }}</span>
    </button>
  </Tip>
</template>
