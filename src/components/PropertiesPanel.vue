<script setup lang="ts">
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { tv } from 'tailwind-variants'
import { computed, watchEffect } from 'vue'

import { resolveEditorProfile } from '@open-pencil/core'
import { useDesignCheckMessages, useI18n } from '@open-pencil/vue/i18n'

import { useAIChat } from '@/app/ai/chat/use'
import { isVersionHistoryOpen } from '@/app/cloud/integration'
import { useEditorStore } from '@/app/editor/active-store'
import { countIssues } from '@/app/editor/design-check/issues'
import { appRuntimeConfig } from '@/app/runtime/config'
import { threadsEnabled } from '@/app/threads/enabled'
import { anim } from '@/app/threads/mock/anim'
import { dockedThreadIds, dockIds } from '@/app/threads/mock/store'
import ChatPanel from '@/components/chat/ChatPanel.vue'
import { CloudVersionHistory } from '@/components/cloud/integration'
import propertiesTabsTheme from '@/theme/panel/properties-tabs'

import CodePanel from './CodePanel.vue'
import CommentsPanel from './comments/CommentsPanel.vue'
import DesignCheckPanel from './design-check/DesignCheckPanel.vue'
import DesignPanel from './DesignPanel.vue'
import ZoomDropdown from './editor/ZoomDropdown.vue'
import DockDropGuide from './threads/DockDropGuide.vue'
import ThreadDock from './threads/ThreadDock.vue'

const propertiesTabs = tv(propertiesTabsTheme)

const { activeTab } = useAIChat()
const { panels } = useI18n()
const checkMessages = useDesignCheckMessages()
const store = useEditorStore()

const tabStyles = propertiesTabs()
const mockThreads = appRuntimeConfig.mockThreads
const dockHasThreads = computed(() => mockThreads && dockedThreadIds().length > 0)
// The animation console, for the mock's board and for code layers alike (fork, 05 §10.3).
const dockHasAnims = computed(() => threadsEnabled && dockIds(anim.dock).length > 0)
/** Tabs that come and go with what they hold, tinted light blue to say so. */
const TEMPORARY_TAB =
  'text-primary/75! hover:text-primary! data-[state=active]:text-primary! data-[state=active]:after:bg-primary!'
/** The Comment tool turns the sidebar into the comments list, as in Figma; the tabs keep their state. */
const commenting = computed(() => store.state.activeTool === 'COMMENT')
/** Version history takes the sidebar while it is open, for the document and a version alike. */
const history = computed(() => isVersionHistoryOpen(store))

/** Whether the document has design lint: a board has none, as FigJam has none. */
const lints = computed(() => resolveEditorProfile(store.state).lint)
// A board opened on the Lint tab shows Design instead.
watchEffect(() => {
  if (!lints.value && activeTab.value === 'lint') activeTab.value = 'design'
  if (mockThreads && !dockHasThreads.value && activeTab.value === 'ai') activeTab.value = 'design'
  if (threadsEnabled && !dockHasAnims.value && activeTab.value === 'anim')
    activeTab.value = 'design'
})

/** Errors and warnings on the current page; suggestions do not earn an indicator. */
const problemCount = computed(() => {
  const snapshot = store.designCheck.snapshot.value
  if (!snapshot || snapshot.pageId !== store.state.currentPageId) return null
  const counts = countIssues(snapshot.issues)
  return { total: counts.error + counts.warning, severity: counts.error > 0 ? 'error' : 'warning' }
})
</script>

<template>
  <aside
    data-test-id="properties-panel"
    class="relative flex min-w-0 flex-1 flex-col overflow-hidden border-s border-border bg-panel"
    style="contain: paint layout style"
  >
    <DockDropGuide v-if="mockThreads" />
    <CloudVersionHistory v-if="history" />
    <CommentsPanel v-else-if="commenting" />
    <TabsRoot
      v-show="!commenting && !history"
      v-model="activeTab"
      class="flex min-h-0 flex-1 flex-col"
    >
      <TabsList :class="tabStyles.list()">
        <TabsTrigger
          value="design"
          data-test-id="properties-tab-design"
          :class="tabStyles.trigger()"
        >
          {{ panels.design }}
        </TabsTrigger>
        <TabsTrigger value="code" data-test-id="properties-tab-code" :class="tabStyles.trigger()">
          <icon-lucide-code :class="tabStyles.icon()" aria-hidden="true" />
          <span :class="tabStyles.label()">{{ panels.code }}</span>
        </TabsTrigger>
        <TabsTrigger
          v-if="dockHasThreads"
          value="ai"
          data-test-id="properties-tab-ai"
          :class="[tabStyles.trigger(), TEMPORARY_TAB]"
        >
          <icon-lucide-messages-square :class="tabStyles.icon()" aria-hidden="true" />
          <span :class="tabStyles.label()">チャット</span>
        </TabsTrigger>
        <TabsTrigger v-if="dockHasAnims" value="anim" :class="[tabStyles.trigger(), TEMPORARY_TAB]">
          <icon-lucide-clapperboard :class="tabStyles.icon()" aria-hidden="true" />
          <span :class="tabStyles.label()">アニメーション</span>
        </TabsTrigger>
        <TabsTrigger
          v-if="!mockThreads"
          value="ai"
          data-test-id="properties-tab-ai"
          :class="tabStyles.trigger()"
        >
          <icon-lucide-sparkles :class="tabStyles.icon()" aria-hidden="true" />
          <span :class="tabStyles.label()">{{ panels.ai }}</span>
        </TabsTrigger>
        <TabsTrigger
          v-if="lints"
          value="lint"
          data-test-id="properties-tab-lint"
          :aria-label="
            problemCount?.total
              ? `${checkMessages.tab}, ${checkMessages.tabCount({ count: problemCount.total })}`
              : checkMessages.tab
          "
          :class="tabStyles.trigger()"
        >
          <!-- Errors and warnings tint the icon, which costs no room in a full row. -->
          <icon-lucide-list-checks
            :data-severity="problemCount?.total ? problemCount.severity : undefined"
            :class="tabStyles.icon()"
            aria-hidden="true"
          />
          <span :class="tabStyles.label()">{{ checkMessages.tab }}</span>
        </TabsTrigger>
        <ZoomDropdown v-if="activeTab === 'design'" />
      </TabsList>

      <TabsContent
        value="design"
        class="flex min-h-0 flex-1 flex-col"
        :force-mount="true"
        :hidden="activeTab !== 'design'"
      >
        <DesignPanel />
      </TabsContent>

      <TabsContent
        value="code"
        class="flex min-h-0 flex-1 flex-col"
        :force-mount="true"
        :hidden="activeTab !== 'code'"
      >
        <CodePanel :active="activeTab === 'code'" />
      </TabsContent>

      <TabsContent
        value="lint"
        class="flex min-h-0 flex-1 flex-col"
        :force-mount="true"
        :hidden="activeTab !== 'lint'"
      >
        <DesignCheckPanel :active="activeTab === 'lint'" />
      </TabsContent>

      <TabsContent
        value="ai"
        class="flex min-h-0 flex-1 flex-col"
        :force-mount="true"
        :hidden="activeTab !== 'ai'"
      >
        <ThreadDock v-if="dockHasThreads" kind="chat" />
        <ChatPanel v-else />
      </TabsContent>

      <TabsContent
        v-if="threadsEnabled"
        value="anim"
        class="flex min-h-0 flex-1 flex-col"
        :force-mount="true"
        :hidden="activeTab !== 'anim'"
      >
        <ThreadDock v-if="dockHasAnims" kind="anim" />
      </TabsContent>
    </TabsRoot>
  </aside>
</template>
