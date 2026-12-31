import { execFile } from 'node:child_process'
import { isIPv4 } from 'node:net'
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

export type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>

// A network this computer is in, seen from one of its addresses.
export interface LocalNetwork {
  // The hardware address of the router.
  id: string
  // The IP address of the router.
  router: string
  // The address of this computer in the network.
  address: string
}

// VPN tunnels have no hardware address.
const NO_HARDWARE = '00:00:00:00:00:00'
// Routers that share an address (VRRP, HSRP) use these. They are the same in many networks, so they identify none.
const SHARED_HARDWARE = /^(00:00:5e:00:0[12]|00:00:0c:07:ac|00:00:0c:9f:f)/
const READ_TIMEOUT = 3_000

// Whether both ends are in the same private network. Checked against the network the connection came in on, so
// neither a forwarded port nor a VPN is a way in.
export function isLocalPeer(local: string | undefined, remote: string | undefined, interfaces: Interfaces = networkInterfaces()): boolean {
  const own = getLocalInterfaces(interfaces).find((x) => x.address === local)
  if (!own || !remote || !isIPv4(remote)) {
    return false
  }

  const mask = toNumber(own.netmask)
  return (toNumber(own.address) & mask) === (toNumber(remote) & mask)
}

// The networks whose router is known. Only macOS is supported. Elsewhere there are none, so no network can be trusted.
export async function readNetworks(platform: NodeJS.Platform = process.platform): Promise<LocalNetwork[]> {
  if (platform !== 'darwin') {
    return []
  }

  const run = promisify(execFile)
  const [routes, neighbors] = await Promise.all([
    run('/usr/sbin/netstat', ['-rn', '-f', 'inet'], { timeout: READ_TIMEOUT }),
    run('/usr/sbin/arp', ['-an'], { timeout: READ_TIMEOUT })
  ])
  return parseNetworks(routes.stdout, neighbors.stdout)
}

// Takes the routes of "netstat -rn" and the hardware addresses of "arp -an".
export function parseNetworks(routes: string, neighbors: string, interfaces: Interfaces = networkInterfaces()): LocalNetwork[] {
  const hardware = new Map([...neighbors.matchAll(/\(([\d.]+)\) at ([\da-f:]+) on (\S+)/gi)]
    .map(([, address, id, name]) => [`${name} ${address}`, normalizeHardware(id)]))

  // One per interface. A VPN adds its own, but keeps that of the Wi-Fi.
  return [...routes.matchAll(/^default\s+([\d.]+)\s+\S+\s+(\S+)/gm)].flatMap(([, router, name]) => {
    const id = hardware.get(`${name} ${router}`)
    return id ? getLocalInterfaces({ [name]: interfaces[name] }).map(({ address }) => ({ id, router, address })) : []
  })
}

// macOS leaves out leading zeros. Null when the address does not identify a router.
function normalizeHardware(text: string): string | null {
  const id = text.toLowerCase().split(':').map((x) => x.padStart(2, '0')).join(':')
  return /^([\da-f]{2}:){5}[\da-f]{2}$/.test(id) && id !== NO_HARDWARE && id !== 'ff:ff:ff:ff:ff:ff' && !SHARED_HARDWARE.test(id) ? id : null
}

function getLocalInterfaces(interfaces: Interfaces): NetworkInterfaceInfo[] {
  return Object.values(interfaces).flatMap((x) => x ?? [])
    .filter((x) => x.family === 'IPv4' && !x.internal && x.mac !== NO_HARDWARE && isPrivate(x.address))
}

function isPrivate(address: string): boolean {
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)
}

function toNumber(address: string): number {
  return address.split('.').reduce((sum, x) => (sum << 8) | Number(x), 0)
}
