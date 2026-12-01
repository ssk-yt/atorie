import { describe, expect, test } from 'bun:test'

import { brandTranslations, PRODUCT_NAME } from '#vue/i18n/brand'

/* The product's name in every message (fork, docs/07 §9.1). */

describe('the product’s name in messages', () => {
  test('a message about the app names Atorie, in any language', () => {
    expect(
      brandTranslations({
        productName: 'OpenPencil Cloud',
        welcomeTitle: 'OpenPencil で一緒にデザイン',
        restart: 'Restart OpenPencil to start using the new version.'
      })
    ).toEqual({
      productName: `${PRODUCT_NAME} Cloud`,
      welcomeTitle: `${PRODUCT_NAME} で一緒にデザイン`,
      restart: `Restart ${PRODUCT_NAME} to start using the new version.`
    })
  })

  test('a locale’s components, and a count’s forms, are named too', () => {
    expect(
      brandTranslations({
        'cloud.editor': { files: { one: 'One OpenPencil file', many: '{count} OpenPencil files' } }
      })
    ).toEqual({
      'cloud.editor': {
        files: { one: `One ${PRODUCT_NAME} file`, many: `{count} ${PRODUCT_NAME} files` }
      }
    })
  })

  test('a message about the OpenPencil project itself keeps its name', () => {
    expect(
      brandTranslations({
        menu: { github: 'OpenPencil on GitHub', sitePoweredBy: 'Powered by OpenPencil' }
      })
    ).toEqual({ menu: { github: 'OpenPencil on GitHub', sitePoweredBy: 'Powered by OpenPencil' } })
  })
})
