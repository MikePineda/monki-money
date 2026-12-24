import { isIPv4, isIPv6 } from 'node:net'

/**
 * The rate-limit key of a client IP (from `clientIp(ctx)`): an IPv4 address
 * is its own key; an IPv6 address is keyed on its /64, the block one
 * subscriber usually gets, so walking the addresses of that block does not
 * multiply the budget. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) is the
 * IPv4 address. Spellings are normalised (`::` expanded, lowercase, zone id
 * and brackets dropped). Anything else is returned unchanged.
 */
export function ipRateKey(ip: string): string {
  if (isIPv4(ip)) return ip

  const bare = ip.replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '')
  if (!isIPv6(bare)) return ip

  const groups = expandIpv6(bare.toLowerCase())
  const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
  if (mapped) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.')
  }
  const prefix = groups.slice(0, 4).map((group) => group.toString(16).padStart(4, '0'))
  return `${prefix.join(':')}::/64`
}

/** The eight 16-bit groups of a valid IPv6 address (`::` and a dotted IPv4 tail expanded). */
function expandIpv6(address: string): number[] {
  let text = address
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number)
    const tail = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    text = text.slice(0, dotted.index) + tail
  }

  const [head, rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest ? rest.split(':') : []
  const zeros = rest === undefined ? [] : Array(8 - left.length - right.length).fill('0')
  return [...left, ...zeros, ...right].map((group) => Number.parseInt(group, 16))
}
