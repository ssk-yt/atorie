<script setup lang="ts">
import { computed } from 'vue'

import { cloudPlaceName, viewsCloudDocument } from '@/app/cloud/integration'
import { useEditorStore } from '@/app/editor/active-store'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * Where the document being edited lives (fork), under its name: a Cloud workspace, a file on this
 * computer, someone's share link, or nowhere yet. Only a Cloud document shares its threads.
 */
const store = useEditorStore()

const place = computed(() => {
  const binding = store.getStorageBinding()
  const cloud = cloudPlaceName(binding)
  if (cloud)
    return {
      kind: 'cloud',
      label: cloud,
      tip: `Cloud の「${cloud}」に保存されます。スレッドも含めて共同編集できます`
    } as const
  if (!binding && viewsCloudDocument(store))
    return {
      kind: 'link',
      label: '共有リンクで表示中',
      tip: '誰かの Cloud の文書を、共有リンクで見ています'
    } as const
  const path = store.getDocumentFilePath()
  const file = path ? path.split(/[\\/]/).pop() : store.getDocumentFileHandle()?.name
  if (file)
    return {
      kind: 'file',
      label: file,
      tip: `${path ?? file}: この PC のファイルです。スレッドはこの PC の中だけにあります`
    } as const
  if (binding)
    return {
      kind: 'storage',
      label: 'ストレージ',
      tip: '設定したストレージに保存されます'
    } as const
  // A browser without file access saves by download: the name follows the document's.
  void store.state.documentName
  const downloaded = store.getDocumentDownloadName()
  if (downloaded && !store.hasUnsavedChanges())
    return {
      kind: 'download',
      label: downloaded,
      tip: `${downloaded} としてダウンロードしました。次に保存すると、もう一度ダウンロードします。スレッドはこの PC の中だけにあります`
    } as const
  return { kind: 'unsaved', label: '未保存', tip: 'まだどこにも保存していません' } as const
})
</script>

<template>
  <Tip :label="place.tip"
    ><span
      data-test-id="document-place"
      :data-place="place.kind"
      class="flex min-w-0 items-center gap-1 px-1 text-[0.65rem] leading-tight text-muted"
    >
      <icon-lucide-cloud v-if="place.kind === 'cloud'" class="size-3 shrink-0" aria-hidden="true" />
      <icon-lucide-link
        v-else-if="place.kind === 'link'"
        class="size-3 shrink-0"
        aria-hidden="true"
      />
      <icon-lucide-file
        v-else-if="place.kind === 'file'"
        class="size-3 shrink-0"
        aria-hidden="true"
      />
      <icon-lucide-download
        v-else-if="place.kind === 'download'"
        class="size-3 shrink-0"
        aria-hidden="true"
      />
      <icon-lucide-hard-drive
        v-else-if="place.kind === 'storage'"
        class="size-3 shrink-0"
        aria-hidden="true"
      />
      <icon-lucide-circle-dashed v-else class="size-3 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ place.label }}</span>
    </span></Tip
  >
</template>
