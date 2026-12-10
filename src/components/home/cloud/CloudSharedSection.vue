<script setup lang="ts">
import { useAsyncState, useLocalStorage } from '@vueuse/core'
import { computed, shallowRef, watch } from 'vue'

import type { ReceivedInvitation, SharedDocument } from '@open-pencil/cloud/contract'
import { useCloudMessages, useI18n } from '@open-pencil/vue/i18n'

import { findCloudServer } from '@/app/cloud/servers/store'
import { cloudAPIClient, cloudConnection } from '@/app/cloud/sessions/connection'
import { CLOUD_STORAGE_PROVIDER_ID } from '@/app/cloud/sessions/token'
import {
  answerReceivedInvitation,
  receivedInvitationsOn,
  refreshReceivedInvitations
} from '@/app/cloud/sharing/received'
import { useDateFormat } from '@/app/i18n/date'
import { toast } from '@/app/shell/ui'
import { openStorageDocumentInNewTab } from '@/app/tabs'

import CloudReceivedInvitations from './CloudReceivedInvitations.vue'
import CloudWorkspaceView from './CloudWorkspaceView.vue'
import type { CloudDocumentRow } from './types'

/** Documents people on the server Home shows shared with this account directly. */
const { serverId, query = '' } = defineProps<{
  serverId: string
  /** Home's search, already lowercased in the app's locale. */
  query?: string
}>()

const { locale } = useI18n()
const t = useCloudMessages()
const dates = useDateFormat()
const view = useLocalStorage<'grid' | 'list'>('open-pencil:home-files-view', 'grid')
const {
  state: documents,
  isLoading,
  error,
  execute: refresh
} = useAsyncState(
  async (): Promise<SharedDocument[]> => {
    const server = findCloudServer(serverId)
    const discovery = cloudConnection(serverId).discovery
    if (!server || !discovery) return []
    return cloudAPIClient(server, discovery).listSharedDocuments()
  },
  [],
  // Keep the last list on screen while it reloads.
  { resetOnExecute: false }
)
// Home's server can change under this list; another server's documents never stay listed.
watch(
  () => serverId,
  () => {
    documents.value = []
    void refresh()
  }
)
/** The files and, fork (docs/07 §9.1), the invitations above them, as the refresh button asks. */
function refreshAll() {
  void refresh()
  void refreshReceivedInvitations(serverId)
}
const state = computed(() => {
  if (isLoading.value) return 'loading'
  return error.value ? 'error' : 'ready'
})

const rows = computed<CloudDocumentRow[]>(() =>
  documents.value.map((document) => ({
    id: document.id,
    name: document.name,
    kind: document.kind,
    editedAt: dates.relative(document.updatedAt),
    editedBy: document.sharedBy
      ? t.value.homeSharedBy({ name: document.sharedBy.name })
      : undefined,
    sync: 'synced',
    permission: document.permission
  }))
)

const matching = computed(() =>
  query
    ? rows.value.filter((row) => row.name.toLocaleLowerCase(locale.value).includes(query))
    : rows.value
)

function open(row: Pick<CloudDocumentRow, 'id'>) {
  const document = documents.value.find((candidate) => candidate.id === row.id)
  if (!document) return
  // A shared document stays in its owner's workspace; the direct grant is what opens it. Opening
  // reports its own failure.
  void openStorageDocumentInNewTab(
    {
      id: document.id,
      name: document.name,
      updatedAt: document.updatedAt,
      revision: document.currentRevisionId
    },
    {
      providerId: CLOUD_STORAGE_PROVIDER_ID,
      profileId: serverId,
      containerId: document.workspaceId
    }
  ).catch(() => undefined)
}

// Fork (docs/07 §9.1): invitations arrive here rather than by email.
const invitations = computed(() => receivedInvitationsOn(serverId))
const answering = shallowRef<{ id: string; answer: 'accept' | 'decline' } | null>(null)

async function answer(invitation: ReceivedInvitation, choice: 'accept' | 'decline') {
  if (answering.value) return
  answering.value = { id: invitation.id, answer: choice }
  try {
    await answerReceivedInvitation(serverId, invitation.id, choice)
  } catch {
    // A withdrawn or expired one is gone from the list by now; anything else may work again.
    const gone = invitations.value.every((candidate) => candidate.id !== invitation.id)
    toast.error(gone ? t.value.homeInvitationGone : t.value.homeInvitationFailed)
    return
  } finally {
    answering.value = null
  }
  if (choice === 'decline') {
    toast.info(t.value.homeInvitationDeclined)
    return
  }
  await refresh()
  toast.info(t.value.homeInvitationAccepted({ name: invitation.documentName }), {
    label: t.value.homeOpen,
    run: (toastId) => {
      toast.remove(toastId)
      open({ id: invitation.documentId })
    }
  })
}
</script>

<template>
  <CloudWorkspaceView
    v-model:view="view"
    :heading="t.homeSharedWithYou"
    :subtitle="t.homeSharedSubtitle"
    :documents="matching"
    :state="state"
    :quiet-when-empty="invitations.length > 0"
    @open="open"
    @refresh="refreshAll"
  >
    <template #before>
      <CloudReceivedInvitations
        :invitations="invitations"
        :answering="answering"
        :files="matching.length > 0"
        @answer="answer"
      />
    </template>
  </CloudWorkspaceView>
</template>
