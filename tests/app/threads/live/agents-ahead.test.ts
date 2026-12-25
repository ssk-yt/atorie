import { afterEach, describe, expect, test } from 'bun:test'

import { effectScope, nextTick, shallowRef, type EffectScope } from 'vue'

import { SceneGraph } from '@open-pencil/scene-graph'
import type { AgentDef } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { tellThreadsAboutCloud } from '@/app/threads/live/access'
import { agentsNowOrAhead, followAgentsAhead } from '@/app/threads/live/agents-ahead'
import { templateAgents } from '@/app/threads/live/templates'

const pinned: AgentDef = { ...templateAgents()[0], model: 'claude-opus-5-5' }

/** A Cloud whose documents are all in one workspace, with one agent on a pinned model. */
function cloud() {
  const state = {
    ref: { serverId: 'server', workspaceId: 'workspace' },
    agents: [pinned, { broken: true }],
    defaultAgent: null,
    seeded: true,
    canEdit: true
  }
  const answer = async () => state
  tellThreadsAboutCloud({
    isCloudBinding: (binding) => binding?.providerId === 'cloud',
    viewsCloudDocument: () => false,
    viewerReadsThreads: () => false,
    joinThreadsRoom: async () => null,
    inbox: () => null,
    saveVersion: async () => undefined,
    agents: {
      forDocument: answer,
      forWorkspace: answer,
      seed: answer,
      put: answer,
      remove: answer,
      setDefault: answer
    }
  })
}

function documentOf(providerId: string): EditorStore {
  const store = Object.create(null)
  store.graph = new SceneGraph()
  store.getStorageBinding = () => ({ providerId, documentId: 'document' })
  return store
}

let scope: EffectScope | null = null
afterEach(() => scope?.stop())

async function follow(first: EditorStore) {
  const open = shallowRef<EditorStore | null>(first)
  scope = effectScope()
  scope.run(() => followAgentsAhead(open))
  await Bun.sleep(0)
  return open
}

describe('the agents of a document with no threads yet', () => {
  test('are its workspace’s, so its composer names the model they run on', async () => {
    cloud()
    await follow(documentOf('cloud'))
    expect(agentsNowOrAhead(undefined)).toEqual([pinned])
    expect(agentsNowOrAhead([])).toEqual([pinned])
    // Its room's own, once it has any.
    const [, other] = templateAgents()
    expect(agentsNowOrAhead([other])).toEqual([other])
  })

  test('are not those of the document in front before', async () => {
    cloud()
    const open = await follow(documentOf('cloud'))
    open.value = documentOf('file')
    await nextTick()
    expect(agentsNowOrAhead(undefined)).toEqual([])
  })
})
