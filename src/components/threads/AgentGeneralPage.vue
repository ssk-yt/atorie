<script setup lang="ts">
import { computed } from 'vue'

import { threadsLive } from '@/app/threads/enabled'
import { workspaceEditing } from '@/app/threads/live/agents'
import { MAX_PARALLEL, setMaxParallel } from '@/app/threads/live/hints'
import { agentDefs, agentEditor, threadConfig } from '@/app/threads/mock/agents'
import { mockUI, SCHEDULER } from '@/app/threads/mock/store'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsPage from '@/components/settings/layout/SettingsPage.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppInput from '@/components/ui/input/AppInput.vue'
import AppSelect from '@/components/ui/select/AppSelect.vue'
import AppSwitch from '@/components/ui/toggle/AppSwitch.vue'
import { settingsSelectUI } from '@/theme/settings/controls'

import CLIPlaceSection from './CLIPlaceSection.vue'

/**
 * The Agents dialog's General page: the document's thread rules, which everyone who edits it
 * shares, and this machine's own settings, which nobody else sees. Changes apply at once.
 */

/** A whole number from an input, kept within `min`..`max`; anything else leaves the value. */
function bounded(read: () => number, write: (n: number) => void, min: number, max: number) {
  return computed({
    get: () => String(read()),
    set: (value: string) => {
      const n = Number(value)
      if (Number.isFinite(n)) write(Math.min(max, Math.max(min, Math.round(n))))
    }
  })
}
const maxHops = bounded(
  () => threadConfig.maxHops,
  (n) => (threadConfig.maxHops = n),
  1,
  10
)
// Live, the Companion keeps it; the mock keeps it here.
const ceiling = bounded(
  () => SCHEDULER.ceiling,
  (n) => {
    if (threadsLive) void setMaxParallel(n)
    else SCHEDULER.ceiling = n
  },
  1,
  MAX_PARALLEL
)

const agentOptions = computed(() => agentDefs.map((d) => ({ value: d.name, label: d.name })))

const SCALE_AT = [0.75, 0.6, 0.5, 0.4].map((z) => ({
  value: String(z),
  label: `${Math.round(z * 100)}% 未満`
}))
const FOLD_AT = [0.35, 0.25, 0.15].map((z) => ({
  value: String(z),
  label: `${Math.round(z * 100)}% 未満`
}))
const DEFAULT_SCALE = 0.6
const DEFAULT_FOLD = 0.35

/** A zoom preference as a switch (0 = off) and the threshold it uses when on. */
function zoomPref(key: 'scaleBelowZoom' | 'foldBelowZoom', fallback: number) {
  let last = mockUI[key] || fallback
  return {
    on: computed({
      get: () => mockUI[key] > 0,
      set: (on: boolean) => (mockUI[key] = on ? last : 0)
    }),
    at: computed({
      get: () => String(mockUI[key] || last),
      set: (value: string) => {
        last = Number(value)
        if (mockUI[key] > 0) mockUI[key] = last
      }
    })
  }
}
const scale = zoomPref('scaleBelowZoom', DEFAULT_SCALE)
const fold = zoomPref('foldBelowZoom', DEFAULT_FOLD)
</script>

<template>
  <SettingsPage>
    <div class="flex flex-col gap-6">
      <!-- A workspace's page (issue #5): only what its documents share, the default agent -->
      <SettingsSection v-if="workspaceEditing">
        <template #title>このワークスペース</template>
        <template #description>このワークスペースのすべての文書に共有されます</template>
        <SettingsGroup>
          <SettingsRow
            label="既定のエージェント"
            description="+ で始めるスレッドと、未解決コメントをまとめてスレッドにするときに使います"
          >
            <AppSelect
              v-model="threadConfig.defaultAgent"
              :options="agentOptions"
              label="既定のエージェント"
              size="sm"
              :ui="settingsSelectUI"
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection v-else>
        <template #title>この文書</template>
        <template #description>この文書を編集できる人全員に共有されます</template>
        <SettingsGroup>
          <SettingsRow
            label="ホップ上限"
            description="人が発言してから、エージェント同士が送り合える回数。超えると止めて受信箱に知らせます"
          >
            <AppInput
              v-model="maxHops"
              type="number"
              :min="1"
              :max="10"
              class="w-20"
              aria-label="ホップ上限"
            />
          </SettingsRow>
          <SettingsRow
            label="既定のエージェント"
            description="+ で始めるスレッドと、未解決コメントをまとめてスレッドにするときに使います"
          >
            <AppSelect
              v-model="threadConfig.defaultAgent"
              :options="agentOptions"
              label="既定のエージェント"
              size="sm"
              :ui="settingsSelectUI"
            />
          </SettingsRow>
          <SettingsRow
            as="label"
            label="大きなランの前に版を保存"
            description="アンカーが 5 レイヤー以上か、まとめ役のランの前に、戻せる版を残します(共同編集中の文書だけ)"
          >
            <AppSwitch
              v-model="threadConfig.versionBeforeLargeRuns"
              label="大きなランの前に版を保存"
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection>
        <template #title>このマシン</template>
        <template #description>自分だけの設定です。共同編集者には影響しません</template>
        <SettingsGroup>
          <SettingsRow
            label="同時に動かすスレッド"
            description="このマシンで同時に動かす上限。超えた分は順番待ちになります"
          >
            <AppInput
              v-model="ceiling"
              type="number"
              :min="1"
              :max="MAX_PARALLEL"
              class="w-20"
              aria-label="同時に動かすスレッド"
            />
          </SettingsRow>
          <SettingsRow
            label="引いたら一緒に縮める"
            description="ズームがこれより小さいと、窓・一覧・バッジがキャンバスと一緒に縮みます"
          >
            <div class="flex items-center gap-2">
              <span :class="{ 'pointer-events-none opacity-40': !scale.on.value }"
                ><AppSelect
                  v-model="scale.at.value"
                  :options="SCALE_AT"
                  label="縮め始めるズーム"
                  size="sm"
                  :ui="settingsSelectUI"
              /></span>
              <AppSwitch v-model="scale.on.value" label="引いたら一緒に縮める" />
            </div>
          </SettingsRow>
          <SettingsRow
            label="さらに引いたら札にたたむ"
            description="ズームがこれより小さいと、窓を 1 行の札にたたみます"
          >
            <div class="flex items-center gap-2">
              <span :class="{ 'pointer-events-none opacity-40': !fold.on.value }"
                ><AppSelect
                  v-model="fold.at.value"
                  :options="FOLD_AT"
                  label="たたむズーム"
                  size="sm"
                  :ui="settingsSelectUI"
              /></span>
              <AppSwitch v-model="fold.on.value" label="さらに引いたら札にたたむ" />
            </div>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <CLIPlaceSection />
    </div>

    <template #footer>
      <AppButton variant="ghost" size="sm" @click="agentEditor.open = false">閉じる</AppButton>
    </template>
  </SettingsPage>
</template>
