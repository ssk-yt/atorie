<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { saveExportedFile } from '@/app/document/export/files'
import { downloadBlob } from '@/app/document/io/browser'
import { toast } from '@/app/shell/ui'
import { threadsEnabled } from '@/app/threads/enabled'
import {
  exportDocumentFig,
  exportFigFor,
  exportFileName,
  hasThreadsToExport
} from '@/app/threads/live/export'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppDialogCancel from '@/components/ui/dialog/AppDialogCancel.vue'
import AppFormDialog from '@/components/ui/dialog/AppFormDialog.vue'
import { useHeldContent } from '@/components/ui/overlay/held'
import Tip from '@/components/ui/overlay/Tip.vue'
import AppCheckbox from '@/components/ui/toggle/AppCheckbox.vue'

/**
 * Export as .fig (01 FR-H21, 06 §2.3): the whole document as a file, the tab staying on the
 * document it shows. Its threads go along only when asked for, under IDs of their own.
 */
const busy = ref(false)
const withThreads = ref(false)
const hasThreads = ref(false)

const open = computed({
  get: () => exportFigFor.value !== null,
  set: (value) => {
    if (!value) exportFigFor.value = null
  }
})
const shown = useHeldContent(exportFigFor)

// Off each time it opens: a file handed to someone carries no conversations unless asked.
watch(exportFigFor, async (store) => {
  withThreads.value = false
  hasThreads.value = false
  if (store && threadsEnabled) hasThreads.value = await hasThreadsToExport(store)
})

async function submit() {
  const store = exportFigFor.value
  if (!store) return
  busy.value = true
  try {
    const data = await exportDocumentFig(store, withThreads.value && hasThreads.value)
    const name = exportFileName(store)
    const ext = `.${name.split('.').pop() ?? 'fig'}`
    const saved = await saveExportedFile(
      data,
      name,
      'Figma file',
      ext,
      'application/octet-stream',
      downloadBlob
    )
    if (saved) exportFigFor.value = null
  } catch (error) {
    console.warn('[threads] could not export the .fig:', error)
    toast.error('.fig を書き出せませんでした')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppFormDialog v-model:open="open" heading=".fig として書き出す" @submit="submit">
    <p class="text-xs text-muted">
      「{{ shown?.state.documentName }}」を .fig
      ファイルに書き出します。このタブは今の文書のままです。
    </p>
    <Tip
      v-if="hasThreads"
      label="Figma では見えません。入れたまま人に渡すと、AI との会話もファイルの中に残ります"
      ><label class="flex items-center gap-2 text-xs" data-test-id="export-fig-threads">
        <AppCheckbox v-model="withThreads" ariaLabelledby="export-fig-threads-label" />
        <span id="export-fig-threads-label">スレッドも含める</span>
      </label></Tip
    >
    <template #footer>
      <AppDialogCancel />
      <AppButton type="submit" color="primary" variant="solid" :loading="busy">
        書き出す
      </AppButton>
    </template>
  </AppFormDialog>
</template>
