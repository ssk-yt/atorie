<script setup lang="ts">
import * as v from 'valibot'
import { computed, ref, watch } from 'vue'

import { CLI_LABELS, cliNameSchema } from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import { companionRuntime } from '@/app/threads/companion/runtime'
import { threadsLive } from '@/app/threads/enabled'
import {
  agentsTargetOf,
  deleteAgentLive,
  reshowWorkspaceAgents,
  saveAgentLive,
  stopEditingWorkspaceAgents,
  workspaceEditing,
  type AgentsTarget
} from '@/app/threads/live/agents'
import {
  ensureLiveRoom,
  liveModel,
  liveRoom,
  liveSkills,
  menuModels
} from '@/app/threads/live/session'
import { roomWorkspace } from '@/app/threads/live/workspace-agents'
import {
  agentDef,
  agentDefs,
  agentEditor,
  deleteAgent,
  editAgent,
  EFFORTS,
  MODELS,
  saveAgent,
  SKILLS,
  TOOL_GROUPS,
  type AgentDef
} from '@/app/threads/mock/agents'
import { SCHEDULER } from '@/app/threads/mock/store'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsPage from '@/components/settings/layout/SettingsPage.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppConfirmationDialog from '@/components/ui/dialog/AppConfirmationDialog.vue'
import AppDialogHeader from '@/components/ui/dialog/AppDialogHeader.vue'
import AppDialogRoot from '@/components/ui/dialog/AppDialogRoot.vue'
import AppInput from '@/components/ui/input/AppInput.vue'
import AppTextarea from '@/components/ui/input/AppTextarea.vue'
import AppSelect from '@/components/ui/select/AppSelect.vue'
import SegmentedControl from '@/components/ui/select/SegmentedControl.vue'
import AppTabsContent from '@/components/ui/tabs/AppTabsContent.vue'
import AppTabsList from '@/components/ui/tabs/AppTabsList.vue'
import AppTabsRoot from '@/components/ui/tabs/AppTabsRoot.vue'
import AppTabsTrigger from '@/components/ui/tabs/AppTabsTrigger.vue'
import AppSwitch from '@/components/ui/toggle/AppSwitch.vue'
import { settingsSelectUI } from '@/theme/settings/controls'

import AgentGeneralPage from './AgentGeneralPage.vue'
import Avatar from './Avatar.vue'

/**
 * Adding and editing agents, built like Settings: the roster as the dialog's side list, and one
 * agent's settings as sections of rows. A definition has who it is (name, color, role), how it
 * runs (which coding agent, model, effort, permission mode), what it may use (tool groups,
 * skills), how it behaves (orchestrator, replies to comments, turn limit), and its instructions.
 */
const NEW = '@new'
const GENERAL = '@general'
const COLORS = [
  '#7c3aed',
  '#4f46e5',
  '#2563eb',
  '#0284c7',
  '#0d9488',
  '#059669',
  '#65a30d',
  '#d97706',
  '#ea580c',
  '#db2777',
  '#e11d48',
  '#475569'
]

const blank = (): AgentDef => ({
  name: '',
  description: '',
  color: COLORS[agentDefs.length % COLORS.length],
  runtime: 'claude',
  // Live, the CLI's own short name, which follows its newest model.
  model: threadsLive ? 'opus' : 'Opus 5.5',
  effort: 'medium',
  mode: 'auto',
  tools: ['read', 'edit', 'export', 'comment', 'threads'],
  skills: [],
  maxTurns: 40,
  replyPolicy: 'never',
  orchestrates: false,
  prompt: ''
})

const form = ref<AgentDef>(blank())
const current = computed(() => (agentEditor.general ? GENERAL : (agentEditor.name ?? NEW)))
watch(
  () => [agentEditor.open, agentEditor.name] as const,
  ([open, name]) => {
    if (!open) return
    const def = name ? agentDef(name) : undefined
    form.value = def ? { ...def, tools: [...def.tools], skills: [...def.skills] } : blank()
  },
  { immediate: true }
)

// Live, the CLIs the Companion found on this machine.
const installed = computed(() => {
  if (!threadsLive) return new Set(SCHEDULER.providers.filter((p) => p.installed).map((p) => p.id))
  return new Set(cliNameSchema.options.filter((cli) => companionRuntime.hello?.clis[cli]?.found))
})
const runtimeOptions = computed(() =>
  cliNameSchema.options.map((value) => ({
    value,
    label: CLI_LABELS[value],
    disabled: !installed.value.has(value)
  }))
)
/**
 * The models of the agent's CLI. Where the CLI has a short name for a line's newest (`opus`), that
 * comes first: the agent moves on to the next version by itself.
 */
const modelOptions = computed(() => {
  const { runtime: cli, model } = form.value
  if (!threadsLive) return MODELS[cli].map((name) => ({ value: name, label: name }))
  const { newest, older } = menuModels(cli)
  const options = [
    ...newest.flatMap((option) =>
      option.aliases
        .slice(0, 1)
        .map((alias) => ({ value: alias, label: `${option.label}(常に最新)` }))
    ),
    ...[...newest, ...older].map((option) => ({ value: option.id, label: option.label }))
  ]
  // One this machine does not offer stays as it is, until another is chosen.
  if (model && !options.some((option) => option.value === model))
    options.push({ value: model, label: model })
  return options
})
const effortOptions = computed(() => {
  const { runtime: cli, model } = form.value
  const efforts = threadsLive ? liveModel(cli, model)?.efforts : undefined
  return efforts?.length
    ? efforts.map((effort) => ({ value: effort, label: effort }))
    : EFFORTS[cli]
})
// A level the chosen model does not take gives way to the model's own.
watch(effortOptions, (options) => {
  if (!agentEditor.open || options.some((option) => option.value === form.value.effort)) return
  form.value.effort = liveModel(form.value.runtime, form.value.model)?.defaultEffort ?? 'medium'
})
const MODES = [
  { value: 'auto', label: 'Auto', hint: '設計ツールは自動で許可し、それ以外は確認する' },
  { value: 'ask', label: 'Ask', hint: '編集のたびに確認する' },
  { value: 'plan', label: 'Plan', hint: '計画だけ立てて、編集はしない' }
]
const modeHint = computed(() => MODES.find((m) => m.value === form.value.mode)?.hint ?? '')
const REPLIES = [
  { value: 'never', label: 'しない' },
  { value: 'whenAsked', label: '頼まれたときだけ' },
  { value: 'always', label: 'いつも' }
]

const nameError = computed(() => {
  const name = form.value.name
  if (!/^[a-z0-9_-]{2,32}$/.test(name)) return '英小文字・数字・- _ で 2〜32 文字'
  if (name !== agentEditor.name && agentDef(name)) return 'この名前はもう使われています'
  return ''
})

/** A switch's state for one item of a list field (tools, skills). */
function has(list: 'tools' | 'skills', id: string) {
  return computed({
    get: () => form.value[list].includes(id),
    set: (on: boolean) => {
      const items = form.value[list].filter((x) => x !== id)
      form.value[list] = on ? [...items, id] : items
    }
  })
}
const toolSwitches = TOOL_GROUPS.map((g) => ({ ...g, on: has('tools', g.id) }))
// Live, the skills the Companion ships; with a hint of what each is for.
const skillSwitches = computed(() =>
  (threadsLive
    ? liveSkills().map((skill) => ({ id: skill.id, hint: skill.description }))
    : SKILLS.map((id) => ({ id, hint: '' }))
  ).map(({ id, hint }) => ({
    id,
    hint,
    label: id.replace('atorie/', ''),
    on: has('skills', id)
  }))
)

const runtime = computed({
  get: () => form.value.runtime,
  set: (value: string) => {
    const parsed = v.safeParse(cliNameSchema, value)
    if (!parsed.success || parsed.output === form.value.runtime) return
    form.value.runtime = parsed.output
    // The other CLI's own default: the short name of its line's newest, where it has one.
    const first = modelOptions.value.at(0)
    if (first) form.value.model = first.value
  }
})
const maxTurns = computed({
  get: () => String(form.value.maxTurns),
  set: (value: string) => {
    const n = Number(value)
    if (Number.isFinite(n) && n >= 1) form.value.maxTurns = Math.min(200, Math.round(n))
  }
})

function select(value: string | number) {
  if (value === GENERAL) {
    agentEditor.general = true
    return
  }
  editAgent(value === NEW ? null : String(value))
}

/**
 * Where the dialog writes, live: the workspace's agents it shows from its page, or the open
 * document's, which are its workspace's where it shares them (issue #5).
 */
async function target(): Promise<AgentsTarget | null> {
  if (!threadsLive) return null
  return agentsTargetOf(workspaceEditing.value ? null : await ensureLiveRoom())
}

/** The workspace whose agents the dialog changes, as its note names it. */
const workspaceNote = computed(() => {
  if (workspaceEditing.value)
    return `ワークスペース「${workspaceEditing.value.name}」のエージェントです。このワークスペースのすべての文書で使われます`
  const room = threadsLive ? liveRoom() : null
  return room && roomWorkspace(room)
    ? 'この文書のワークスペースのエージェントです。ワークスペースのすべての文書で使われます。この文書だけの調整は、スレッド欄のエージェントの「この文書での追加の指示」で行います'
    : null
})

/** While the agent is being saved: the button says so, and takes no second press. */
const saving = ref(false)

/** Saves the agent and closes the dialog; a failure keeps it open, with what was typed. */
async function save() {
  if (nameError.value || saving.value) return
  // The form is reactive, which structuredClone cannot copy: copy its fields instead.
  const def = { ...form.value, tools: [...form.value.tools], skills: [...form.value.skills] }
  saving.value = true
  try {
    // Live, everyone who edits the document gets it; the list follows from the document.
    const to = await target()
    if (to) {
      await saveAgentLive(to, def)
      if ('workspace' in to) await reshowWorkspaceAgents()
    } else saveAgent(def, agentEditor.name)
    agentEditor.name = def.name
    agentEditor.open = false
  } catch (error) {
    console.warn('[threads] could not save the agent:', error)
    toast.error(
      'エージェントを保存できませんでした。名前がほかのエージェントと重なっていないか確かめてください'
    )
  } finally {
    saving.value = false
  }
}

// A workspace's page opened the dialog for its agents: closing it shows the document's again.
watch(
  () => agentEditor.open,
  (open) => {
    if (!open && workspaceEditing.value) stopEditingWorkspaceAgents(liveRoom())
  }
)

/** Deleting asks first: the agent goes from the document, or its workspace, for everyone. */
const confirmingDelete = ref(false)

async function remove() {
  const name = agentEditor.name
  if (!name) return
  const to = await target()
  if (!to) deleteAgent(name)
  else
    try {
      await deleteAgentLive(to, name)
      if ('workspace' in to) await reshowWorkspaceAgents()
    } catch (error) {
      console.warn('[threads] could not delete the agent:', error)
      toast.error('エージェントを削除できませんでした')
      return
    }
  editAgent(agentDefs.find((def) => def.name !== name)?.name ?? null)
}
</script>

<template>
  <AppDialogRoot
    :open="agentEditor.open"
    size="xl"
    height="full"
    :ui="{ content: 'w-[min(52.5rem,96vw)]' }"
    @update:open="(open: boolean) => (agentEditor.open = open)"
  >
    <AppDialogHeader
      heading="Agents"
      description="スレッドで動くエージェントの役割、動かし方、できることと、スレッド全体の決まりを決めます"
    />
    <p
      v-if="workspaceNote"
      class="flex items-center gap-1.5 border-b border-border px-4 py-2 text-2xs text-muted"
      data-test-id="agent-editor-workspace"
    >
      <icon-lucide-building-2 class="size-3.5 shrink-0" aria-hidden="true" />{{ workspaceNote }}
    </p>

    <AppTabsRoot :model-value="current" orientation="vertical" @update:model-value="select">
      <AppTabsList label="Agents">
        <AppTabsTrigger :value="GENERAL">
          <template #leading
            ><icon-lucide-settings-2 class="size-3.5" aria-hidden="true"
          /></template>
          全般
        </AppTabsTrigger>
        <AppTabsTrigger v-for="def in agentDefs" :key="def.name" :value="def.name">
          <template #leading><Avatar :name="def.name" :color="def.color" ai size="sm" /></template>
          {{ def.name }}
        </AppTabsTrigger>
        <AppTabsTrigger :value="NEW">
          <template #leading><icon-lucide-plus class="size-3.5" aria-hidden="true" /></template>
          追加
        </AppTabsTrigger>
      </AppTabsList>

      <AppTabsContent v-if="agentEditor.general" :value="GENERAL" as-child>
        <AgentGeneralPage />
      </AppTabsContent>
      <AppTabsContent v-else :value="current" as-child>
        <SettingsPage>
          <form id="agent-form" class="flex flex-col gap-6" @submit.prevent="save">
            <!-- Who -->
            <div class="flex items-center gap-3">
              <Avatar :name="form.name || '?'" :color="form.color" ai size="lg" />
              <div class="min-w-0">
                <div class="truncate text-sm font-semibold text-surface">
                  {{ form.name || '新しいエージェント' }}
                </div>
                <div class="truncate text-2xs text-muted">
                  {{ form.description || '役割を入れると、一覧や @ の候補に出ます' }}
                </div>
              </div>
            </div>

            <SettingsSection>
              <template #title>基本</template>
              <SettingsGroup>
                <SettingsRow label="名前" description="@メンションに使います">
                  <div class="flex w-52 flex-col items-end gap-1">
                    <AppInput
                      v-model.trim="form.name"
                      class="w-full font-mono"
                      placeholder="designer"
                      aria-label="名前"
                    />
                    <span v-if="form.name && nameError" class="text-2xs text-warning">{{
                      nameError
                    }}</span>
                  </div>
                </SettingsRow>
                <SettingsRow label="役割">
                  <AppInput
                    v-model="form.description"
                    class="w-52"
                    placeholder="レイアウトと見た目"
                    aria-label="役割"
                  />
                </SettingsRow>
                <SettingsRow label="色">
                  <div class="flex justify-end gap-1.5" role="radiogroup" aria-label="色">
                    <button
                      v-for="c in COLORS"
                      :key="c"
                      type="button"
                      role="radio"
                      :aria-checked="form.color === c"
                      class="size-4 rounded-full ring-offset-2 ring-offset-panel data-[on]:ring-2 data-[on]:ring-surface"
                      :data-on="form.color === c || undefined"
                      :style="{ background: c }"
                      :aria-label="c"
                      @click="form.color = c"
                    />
                  </div>
                </SettingsRow>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection>
              <template #title>動かし方</template>
              <SettingsGroup>
                <SettingsRow label="実行環境" description="このマシンに入っているものだけ選べます">
                  <SegmentedControl
                    v-model="runtime"
                    :options="runtimeOptions"
                    label="実行環境"
                    size="md"
                    :ui="{ root: 'w-52' }"
                  />
                </SettingsRow>
                <SettingsRow label="モデル">
                  <AppSelect
                    v-model="form.model"
                    :options="modelOptions"
                    label="モデル"
                    size="sm"
                    :ui="settingsSelectUI"
                  />
                </SettingsRow>
                <SettingsRow
                  label="Effort"
                  description="考える深さ。モデルによって選べる段階が違う"
                >
                  <AppSelect
                    v-model="form.effort"
                    :options="effortOptions"
                    label="Effort"
                    size="sm"
                    :ui="settingsSelectUI"
                  />
                </SettingsRow>
                <SettingsRow label="権限モード" :description="modeHint">
                  <AppSelect
                    v-model="form.mode"
                    :options="MODES"
                    label="権限モード"
                    size="sm"
                    :ui="settingsSelectUI"
                  />
                </SettingsRow>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection>
              <template #title>できること</template>
              <template #description>オフにした操作は、このエージェントには渡しません</template>
              <SettingsGroup>
                <SettingsRow
                  v-for="tool in toolSwitches"
                  :key="tool.id"
                  as="label"
                  :label="tool.label"
                  :description="tool.hint"
                >
                  <AppSwitch v-model="tool.on.value" :label="tool.label" />
                </SettingsRow>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection>
              <template #title>スキル</template>
              <SettingsGroup>
                <SettingsRow
                  v-for="skill in skillSwitches"
                  :key="skill.id"
                  as="label"
                  :label="skill.label"
                  :description="skill.hint || undefined"
                >
                  <AppSwitch v-model="skill.on.value" :label="skill.label" />
                </SettingsRow>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection>
              <template #title>振る舞い</template>
              <SettingsGroup>
                <SettingsRow
                  as="label"
                  label="まとめ役"
                  description="依頼を分けて他のエージェントに任せる。立てたスレッドは一覧で入れ子に表示"
                >
                  <AppSwitch v-model="form.orchestrates" label="まとめ役" />
                </SettingsRow>
                <SettingsRow label="コメントへの返信">
                  <AppSelect
                    v-model="form.replyPolicy"
                    :options="REPLIES"
                    label="コメントへの返信"
                    size="sm"
                    :ui="settingsSelectUI"
                  />
                </SettingsRow>
                <SettingsRow
                  label="最大ターン数"
                  description="1 回の返答で、ツールを呼べる回数の上限"
                >
                  <AppInput
                    v-model="maxTurns"
                    type="number"
                    :min="1"
                    :max="200"
                    class="w-20"
                    aria-label="最大ターン数"
                  />
                </SettingsRow>
              </SettingsGroup>
            </SettingsSection>

            <SettingsSection>
              <template #title>指示</template>
              <template #description>毎回の会話の最初に、このエージェントに渡します</template>
              <AppTextarea v-model="form.prompt" :rows="7" />
            </SettingsSection>
          </form>

          <template v-if="agentEditor.name" #footer-start>
            <AppButton color="error" variant="ghost" size="sm" @click="confirmingDelete = true">
              <icon-lucide-trash-2 class="size-3.5" aria-hidden="true" />
              削除
            </AppButton>
          </template>
          <!-- Saving closes the dialog; the × in its header closes it without saving. -->
          <template #footer>
            <AppButton
              color="primary"
              variant="solid"
              size="sm"
              type="submit"
              form="agent-form"
              :disabled="!!nameError"
              :loading="saving"
              >{{ saving ? '保存中…' : '保存' }}</AppButton
            >
          </template>
        </SettingsPage>
      </AppTabsContent>
    </AppTabsRoot>
    <AppConfirmationDialog
      v-model:open="confirmingDelete"
      :heading="`「${agentEditor.name ?? ''}」を削除しますか`"
      description="この文書を編集できる人全員から消えます。このエージェントのスレッドは残り、読めます"
      cancel-label="キャンセル"
      confirm-label="削除"
      tone="danger"
      @confirm="remove"
    />
  </AppDialogRoot>
</template>
