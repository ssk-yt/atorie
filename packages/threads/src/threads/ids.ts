import { randomHex } from '@open-pencil/std/random'

/** The fixed namespace thread session IDs are made in, so every machine derives the same one. */
const SESSION_NAMESPACE = '6f8a3c1e-2b4d-5e7f-9a0b-1c2d3e4f5a6b'

function bytesOf(uuid: string): Uint8Array {
  const hex = uuid.replaceAll('-', '')
  return Uint8Array.from({ length: 16 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  )
}

function uuidOf(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** A name-based UUID (RFC 9562 version 5): the same name in the same namespace gives the same ID. */
export async function uuidV5(name: string, namespace: string): Promise<string> {
  const input = new Uint8Array([...bytesOf(namespace), ...new TextEncoder().encode(name)])
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).slice(0, 16)
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  return uuidOf(hash)
}

/** The Claude session of a thread: derived from its ID, so any machine can resume it (02 §2.3). */
export function claudeSessionId(threadId: string): Promise<string> {
  return uuidV5(threadId, SESSION_NAMESPACE)
}

export function newRunId(): string {
  return `r_${randomHex(4)}`
}

/** The chat ID the OpenPencil MCP server accepts (16 to 64 hex): the thread's own hex. */
export function mcpChatId(threadId: string): string {
  return threadId.slice(2)
}
