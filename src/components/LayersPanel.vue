<script setup lang="ts">
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import { tv } from 'tailwind-variants'
import { computed, ref } from 'vue'

import { openIsle } from '@open-pencil/core'
import { useI18n } from '@open-pencil/vue/i18n'
import { vTestId } from '@open-pencil/vue/testing'

import { useActiveEditorStoreRef } from '@/app/editor/active-store'
import { appRuntimeConfig } from '@/app/runtime/config'
import { threadsEnabled } from '@/app/threads/enabled'
import { threadsAllowedIn } from '@/app/threads/live/access'
import AppMenu from '@/components/shell/AppMenu.vue'
import SegmentedControl from '@/components/ui/select/SegmentedControl.vue'
import splitterTheme from '@/theme/splitter'

import AssetsPanel from './assets-panel/AssetsPanel.vue'
import IsleMap from './isles/IsleMap.vue'
import LayerTree from './LayerTree/LayerTree.vue'
import PagesPanel from './PagesPanel.vue'
import ThreadsPanel from './threads/ThreadsPanel.vue'

const { menu, panels } = useI18n()
const mockThreads = appRuntimeConfig.mockThreads
const activeStore = useActiveEditorStoreRef()
// No threads on a Cloud document shown to view (07 §6 3-4).
const threadsTab = computed(() => threadsEnabled && threadsAllowedIn(activeStore.value))
const activePanel = ref<'file' | 'assets' | 'threads'>(mockThreads ? 'threads' : 'file')
const panelModel = computed({
  // Back on the layers when the tab shows a document without threads.
  get: () => (activePanel.value === 'threads' && !threadsTab.value ? 'file' : activePanel.value),
  set: (value: string) => {
    if (value === 'file' || value === 'assets' || value === 'threads') activePanel.value = value
  }
})
const filePanel = computed(
  () => activePanel.value === 'file' || (activePanel.value === 'threads' && !threadsTab.value)
)
const tabTestIds: Record<string, string> = {
  file: 'left-panel-layers-tab',
  assets: 'left-panel-assets-tab',
  threads: 'left-panel-threads-tab'
}
const panelOptions = computed(() => [
  { value: 'file', label: menu.value.file },
  { value: 'assets', label: panels.value.assets },
  ...(threadsTab.value ? [{ value: 'threads', label: 'スレッド' }] : [])
])
const isleName = computed(() => {
  const store = activeStore.value
  return store?.graph.getNode(openIsle(store.state) ?? '')?.name
})
const panelTabsUI = { root: 'w-full' }
const splitterStyles = tv(splitterTheme)({ direction: 'vertical' })
</script>

<template>
  <aside
    data-test-id="layers-panel"
    class="flex min-w-0 flex-1 flex-col overflow-hidden border-e border-border bg-panel"
    style="contain: paint layout style"
  >
    <AppMenu />
    <div class="shrink-0 border-b border-border px-2 py-1.5">
      <SegmentedControl
        v-model="panelModel"
        :options="panelOptions"
        :label="panels.layers"
        :ui="panelTabsUI"
      >
        <template #option="{ option }">
          <span v-test-id="tabTestIds[option.value]" class="truncate">
            {{ option.label }}
          </span>
        </template>
      </SegmentedControl>
    </div>
    <AssetsPanel v-if="activePanel === 'assets'" />
    <ThreadsPanel v-else-if="activePanel === 'threads' && threadsTab" />
    <IsleMap v-if="activePanel === 'file' && activeStore" :store="activeStore" />
    <SplitterGroup
      v-if="filePanel"
      direction="vertical"
      auto-save-id="layers-layout"
      class="flex-1 overflow-hidden"
    >
      <SplitterPanel
        :default-size="30"
        :min-size="10"
        :max-size="60"
        class="flex flex-col overflow-hidden"
      >
        <PagesPanel />
      </SplitterPanel>
      <SplitterResizeHandle :class="splitterStyles.handle()">
        <div :class="splitterStyles.divider()" />
      </SplitterResizeHandle>
      <SplitterPanel :default-size="70" :min-size="20" class="flex flex-col overflow-hidden">
        <header
          data-test-id="layers-header"
          class="shrink-0 px-3 py-2 text-2xs font-semibold text-surface"
        >
          {{ isleName ? `${isleName} の${panels.layers}` : panels.layers }}
        </header>
        <LayerTree data-test-id="layers-tree" />
      </SplitterPanel>
    </SplitterGroup>
  </aside>
</template>
