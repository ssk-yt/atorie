import { expect, test } from 'bun:test'

import { documentOfLink, listDocuments, resolveDocument } from '#headless/find'

const SERVER = 'https://atorie.example'
const ID = '11111111-1111-4111-8111-111111111111'

const document = (id: string, name: string, updatedAt: string, workspaceName = 'Mine') => ({
  id,
  name,
  updatedAt,
  workspaceName
})
type Listing = Parameters<typeof listDocuments>[0]
const cloud = {
  listWorkspaces: async () => ({ workspaces: [{ id: 'w', name: 'Mine' }] }),
  listDocuments: async () => [
    document('a', 'Landing page', '2026-01-01T00:00:00Z'),
    document('b', 'Landing page old', '2026-01-03T00:00:00Z')
  ],
  listSharedDocuments: async () => [document('c', '設定 画面', '2026-01-02T00:00:00Z', 'Theirs')]
} as Partial<Record<keyof Listing, unknown>> as Listing

test('lists own and shared documents, newest first', async () => {
  expect((await listDocuments(cloud)).map(({ id }) => id)).toEqual(['b', 'c', 'a'])
})

test('finds a document by its exact name before others that hold it', async () => {
  expect(await resolveDocument(cloud, 'landing PAGE', SERVER)).toBe('a')
  expect(await resolveDocument(cloud, '画面', SERVER)).toBe('c')
  await expect(resolveDocument(cloud, 'landing', SERVER)).rejects.toThrow('Several documents')
  await expect(resolveDocument(cloud, 'nothing', SERVER)).rejects.toThrow('find_documents')
})

test('takes an ID or a link of its own server, and no other link', async () => {
  expect(await resolveDocument(cloud, ID.toUpperCase(), SERVER)).toBe(ID)
  expect(documentOfLink('Landing page', SERVER)).toBeNull()
  expect(() => documentOfLink(`https://elsewhere.example/documents/${ID}`, SERVER)).toThrow()
})
