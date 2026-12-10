import { noop } from 'es-toolkit'
import { computed } from 'vue'

import type { CloudServicesClient } from '@open-pencil/cloud/client'

import type { CloudAIWorkspace } from '@/app/cloud/ai/access'
import type { HomeCloudWorkspace } from '@/app/cloud/home'
import type { CloudAccount } from '@/app/cloud/servers/store'
import type { EditorStore } from '@/app/editor/session'
import type { SaveDestination, SaveFailure } from '@/app/storage/save-to/model'
import type { WorkspaceAgentsCloud } from '@/app/threads/live/access'

/**
 * What a build without Cloud (`VITE_OPENPENCIL_CLOUD=off`) resolves `@/app/cloud/integration`
 * to: the same names, offering nothing. Only types come from Cloud's modules, so none of its code
 * is bundled.
 */
export const CLOUD_INCLUDED: boolean = false

// Still the identifier Home and Save to compare locations with; no provider registers it.
export { CLOUD_STORAGE_PROVIDER_ID } from '@/app/cloud/sessions/token'

/** The tour lives in OpenPencil Cloud's gallery, which a build without Cloud cannot reach. */
export async function fetchOfficialTour(): Promise<Uint8Array | null> {
  return null
}

/** Nothing opens from a Cloud link without Cloud. */
export const openingCloudLink = computed(() => false)

/** No account on OpenPencil Cloud without Cloud. */
export const officialCloudSignedIn = computed(() => false)

export type { CloudAIWorkspace } from '@/app/cloud/ai/access'

export const cloudAIAvailable = computed(() => false)
export const cloudAIIdentity = computed<string | null>(() => null)
export const cloudBillingURL = computed<string | null>(() => null)

export function cloudAIClient(): CloudServicesClient | null {
  return null
}

export async function cloudAIWorkspaces(): Promise<CloudAIWorkspace[]> {
  return []
}

export async function firstCloudAIWorkspace(): Promise<CloudAIWorkspace | null> {
  return null
}

export function cloudOwnsWorkspace(): boolean | null {
  return null
}

export function renewCloudAIToken(): void {
  // Without Cloud there is no token to drop.
}

export async function cloudMonthlyAllowance(): Promise<number | null> {
  return null
}

export function startCloud(): () => void {
  return noop
}

export function isCloudBinding(): boolean {
  return false
}

export function viewsCloudDocument(): boolean {
  return false
}

export function viewerReadsThreads(): boolean {
  return false
}

/** Without Cloud no document has a threads room; its threads stay on this machine. */
/** Without Cloud, no inbox but this machine's. */
export function cloudThreadsInbox(): null {
  return null
}

export async function joinCloudThreadsRoom(): Promise<null> {
  return null
}

const noWorkspaceAgents = () => Promise.reject(new Error('This build has no Cloud'))

/** Without Cloud no workspace keeps agents: every document keeps its own. */
export const cloudWorkspaceAgents: WorkspaceAgentsCloud = {
  forDocument: async () => null,
  forWorkspace: async () => null,
  seed: noWorkspaceAgents,
  put: noWorkspaceAgents,
  remove: noWorkspaceAgents,
  setDefault: noWorkspaceAgents
}

/** Save, as it is without Cloud. */
export function saveDocument(store: EditorStore): Promise<unknown> {
  return store.saveFigFile()
}

export function cloudDocumentAddress(): { path: string; query: Record<string, string> } | null {
  return null
}

export function isVersionHistoryOpen(): boolean {
  return false
}

export function openCloudShare(): boolean {
  return false
}
export const openVersionDialog = noop
export const openVersionHistory = noop

export function shownEditorStore<Store>(store: Store): Store {
  return store
}

export function versionPreviewKey(): string {
  return ''
}

export async function cloudSaveDestinations(): Promise<SaveDestination[]> {
  return []
}

export function signInToSaveTo(): boolean {
  return false
}

export async function cloudUploadFailure(): Promise<SaveFailure | null> {
  return null
}

export function useHomeCloud() {
  return {
    signedIn: computed(() => false),
    checking: computed(() => false),
    account: computed<(CloudAccount & { host: string }) | null>(() => null),
    workspaces: computed<HomeCloudWorkspace[]>(() => []),
    serverId: computed<string | null>(() => null),
    invitationCount: computed(() => 0),
    connect: noop,
    openAccount: noop,
    newWorkspace: noop,
    signOut: () => Promise.resolve()
  }
}

export function onCloudVersionRestored(): () => void {
  return () => undefined
}

export async function saveVersionBeforeRun(): Promise<void> {
  throw new Error('This build has no Cloud')
}

/** Without Cloud there are no versions to copy. */
export function onCloudVersionDuplicated(): void {
  return undefined
}

export function cloudPlaceName(): null {
  return null
}
