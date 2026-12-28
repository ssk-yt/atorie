import { decode, isValid } from 'js-base64'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'

/**
 * The usage page at /usage (fork, docs/07 §9.1): how much of Neon's free plan this month has
 * used, and the traffic behind it, so a month that runs out shows before Neon suspends the
 * database. It reads Neon's and Cloudflare's APIs, not the database, so it still answers when Neon
 * has stopped. Behind HTTP Basic auth with `USAGE_PASSWORD`; without it, there is no page.
 */

export type UsageEnv = {
  USAGE_PASSWORD?: string
  NEON_API_KEY?: string
  NEON_PROJECT_ID?: string
  /** A Cloudflare API token that can only read the account's analytics. */
  USAGE_CLOUDFLARE_TOKEN?: string
  USAGE_CLOUDFLARE_ACCOUNT_ID?: string
}

/** Neon's Launch plan (since 2026-12-15): the public transfer a month includes, and compute's price. */
const NEON_TRANSFER_BYTES = 500e9
const LAUNCH_PER_CU_HOUR = 0.106

const SCRIPT = 'atorie-cloud'
const HOURS = 48
/** Neon allows hundreds of calls a minute; a minute's reuse keeps reloads from spending them. */
const REUSE_MS = 60_000

type Neon = {
  transferBytes: number
  computeSeconds: number
  writtenBytes: number
  periodStart: string
  periodEnd: string
  lastActive: string | null
}

type Hour = { hour: string; bytes: number; queries: number }

type Cloudflare = {
  /** What Neon sent Hyperdrive this month, cache hits left out: close to Neon's transfer. */
  monthBytes: number
  hours: Hour[]
  /** Today's Worker requests (UTC), by how each ended. */
  requests: { status: string; count: number }[]
}

/** What a dollar is in yen, as the European Central Bank last set it. */
type Rate = { yen: number; date: string }

type Usage = {
  at: number
  /** Null when the rate cannot be had: the page then shows dollars alone. */
  rate: Rate | null
  neon: Neon | string
  cloudflare: Cloudflare | string
  ready: number | string
}

let last: Usage | undefined

const RATE_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY'
/** The rate changes once a working day. */
const RATE_REUSE_MS = 6 * 3_600_000
const RATE_WAIT_MS = 3000
const rateAnswer = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ date: v.string(), rates: v.object({ JPY: v.pipe(v.number(), v.minValue(1)) }) })
)
let lastRate: { at: number; rate: Rate } | undefined

async function yenRate(): Promise<Rate | null> {
  if (lastRate && Date.now() - lastRate.at < RATE_REUSE_MS) return lastRate.rate
  try {
    const response = await fetch(RATE_URL, { signal: AbortSignal.timeout(RATE_WAIT_MS) })
    const parsed = v.safeParse(rateAnswer, response.ok ? await response.text() : '')
    if (!parsed.success) return lastRate?.rate ?? null
    const rate = { yen: parsed.output.rates.JPY, date: parsed.output.date }
    lastRate = { at: Date.now(), rate }
    return rate
  } catch {
    return lastRate?.rate ?? null
  }
}

/** An amount in yen with the dollars it is billed in, or the dollars alone without a rate. */
export function money(dollars: number, rate: Rate | null): string {
  const billed = `$${dollars.toFixed(2)}`
  if (!rate) return `約 ${billed}`
  return `約 ${Math.round(dollars * rate.yen).toLocaleString('ja-JP')} 円 (${billed})`
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

/** Compares the password by its hash, so the time taken says nothing about how much matched. */
async function authorized(request: Request, password: string): Promise<boolean> {
  const header = request.headers.get('Authorization') ?? ''
  if (!header.startsWith('Basic ')) return false
  const encoded = header.slice('Basic '.length)
  if (!isValid(encoded)) return false
  const given = decode(encoded).split(':').slice(1).join(':')
  const [a, b] = await Promise.all([sha256(given), sha256(password)])
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return difference === 0
}

const neonProject = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    project: v.object({
      data_transfer_bytes: v.optional(v.number()),
      compute_time_seconds: v.optional(v.number()),
      written_data_bytes: v.optional(v.number()),
      consumption_period_start: v.string(),
      consumption_period_end: v.string(),
      compute_last_active_at: v.nullish(v.string())
    })
  })
)

async function neonUsage(env: UsageEnv): Promise<Neon | string> {
  if (!env.NEON_API_KEY || !env.NEON_PROJECT_ID) return 'NEON_API_KEY と NEON_PROJECT_ID が未設定'
  const response = await fetch(
    `https://console.neon.tech/api/v2/projects/${encodeURIComponent(env.NEON_PROJECT_ID)}`,
    { headers: { Authorization: `Bearer ${env.NEON_API_KEY}`, Accept: 'application/json' } }
  )
  if (!response.ok) return `Neon API: ${response.status}`
  const parsed = v.safeParse(neonProject, await response.text())
  if (!parsed.success) return `Neon API: 形の違う応答 (${parsed.issues[0].message})`
  const { project } = parsed.output
  return {
    transferBytes: project.data_transfer_bytes ?? 0,
    computeSeconds: project.compute_time_seconds ?? 0,
    writtenBytes: project.written_data_bytes ?? 0,
    periodStart: project.consumption_period_start,
    periodEnd: project.consumption_period_end,
    lastActive: project.compute_last_active_at ?? null
  }
}

const QUERY = `query ($account: String!, $month: Time!, $since: Time!, $until: Time!, $day: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    month: hyperdriveQueriesAdaptiveGroups(limit: 1,
      filter: { datetime_geq: $month, datetime_lt: $until, cacheStatus_neq: "hit" }) {
      sum { resultBytes }
    }
    hours: hyperdriveQueriesAdaptiveGroups(limit: 1000,
      filter: { datetime_geq: $since, datetime_lt: $until, cacheStatus_neq: "hit" },
      orderBy: [datetimeHour_ASC]) {
      count
      sum { resultBytes }
      dimensions { datetimeHour }
    }
    requests: workersInvocationsAdaptive(limit: 100,
      filter: { date_geq: $day, scriptName: "${SCRIPT}" }) {
      sum { requests }
      dimensions { status }
    }
  } }
}`

const analytics = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    data: v.nullish(
      v.object({
        viewer: v.object({
          accounts: v.array(
            v.object({
              month: v.array(v.object({ sum: v.object({ resultBytes: v.number() }) })),
              hours: v.array(
                v.object({
                  count: v.number(),
                  sum: v.object({ resultBytes: v.number() }),
                  dimensions: v.object({ datetimeHour: v.string() })
                })
              ),
              requests: v.array(
                v.object({
                  sum: v.object({ requests: v.number() }),
                  dimensions: v.object({ status: v.string() })
                })
              )
            })
          )
        })
      })
    ),
    errors: v.nullish(v.array(v.object({ message: v.string() })))
  })
)

function hourOf(time: number): string {
  return `${new Date(Math.floor(time / 3_600_000) * 3_600_000).toISOString().slice(0, 19)}Z`
}

async function cloudflareUsage(env: UsageEnv, month: string): Promise<Cloudflare | string> {
  if (!env.USAGE_CLOUDFLARE_TOKEN || !env.USAGE_CLOUDFLARE_ACCOUNT_ID)
    return 'USAGE_CLOUDFLARE_TOKEN と USAGE_CLOUDFLARE_ACCOUNT_ID が未設定'
  const now = Date.now()
  const since = hourOf(now - (HOURS - 1) * 3_600_000)
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.USAGE_CLOUDFLARE_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        account: env.USAGE_CLOUDFLARE_ACCOUNT_ID,
        month,
        since,
        until: new Date(now).toISOString(),
        day: new Date(now).toISOString().slice(0, 10)
      }
    })
  })
  if (!response.ok) return `Cloudflare API: ${response.status}`
  const parsed = v.safeParse(analytics, await response.text())
  if (!parsed.success) return `Cloudflare API: 形の違う応答 (${parsed.issues[0].message})`
  const body = parsed.output
  const account = body.data?.viewer.accounts[0]
  if (!account) return `Cloudflare API: ${body.errors?.[0]?.message ?? '応答が空'}`
  const byHour = new Map<string, Hour>()
  for (let i = 0; i < HOURS; i++) {
    const hour = hourOf(Date.parse(since) + i * 3_600_000)
    byHour.set(hour, { hour, bytes: 0, queries: 0 })
  }
  for (const group of account.hours) {
    const hour = byHour.get(group.dimensions.datetimeHour)
    if (!hour) continue
    hour.bytes += group.sum.resultBytes
    hour.queries += group.count
  }
  return {
    monthBytes: account.month[0]?.sum.resultBytes ?? 0,
    hours: [...byHour.values()],
    requests: account.requests
      .map((group) => ({ status: group.dimensions.status, count: group.sum.requests }))
      .sort((a, b) => b.count - a.count)
  }
}

/** The month Neon bills, or the calendar month (UTC) until Neon says. */
function monthStart(neon: Neon | string): string {
  if (typeof neon !== 'string') return neon.periodStart
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

async function gather(env: UsageEnv, ready: () => Promise<Response>): Promise<Usage> {
  const [neon, rate, status] = await Promise.all([
    neonUsage(env).catch(errorMessage),
    yenRate(),
    ready().then(
      (response) => response.status,
      (error: unknown) => errorMessage(error)
    )
  ])
  const cloudflare = await cloudflareUsage(env, monthStart(neon)).catch(errorMessage)
  return { at: Date.now(), rate, neon, cloudflare, ready: status }
}

// The page.

const TOKYO = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
})
const TOKYO_HOUR = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  day: 'numeric',
  hour: 'numeric'
})

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

function bytes(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)} GB`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} MB`
  if (value >= 1e3) return `${(value / 1e3).toFixed(0)} KB`
  return `${value} B`
}

function when(time: string | number): string {
  return TOKYO.format(new Date(time))
}

type Level = { name: string; label: string }

function level(share: number): Level {
  if (share >= 1) return { name: 'critical', label: '上限超え' }
  if (share >= 0.8) return { name: 'warning', label: '8割超え' }
  return { name: 'good', label: '余裕あり' }
}

function meter(name: string, used: string, limit: string, share: number, note = ''): string {
  const state = level(share)
  const width = Math.min(100, share * 100)
  return `<div class="meter">
  <div class="meter-head"><span>${escape(name)}</span>
    <span class="figure">${escape(used)} <span class="muted">/ ${escape(limit)}</span>
    <strong>${(share * 100).toFixed(0)}%</strong></span></div>
  <div class="track" role="meter" aria-valuenow="${(share * 100).toFixed(0)}" aria-valuemin="0"
    aria-valuemax="100" aria-label="${escape(name)}"><div class="fill ${state.name}"
    style="width:${width.toFixed(1)}%"></div></div>
  <div class="muted small"><span class="dot ${state.name}"></span>${state.label}${note ? ` · ${escape(note)}` : ''}</div>
</div>`
}

function problem(text: string): string {
  return `<p class="problem">取得できませんでした: ${escape(text)}</p>`
}

function neonSection(
  neon: Neon | string,
  cloudflare: Cloudflare | string,
  rate: Rate | null
): string {
  if (typeof neon === 'string') {
    const estimate =
      typeof cloudflare === 'string'
        ? ''
        : meter(
            '転送量 (Hyperdrive からの推定)',
            bytes(cloudflare.monthBytes),
            bytes(NEON_TRANSFER_BYTES),
            cloudflare.monthBytes / NEON_TRANSFER_BYTES,
            '今月 (UTC) の Neon からの応答量'
          )
    return `${problem(neon)}${estimate}`
  }
  const hours = neon.computeSeconds / 3600
  const start = Date.parse(neon.periodStart)
  const end = Date.parse(neon.periodEnd)
  const elapsed = Math.min(1, Math.max(0, (Date.now() - start) / (end - start)))
  // The month so far, stretched to the whole period: rough while little of it has passed.
  const projected = elapsed > 0.02 ? hours / elapsed : undefined
  const outlook =
    projected === undefined
      ? ''
      : ` <span class="muted">(このペースなら月末に${money(projected * LAUNCH_PER_CU_HOUR, rate)})</span>`
  return `${meter(
    '転送量',
    bytes(neon.transferBytes),
    bytes(NEON_TRANSFER_BYTES),
    neon.transferBytes / NEON_TRANSFER_BYTES,
    '料金に含まれる分。超えた分は課金'
  )}
<dl>
  <dt>コンピュート</dt><dd>${hours.toFixed(2)} CU 時間 · ${money(hours * LAUNCH_PER_CU_HOUR, rate)}${outlook}</dd>
${rate ? `  <dt>為替</dt><dd>1 ドル = ${rate.yen.toFixed(2)} 円 <span class="muted">(${escape(rate.date)} の欧州中央銀行の値。請求はドル)</span></dd>\n` : ''}  <dt>期間</dt><dd>${when(neon.periodStart)} 〜 ${when(neon.periodEnd)} (${(elapsed * 100).toFixed(0)}% 経過)</dd>
  <dt>書き込み</dt><dd>${bytes(neon.writtenBytes)} <span class="muted">(ストレージ代は含まない。請求額は Neon のコンソールで)</span></dd>
  <dt>最後に動いた時刻</dt><dd>${neon.lastActive ? when(neon.lastActive) : '-'}</dd>
</dl>`
}

function hoursChart(hours: Hour[]): string {
  let peak = 1
  for (const hour of hours) peak = Math.max(peak, hour.bytes)
  const columns = hours
    .map((hour) => {
      const height = (hour.bytes / peak) * 100
      const label = `${TOKYO_HOUR.format(new Date(hour.hour))}: ${bytes(hour.bytes)}, ${hour.queries} 件`
      return `<div class="column" title="${escape(label)}"><div class="bar" style="height:${height.toFixed(1)}%"></div></div>`
    })
    .join('')
  const first = hours[0]
  const middle = hours[Math.floor(hours.length / 2)]
  const final = hours.at(-1)
  const total = hours.reduce((sum, hour) => sum + hour.bytes, 0)
  const rows = hours
    .filter((hour) => hour.bytes > 0)
    .reverse()
    .map(
      (hour) =>
        `<tr><td>${escape(TOKYO_HOUR.format(new Date(hour.hour)))}</td><td>${bytes(hour.bytes)}</td><td>${hour.queries}</td></tr>`
    )
    .join('')
  return `<p class="muted small">Neon から Hyperdrive への応答量、1 時間ごと (日本時間)。48 時間で ${bytes(total)}</p>
<div class="chart">
  <div class="axis"><span>${bytes(peak)}</span><span>0</span></div>
  <div class="plot">${columns}</div>
</div>
<div class="ticks"><span>${first ? escape(TOKYO_HOUR.format(new Date(first.hour))) : ''}</span>
  <span>${middle ? escape(TOKYO_HOUR.format(new Date(middle.hour))) : ''}</span>
  <span>${final ? escape(TOKYO_HOUR.format(new Date(final.hour))) : ''}</span></div>
<details><summary>表で見る</summary>
<table><thead><tr><th>時刻</th><th>応答量</th><th>クエリ</th></tr></thead><tbody>${rows || '<tr><td colspan="3">なし</td></tr>'}</tbody></table>
</details>`
}

function requestsTable(requests: Cloudflare['requests']): string {
  const total = requests.reduce((sum, row) => sum + row.count, 0)
  const rows = requests
    .map(
      (row) =>
        `<tr><td>${escape(row.status)}</td><td>${row.count.toLocaleString('ja-JP')}</td></tr>`
    )
    .join('')
  return `${meter('リクエスト', total.toLocaleString('ja-JP'), '100,000', total / 100_000, '無料枠は 1 日 10 万件 (UTC で日替わり)')}
<table><thead><tr><th>終わり方</th><th>件数</th></tr></thead><tbody>${rows || '<tr><td colspan="2">なし</td></tr>'}</tbody></table>`
}

function page(usage: Usage): string {
  const { neon, cloudflare, rate, ready } = usage
  const up = ready === 200
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="300">
<title>Atorie の使用量</title>
<style>
:root { color-scheme: light dark; --surface: #ffffff; --text: #191919; --muted: #6b6b6b;
  --line: #e6e6e6; --track: #dbe9fa; --series: #257de0; --good: #0aac23; --warning: #fbb315;
  --critical: #dc3c3d; }
@media (prefers-color-scheme: dark) { :root { --surface: #191919; --text: #f2f2f2;
  --muted: #a3a3a3; --line: #333333; --track: #1f3654; --series: #338ced; } }
body { margin: 0; background: var(--surface); color: var(--text);
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 20px; margin: 0 0 4px; }
h2 { font-size: 15px; margin: 32px 0 12px; }
.muted { color: var(--muted); } .small { font-size: 12px; }
.status { display: inline-flex; gap: 6px; align-items: center; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
.dot.good { background: var(--good); } .dot.warning { background: var(--warning); }
.dot.critical { background: var(--critical); }
.meter { margin: 0 0 16px; }
.meter-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.figure { font-variant-numeric: tabular-nums; } .figure strong { margin-left: 8px; }
.track { height: 8px; border-radius: 4px; background: var(--track); margin: 6px 0 4px; overflow: hidden; }
.fill { height: 100%; border-radius: 4px; }
.fill.good { background: var(--series); } .fill.warning { background: var(--warning); }
.fill.critical { background: var(--critical); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 8px 0 0; }
dt { color: var(--muted); } dd { margin: 0; font-variant-numeric: tabular-nums; }
.chart { display: flex; gap: 8px; height: 140px; }
.axis { display: flex; flex-direction: column; justify-content: space-between; font-size: 11px;
  color: var(--muted); text-align: right; min-width: 56px; font-variant-numeric: tabular-nums; }
.plot { flex: 1; display: flex; align-items: flex-end; gap: 2px; border-bottom: 1px solid var(--line); }
.column { flex: 1; height: 100%; display: flex; align-items: flex-end; }
.column:hover .bar { opacity: 0.7; }
.bar { width: 100%; max-width: 24px; margin: 0 auto; background: var(--series);
  border-radius: 4px 4px 0 0; min-height: 1px; }
.ticks { display: flex; justify-content: space-between; margin-left: 64px; font-size: 11px; color: var(--muted); }
table { border-collapse: collapse; width: 100%; margin-top: 8px; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--line); }
th { color: var(--muted); font-weight: 500; }
details { margin-top: 12px; } summary { cursor: pointer; color: var(--muted); }
.problem { color: var(--critical); }
</style></head>
<body><main>
<h1>Atorie の使用量</h1>
<p class="muted small">${when(usage.at)} 時点 · 5 分ごとに更新</p>
<p class="status"><span class="dot ${up ? 'good' : 'critical'}"></span>Cloud: ${
    up ? '動いている' : `止まっている (/ready: ${escape(String(ready))})`
  }</p>
<h2>Neon (Launch、今月)</h2>
${neonSection(neon, cloudflare, rate)}
<h2>Neon からの応答量 (直近 48 時間)</h2>
${typeof cloudflare === 'string' ? problem(cloudflare) : hoursChart(cloudflare.hours)}
<h2>Worker (今日)</h2>
${typeof cloudflare === 'string' ? problem(cloudflare) : requestsTable(cloudflare.requests)}
</main></body></html>`
}

/**
 * The page, or a request for the password. `ready` asks the Cloud's own /ready, which says
 * whether the database answers.
 */
export async function usagePage(
  request: Request,
  env: UsageEnv,
  ready: () => Promise<Response>
): Promise<Response> {
  if (!env.USAGE_PASSWORD) return new Response('Not found', { status: 404 })
  if (!(await authorized(request, env.USAGE_PASSWORD)))
    return new Response('認証が必要です', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="Atorie usage", charset="UTF-8"' }
    })
  if (!last || Date.now() - last.at > REUSE_MS) last = await gather(env, ready)
  return new Response(page(last), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff'
    }
  })
}
