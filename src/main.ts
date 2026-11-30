import { reportBootFailure, runSupportGate } from '@/app/shell/support/gate'

// Keep this module free of the app bundle: it must evaluate on engines that
// cannot run the app so it can explain why (see src/app/shell/support/).
async function start(): Promise<void> {
  if (!(await runSupportGate())) return
  try {
    // A Companion on this machine opens the editor with its pairing after `#`, which the editor
    // keeps before a visitor who is not signed in is sent on to another page, without it.
    await import('@/app/threads/companion/pairing')
    // A Cloud server's root welcomes visitors who are not signed in before loading the editor.
    if (__OPENPENCIL_CLOUD_SITE__) {
      const { enterCloudSite } = await import('@/app/cloud-portal/site')
      if (!(await enterCloudSite())) return
    }
    // What this browser kept under the fork's old name moves before anything opens it.
    const { moveRenamedStorage } = await import('@/app/storage/renamed')
    await moveRenamedStorage()
    const { boot } = await import('./boot')
    await boot()
  } catch (error) {
    await reportBootFailure(error)
  }
}

void start()
