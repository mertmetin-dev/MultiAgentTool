import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { PairedDevice, TrustedNetwork } from '../../shared/types'
import { get, getNumber, getText } from '../agents/json'
import type { Identity } from './certificate'

export interface Pairing {
  device: PairedDevice
  // The token itself is only on the phone.
  tokenHash: string
}

interface RemoteData {
  isEnabled: boolean
  // Whether agents may build and test for a message from the phone.
  allowsBuilds: boolean
  // The phone looks for the computer at this port, so it stays the same.
  port: number | null
  identity: Identity | null
  pairing: Pairing | null
  // The server runs only in these.
  trustedNetworks: TrustedNetwork[]
}

// Keeps whether the server is on, its certificate, the paired phone and the trusted networks. Only the user may read the file, because it
// holds the key of the certificate.
export class RemoteStore {
  private readonly file: string
  private current: RemoteData

  constructor(file: string) {
    this.file = file
    this.current = this.load()
  }

  get data(): Readonly<RemoteData> {
    return this.current
  }

  // Changes nothing when the file can not be written.
  save(change: Partial<RemoteData>): void {
    const next = { ...this.current, ...change }
    const draft = `${this.file}.new`
    writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    renameSync(draft, this.file)
    this.current = next
  }

  // Off and without a phone unless the file clearly says something else.
  private load(): RemoteData {
    const saved = this.read()
    const identity = get(saved, 'identity')
    const [key, certificate] = [getText(identity, 'key'), getText(identity, 'certificate')]
    const port = getNumber(saved, 'port')
    return {
      isEnabled: get(saved, 'isEnabled') === true,
      allowsBuilds: get(saved, 'allowsBuilds') === true,
      port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : null,
      identity: key && certificate ? { key, certificate } : null,
      pairing: key && certificate ? readPairing(get(saved, 'pairing')) : null,
      trustedNetworks: readNetworks(get(saved, 'trustedNetworks'))
    }
  }

  private read(): unknown {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined
    } catch {
      // The reason could quote the file, and with it the key.
      console.error(`Reading ${this.file} failed`)
      return undefined
    }
  }
}

function readNetworks(saved: unknown): TrustedNetwork[] {
  return (Array.isArray(saved) ? saved : []).flatMap((x) => {
    const [id, router, trustedAt] = [getText(x, 'id'), getText(x, 'router'), getText(x, 'trustedAt')]
    return id && router && trustedAt ? [{ id, router, trustedAt }] : []
  })
}

function readPairing(saved: unknown): Pairing | null {
  const tokenHash = getText(saved, 'tokenHash')
  const device = get(saved, 'device')
  const read = (name: keyof PairedDevice) => getText(device, name) ?? ''
  return tokenHash && device ? {
    tokenHash,
    device: {
      name: read('name'), brand: read('brand'), model: read('model'), androidVersion: read('androidVersion'),
      appVersion: read('appVersion'), pairedAt: read('pairedAt'), lastConnectedAt: read('lastConnectedAt'), address: read('address')
    }
  } : null
}
