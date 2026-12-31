import { spawn } from 'node:child_process'

// The Android app searches for this type, see NsdDiscovery there.
const SERVICE_TYPE = '_multiagenttool._tcp'
const SERVICE_NAME = 'MultiAgentTool'
const DNS_SD = '/usr/bin/dns-sd'

// The advertisement holds only the name and the port. It is no proof of anything: the phone trusts an address it finds
// only after the certificate there matched the one of the pairing.
export function getAdvertiseArguments(port: number): string[] {
  return ['-R', SERVICE_NAME, SERVICE_TYPE, 'local', String(port)]
}

// Announces the server in the local network with mDNS until the returned function is called. Only macOS brings a tool
// for it. Elsewhere the phone uses the addresses of the QR code or one that the user types in.
export function advertise(port: number, platform: NodeJS.Platform = process.platform): () => void {
  if (platform !== 'darwin') {
    return () => {}
  }

  const child = spawn(DNS_SD, getAdvertiseArguments(port), { stdio: 'ignore' })
  const kill = () => void child.kill()
  // Without it, the tool would go on announcing after the app has ended.
  process.once('exit', kill)
  child.on('error', (error) => console.error('Announcing the server for the phone failed', error))
  child.once('exit', () => process.removeListener('exit', kill))
  return kill
}
