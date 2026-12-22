import { compact, orderBy } from 'es-toolkit/array'

import type { CloudAPIClient } from '@open-pencil/cloud/client'
import { parseCloudLinkPath } from '@open-pencil/cloud/contract'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type FoundDocument = {
  id: string
  name: string
  workspace: string
  updated_at: string
}

type Listing = Pick<CloudAPIClient, 'listWorkspaces' | 'listDocuments' | 'listSharedDocuments'>

/** Every document the account can open, its workspaces' and those shared with it, newest first. */
export async function listDocuments(cloud: Listing): Promise<FoundDocument[]> {
  const [{ workspaces }, shared] = await Promise.all([
    cloud.listWorkspaces(),
    cloud.listSharedDocuments()
  ])
  const own = await Promise.all(
    workspaces.map(async (workspace) =>
      (await cloud.listDocuments(workspace.id)).map((document) => ({
        ...document,
        workspaceName: workspace.name
      }))
    )
  )
  return orderBy(
    [...own.flat(), ...shared].map((document) => ({
      id: document.id,
      name: document.name,
      workspace: document.workspaceName,
      updated_at: document.updatedAt
    })),
    [(document) => Date.parse(document.updated_at)],
    ['desc']
  )
}

const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase()

/** The documents whose name holds every word of `query`. */
export function matchDocuments(documents: readonly FoundDocument[], query: string) {
  const words = compact(fold(query).split(/\s+/))
  return documents.filter((document) => words.every((word) => fold(document.name).includes(word)))
}

/** The document a link names, or null for text that is no Atorie link. */
export function documentOfLink(text: string, server: string): { id: string } | null {
  if (!URL.canParse(text)) return null
  const url = new URL(text)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.origin !== new URL(server).origin)
    throw new Error(`That link is not one of ${new URL(server).origin}`)
  const link = parseCloudLinkPath(url.pathname)
  if (link?.kind !== 'documents')
    throw new Error('Only links to a document of your own or shared with you can be opened here')
  return { id: link.id }
}

/** The one document a link, an ID, or a name means; names that fit several ask which. */
export async function resolveDocument(cloud: Listing, text: string, server: string) {
  const asked = text.trim()
  const linked = documentOfLink(asked, server)
  if (linked) return linked.id
  if (UUID.test(asked)) return asked.toLowerCase()
  const documents = await listDocuments(cloud)
  const exact = documents.filter((document) => fold(document.name) === fold(asked))
  const found = exact.length > 0 ? exact : matchDocuments(documents, asked)
  if (found.length === 1) return found[0].id
  if (found.length === 0)
    throw new Error(`No document is called "${asked}"; find_documents lists them`)
  const names = found
    .slice(0, 10)
    .map((document) => `"${document.name}" in ${document.workspace} (${document.id})`)
  throw new Error(`Several documents fit "${asked}". Open one by its ID: ${names.join(', ')}`)
}
