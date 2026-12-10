<script setup lang="ts">
import { useNow } from '@vueuse/core'
import { computed } from 'vue'

import type { ReceivedInvitation } from '@open-pencil/cloud/contract'
import { DAY_MS } from '@open-pencil/std/timing'
import { useCloudMessages } from '@open-pencil/vue/i18n'

import { DOCUMENT_KIND_ICONS } from '@/components/document/kinds'
import AppButton from '@/components/ui/button/AppButton.vue'

/**
 * Fork (docs/07 §9.1): invitations waiting for the signed-in person, above the files of Shared
 * with you. Each says what it opens, who sent it, and with what access, and is accepted or
 * declined here; the documents cannot be previewed until accepted.
 */
const {
  invitations,
  answering = null,
  files = false
} = defineProps<{
  invitations: readonly ReceivedInvitation[]
  /** The invitation being answered, whose buttons wait. */
  answering?: { id: string; answer: 'accept' | 'decline' } | null
  /** Files follow, so the list below is headed. */
  files?: boolean
}>()
const emit = defineEmits<{
  answer: [invitation: ReceivedInvitation, answer: 'accept' | 'decline']
}>()

const t = useCloudMessages()
const now = useNow({ interval: 60_000 })

const cards = computed(() =>
  invitations.map((invitation) => {
    const days = Math.ceil((Date.parse(invitation.expiresAt) - now.value.getTime()) / DAY_MS)
    return {
      invitation,
      from: invitation.inviterName
        ? t.value.homeInvitedBy({ name: invitation.inviterName })
        : t.value.homeInviterUnknown,
      access: invitation.permission === 'edit' ? t.value.canEdit : t.value.viewOnly,
      left: days > 1 ? t.value.homeInvitationDaysLeft(days) : t.value.homeInvitationEndsToday
    }
  })
)
const busy = (id: string) => answering?.id === id
const loading = (id: string, answer: 'accept' | 'decline') =>
  answering?.id === id && answering.answer === answer
</script>

<template>
  <section
    v-if="invitations.length"
    class="flex flex-col gap-3"
    aria-labelledby="home-invitations-heading"
  >
    <h2 id="home-invitations-heading" class="text-xs font-semibold text-muted">
      {{ t.homeInvitations }} · {{ invitations.length }}
    </h2>
    <ul
      class="grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))]"
    >
      <li
        v-for="card in cards"
        :key="card.invitation.id"
        data-test-id="home-invitation"
        class="flex min-w-0 flex-col overflow-hidden rounded-lg border border-primary/35 bg-panel"
      >
        <div
          class="relative flex aspect-video items-center justify-center border-b border-border bg-panel-field"
        >
          <component
            :is="DOCUMENT_KIND_ICONS[card.invitation.kind]"
            class="size-8 text-muted/40"
            aria-hidden="true"
          />
          <span
            class="absolute top-2 inset-s-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-3xs font-semibold text-on-accent"
          >
            <icon-lucide-user-plus class="size-3" aria-hidden="true" />
            {{ t.homeInvitation }}
          </span>
          <span
            class="absolute top-2 inset-e-2 rounded-full bg-black/55 px-2 py-0.5 text-3xs text-surface"
          >
            {{ card.left }}
          </span>
        </div>
        <div class="px-2.5 pt-2">
          <div class="flex min-w-0 items-center gap-1.5">
            <component
              :is="DOCUMENT_KIND_ICONS[card.invitation.kind]"
              :class="[
                'size-3.5 shrink-0',
                card.invitation.kind === 'board' ? 'text-board' : 'text-primary'
              ]"
              aria-hidden="true"
            />
            <span class="min-w-0 truncate text-xs font-medium">
              {{ card.invitation.documentName }}
            </span>
          </div>
          <div class="mt-1 flex min-w-0 items-center gap-1.5 text-3xs text-muted">
            <span class="min-w-0 truncate">{{ card.from }}</span>
            <span class="shrink-0 rounded-full bg-panel-field px-1.5 leading-4 text-surface">
              {{ card.access }}
            </span>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2 p-2.5">
          <AppButton
            size="sm"
            variant="ghost"
            data-test-id="home-invitation-decline"
            :disabled="busy(card.invitation.id)"
            :loading="loading(card.invitation.id, 'decline')"
            @click="emit('answer', card.invitation, 'decline')"
          >
            {{ t.homeInvitationDecline }}
          </AppButton>
          <AppButton
            size="sm"
            color="primary"
            variant="solid"
            data-test-id="home-invitation-accept"
            :disabled="busy(card.invitation.id)"
            :loading="loading(card.invitation.id, 'accept')"
            @click="emit('answer', card.invitation, 'accept')"
          >
            {{ t.homeInvitationAccept }}
          </AppButton>
        </div>
      </li>
    </ul>
    <h2 v-if="files" class="mt-3 text-xs font-semibold text-muted">{{ t.homeFiles }}</h2>
  </section>
</template>
