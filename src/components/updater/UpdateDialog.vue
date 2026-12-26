<script setup lang="ts">
import { mapValues } from 'es-toolkit'
import { AlertDialogCancel, AlertDialogDescription, AlertDialogTitle } from 'reka-ui'
import { tv } from 'tailwind-variants'
import { computed } from 'vue'

import { useI18n } from '@open-pencil/vue/i18n'

import { openExternalLink } from '@/app/shell/ui'
import { updateFailureText } from '@/app/shell/updater/messages'
import { downloadProgressLabel } from '@/app/shell/updater/progress'
import type { UpdaterState } from '@/app/shell/updater/session'
import BrandMark from '@/components/brand/BrandMark.vue'
import MarkdownContent from '@/components/markdown/MarkdownContent.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppAlertDialogRoot from '@/components/ui/dialog/AppAlertDialogRoot.vue'
import AppDialogFooter from '@/components/ui/dialog/AppDialogFooter.vue'
import AppAlert from '@/components/ui/feedback/AppAlert.vue'
import AppProgress from '@/components/ui/feedback/AppProgress.vue'
import { useHeldContent } from '@/components/ui/overlay/held'
import updateDialogTheme from '@/theme/updater'

/** The update dialog (fork, docs/07 §9.1): what a found update brings, and its way in. */
const { state } = defineProps<{ state: UpdaterState | null }>()
const emit = defineEmits<{
  install: []
  cancel: []
  restart: []
  retry: []
  dismiss: []
}>()

const { updates: t, common } = useI18n()
const ui = mapValues(tv(updateDialogTheme)(), (slot) => slot())

// What it showed stays while it fades out.
const shown = useHeldContent(() => state)
const release = computed(() => shown.value?.release)
const progress = computed(() => {
  const now = shown.value
  if (now?.status === 'installing') return { amount: {}, text: t.value.installing, percent: '' }
  if (now?.status !== 'downloading') return null
  const { downloaded, total } = now.progress
  return {
    amount: { value: downloaded, max: total },
    text: t.value.downloading,
    percent: downloadProgressLabel(t.value, now.progress)
  }
})
const failure = computed(() =>
  shown.value?.status === 'failed'
    ? {
        text: updateFailureText(t.value, shown.value.step, shown.value.error),
        // The other steps' messages hold the error already.
        detail: shown.value.step === 'download' ? shown.value.error : undefined
      }
    : null
)

function updateOpen(open: boolean) {
  if (!open) emit('dismiss')
}

/** Notes links open in the system browser; the window must never navigate away. */
function openNotesLink(event: MouseEvent) {
  if (!(event.target instanceof Element)) return
  const anchor = event.target.closest('a[href]')
  if (!(anchor instanceof HTMLAnchorElement)) return
  event.preventDefault()
  event.stopPropagation()
  void openExternalLink(anchor.href)
}
</script>

<template>
  <AppAlertDialogRoot
    :open="state !== null"
    :ui="{ overlay: ui.overlay, content: ui.content }"
    data-test-id="update-dialog"
    :data-status="shown?.status"
    @update:open="updateOpen"
  >
    <div v-if="release" :class="ui.main">
      <div :class="ui.header">
        <BrandMark variant="app-icon" decorative :class="ui.icon" />
        <div :class="ui.heading">
          <AlertDialogTitle :class="ui.title">
            {{
              shown?.status === 'installed'
                ? t.installed({ version: release.version })
                : t.newVersion
            }}
          </AlertDialogTitle>
          <AlertDialogDescription :class="ui.subtitle">
            {{
              shown?.status === 'installed'
                ? t.restartToFinish
                : t.versionChange({ current: release.currentVersion, version: release.version })
            }}
          </AlertDialogDescription>
        </div>
      </div>
      <AppAlert v-if="failure" tone="error" :heading="failure.text" :description="failure.detail" />
      <div data-slot="update-notes" :class="ui.notes" @click.capture="openNotesLink">
        <MarkdownContent v-if="release.notes" :content="release.notes" density="comfortable" />
        <p v-else :class="ui.empty">{{ t.noNotes }}</p>
      </div>
    </div>

    <AppDialogFooter :ui="{ footer: ui.footer }">
      <template v-if="progress">
        <div :class="ui.progress">
          <div :class="ui.amount">
            <span>{{ progress.text }}</span>
            <span :class="ui.percent">{{ progress.percent }}</span>
          </div>
          <AppProgress :amount="progress.amount" :aria-label="progress.text" />
        </div>
        <AppButton
          v-if="shown?.status === 'downloading'"
          color="neutral"
          variant="ghost"
          size="md"
          @click="emit('cancel')"
        >
          {{ common.cancel }}
        </AppButton>
      </template>
      <template v-else>
        <AlertDialogCancel as-child>
          <AppButton color="neutral" variant="ghost" size="md">{{ t.later }}</AppButton>
        </AlertDialogCancel>
        <AppButton
          v-if="shown?.status === 'failed'"
          color="primary"
          variant="solid"
          size="md"
          @click="emit('retry')"
        >
          {{ t.retry }}
        </AppButton>
        <AppButton
          v-else-if="shown?.status === 'installed'"
          color="primary"
          variant="solid"
          size="md"
          @click="emit('restart')"
        >
          {{ t.restartNow }}
        </AppButton>
        <AppButton v-else color="primary" variant="solid" size="md" @click="emit('install')">
          {{ t.updateAndRestart }}
        </AppButton>
      </template>
    </AppDialogFooter>
  </AppAlertDialogRoot>
</template>
