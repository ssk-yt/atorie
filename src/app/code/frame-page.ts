/**
 * The page a sandboxed frame starts from (`public/sandbox-frame.html`). A `srcdoc` frame takes on
 * the policy of the page it is in, and the site Cloud serves runs no inline script, so code written
 * into one never ran there. This page comes with its own policy
 * (`packages/cloud/src/runtime/site/server.ts`), and takes the document to show as a message.
 */
const FRAME_PAGE = '/sandbox-frame.html'

/**
 * Shows `html` in `frame`, with an opaque origin and its scripts allowed. `port` reaches the
 * document's window in a `hello` message once its first scripts have run.
 */
export function loadSandboxedFrame(
  frame: HTMLIFrameElement,
  html: string,
  connect?: { hello: string; port: MessagePort }
): void {
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.addEventListener(
    'load',
    () =>
      frame.contentWindow?.postMessage(
        { html, hello: connect?.hello },
        '*',
        connect ? [connect.port] : []
      ),
    { once: true }
  )
  frame.src = FRAME_PAGE
}
