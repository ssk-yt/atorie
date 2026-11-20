<script setup lang="ts">
import { computed } from 'vue'

import { isCloudBinding } from '@/app/cloud/integration'
import { useEditorStore } from '@/app/editor/active-store'
import { CloudShareButton } from '@/components/cloud/integration'
import CollabAvatarStack from '@/components/collab-panel/CollabAvatarStack.vue'
import CollabSharePopover from '@/components/collab-panel/CollabSharePopover.vue'
import { provideCollabPanel } from '@/components/collab-panel/context'
import VoiceCallControl from '@/components/voice-call/VoiceCallControl.vue'
import { appRuntimeConfig } from '@/app/runtime/config'
import InboxBell from '@/components/threads/InboxBell.vue'

const collab = provideCollabPanel()
const store = useEditorStore()
// Cloud documents share through their server; everything else through a peer-to-peer room.
const cloud = computed(() => isCloudBinding(store.getStorageBinding()))
</script>

<template>
  <div class="flex w-full items-center justify-end gap-1.5">
    <CollabAvatarStack />
    <VoiceCallControl v-if="collab.state.inRoom" :people="collab.callRows" />
    <div class="flex-1" />
    <InboxBell v-if="appRuntimeConfig.mockThreads" />
    <CloudShareButton v-if="cloud" />
    <CollabSharePopover v-else />
  </div>
</template>
