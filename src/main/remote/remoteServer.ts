import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import { hostname } from 'node:os'
import type { BoardEvent, NetworkView, PairedDevice, PairingOffer, RemoteProblem, RemoteState, Result } from '../../shared/types'
import { get, getText } from '../agents/json'
import { BoardError } from '../board/boardError'
import { createIdentity, getFingerprint } from './certificate'
import { isLocalPeer, type LocalNetwork, readNetworks } from './localNetwork'
import { createQrCode } from './qrCode'
import type { RemoteStore } from './remoteStore'
import { type RemoteEvent, type RemoteScope, toRemoteEvent } from './remoteView'

const DEFAULT_PORT = 47_821
const PAIRING_TIME = 120_000
// Wrong codes until the QR code stops working.
const PAIRING_ATTEMPTS = 5
// Wrong codes and tokens from one address until it has to wait.
const MAX_FAILURES = 10
const FAILURE_TIME = 60_000
const MAX_PAIRING_LENGTH = 4_096
const MAX_CALL_LENGTH = 131_072
const MAX_DEVICE_TEXT = 100
const MAX_CONNECTIONS = 32
const MAX_CONNECTIONS_PER_ADDRESS = 8
const MAX_HOSTS = 3
// Events a phone may be behind, in bytes. It loads the board again after that.
const MAX_BACKLOG = 8_000_000
const HEARTBEAT = 20_000
// How often a call alone changes the time of the last connection.
const TOUCH_TIME = 60_000
// How often the server looks whether the computer is in another network. Every request looks as well.
const NETWORK_INTERVAL = 5_000

type Refusal =
  | 'unauthorized' | 'pairingRefused' | 'tooManyAttempts' | 'tooLarge' | 'invalidRequest' | 'notFound' | 'wrongMethod' | 'failed'

interface OpenPairing {
  codeHash: string
  endsAt: number
  attemptsLeft: number
  timer: NodeJS.Timeout
}

export interface RemoteServerOptions {
  store: RemoteStore
  // The only way to the board. It checks the name and the values.
  run(name: string, values: unknown[]): Promise<Result<unknown>>
  subscribe(receiver: (event: BoardEvent) => void): () => void
  // Which events the phone gets.
  scope: RemoteScope
  publish(state: RemoteState): void
  // Only tests replace these.
  port?: number
  isAllowed?(socket: Socket): boolean
  readNetworks?(): Promise<LocalNetwork[]>
  // Announces the port in the local network and returns how to stop that.
  advertise?(port: number): () => void
}

// Lets one paired phone in the local network use the board. Off until the user turns it on, and closed in every network
// the user does not trust. Everything is encrypted, and apart from pairing nothing is answered without the token of the
// phone.
export class RemoteServer {
  private readonly options: Required<RemoteServerOptions>
  private readonly store: RemoteStore
  private readonly sockets = new Map<Socket, string>()
  private readonly failures = new Map<string, { count: number; endsAt: number }>()
  private server: Server | null = null
  private problem: RemoteProblem | null = null
  private pairing: OpenPairing | null = null
  // The phone gets events here. There is only one.
  private stream: ServerResponse | null = null
  private touchedAt = 0
  private stopAdvertising: (() => void) | null = null
  // The last quota of every provider. A snapshot has none, so a phone that connects gets these.
  private readonly quotas = new Map<string, RemoteEvent>()
  // Turning the server on and off takes a moment, so one waits for the other.
  private lastChange: Promise<void> = Promise.resolve()
  // Set while the server is turned on, also when it is closed because of the network.
  private watch: NodeJS.Timeout | null = null
  private networks: LocalNetwork[] = []
  // Everyone who asks meanwhile waits for the same check.
  private check: Promise<void> | null = null
  // The networks the user said no to since the app started.
  private readonly declined = new Set<string>()

  constructor(options: RemoteServerOptions) {
    this.options = {
      ...options,
      port: options.port ?? DEFAULT_PORT,
      isAllowed: options.isAllowed ?? ((socket) => isLocalPeer(socket.localAddress, socket.remoteAddress)),
      readNetworks: options.readNetworks ?? (() => readNetworks()),
      advertise: options.advertise ?? (() => () => {})
    }
    this.store = options.store
    options.subscribe((event) => {
      const quota = event.type === 'quota' ? toRemoteEvent(event, options.scope) : null
      if (event.type === 'quota' && quota) {
        this.quotas.set(event.provider, quota)
      }
    })
  }

  getState(): RemoteState {
    const { isEnabled, allowsBuilds, port, pairing, trustedNetworks } = this.store.data
    const networks = this.describeNetworks()
    return {
      isEnabled, allowsBuilds, problem: this.problem, networks, trustedNetworks,
      networkToConfirm: networks.find((x) => !x.isTrusted && !this.declined.has(x.id)) ?? null,
      addresses: this.server ? this.getAddresses().map((x) => `${x}:${port}`) : [],
      pairingEndsAt: this.pairing && new Date(this.pairing.endsAt).toISOString(),
      device: pairing?.device ?? null,
      isConnected: this.stream !== null
    }
  }

  private publish(): void {
    this.options.publish(this.getState())
  }

  // Starts the server if the user turned it on before.
  async open(): Promise<void> {
    if (!this.store.data.isEnabled) {
      return
    }

    this.watch ??= setInterval(() => void this.checkNetworks(), NETWORK_INTERVAL).unref()
    await this.checkNetworks()
    await this.change(() => this.adapt())
  }

  // Keeps the setting and the phone for the next start.
  close(): Promise<void> {
    clearInterval(this.watch ?? undefined)
    this.watch = null
    this.networks = []
    return this.change(() => this.adapt())
  }

  setEnabled(isEnabled: boolean): Promise<void> {
    this.store.save({ isEnabled })
    return isEnabled ? this.open() : this.close()
  }

  async trustNetwork(id: string): Promise<void> {
    // The computer may have left the network while the user was asked.
    await this.checkNetworks()
    const network = this.networks.find((x) => x.id === id)
    if (!network) {
      throw new BoardError('networkGone')
    }

    const others = this.store.data.trustedNetworks.filter((x) => x.id !== id)
    this.store.save({ trustedNetworks: [...others, { id, router: network.router, trustedAt: new Date().toISOString() }] })
    this.declined.delete(id)
    await this.change(() => this.adapt())
  }

  // The network does not have to be there.
  distrustNetwork(id: string): Promise<void> {
    this.store.save({ trustedNetworks: this.store.data.trustedNetworks.filter((x) => x.id !== id) })
    this.declined.add(id)
    return this.change(() => this.adapt())
  }

  // Counts from the next message of the phone on.
  setBuilds(isAllowed: boolean): void {
    this.store.save({ allowsBuilds: isAllowed === true })
    this.publish()
  }

  // Makes a new code for one phone. A code from before stops working.
  openPairing(): PairingOffer {
    const { port, identity, pairing } = this.store.data
    const addresses = this.getAddresses().slice(0, MAX_HOSTS)
    if (this.watch && addresses.length === 0) {
      throw new BoardError('noTrustedNetwork')
    }

    if (!this.server || !identity) {
      throw new BoardError('remoteOff')
    }

    if (pairing) {
      throw new BoardError('remotePaired')
    }

    this.endPairing()
    this.failures.clear()
    const code = randomBytes(16).toString('base64url')
    const endsAt = Date.now() + PAIRING_TIME
    const timer = setTimeout(() => this.closePairing(), PAIRING_TIME)
    timer.unref()
    this.pairing = { codeHash: hash(code), endsAt, attemptsLeft: PAIRING_ATTEMPTS, timer }
    this.publish()

    // macOS answers to this name in the local network, also after its address has changed.
    const names = /^[\w-]{1,63}\.local$/.test(hostname()) ? [hostname()] : []
    const text = `multiagenttool://pair?v=1&h=${[...addresses, ...names].join(',')}&p=${port}&f=${getFingerprint(identity)}&c=${code}`
    return { modules: createQrCode(text), endsAt: new Date(endsAt).toISOString() }
  }

  closePairing(): void {
    if (this.pairing) {
      this.endPairing()
      this.publish()
    }
  }

  // The token stops working and open connections end at once.
  unpair(): void {
    this.store.save({ pairing: null })
    this.disconnect()
    this.updateAdvertising()
    this.publish()
  }

  // Only a paired phone searches for the computer, so nothing is announced without one.
  private updateAdvertising(): void {
    const isNeeded = this.server !== null && this.store.data.pairing !== null
    if (isNeeded && !this.stopAdvertising) {
      this.stopAdvertising = this.options.advertise((this.server!.address() as AddressInfo).port)
    } else if (!isNeeded && this.stopAdvertising) {
      this.stopAdvertising()
      this.stopAdvertising = null
    }
  }

  private change(action: () => Promise<void> | void): Promise<void> {
    const next = this.lastChange.then(action).finally(() => this.publish())
    this.lastChange = next.catch(() => {})
    return next
  }

  private checkNetworks(): Promise<void> {
    this.check ??= this.readNetworks().finally(() => {
      this.check = null
    })
    return this.check
  }

  // When the networks can not be read, the server closes, because it could be anywhere.
  private async readNetworks(): Promise<void> {
    const networks = await this.options.readNetworks().catch((error: unknown) => {
      console.error('Reading the networks failed', error)
      return []
    })
    if (this.watch && JSON.stringify(networks) !== JSON.stringify(this.networks)) {
      this.networks = networks
      await this.change(() => this.adapt())
    }
  }

  // Runs the server only while the computer is in a trusted network, and ends connections from any other.
  private async adapt(): Promise<void> {
    if (this.getAddresses().length === 0) {
      this.shut()
      return
    }

    for (const socket of this.sockets.keys()) {
      if (!this.isTrusted(socket)) {
        socket.destroy()
      }
    }

    await this.listen()
  }

  // One entry per router. The computer can be in the same network twice, such as with Wi-Fi and a cable.
  private describeNetworks(): NetworkView[] {
    const routers = new Map(this.networks.map((x) => [x.id, x.router]))
    return [...routers].map(([id, router]) => ({ id, router, isTrusted: this.isTrustedId(id) }))
  }

  private isTrustedId(id: string): boolean {
    return this.store.data.trustedNetworks.some((x) => x.id === id)
  }

  // The addresses of this computer in trusted networks.
  private getAddresses(): string[] {
    return this.networks.filter((x) => this.isTrustedId(x.id)).map((x) => x.address)
  }

  // Whether the connection came in from a trusted network. The computer can be in another one at the same time.
  private isTrusted(socket: Socket): boolean {
    return socket.localAddress !== undefined && this.getAddresses().includes(socket.localAddress) && this.options.isAllowed(socket)
  }

  private async listen(): Promise<void> {
    if (this.server) {
      return
    }

    const { port, pairing } = this.store.data
    const identity = this.store.data.identity ?? createIdentity()
    // A paired phone knows only one port.
    const ports = pairing && port ? [port] : [port ?? this.options.port, 0]
    this.problem = null
    for (const candidate of ports) {
      const server = this.createServer(identity)
      try {
        await new Promise<void>((done, fail) => {
          server.once('error', fail)
          // Without IPv6, where every address can be reached from outside.
          server.listen(candidate, '0.0.0.0', done)
        })
        server.on('error', (error) => console.error('The server for the phone failed', error))
        this.store.save({ identity, port: (server.address() as AddressInfo).port })
        this.server = server
        this.problem = null
        this.updateAdvertising()
        return
      } catch (error) {
        server.close()
        this.problem = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'portInUse' : 'failed'
        console.error('Starting the server for the phone failed', (error as NodeJS.ErrnoException).code)
      }
    }
  }

  private shut(): void {
    this.problem = null
    this.endPairing()
    this.server?.close()
    this.server = null
    this.updateAdvertising()
    this.disconnect()
  }

  private createServer({ key, certificate }: { key: string; certificate: string }): Server {
    const server = createServer({
      key, cert: certificate, minVersion: 'TLSv1.3', handshakeTimeout: 10_000, headersTimeout: 10_000, requestTimeout: 20_000,
      connectionsCheckingInterval: 5_000, maxHeaderSize: 8_192
    }, (request, response) => {
      // The phone can leave at any time.
      response.on('error', () => {})
      this.answer(server, request, response).catch((error: unknown) => {
        // A phone that left while it was sending is no failure.
        if (!request.destroyed) {
          console.error('Answering the phone failed', error)
        }

        refuse(response, 500, 'failed')
      })
    })
    server.maxConnections = MAX_CONNECTIONS
    server.on('connection', (socket) => this.accept(socket as Socket))
    return server
  }

  // Runs before anything is read from the connection.
  private accept(socket: Socket): void {
    // Without a listener, an error of one connection would end the app.
    socket.on('error', () => {})
    const address = socket.remoteAddress ?? ''
    const count = [...this.sockets.values()].filter((x) => x === address).length
    if (!this.isTrusted(socket) || count >= MAX_CONNECTIONS_PER_ADDRESS) {
      socket.destroy()
      return
    }

    this.sockets.set(socket, address)
    socket.once('close', () => this.sockets.delete(socket))
  }

  private disconnect(): void {
    this.stream?.destroy()
    for (const socket of this.sockets.keys()) {
      socket.destroy()
    }
  }

  private async answer(server: Server, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const address = request.socket.remoteAddress ?? ''
    // The computer may have changed the network since the last check, even without a new address.
    await this.checkNetworks()
    if (server !== this.server || !this.isTrusted(request.socket)) {
      request.socket.destroy()
      return
    }

    if (this.isBlocked(address)) {
      refuse(response, 429, 'tooManyAttempts')
      return
    }

    if (request.url === '/v1/pair') {
      return request.method === 'POST' ? this.pair(address, request, response) : refuse(response, 405, 'wrongMethod')
    }

    // Before anything else, so nobody learns more without the token.
    if (!this.isAuthorized(request)) {
      this.countFailure(address)
      refuse(response, 401, 'unauthorized')
      return
    }

    switch (request.url) {
      case '/v1/events':
        return request.method === 'GET' ? this.sendEvents(address, response) : refuse(response, 405, 'wrongMethod')
      case '/v1/call':
        return request.method === 'POST' ? this.call(address, request, response) : refuse(response, 405, 'wrongMethod')
      default:
        refuse(response, 404, 'notFound')
    }
  }

  // The answer is the same for a wrong, a used and an old code, and when a phone is paired already.
  private async pair(address: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request, MAX_PAIRING_LENGTH)
    if (body === null) {
      refuse(response, 413, 'tooLarge')
      return
    }

    // From here on nothing waits, so two phones can not use the same code.
    const message = parse(body)
    const { pairing } = this
    if (!pairing || this.store.data.pairing || Date.now() >= pairing.endsAt || !matches(getText(message, 'code'), pairing.codeHash)) {
      this.countFailure(address)
      if (pairing && --pairing.attemptsLeft <= 0) {
        this.closePairing()
      }

      refuse(response, 403, 'pairingRefused')
      return
    }

    const device = readDevice(get(message, 'device'), address)
    if (!device) {
      refuse(response, 400, 'invalidRequest')
      return
    }

    const token = randomBytes(32).toString('base64url')
    this.store.save({ pairing: { device, tokenHash: hash(token) } })
    this.touchedAt = Date.now()
    this.endPairing()
    this.updateAdvertising()
    this.publish()
    send(response, 200, { ok: true, value: { token, computer: hostname() } })
  }

  private async call(address: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request, MAX_CALL_LENGTH)
    if (body === null) {
      refuse(response, 413, 'tooLarge')
      return
    }

    // The phone may have been removed while it was still sending.
    if (!this.isAuthorized(request)) {
      refuse(response, 401, 'unauthorized')
      return
    }

    const message = parse(body)
    const [name, values] = [getText(message, 'name'), get(message, 'values')]
    if (name === undefined || !Array.isArray(values)) {
      refuse(response, 400, 'invalidRequest')
      return
    }

    this.touch(address, TOUCH_TIME)
    send(response, 200, await this.options.run(name, values))
  }

  // Server-sent events with one JSON object in each. Comments only show that the connection still works.
  private sendEvents(address: string, response: ServerResponse): void {
    this.stream?.destroy()
    this.stream = response
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })

    function write(text: string): void {
      if (response.writableLength > MAX_BACKLOG) {
        response.destroy()
      } else {
        response.write(`${text}\n\n`)
      }
    }

    // JSON has no line breaks, so one "data" line is enough.
    function sendEvent(event: RemoteEvent | { type: 'ready' }): void {
      write(`data: ${JSON.stringify(event)}`)
    }

    const leave = this.options.subscribe((event) => {
      const remote = toRemoteEvent(event, this.options.scope)
      if (remote) {
        sendEvent(remote)
      }
    })
    const heartbeat = setInterval(() => write(':'), HEARTBEAT)
    heartbeat.unref()
    response.once('close', () => {
      leave()
      clearInterval(heartbeat)
      if (this.stream === response) {
        this.stream = null
        this.publish()
      }
    })
    sendEvent({ type: 'ready' })
    this.quotas.forEach(sendEvent)
    this.touch(address, 0)
  }

  private endPairing(): void {
    clearTimeout(this.pairing?.timer)
    this.pairing = null
  }

  private isAuthorized({ headers }: IncomingMessage): boolean {
    const { pairing } = this.store.data
    return pairing !== null && matches(headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1], pairing.tokenHash)
  }

  // Remembers when and where the phone was seen, but does not write the file for every call.
  private touch(address: string, minAge: number): void {
    const { pairing } = this.store.data
    if (!pairing || (pairing.device.address === address && Date.now() - this.touchedAt < minAge)) {
      return
    }

    this.touchedAt = Date.now()
    try {
      this.store.save({ pairing: { ...pairing, device: { ...pairing.device, address, lastConnectedAt: new Date().toISOString() } } })
    } catch (error) {
      console.error('Saving the time of the last connection failed', error)
    }

    this.publish()
  }

  private isBlocked(address: string): boolean {
    const known = this.failures.get(address)
    return known !== undefined && known.count >= MAX_FAILURES && Date.now() < known.endsAt
  }

  private countFailure(address: string): void {
    const now = Date.now()
    for (const [other, { endsAt }] of this.failures) {
      if (now >= endsAt) {
        this.failures.delete(other)
      }
    }

    const count = (this.failures.get(address)?.count ?? 0) + 1
    this.failures.set(address, { count, endsAt: now + FAILURE_TIME })
  }
}

function hash(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

function matches(secret: string | undefined, expected: string): boolean {
  const [a, b] = [Buffer.from(hash(secret ?? '')), Buffer.from(expected)]
  return secret !== undefined && a.length === b.length && timingSafeEqual(a, b)
}

function send(response: ServerResponse, status: number, body: object): void {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body))
  }
}

// Ends the connection too, so the rest of the request is not read.
function refuse(response: ServerResponse, status: number, code: Refusal): void {
  if (!response.headersSent) {
    response.setHeader('Connection', 'close')
  }

  send(response, status, { ok: false, code, message: code })
}

// Null when it is too long.
async function readBody(request: IncomingMessage, limit: number): Promise<string | null> {
  if (Number(request.headers['content-length'] ?? 0) > limit) {
    return null
  }

  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > limit) {
      return null
    }

    chunks.push(chunk)
  }

  return Buffer.concat(chunks).toString('utf8')
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// Only what the phone says about itself. Null when something is missing.
function readDevice(value: unknown, address: string): PairedDevice | null {
  const read = (name: string) => cleanText(getText(value, name))
  const [name, brand, model, androidVersion, appVersion] = ['name', 'brand', 'model', 'androidVersion', 'appVersion'].map(read)
  const now = new Date().toISOString()
  return name && brand && model && androidVersion && appVersion
    ? { name, brand, model, androidVersion, appVersion, pairedAt: now, lastConnectedAt: now, address }
    : null
}

// Without characters that could make the text look like something else.
function cleanText(text: string | undefined): string {
  return text?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, MAX_DEVICE_TEXT) ?? ''
}
