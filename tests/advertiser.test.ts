import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { getAdvertiseArguments } from '../src/main/remote/advertiser'
import { RemoteServer } from '../src/main/remote/remoteServer'
import { RemoteStore } from '../src/main/remote/remoteStore'

const folders: string[] = []

afterEach(() => {
  folders.splice(0).forEach((x) => rmSync(x, { recursive: true, force: true }))
})

test('the advertisement holds nothing but the name, the type and the port', () => {
  expect(getAdvertiseArguments(47821)).toEqual(['-R', 'MultiAgentTool', '_multiagenttool._tcp', 'local', '47821'])
})

test('the server is only announced while it is on and a phone is paired', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'advertiser-'))
  folders.push(folder)
  const store = new RemoteStore(join(folder, 'remote.json'))
  const network = { id: 'aa:bb:cc:00:00:01', router: '192.168.1.1' }
  store.save({ trustedNetworks: [{ ...network, trustedAt: '2026-12-30T12:00:00.000Z' }] })
  const announced: string[] = []
  const server = new RemoteServer({
    readNetworks: async () => [{ ...network, address: '192.168.1.5' }],
    store, port: 0, run: async () => ({ ok: true, value: undefined }), subscribe: () => () => {}, publish: () => {},
    scope: { isRemoteCard: () => true, canAllowAlways: () => true },
    advertise: (port) => {
      announced.push(`start ${port}`)
      return () => announced.push('stop')
    }
  })

  await server.setEnabled(true)
  expect(announced).toEqual([])

  await server.setEnabled(false)
  store.save({ pairing: { device: {} as never, tokenHash: 'hash' } })
  await server.setEnabled(true)
  expect(announced).toEqual([`start ${store.data.port}`])

  server.unpair()
  expect(announced).toEqual([`start ${store.data.port}`, 'stop'])
  await server.close()
  expect(announced).toHaveLength(2)
})
