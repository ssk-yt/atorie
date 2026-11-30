<script setup lang="ts">
import { watch } from 'vue'

import { giveFirstAgents, readAgentChoices } from '@/app/cloud/workspaces/first-agents'
import {
  createWorkspace,
  newWorkspaceBusy,
  newWorkspaceFailure,
  newWorkspaceName,
  newWorkspaceOpen,
  newWorkspaceServerId
} from '@/app/cloud/workspaces/manage'
import { threadsLive } from '@/app/threads/enabled'

import CloudNewWorkspaceDialog from './CloudNewWorkspaceDialog.vue'
import WorkspaceAgentPicker from './WorkspaceAgentPicker.vue'

/** The one New workspace dialog, driven by the app's workspace actions. */

// Fork (issue #5): the agents it may start with, read as the dialog opens.
watch(newWorkspaceOpen, (open) => {
  if (open && threadsLive && newWorkspaceServerId.value)
    void readAgentChoices(newWorkspaceServerId.value)
})

function create(name: string) {
  return createWorkspace(name, threadsLive ? giveFirstAgents : undefined)
}
</script>

<template>
  <CloudNewWorkspaceDialog
    v-model:open="newWorkspaceOpen"
    v-model:name="newWorkspaceName"
    :busy="newWorkspaceBusy"
    :failed="newWorkspaceFailure !== null"
    @create="create"
  >
    <WorkspaceAgentPicker v-if="threadsLive" />
  </CloudNewWorkspaceDialog>
</template>
