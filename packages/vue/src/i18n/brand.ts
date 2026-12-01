import type { ComponentsJSON } from '@nanostores/i18n'

/*
 * The product's name in every message (fork, docs/07 §9.1): the app is Atorie, a fork of
 * OpenPencil, and its messages say so without changing each message upstream writes, in every
 * language. Messages about the OpenPencil project itself keep its name: its documentation and
 * repository, its donations, "Powered by", and what the app would share with the OpenPencil team.
 */

export const PRODUCT_NAME = 'Atorie'
const UPSTREAM_NAME = /OpenPencil/g

/** Messages that name the OpenPencil project itself, by key, kept as they are. */
const UPSTREAM_MESSAGES = new Set([
  // Help menu
  'documentation',
  'github',
  'supportOpenPencil',
  // The gallery's footer
  'sitePoweredBy',
  // Usage stats, error reports, and donations go to the OpenPencil team
  'sharingTitle',
  'sharingDescription',
  'sharingQuestionTitle',
  'sharingQuestionDescription',
  'supportTitle',
  'supportDescription',
  'reportErrorDescription',
  'reportProblemDescription',
  'reportDocumentDescription'
])

type Translation = ComponentsJSON[string] | ComponentsJSON[string][string]

function branded<T extends Translation>(translation: T, key: string | null): T {
  if (typeof translation === 'string') {
    if (key !== null && UPSTREAM_MESSAGES.has(key)) return translation
    return translation.replace(UPSTREAM_NAME, PRODUCT_NAME) as T
  }
  const result: Record<string, Translation> = {}
  for (const [name, value] of Object.entries(translation)) result[name] = branded(value, name)
  return result as T
}

/**
 * Names the product in a component's base messages or a locale's components, as the i18n store
 * reads them (`createI18n`'s `preprocessors`).
 */
export function brandTranslations<T extends Record<string, Translation>>(translations: T): T {
  return branded(translations, null)
}
