import type { Meta, StoryObj } from '@storybook/vue3-vite'

import type { ReleaseInfo, UpdaterState } from '@/app/shell/updater/session'

import UpdateDialog from './UpdateDialog.vue'

const release: ReleaseInfo = {
  version: '0.1.15',
  currentVersion: '0.1.14',
  notes: `### 改善

- エージェントが実行中かどうかと経過時間を、入力欄のすぐ上に常に表示

### 修正

- 返答の出力中に上へスクロールしても、一番下へ引き戻される問題
- 長い返答の出力中に画面が固まる問題`
}

type Args = { state: UpdaterState | null }
type Story = StoryObj<Args>

const meta = {
  title: 'App/Shell/Update Dialog',
  component: UpdateDialog,
  parameters: { layout: 'fullscreen' }
} satisfies Meta<Args>

export default meta

export const Available: Story = { args: { state: { status: 'available', release } } }

export const WithoutNotes: Story = {
  args: { state: { status: 'available', release: { ...release, notes: '' } } }
}

export const Downloading: Story = {
  args: {
    state: {
      status: 'downloading',
      release,
      progress: { downloaded: 23_500_000, total: 61_200_000 }
    }
  }
}

export const DownloadingUnknownSize: Story = {
  args: { state: { status: 'downloading', release, progress: { downloaded: 23_500_000 } } }
}

export const DownloadFailed: Story = {
  args: { state: { status: 'failed', step: 'download', release, error: 'connection reset' } }
}

export const Installing: Story = { args: { state: { status: 'installing', release } } }

export const Installed: Story = { args: { state: { status: 'installed', release } } }
