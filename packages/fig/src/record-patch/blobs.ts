import { inflateSync } from 'fflate'

import { getSchemaBytes, type NodeChange } from '@open-pencil/kiwi/fig/codec'

/** The fields of the schema this app writes that name a blob by its index. */
const BLOB_FIELDS = new Set(['dataBlob', 'commandsBlob', 'vectorNetworkBlob'])
/** Blobs smaller than this together are not worth reading every record for. */
const WORTH_READING_BYTES = 1024 * 1024

/** Whether an archive's schema is the one this app writes, whose blob fields are known. */
function knownSchema(schemaDeflated: Uint8Array): boolean {
  const schema = inflateSync(schemaDeflated)
  const own = getSchemaBytes()
  return schema.length === own.length && schema.every((byte, index) => byte === own[index])
}

function addNamedBlobs(value: unknown, named: Set<number>): void {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return
  if (Array.isArray(value)) {
    for (const item of value) addNamedBlobs(item, named)
    return
  }
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number') {
      if (BLOB_FIELDS.has(key)) named.add(item)
    } else addNamedBlobs(item, named)
  }
}

/**
 * `blobs` with the ones no record names left `empty`. Each save writes a changed text's outlines
 * as new blobs, and the ones they replace would otherwise stay for good. The others keep their
 * indices, so untouched records stay the bytes they are. An archive in another schema may name
 * blobs in fields unknown here, and keeps them all.
 */
export function dropUnnamedBlobs(
  blobs: Uint8Array[],
  schemaDeflated: Uint8Array,
  records: () => Iterable<NodeChange>,
  empty: () => Uint8Array
): Uint8Array[] {
  let bytes = 0
  for (const blob of blobs) bytes += blob.byteLength
  if (bytes < WORTH_READING_BYTES || !knownSchema(schemaDeflated)) return blobs
  const named = new Set<number>()
  for (const record of records()) addNamedBlobs(record, named)
  const nothing = empty()
  return blobs.map((blob, index) => (named.has(index) ? blob : nothing))
}
