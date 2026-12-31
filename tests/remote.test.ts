import { createHash, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { Agent, request as sendRequest } from 'node:https'
import { connect as openSocket, createServer, isIPv4, type Server, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type TLSSocket } from 'node:tls'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { EventPublisher } from '../src/main/api'
import { createIdentity, getFingerprint } from '../src/main/remote/certificate'
import { type Interfaces, isLocalPeer, type LocalNetwork, parseNetworks, readNetworks } from '../src/main/remote/localNetwork'
import * as qrCode from '../src/main/remote/qrCode'
import { RemoteServer, type RemoteServerOptions } from '../src/main/remote/remoteServer'
import { RemoteStore } from '../src/main/remote/remoteStore'
import { toRemoteEvent, toRemoteHistory, toRemoteSkills, toRemoteSnapshot } from '../src/main/remote/remoteView'
import type { BoardSnapshot, CardView, RemoteState, StepView } from '../src/shared/types'

const DEVICE = { name: 'Pixel', brand: 'Google', model: 'Pixel 9', androidVersion: '16', appVersion: '1.0' }

const SCOPE = { isRemoteCard: () => true, canAllowAlways: () => true }

// The tests connect from this computer.
const HOME: LocalNetwork = { id: 'aa:bb:cc:00:00:01', router: '192.168.1.1', address: '127.0.0.1' }
// The same addresses as at home, as in many networks.
const CAFE: LocalNetwork = { ...HOME, id: 'aa:bb:cc:00:00:02' }

let folder: string
let file: string
let events: EventPublisher
let server: RemoteServer
let states: RemoteState[]
let calls: [string, unknown[]][]
let agent: Agent
let networks: LocalNetwork[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'remote-'))
  file = join(folder, 'remote.json')
  networks = [HOME]
  new RemoteStore(file).save({ trustedNetworks: [{ id: HOME.id, router: HOME.router, trustedAt: '2026-12-30T12:00:00.000Z' }] })
  events = new EventPublisher()
  states = []
  calls = []
  agent = new Agent({ keepAlive: true })
  server = createRemote()
})

afterEach(async () => {
  agent.destroy()
  await server.close()
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

function createRemote(options: Partial<RemoteServerOptions> = {}): RemoteServer {
  return new RemoteServer({
    store: new RemoteStore(file),
    run: async (name, values) => {
      calls.push([name, values])
      return { ok: true, value: name }
    },
    subscribe: (receiver) => events.subscribe(receiver),
    publish: (state) => states.push(state),
    scope: SCOPE,
    // Not the port of an app that runs meanwhile.
    port: 0, isAllowed: () => true, readNetworks: async () => networks,
    ...options
  })
}

const getPort = () => new RemoteStore(file).data.port!

interface Answer {
  status: number
  body: { ok: boolean; code?: string; value?: any }
}

function send(path: string, { method = 'POST', token, body, headers = {} }: {
  method?: string; token?: string; body?: unknown; headers?: Record<string, string>
} = {}): Promise<Answer> {
  return new Promise((done, fail) => {
    const request = sendRequest({
      host: '127.0.0.1', port: getPort(), path, method, agent, rejectUnauthorized: false,
      headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) }
    }, async (response) => {
      try {
        let text = ''
        for await (const chunk of response) {
          text += chunk
        }

        done({ status: response.statusCode!, body: JSON.parse(text) })
      } catch (error) {
        fail(error)
      }
    })
    request.on('error', fail)
    request.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body))
  })
}

// Reads the text of the QR code the way the phone does.
function openPairing(): { code: string; text: URLSearchParams } {
  const spy = vi.spyOn(qrCode, 'createQrCode')
  server.openPairing()
  const text = new URLSearchParams(spy.mock.lastCall![0].split('?')[1])
  spy.mockRestore()
  return { code: text.get('c')!, text }
}

async function pair(): Promise<string> {
  await server.setEnabled(true)
  return (await send('/v1/pair', { body: { code: openPairing().code, device: DEVICE } })).body.value.token
}

// Opens the events and collects them, each without the empty line that ends it.
function listen(token: string): Promise<{ lines: string[]; response: IncomingMessage; closed: Promise<void> }> {
  return new Promise((done, fail) => {
    const request = sendRequest({
      host: '127.0.0.1', port: getPort(), path: '/v1/events', agent: false, rejectUnauthorized: false,
      headers: { Authorization: `Bearer ${token}` }
    }, (response) => {
      const lines: string[] = []
      let rest = ''
      response.setEncoding('utf8').on('data', (x: string) => {
        const parts = (rest + x).split('\n\n')
        rest = parts.pop()!
        lines.push(...parts)
      })
      expect(response.headers['content-type']).toBe('text/event-stream; charset=utf-8')
      response.on('error', () => {})
      done({ lines, response, closed: new Promise((end) => response.once('close', () => end())) })
    })
    request.on('error', fail)
    request.end()
  })
}

test('the server is off until the user turns it on, and again after that', async () => {
  await server.open()
  expect(server.getState()).toMatchObject({ isEnabled: false, addresses: [], device: null })
  expect(() => server.openPairing()).toThrow('remoteOff')

  await server.setEnabled(true)
  const port = getPort()
  expect(server.getState()).toMatchObject({ isEnabled: true, problem: null, addresses: [`127.0.0.1:${port}`] })

  await server.setEnabled(false)
  await expect(send('/v1/call')).rejects.toThrow()
})

test('the certificate is the one named in the QR code', async () => {
  await server.setEnabled(true)
  const { text } = openPairing()
  expect(text.get('v')).toBe('1')
  expect(text.get('h')!.split(',')[0]).toBe('127.0.0.1')
  expect(text.get('p')).toBe(String(getPort()))

  const socket = await new Promise<TLSSocket>((done, fail) => {
    const socket = connect({ host: '127.0.0.1', port: getPort(), rejectUnauthorized: false }, () => done(socket)).on('error', fail)
  })
  expect(createHash('sha256').update(socket.getPeerCertificate().raw).digest('base64url')).toBe(text.get('f'))
  expect(socket.getProtocol()).toBe('TLSv1.3')
  socket.destroy()

  await expect(new Promise((done, fail) => {
    connect({ host: '127.0.0.1', port: getPort(), rejectUnauthorized: false, maxVersion: 'TLSv1.2' }, () => done(null)).on('error', fail)
  })).rejects.toThrow()
})

test('a certificate signs itself and is never the same', () => {
  const [first, second] = [createIdentity(), createIdentity()]
  const certificate = new X509Certificate(first.certificate)
  expect(certificate.verify(certificate.publicKey)).toBe(true)
  expect(certificate.subject).toBe('CN=MultiAgentTool')
  expect(Date.parse(certificate.validTo)).toBeGreaterThan(Date.parse('2049-01-01'))
  expect(getFingerprint(first)).toMatch(/^[\w-]{43}$/)
  expect(getFingerprint(second)).not.toBe(getFingerprint(first))
})

test('a phone pairs once, and its secrets are not stored', async () => {
  await server.setEnabled(true)
  const { code } = openPairing()
  const answer = await send('/v1/pair', { body: { code, device: { ...DEVICE, name: ' My\u202e phone\n ', extra: 'x' } } })
  expect(answer.status).toBe(200)
  const { token } = answer.body.value
  expect(token).toMatch(/^[\w-]{43}$/)

  const { device, pairingEndsAt } = server.getState()
  expect(device).toEqual({
    ...DEVICE, name: 'My phone', address: '127.0.0.1', pairedAt: expect.any(String), lastConnectedAt: expect.any(String)
  })
  expect(pairingEndsAt).toBeNull()

  const saved = readFileSync(file, 'utf8')
  expect(saved).not.toContain(token)
  expect(saved).not.toContain(code)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.stringify(states)).not.toContain(token)
  expect(JSON.stringify(states)).not.toContain(code)

  // The same code, and any other phone.
  expect((await send('/v1/pair', { body: { code, device: DEVICE } })).body.code).toBe('pairingRefused')
  expect(() => server.openPairing()).toThrow('remotePaired')
  expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).body).toEqual({ ok: true, value: 'load' })
})

test('two phones can not use one code at the same time', async () => {
  await server.setEnabled(true)
  const { code } = openPairing()
  const answers = await Promise.all([1, 2, 3].map(() => send('/v1/pair', { body: { code, device: DEVICE } })))
  expect(answers.map((x) => x.status).sort()).toEqual([200, 403, 403])
})

test('a code ends after its time, after a new one, after too many attempts and when the user cancels', async () => {
  await server.setEnabled(true)
  const tryCode = async (code: string) => (await send('/v1/pair', { body: { code, device: DEVICE } })).status

  const replaced = openPairing().code
  const late = openPairing().code
  expect(await tryCode(replaced)).toBe(403)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 121_000)
  expect(await tryCode(late)).toBe(403)
  clock.mockRestore()

  const guessed = openPairing().code
  for (let i = 0; i < 5; i++) {
    expect(await tryCode('wrong')).toBe(403)
  }

  expect(server.getState().pairingEndsAt).toBeNull()
  expect(await tryCode(guessed)).toBe(403)

  const cancelled = openPairing().code
  server.closePairing()
  expect(await tryCode(cancelled)).toBe(403)
  expect(server.getState().device).toBeNull()
})

test('a phone has to say what it is', async () => {
  await server.setEnabled(true)
  const { code } = openPairing()
  for (const device of [undefined, 'Pixel', { ...DEVICE, model: '' }, { ...DEVICE, brand: 5 }]) {
    expect((await send('/v1/pair', { body: { code, device } })).body.code).toBe('invalidRequest')
  }

  expect((await send('/v1/pair', { body: { code, device: DEVICE } })).status).toBe(200)
})

test('nothing works without the token', async () => {
  const token = await pair()
  const wrong = `${token.slice(0, -2)}xx`
  for (const path of ['/v1/call', '/v1/events', '/v1/other', '/']) {
    for (const [method, sent] of [['POST', undefined], ['GET', wrong]] as const) {
      const answer = await send(path, { method, token: sent, ...(method === 'POST' && { body: { name: 'load', values: [] } }) })
      expect(answer).toEqual({ status: 401, body: { ok: false, code: 'unauthorized', message: 'unauthorized' } })
    }
  }

  expect(calls).toEqual([])
  expect(server.getState().isConnected).toBe(false)
})

test('an address with too many failures has to wait', async () => {
  const token = await pair()
  for (let i = 0; i < 10; i++) {
    expect((await send('/v1/call', { token: 'x' })).status).toBe(401)
  }

  expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).status).toBe(429)
  expect((await send('/v1/pair', { body: {} })).status).toBe(429)

  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
  expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).status).toBe(200)
})

test('requests that are too long or make no sense do nothing', async () => {
  const token = await pair()
  expect((await send('/v1/call', { token, body: 'x'.repeat(131_073), headers: { 'Content-Length': '131073' } })).status).toBe(413)
  // Without a length, the connection may just end.
  const long = await send('/v1/call', { token, body: 'x'.repeat(300_000), headers: { 'Transfer-Encoding': 'chunked' } })
    .then((x) => x.status, () => 413)
  expect(long).toBe(413)

  for (const body of ['', '{', '[]', '{"name":"load"}', '{"name":1,"values":[]}', '{"name":"load","values":{}}']) {
    expect((await send('/v1/call', { token, body })).status).toBe(400)
  }

  expect((await send('/v1/call', { method: 'GET', token })).status).toBe(405)
  expect((await send('/v1/events', { token })).status).toBe(405)
  expect((await send('/v1/other', { token })).status).toBe(404)
  expect(calls).toEqual([])
})

test('the phone gets events, only on its latest connection', async () => {
  const token = await pair()
  const first = await listen(token)
  const second = await listen(token)
  await first.closed

  events.publish({ type: 'cardDeleted', cardId: 1 })
  events.publish({ type: 'projects', projects: ['/secret'], listNames: [] })
  events.publish({ type: 'cardDeleted', cardId: 2 })
  await vi.waitFor(() => expect(second.lines).toHaveLength(3))
  expect(second.lines.every((x) => x.startsWith('data: '))).toBe(true)
  expect(second.lines.map((x) => JSON.parse(x.slice('data: '.length)))).toEqual([
    { type: 'ready' }, { type: 'cardDeleted', cardId: 1 }, { type: 'cardDeleted', cardId: 2 }
  ])
  expect(first.lines).toHaveLength(1)
  expect(server.getState().isConnected).toBe(true)

  second.response.destroy()
  await vi.waitFor(() => expect(server.getState().isConnected).toBe(false))
})

test('removing the phone ends its connection and its token at once', async () => {
  const token = await pair()
  const { lines, closed } = await listen(token)
  server.unpair()
  events.publish({ type: 'cardDeleted', cardId: 1 })
  await closed

  expect(lines).toEqual(['data: {"type":"ready"}'])
  expect(server.getState()).toMatchObject({ device: null, isConnected: false })
  expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).status).toBe(401)
  expect(calls).toEqual([])
  expect(new RemoteStore(file).data.pairing).toBeNull()

  const next = (await send('/v1/pair', { body: { code: openPairing().code, device: DEVICE } })).body.value.token
  expect(next).not.toBe(token)
})

test('a call that is still arriving does not run once the phone is removed', async () => {
  const token = await pair()
  const failed = new Promise((done) => {
    const request = sendRequest({
      host: '127.0.0.1', port: getPort(), path: '/v1/call', method: 'POST', agent: false, rejectUnauthorized: false,
      headers: { Authorization: `Bearer ${token}` }
    })
    request.on('error', done)
    request.write('{"name":"load",')
    setTimeout(() => {
      server.unpair()
      request.end('"values":[]}')
    }, 100)
  })
  await failed
  expect(calls).toEqual([])
})

test('the phone, the port and the certificate stay after a restart', async () => {
  const token = await pair()
  const { port, identity } = new RemoteStore(file).data
  await server.close()
  await expect(send('/v1/call')).rejects.toThrow()

  server = createRemote()
  await server.open()
  expect(new RemoteStore(file).data).toMatchObject({ port, identity })
  expect((await send('/v1/call', { token, body: { name: 'stop', values: [1] } })).status).toBe(200)
  expect(calls).toEqual([['stop', [1]]])
})

test('another program on the port is only a problem for a paired phone', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await server.setEnabled(true)
  const taken = getPort()
  await server.setEnabled(false)
  const other = await new Promise<Server>((done) => {
    const other = createServer().listen(taken, '0.0.0.0', () => done(other))
  })

  await server.setEnabled(true)
  expect(server.getState().problem).toBeNull()
  expect(getPort()).not.toBe(taken)
  await server.setEnabled(false)

  new RemoteStore(file).save({ port: taken, pairing: { device: { ...DEVICE, pairedAt: '', lastConnectedAt: '', address: '' }, tokenHash: 'x' } })
  server = createRemote()
  await server.setEnabled(true)
  expect(server.getState()).toMatchObject({ isEnabled: true, problem: 'portInUse', addresses: [] })
  await new Promise((done) => other.close(done))
})

test('a damaged file means off and not paired', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const text of ['{ "isEnabled": true, SECRET', '[]', '{"isEnabled":"yes","port":-1,"pairing":{"tokenHash":"x","device":{}}}']) {
    writeFileSync(file, text)
    expect(new RemoteStore(file).data).toEqual({ isEnabled: false, allowsBuilds: false, port: null, identity: null, pairing: null, trustedNetworks: [] })
  }

  expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET')
})

test('a connection from outside the local network is closed at once', async () => {
  await server.close()
  // The check of the app itself does not count this computer as another device.
  server = createRemote({ isAllowed: undefined })
  await server.setEnabled(true)
  await expect(send('/v1/pair', { body: {} })).rejects.toThrow()

  // Without a network, there is nothing to put into the QR code.
  await server.close()
  networks = []
  server = createRemote()
  await server.setEnabled(true)
  expect(() => server.openPairing()).toThrow('noTrustedNetwork')
})

test('the server stays closed in a new network until the user trusts it', async () => {
  networks = [CAFE]
  await server.setEnabled(true)
  const cafe = { id: CAFE.id, router: CAFE.router, isTrusted: false }
  expect(server.getState()).toMatchObject({ isEnabled: true, problem: null, addresses: [], networks: [cafe], networkToConfirm: cafe })
  expect(new RemoteStore(file).data.port).toBeNull()
  expect(() => server.openPairing()).toThrow('noTrustedNetwork')

  // No is remembered, but the user can still change it.
  await server.distrustNetwork(CAFE.id)
  expect(server.getState()).toMatchObject({ addresses: [], networks: [cafe], networkToConfirm: null })

  await server.trustNetwork(CAFE.id)
  expect(server.getState()).toMatchObject({ networks: [{ ...cafe, isTrusted: true }], networkToConfirm: null })
  expect(new RemoteStore(file).data.trustedNetworks.map((x) => x.id)).toEqual([HOME.id, CAFE.id])
  expect((await send('/v1/call')).status).toBe(401)

  await server.distrustNetwork(CAFE.id)
  await expect(send('/v1/call')).rejects.toThrow()
  expect(new RemoteStore(file).data.trustedNetworks.map((x) => x.id)).toEqual([HOME.id])
})

test('only a network the computer is in can become trusted', async () => {
  await server.setEnabled(true)
  await expect(server.trustNetwork(CAFE.id)).rejects.toThrow('networkGone')

  networks = [CAFE]
  await server.trustNetwork(CAFE.id)
  networks = [HOME]
  await expect(server.trustNetwork(CAFE.id)).rejects.toThrow('networkGone')
})

test('a request in a new network is not answered, even when the addresses are the same', async () => {
  const token = await pair()
  const { closed } = await listen(token)
  networks = [CAFE]
  await expect(send('/v1/call', { token, body: { name: 'load', values: [] } })).rejects.toThrow()
  await closed
  expect(calls).toEqual([])
  expect(server.getState()).toMatchObject({ addresses: [], isConnected: false, networkToConfirm: { id: CAFE.id }, device: { name: 'Pixel' } })
})

test('the server follows the network without a request', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const advertised: string[] = []
  server = createRemote({
    advertise: () => {
      advertised.push('on')
      return () => void advertised.push('off')
    }
  })
  const token = await pair()
  const { closed } = await listen(token)

  networks = [CAFE]
  vi.advanceTimersByTime(5_000)
  await closed
  await vi.waitFor(() => expect(server.getState().addresses).toEqual([]))
  await expect(send('/v1/call')).rejects.toThrow()

  networks = [HOME]
  vi.advanceTimersByTime(5_000)
  await vi.waitFor(() => expect(server.getState().addresses).toHaveLength(1))
  expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).status).toBe(200)
  expect(advertised).toEqual(['on', 'off', 'on'])
})

test('of two networks, only the trusted one is a way in', async () => {
  networks = [{ ...HOME, address: '192.168.1.5' }, CAFE]
  await server.setEnabled(true)
  expect(server.getState()).toMatchObject({ addresses: [`192.168.1.5:${getPort()}`], networkToConfirm: { id: CAFE.id } })
  await expect(send('/v1/call')).rejects.toThrow()
})

test('networks that can not be read are not trusted', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server = createRemote({ readNetworks: () => Promise.reject(new Error('arp failed')) })
  await server.setEnabled(true)
  expect(server.getState()).toMatchObject({ addresses: [], networks: [], networkToConfirm: null })
})

test('one address can not hold every connection, and broken ones do no harm', async () => {
  const token = await pair()
  agent.destroy()
  agent = new Agent()
  const sockets: Socket[] = []
  for (let i = 0; i < 8; i++) {
    sockets.push(await new Promise<Socket>((done) => {
      const socket = openSocket(getPort(), '127.0.0.1', () => done(socket))
    }))
  }

  // The last connection of the agent may still count, so the socket that is closed can be an earlier one.
  await expect(send('/v1/call', { token, body: { name: 'load', values: [] } })).rejects.toThrow()

  sockets[0].write('GET / HTTP/1.1\r\n\r\n')
  sockets.slice(1).forEach((x) => x.resetAndDestroy())
  await vi.waitFor(async () => (
    expect((await send('/v1/call', { token, body: { name: 'load', values: [] } })).status).toBe(200)))
  sockets[0].destroy()
})

test('only the network a connection comes in on counts as local', () => {
  const entry = (address: string, netmask: string, mac = 'aa:bb:cc:dd:ee:ff', internal = false) => ({
    address, netmask, mac, internal, family: 'IPv4' as const, cidr: null
  })
  const interfaces: Interfaces = {
    lo0: [entry('127.0.0.1', '255.0.0.0', '00:00:00:00:00:00', true)],
    en0: [entry('192.168.1.5', '255.255.255.0'), { ...entry('fe80::1', 'ffff::'), family: 'IPv6', scopeid: 1 }],
    en1: [entry('10.1.2.3', '255.255.0.0')],
    en2: [entry('84.10.20.30', '255.255.255.0')],
    utun3: [entry('10.8.0.2', '255.255.255.0', '00:00:00:00:00:00')]
  }
  const isLocal = (local: string | undefined, remote: string | undefined) => isLocalPeer(local, remote, interfaces)

  // As macOS writes them, with a VPN, a router that did not answer yet and one that shares its address.
  const routes = [
    'Routing tables', '', 'Internet:', 'Destination        Gateway            Flags               Netif Expire',
    'default            link#22            UCSg                utun3       ', 'default            192.168.1.1        UGScIg                en0       ',
    'default            10.1.0.1           UGScIg                en1       ', 'default            84.10.20.1         UGScIg                en2       ',
    '192.168.1.1/32     link#11            UCS                   en0      !'
  ].join('\n')
  const parse = (...neighbors: string[]) => parseNetworks(routes, neighbors.join('\n'), interfaces)
  const router = '? (192.168.1.1) at a4:B:c:0:e:1f on en0 ifscope [ethernet]'
  const home = { id: 'a4:0b:0c:00:0e:1f', router: '192.168.1.1', address: '192.168.1.5' }
  expect(parse(router, '? (10.1.0.1) at (incomplete) on en1 ifscope [ethernet]', '? (84.10.20.1) at 2:2:2:2:2:2 on en2 [ethernet]')).toEqual([home])
  expect(parse(router, '? (10.1.0.1) at 2:2:2:2:2:2 on en1 ifscope [ethernet]')).toEqual([
    home, { id: '02:02:02:02:02:02', router: '10.1.0.1', address: '10.1.2.3' }
  ])
  for (const shared of ['0:0:5e:0:1:1', '0:0:c:7:ac:a', '0:0:c:9f:f0:1', '0:0:0:0:0:0', 'ff:ff:ff:ff:ff:ff']) {
    expect(parse(`? (192.168.1.1) at ${shared} on en0 ifscope [ethernet]`)).toEqual([])
  }

  // Another device, and the same address on another interface.
  expect(parse('? (192.168.1.7) at 2:2:2:2:2:2 on en0 [ethernet]', '? (192.168.1.1) at 2:2:2:2:2:2 on en1 [ethernet]')).toEqual([])

  expect(isLocal('192.168.1.5', '192.168.1.77')).toBe(true)
  expect(isLocal('10.1.2.3', '10.1.200.4')).toBe(true)
  expect(isLocal('192.168.1.5', '192.168.2.77')).toBe(false)
  expect(isLocal('192.168.1.5', '10.1.200.4')).toBe(false)
  expect(isLocal('192.168.1.5', '8.8.8.8')).toBe(false)
  expect(isLocal('84.10.20.30', '84.10.20.31')).toBe(false)
  expect(isLocal('10.8.0.2', '10.8.0.3')).toBe(false)
  expect(isLocal('127.0.0.1', '127.0.0.1')).toBe(false)
  expect(isLocal('192.168.1.5', '::ffff:192.168.1.77')).toBe(false)
  expect(isLocal(undefined, undefined)).toBe(false)
})

test('the networks of this computer can be read', async () => {
  // Which ones there are depends on the computer, so this only checks that the commands work.
  for (const { id, router, address } of await readNetworks()) {
    expect(id).toMatch(/^([\da-f]{2}:){5}[\da-f]{2}$/)
    expect([router, address].every(isIPv4)).toBe(true)
  }

  expect(await readNetworks('win32')).toEqual([])
})

test('folders, settings, waiting approvals and the output of tools stay on this computer', () => {
  const secret = '/Volumes/SECRET'
  const step: StepView = {
    cardId: 1, sessionId: 2, key: 'a', parentKey: null, kind: 'tool', state: 'done', title: 'Bash', body: `cat ${homedir()}/notes`, output: secret
  }
  const card: CardView = {
    id: 1, listId: 1, position: 0, title: 'Task', description: '', folder: secret, orchestrates: null, doneAt: null, archivedAt: null,
    session: null,
    decisions: [{ id: 5, project: 'Game', text: secret, connection: { name: secret, server: { allowedTools: [] }, affects: [] }, permission: null }],
    attachments: []
  }
  const context = { source: secret, projectFolder: secret, missingFolder: null, folder: secret }
  const board = {
    update: { source: secret }, remote: { addresses: [secret] }, projects: [secret], listNames: [secret], settings: { servers: [secret] },
    lists: [{ id: 1, name: 'Game', color: null, isHidden: false, context }],
    agents: [{ id: 'opus', name: 'Opus', provider: 'Claude', color: 'red' }], cards: [card],
    orchestrations: [{ listId: 1, cardId: 3, isBusy: false, tasks: [], delegations: [] }]
  } as unknown as BoardSnapshot

  const snapshot = toRemoteSnapshot(board, SCOPE)
  expect(Object.keys(snapshot)).toEqual(['lists', 'agents', 'cards', 'orchestrations'])
  expect(snapshot.lists).toEqual([{ id: 1, name: 'Game', color: null, isHidden: false, canOrchestrate: true }])
  expect(snapshot.cards[0]).toMatchObject({ id: 1, title: 'Task', waitingDecisions: 1 })

  const sent = [
    snapshot, toRemoteHistory([{ session: { error: `${homedir()}/x` } as never, steps: [step] }]),
    toRemoteEvent({ type: 'lists', lists: board.lists }, SCOPE), toRemoteEvent({ type: 'card', card }, SCOPE),
    toRemoteEvent({ type: 'decisions', cardId: 1, decisions: card.decisions }, SCOPE), toRemoteEvent({ type: 'step', step }, SCOPE),
    toRemoteEvent({ type: 'step', step: { ...step, kind: 'user', title: secret } }, SCOPE),
    toRemoteEvent({ type: 'step', step: { ...step, title: 'mcp__multiagenttool__request_permission', body: secret } }, SCOPE)
  ]
  expect(JSON.stringify(sent)).not.toContain('SECRET')
  expect(JSON.stringify(sent)).not.toContain(homedir())
  expect(sent[5]).toMatchObject({ step: { body: 'cat ~/notes' } })

  expect(toRemoteEvent({ type: 'settings', settings: {} }, SCOPE)).toBeNull()
  expect(toRemoteEvent({ type: 'projects', projects: [], listNames: [] }, SCOPE)).toBeNull()
  expect(toRemoteEvent({ type: 'update', update: board.update }, SCOPE)).toBeNull()
  expect(toRemoteEvent({ type: 'remote', remote: board.remote }, SCOPE)).toBeNull()
  expect(toRemoteEvent({ type: 'attachments', cardId: 1, attachments: [] }, SCOPE)).toBeNull()

  const hidden = { ...SCOPE, isRemoteCard: () => false }
  expect(toRemoteSnapshot(board, hidden).cards).toEqual([])
  expect(toRemoteEvent({ type: 'card', card }, hidden)).toEqual({ type: 'cardDeleted', cardId: 1 })
  expect(toRemoteEvent({ type: 'step', step }, hidden)).toBeNull()
  expect(toRemoteEvent({ type: 'decisions', cardId: 1, decisions: card.decisions }, hidden)).toBeNull()
  expect(toRemoteEvent({ type: 'session', session: { cardId: 1 } as never }, hidden)).toBeNull()
  expect(toRemoteEvent({
    type: 'quota', provider: 'Gemini', isFailed: false,
    windows: [
      { name: 'five_hour', utilization: 0.2 },
      { name: 'five_hour', group: 'claude', utilization: 0.1 }
    ]
  }, SCOPE)).toEqual({
    type: 'quota', provider: 'Gemini', isFailed: false,
    windows: [
      { name: 'five_hour', utilization: 0.2 },
      { name: 'five_hour', group: 'claude', utilization: 0.1 }
    ]
  })
})

test('the phone gets the text of notes, without paths and secrets, and of no other proposal', () => {
  const note = (id: number, text: string) => ({ id, project: 'Game', text, connection: null, permission: null })
  const decisions = [
    note(1, `Keep ${homedir()}/Library/Application Support/tool and /Volumes/Mac/SECRET Projects/x in ~/SECRET.`),
    note(2, 'Use password: SECRET1 and sk-SECRET12345678 on https://bob:SECRET@example.com/docs, see src/main/api.ts and/or (/SECRET)'),
    { ...note(3, 'SECRET connection'), connection: { name: 'Unity', server: {}, affects: [] } },
    { ...note(4, 'SECRET permission'), permission: { action: 'command', target: 'make' } },
    { ...note(5, 'SECRET of a new kind'), skill: { name: 'x' } }
  ] as unknown as CardView['decisions']

  expect(toRemoteEvent({ type: 'decisions', cardId: 1, decisions }, SCOPE)).toEqual({
    type: 'decisions', cardId: 1, waitingDecisions: 5,
    decisions: [
      { id: 1, text: 'Keep (path) and (path) in (path).' },
      { id: 2, text: 'Use password: (secret) and (secret) on https://(secret)@example.com/docs, see src/main/api.ts and/or ((path))' }
    ],
    requests: [{ id: 4, reason: 'SECRET permission', action: 'command', target: 'make', canAllowAlways: true }]
  })
})

test('the phone gets a permission request with exactly what an approval opens', () => {
  const target = `cat ${homedir()}/Library/notes "token=abc"`
  const decisions = [
    { id: 7, project: 'Game', text: `Needed for ${homedir()}/x`, connection: null, permission: { action: 'command', target, isPrefix: true } }
  ] as CardView['decisions']

  expect(toRemoteEvent({ type: 'decisions', cardId: 1, decisions }, SCOPE)).toEqual({
    type: 'decisions', cardId: 1, waitingDecisions: 1, decisions: [],
    requests: [{ id: 7, reason: 'Needed for ~/x', action: 'command', target, isPrefix: true, canAllowAlways: true }]
  })
})

test('the paths of attached files stay on this computer', () => {
  const folder = `${homedir()}/Library/Application Support/multi-agent-tool/attachments/3`
  const step = (body: string) => toRemoteEvent({
    type: 'step',
    step: { cardId: 3, sessionId: 2, key: 'a', parentKey: null, kind: 'tool', state: 'done', title: 'Read', body, output: '' }
  }, SCOPE)

  expect(step(`${folder}/0a1b2c3d-Secret-plan.docx.txt`)).toMatchObject({ step: { body: '(attachment)' } })
  expect(step(`{"file_path": "${folder}/0a1b2c3d-shot.png"}`)).toMatchObject({ step: { body: '{"file_path": "(attachment)"}' } })
  expect(step(`ls "${folder}"`)).toMatchObject({ step: { body: 'ls "(attachment)"' } })
  // Folders of a project with the same name are no attachments.
  expect(step('src/attachments/3/view.ts')).toMatchObject({ step: { body: 'src/attachments/3/view.ts' } })
})

test('remote skills omit local file paths and scrub secrets from descriptions', () => {
  const skills = toRemoteSkills([{
    provider: 'Claude',
    color: '#d97706',
    skills: [{
      name: 'deploy',
      description: `Uses ${homedir()}/tools with sk-SECRET12345678`,
      scope: 'project',
      source: 'Game',
      path: `${homedir()}/Projects/Game/.claude/skills/deploy/SKILL.md`
    }]
  }])

  expect(skills).toEqual([{
    provider: 'Claude',
    color: '#d97706',
    skills: [{
      name: 'deploy',
      description: 'Uses ~/tools with (secret)',
      scope: 'project',
      source: 'Game'
    }]
  }])
  expect(JSON.stringify(skills)).not.toContain('SKILL.md')
  expect(JSON.stringify(skills)).not.toContain('SECRET')
})
