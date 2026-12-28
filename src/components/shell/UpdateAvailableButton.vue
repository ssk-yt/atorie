<script setup lang="ts">
import { tv } from 'tailwind-variants'
import { computed } from 'vue'

import { useI18n } from '@open-pencil/vue/i18n'

import { availableUpdate, checkForAppUpdate } from '@/app/shell/updater/check'
import { webUpdate } from '@/app/shell/updater/offer'
import Tip from '@/components/ui/overlay/Tip.vue'
import tabUpdateTheme from '@/theme/tabs/update'

// Fork (docs/07 §9.1): the desktop app looks for an update at launch and every hour after, and names one
// here until it is installed. Pressing checks again, for the newest, and opens the update dialog.
// The web app installs its new version beforehand, so there pressing reloads into it.
const { updates } = useI18n()
const styles = tv(tabUpdateTheme)()
const label = computed(() => {
  const version = webUpdate.value ? webUpdate.value.version : availableUpdate.value
  if (version) return updates.value.updateButtonTip({ version })
  return webUpdate.value ? updates.value.webUpdateReady : null
})
function openUpdate() {
  if (webUpdate.value) webUpdate.value.take()
  else void checkForAppUpdate({ messages: updates })
}
</script>

<template>
  <Tip v-if="label" :label="label" side="bottom">
    <button
      type="button"
      data-test-id="tabbar-update"
      :aria-label="label"
      :class="styles.root()"
      @click="openUpdate"
    >
      <icon-lucide-circle-arrow-down :class="styles.icon()" />
      <span>{{ updates.updateButton }}</span>
    </button>
  </Tip>
</template>
