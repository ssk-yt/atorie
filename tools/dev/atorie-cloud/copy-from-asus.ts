import { parseArgs } from 'node:util'

/**
 * Copies the documents of the Cloud that ran on asus (`tools/dev/openfigma-cloud`) into Atorie's
 * Cloud on Cloudflare (docs/07 §9.1), into one workspace there, under the same IDs: each document
 * with every revision and version and the images they use. The rooms' snapshots stay behind: an
 * empty room takes the first tab's document, the current revision (src/app/cloud/rooms/live.ts).
 * Whoever made anything there becomes `--user` here. Documents already there are left alone.
 *
 * cloud.env and r2.env both name their store's keys S3_*, so the R2 ones come in as R2_*:
 *
 *   tools/dev/atorie-cloud/copy-from-asus.sh --workspace <id> --user <id> [--write]
 */
import { S3Client, SQL } from 'bun'
import { uniq } from 'es-toolkit'

const { values } = parseArgs({
  options: {
    workspace: { type: 'string' },
    user: { type: 'string' },
    write: { type: 'boolean', default: false }
  }
})
const workspace = values.workspace
const user = values.user
if (!workspace || !user) throw new Error('--workspace and --user are required')
const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const asus = new SQL(`postgres://openpencil:${env('POSTGRES_PASSWORD')}@127.0.0.1:28499/openpencil`)
const asusObjects = new S3Client({
  endpoint: 'http://127.0.0.1:28497',
  bucket: 'openpencil',
  accessKeyId: 'openpencil',
  secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
  region: 'us-east-1'
})
const cloud = new SQL(env('DATABASE_URL'))
const cloudObjects = new S3Client({
  endpoint: 'https://bc9cb60e2eb972c1aa1fbe7c33891028.r2.cloudflarestorage.com',
  bucket: 'atorie-cloud',
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  region: 'auto'
})

const documents = await asus`
  select * from document where deleted_at is null order by created_at`
const ids = documents.map((row: { id: string }) => row.id)
const there = new Set(
  (await cloud`select id from document where id in ${cloud(ids)}`).map(
    (row: { id: string }) => row.id
  )
)
const copying = documents.filter((row: { id: string }) => !there.has(row.id))
const copyIds = copying.map((row: { id: string }) => row.id)
if (copyIds.length === 0) {
  console.log('nothing to copy')
  process.exit(0)
}
const revisions = await asus`
  select * from document_revision where document_id in ${asus(copyIds)} order by created_at`
const versions = await asus`
  select * from document_version where document_id in ${asus(copyIds)} order by created_at`
const revisionIds = revisions.map((row: { id: string }) => row.id)
const revisionImages = await asus`
  select * from revision_image where revision_id in ${asus(revisionIds)}`
const checksums = uniq(revisionImages.map((row: { checksum: string }) => row.checksum))
const images = checksums.length
  ? await asus`select * from workspace_image where checksum in ${asus(checksums)}`
  : []
const objectIds = [
  ...revisions.map((row: { storage_object_id: string }) => row.storage_object_id),
  ...images.map((row: { storage_object_id: string }) => row.storage_object_id)
]
const objects = await asus`select * from storage_object where id in ${asus(objectIds)}`
const bytes = objects.reduce(
  (sum: number, row: { byte_size: string }) => sum + Number(row.byte_size),
  0
)

// Keys name the workspace they belong to.
const keyHere = (key: string) => key.replace(/^documents\/[^/]+\//, `documents/${workspace}/`)

console.log(
  `${copying.length} documents (${copying.map((row: { name: string }) => row.name).join(', ')}),`,
  `${revisions.length} revisions, ${versions.length} versions, ${images.length} images,`,
  `${objects.length} files, ${(bytes / 1e6).toFixed(1)} MB;`,
  `${there.size} already there`
)
if (!values.write) process.exit(0)

for (const object of objects) {
  const data = new Uint8Array(await asusObjects.file(object.object_key).arrayBuffer())
  if (data.byteLength !== Number(object.byte_size)) throw new Error(`${object.object_key} is short`)
  await cloudObjects.write(keyHere(object.object_key), data, { type: object.content_type })
}
console.log('files written')

await cloud.begin(async (tx) => {
  for (const o of objects) {
    await tx`insert into storage_object (id, object_key, checksum, byte_size, content_type, created_at)
      values (${o.id}, ${keyHere(o.object_key)}, ${o.checksum}, ${o.byte_size}, ${o.content_type}, ${o.created_at})`
  }
  for (const i of images) {
    await tx`insert into workspace_image (workspace_id, checksum, storage_object_id, touched_at)
      values (${workspace}, ${i.checksum}, ${i.storage_object_id}, ${i.touched_at})
      on conflict do nothing`
  }
  for (const d of copying) {
    await tx`insert into document (id, workspace_id, name, kind, version, created_by, created_at, updated_at)
      values (${d.id}, ${workspace}, ${d.name}, ${d.kind}, ${d.version}, ${user}, ${d.created_at}, ${d.updated_at})`
  }
  for (const r of revisions) {
    await tx`insert into document_revision (id, document_id, parent_revision_id, storage_object_id, created_by, created_at)
      values (${r.id}, ${r.document_id}, ${r.parent_revision_id}, ${r.storage_object_id}, ${user}, ${r.created_at})`
  }
  for (const d of copying) {
    await tx`update document set current_revision_id = ${d.current_revision_id}, updated_at = ${d.updated_at}
      where id = ${d.id}`
  }
  for (const v of versions) {
    await tx`insert into document_version (id, document_id, revision_id, kind, name, description, restored_from_version_id, created_by, created_at)
      values (${v.id}, ${v.document_id}, ${v.revision_id}, ${v.kind}, ${v.name}, ${v.description}, ${v.restored_from_version_id}, ${user}, ${v.created_at})`
  }
  for (const i of revisionImages) {
    await tx`insert into revision_image (revision_id, name, workspace_id, checksum)
      values (${i.revision_id}, ${i.name}, ${workspace}, ${i.checksum})`
  }
  await tx`insert into workspace_storage_usage (workspace_id, committed_bytes) values (${workspace}, ${bytes})
    on conflict (workspace_id) do update set committed_bytes = workspace_storage_usage.committed_bytes + ${bytes}, updated_at = now()`
})
console.log('copied')
await asus.close()
await cloud.close()
