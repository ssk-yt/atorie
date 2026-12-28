import { params } from '@nanostores/i18n'

import { i18n } from '#vue/i18n/create'

export const updatesMessageDefaults = {
  upToDate: 'OpenPencil is up to date',
  noNotes: 'This release has no release notes.',
  later: 'Later',
  retry: 'Try Again',
  downloadProgressUnknown: params('{downloaded} downloaded'),
  installing: 'Installing…',
  installed: params('OpenPencil {version} is installed'),
  restartToFinish: 'Restart OpenPencil to start using the new version.',
  restartNow: 'Restart Now',
  installFailed: params('Could not install the update: {error}'),
  restartFailed: params('Could not restart OpenPencil: {error}'),
  unavailable: 'Updates are not available yet. Publish a signed release with latest.json first.',
  checkFailed: params('Could not check for updates: {error}'),
  webUpdateReady: 'A new version of OpenPencil is ready',
  // Fork (docs/07 §9.1): the button beside the tabs that names an update, and the dialog it opens.
  updateButton: 'Update',
  updateButtonTip: params('OpenPencil {version} is available'),
  newVersion: 'A new version is available',
  versionChange: params('Update from {current} to {version}'),
  updateAndRestart: 'Update and Restart',
  downloading: 'Downloading…',
  couldNotDownload: 'Could not download the update. Check your connection.',
  reload: 'Reload',
  settingsSection: 'Updates',
  // Fork: the version this build shows, on the web as well.
  version: 'Version',
  checkOnStartup: 'Check for updates on startup',
  checkOnStartupDescription:
    'Looks for a new version shortly after the desktop app opens. Check for Updates in the menu still runs when this is off.',
  channel: 'Update channel',
  channelDescription:
    'Nightly builds come from the newest code every night and can break. Switching back to Stable installs the current stable release at the next check.',
  channelStable: 'Stable',
  channelNightly: 'Nightly'
} as const

export const updatesMessages = i18n('updates', updatesMessageDefaults)
