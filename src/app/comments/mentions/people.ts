import type { EditorStore } from '@/app/editor/active-store'
import { appRuntimeConfig } from '@/app/runtime/config'
import { mentionableAgents } from '@/app/threads/live/mentions'
import { mockMentionPeople } from '@/app/threads/mock/mentions'

import type { KeptComments } from '../document'
import type { MentionPerson } from './links'

/**
 * Whom a comment may name: the document's agents, where threads run, then the people the server
 * lets see the document; no people elsewhere.
 */
export async function mentionablePeople(
  store: EditorStore | null | undefined,
  kept: KeptComments | undefined
): Promise<readonly MentionPerson[]> {
  if (appRuntimeConfig.mockThreads) return mockMentionPeople()
  const people = (await kept?.people()) ?? []
  return [...(await mentionableAgents(store)), ...people]
}
