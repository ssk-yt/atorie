import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

/** Addresses of this machine and the networks it is on, and those that are no single host. */
const local = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  // Carrier-grade NAT, which Tailscale's machines are in.
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const)
  local.addSubnet(network, prefix, 'ipv4')

/** Global unicast, the only IPv6 addresses on the internet; the rest are local or special. */
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
/** IPv6 that wraps an IPv4 address (6to4, Teredo), which could be a local one. */
const wrapped = new BlockList()
wrapped.addSubnet('2002::', 16, 'ipv6')
wrapped.addSubnet('2001::', 32, 'ipv6')

/** Whether an IP address is not one on the public internet. */
export function isLocalAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return local.check(address, 'ipv4')
  if (family === 6) return !globalV6.check(address, 'ipv6') || wrapped.check(address, 'ipv6')
  return true
}

export interface Resolved {
  /** The host's addresses, IPv4 first. */
  addresses: string[]
  /** One of them is this machine's or its network's. */
  local: boolean
}

/** Looks a host up; it rejects when the name has no address. */
export async function resolveHost(host: string): Promise<Resolved> {
  const bare = host.replace(/^\[|\]$/g, '')
  const found = isIP(bare)
    ? [bare]
    : (await lookup(bare, { all: true })).map((entry) => entry.address)
  const addresses = found.toSorted((a, b) => isIP(a) - isIP(b))
  return { addresses, local: addresses.length === 0 || addresses.some(isLocalAddress) }
}
