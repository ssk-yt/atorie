import type { CodeLayer } from '@open-pencil/scene-graph/code-layers'

import runtimeSource from './ofl.ts?script'

/**
 * The policy a code layer's frame runs under: its own inline code, modules only from the origins
 * the layer names, pictures and fonts from anywhere, and no way to reach the app (fork, 03 §8).
 */
function contentSecurityPolicy(origins: readonly string[]): string {
  const from = origins.join(' ')
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${from}`,
    `style-src 'unsafe-inline' ${from} https://fonts.googleapis.com`,
    `font-src data: ${from} https://fonts.gstatic.com`,
    'img-src data: blob: https:',
    'media-src data: blob: https:',
    `connect-src ${from}`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}

const escapeAttribute = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

/** The base every layer's page starts from: no margins, the layer's size, nothing to scroll. */
const BASE_STYLE =
  'html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}'

/**
 * A code layer's page: the policy, the runtime, then the layer's code. Code written as a whole
 * document keeps its own head and body, with the policy and runtime put first in its head.
 */
export function codeLayerDocument(layer: Pick<CodeLayer, 'code' | 'importmapOrigins'>): string {
  // HTML ends a script at `</script` in any case.
  if (/<\/script/i.test(runtimeSource)) throw new Error('The code layer runtime cannot be inlined.')
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(contentSecurityPolicy(layer.importmapOrigins))}"><style>${BASE_STYLE}</style><script>${runtimeSource}</script>`
  const code = layer.code
  if (/<head[\s>]/i.test(code)) return code.replace(/<head([^>]*)>/i, (match) => `${match}${head}`)
  if (/<html[\s>]/i.test(code))
    return code.replace(/<html([^>]*)>/i, (match) => `${match}<head>${head}</head>`)
  return `<!doctype html><html><head>${head}</head><body>${code}</body></html>`
}
