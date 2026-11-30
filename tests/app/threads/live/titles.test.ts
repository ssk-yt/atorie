import { describe, expect, test } from 'bun:test'

import { titleText } from '@/app/threads/live/mentions'

describe('the title a thread started from a comment gets', () => {
  test('shows the comment’s words without Markdown’s marks', () => {
    expect(titleText('**一言批評:** 色 #2563EB は白文字とのコントラスト比が約 **5.2:1** で')).toBe(
      '一言批評: 色 #2563EB は白文字とのコントラスト比が約 5.2:1 で'
    )
    expect(titleText('`primary_600` を [変数](https://example.test) に *バインド* して')).toBe(
      'primary_600 を 変数 に バインド して'
    )
    expect(titleText('# 見出し\n> 引用の ~~古い~~ 行')).toBe('見出し 引用の 古い 行')
  })

  test('keeps underscores and stars that are part of the words', () => {
    expect(titleText('snake_case_name と 2 * 3')).toBe('snake_case_name と 2 * 3')
  })
})
