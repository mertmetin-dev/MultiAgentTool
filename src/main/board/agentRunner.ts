import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BoardEvent, CardView, Effort, PermissionRequest, QuotaWindow, SessionView, StepView } from '../../shared/types'
import type { AgentDefinition, AgentOptions, ProviderOptions } from '../agents/options'
import type { AgentAccess, AgentProvider, AgentRequest, AgentStreamParser, AgentUpdate, StepUpdate } from '../agents/provider'
import { canAsk } from '../agents/rules'
import { type AppFolders, isSameOrInside, resolveProject } from './appFolders'
import { BoardError } from './boardError'
import type { BoardTools, ToolAccess } from './boardTools'
import { findCommand, getSearchPath } from './commandLocator'
import type { Connections } from './connections'
import { type Database, type SessionRow, toSessionView } from './database'
import { killTree, readLines, readText } from './processes'
import type { Preface } from './projectContexts'
import { extractStepImages, toStepImageViews } from './stepImages'

const MAX_TEXT_LENGTH = 20_000
const MAX_ERROR_LENGTH = 2_000
const QUOTA_TIMEOUT = 30_000
const QUOTA_AGE = 120_000

interface Run {
  // Files and folders no other agent may change in the meantime.
  claims: string[]
  isOrchestrated: boolean
  tools: ToolAccess
  process?: ChildProcess
  stopRequested: boolean
  completion: PromiseWithResolvers<void>
}

// Starts the command-line tools, follows their output and stores every step.
export class AgentRunner {
  private readonly runs = new Map<number, Run>()
  // What is known about the quota of every provider, when it was asked for, and whether that answer still counts.
  private readonly quotas = new Map<string, { windows: QuotaWindow[]; checkedAt: number; isKnown: boolean }>()
  private readonly quotaReads = new Map<string, Promise<void>>()
  // Called after every run, when the card can be used again.
  onEnded: (session: SessionView) => void = () => {}
  // Called when a missing permission ended a run. Returns whether the user is asked for it, so that it is no failure.
  onMissing: (cardId: number, request: PermissionRequest) => boolean = () => false
  // True when the app quits. Nothing starts from then on.
  isClosing = false
  // True while the app is being replaced by an update.
  isBlocked = false

  constructor(
    private readonly db: Database,
    private readonly options: AgentOptions,
    private readonly providers: Record<string, AgentProvider>,
    private readonly folders: AppFolders,
    private readonly tools: BoardTools,
    private readonly connections: Connections,
    private readonly publish: (event: BoardEvent) => void
  ) {}

  get runningCount(): number {
    return this.runs.size
  }

  // Where a card without a folder is worked on.
  getWorkspace(cardId: number): string {
    return this.folders.getWorkspace(cardId)
  }

  isRunning(cardId: number): boolean {
    return this.runs.has(cardId)
  }

  // Whether no running agent may change these files. Null stands for the whole folder.
  isFree(folder: string, writable: string[] | null): boolean {
    return !overlaps(toClaims(folder, writable), [...this.runs.values()].flatMap((x) => x.claims))
  }

  // By the display name of the provider or quota group. Providers without an answer are missing.
  async readQuotas(): Promise<Record<string, QuotaWindow[]>> {
    const used = new Set(this.options.list.map((x) => x.provider))
    await Promise.all([...used].map((x) => this.refreshQuota(x)))
    return this.getQuotas()
  }

  // What is currently known about every provider and quota group, without running a command.
  getQuotas(): Record<string, QuotaWindow[]> {
    const result: Record<string, QuotaWindow[]> = {}
    for (const [providerName, { windows }] of this.quotas) {
      const provider = this.options.providers[providerName]
      const defaults = windows.filter((x) => x.group === undefined)
      const groups = [...new Set(windows.map((x) => x.group).filter((x): x is string => x !== undefined))]
      if (defaults.length > 0 || groups.length === 0) {
        result[provider.name] = defaults
      }

      for (const group of groups) {
        const label = provider.quotaGroups?.[group] ?? `${provider.name} (${group})`
        result[label] = windows.filter((x) => x.group === group)
      }
    }

    return result
  }

  // Resolves when the quota of the provider has been read again. Null when there is nothing to wait for.
  refreshQuota(providerName: string): Promise<void> | null {
    const pending = this.quotaReads.get(providerName)
    if (pending) {
      return pending
    }

    const provider = this.providers[providerName]
    return provider.quota && Date.now() - (this.quotas.get(providerName)?.checkedAt ?? 0) > QUOTA_AGE
      ? this.updateQuota(providerName, provider)
      : null
  }

  // Publishes what is known about every provider, also when it was not read again.
  async refreshQuotas(): Promise<void> {
    await this.readQuotas()
    for (const providerName of this.quotas.keys()) {
      this.publishQuota(providerName)
    }
  }

  // The window with the least left in the given quota group. Null when the quota can not be read.
  getFullestWindow(providerName: string, group?: string): QuotaWindow | null {
    const known = this.quotas.get(providerName)
    if (!known?.isKnown) {
      return null
    }

    const windows = known.windows.filter((x) => x.group === group)
    return windows.reduce<QuotaWindow | undefined>((a, b) => (!a || b.utilization > a.utilization ? b : a), undefined) ?? null
  }

  // Sends the prompt to the agent. Continues the given session, or starts a new one when it is null.
  async start(
    card: CardView, agent: AgentDefinition, prompt: string, previous: SessionRow | null, preface: Preface | null,
    access: AgentAccess, isOrchestrated = false, effort: Effort | null = null
  ): Promise<void> {
    const folder = card.folder === null ? this.folders.createWorkspace(card.id) : resolveProject(card.folder)
    if (folder === null) {
      throw new BoardError('folderNotFound')
    }

    const provider = this.providers[agent.provider]
    const run = this.reserve(card, folder, access, isOrchestrated)
    const request: AgentRequest = {
      model: agent.model, effort, prompt: preface ? `${preface.text}\n\n${prompt}` : prompt, externalId: previous?.externalId ?? null,
      folder, tools: run.tools, setupFolder: this.folders.getSetupFolder(card.id),
      ...access
    }

    try {
      this.folders.writeSetupFiles(card.id, provider.getSetupFiles?.(request) ?? {})
      run.process = await startProcess(provider, this.options.providers[agent.provider], request, folder)
      const session = this.saveStart(card.id, agent, folder, prompt, previous, preface, access.agentsAccess ?? null)
      void this.follow(run, run.process, session, agent.provider, provider, request)
      if (run.stopRequested) {
        killTree(run.process)
      }
    } catch (error) {
      if (run.process) {
        killTree(run.process)
      }

      this.release(card.id, run)
      run.completion.resolve()
      throw error
    }
  }

  async stop(cardId: number): Promise<void> {
    const run = this.runs.get(cardId)
    if (!run) {
      throw new BoardError('cardNotRunning')
    }

    await this.end(run)
  }

  // Agents must not keep working when nobody can see them.
  async stopAll(): Promise<void> {
    this.isClosing = true
    await Promise.all([...this.runs.values()].map((x) => this.end(x)))
  }

  private async end(run: Run): Promise<void> {
    run.stopRequested = true
    if (run.process) {
      killTree(run.process)
    }

    await run.completion.promise
  }

  private reserve(
    { id: cardId, listId, orchestrates }: CardView, folder: string,
    { writable, canBuild, orchestratorTools, readable, agentsAccess }: AgentAccess, isOrchestrated: boolean
  ): Run {
    if (this.isBlocked) {
      throw new BoardError('updating')
    }

    if (this.runs.has(cardId)) {
      throw new BoardError('cardRunning')
    }

    if (!isOrchestrated && [...this.runs.values()].filter((x) => !x.isOrchestrated).length >= this.options.maxParallel) {
      throw new BoardError('tooManyRunning')
    }

    // Two agents that may change the same files would overwrite each other's work. A build needs all files as they are.
    const claimed = canBuild ? null : writable
    if (!this.isFree(folder, claimed)) {
      throw new BoardError('folderBusy')
    }

    const run: Run = {
      claims: toClaims(folder, claimed), isOrchestrated,
      tools: this.tools.grant({
        cardId, listId: listId ?? orchestrates, isOrchestrator: orchestratorTools.length > 0,
        canAsk: canAsk({ writable, orchestratorTools, readable, agentsAccess })
      }),
      stopRequested: false, completion: Promise.withResolvers()
    }
    this.runs.set(cardId, run)
    return run
  }

  private release(cardId: number, run: Run): void {
    if (this.runs.get(cardId) === run) {
      this.runs.delete(cardId)
      this.folders.removeSetupFiles(cardId)
    }

    this.tools.revoke(run.tools)
  }

  // Only the source of the project notes is stored. The notes are long, and their files hold them.
  private saveStart(
    cardId: number, agent: AgentDefinition, folder: string, prompt: string, previous: SessionRow | null, preface: Preface | null,
    agentsAccess: AgentAccess['agentsAccess'] = null
  ): SessionRow {
    const session = previous ?? this.db.addSession(cardId, agent.id, agent.name, folder, agentsAccess ?? null)
    Object.assign(session, { state: 'running', error: null, endedAt: null } satisfies Partial<SessionRow>)
    this.saveSession(session)
    this.saveStep({
      cardId, sessionId: session.id, key: randomUUID(), parentKey: null,
      kind: 'user', state: 'done', title: preface?.source ?? '', body: prompt, output: ''
    })
    return session
  }

  private async follow(
    run: Run, child: ChildProcess, session: SessionRow, providerName: string, provider: AgentProvider, request: AgentRequest
  ): Promise<void> {
    const steps = new Map<string, StepView>()
    // File times can be a little less exact.
    const startedAt = Date.now() - 1000
    let error: string | null = null
    let hasQuota = false

    try {
      const closed = once(child, 'close')
      const errorOutput = readText(child.stderr!)
      const parser = provider.createParser(session.inputTokens, session.outputTokens, request.closedTools)

      // The process can end before reading its input. Its exit code and error output explain why.
      child.stdin!.on('error', () => {})
      child.stdin!.end(provider.getInput(request, this.options.providers[providerName]) ?? '')

      for await (const line of readLines(child.stdout!)) {
        for (const update of parseLine(parser, line)) {
          if (update.type === 'failed') {
            const isAsked = update.missing !== undefined && !run.stopRequested && canAsk(request) && this.onMissing(session.cardId, update.missing)
            error = isAsked ? error : update.error
          }

          hasQuota ||= update.type === 'quota'
          this.apply(session, steps, providerName, update)
        }
      }

      await closed
      provider.readServers?.(request, startedAt).forEach((x) => this.apply(session, steps, providerName, x))
      if (child.exitCode !== 0) {
        error ??= (await errorOutput).trim() || `Exit code ${child.exitCode ?? child.signalCode}`
      }
    } catch (exception) {
      console.error(`Following session ${session.id} failed`, exception)
      error = exception instanceof Error ? exception.message : String(exception)
      killTree(child)
    }

    // Free the card first, so it can be used as soon as the board shows the result.
    this.release(session.cardId, run)
    try {
      this.close(session, steps, run.stopRequested, error)
    } catch (exception) {
      console.error(`Closing session ${session.id} failed`, exception)
    } finally {
      run.completion.resolve()
    }

    // Asked before anyone hears that the agent ended, so whoever starts the next one waits for the answer.
    const quotaRead = hasQuota ? null : this.updateQuota(providerName, provider)
    this.onEnded(toSessionView(session))
    await quotaRead
  }

  // Runs after an agent and before an orchestrator or its agents, never on a timer. A failure leaves the old values
  // on the board, but they do not count for starting agents any more.
  private updateQuota(providerName: string, { quota }: AgentProvider): Promise<void> {
    if (!quota) {
      return Promise.resolve()
    }

    const known = this.quotas.get(providerName)
    this.quotas.set(providerName, { windows: known?.windows ?? [], checkedAt: Date.now(), isKnown: known?.isKnown ?? false })
    const read = (async () => {
      let isKnown = false
      try {
        const windows = quota.parse(await readOutput(this.options.providers[providerName].command, quota.args, this.folders.data))
        this.saveQuota(providerName, windows)
        isKnown = windows.length > 0
      } catch (error) {
        console.warn(`Reading the quota of ${providerName} failed`, error)
      }

      this.quotas.get(providerName)!.isKnown = isKnown
      this.publishQuota(providerName)
    })().finally(() => this.quotaReads.delete(providerName))
    this.quotaReads.set(providerName, read)
    return read
  }

  // The output of a run can leave out windows, or when they start again, so what was known is kept.
  private saveQuota(providerName: string, windows: QuotaWindow[]): void {
    const known = this.quotas.get(providerName)
    const readAt = new Date().toISOString()
    const key = (x: QuotaWindow) => `${x.group ?? ''}:${x.name}`
    const merged = new Map([...(known?.windows ?? []), ...windows.map((x) => ({ ...x, readAt }))].map((x) => [key(x), x]))
    this.quotas.set(providerName, {
      windows: [...merged.values()].map((x) => ({ ...known?.windows.find((y) => key(y) === key(x)), ...x })),
      checkedAt: known?.checkedAt ?? 0,
      isKnown: windows.length > 0 || (known?.isKnown ?? false)
    })
  }

  private publishQuota(providerName: string): void {
    const { windows, isKnown } = this.quotas.get(providerName)!
    this.publish({ type: 'quota', provider: this.options.providers[providerName].name, windows, isFailed: !isKnown })
  }

  private apply(session: SessionRow, steps: Map<string, StepView>, providerName: string, update: AgentUpdate): void {
    switch (update.type) {
      case 'conversation':
        if (session.externalId !== update.externalId) {
          session.externalId = update.externalId
          this.saveSession(session)
        }
        break

      case 'tokens':
        session.inputTokens = update.input
        session.outputTokens = update.output
        this.saveSession(session)
        break

      case 'quota':
        this.saveQuota(providerName, update.windows)
        this.publishQuota(providerName)
        break

      case 'serverTools':
        this.connections.rememberTools(update.server, update.tools)
        this.publish({ type: 'settings', settings: { servers: this.connections.describe() } })
        break

      case 'step': {
        const step = steps.get(update.key) ?? createStep(session, update)
        if (step) {
          steps.set(update.key, step)
          step.kind = update.kind ?? step.kind
          step.state = update.state ?? step.state
          step.parentKey = update.parentKey ?? step.parentKey
          step.title = update.title ?? step.title
          step.body = shorten(update.body ?? step.body + (update.appendBody ?? ''))
          step.output = shorten(update.output ?? step.output)
          this.saveStep(step, session.folder)
        }
        break
      }
    }
  }

  private close(session: SessionRow, steps: Map<string, StepView>, stopped: boolean, error: string | null): void {
    for (const step of steps.values()) {
      if (step.state === 'running') {
        step.state = 'failed'
        this.saveStep(step, session.folder)
      }
    }

    session.state = stopped ? 'stopped' : error === null ? 'finished' : 'failed'
    session.error = stopped ? null : (error?.slice(0, MAX_ERROR_LENGTH) ?? null)
    session.endedAt = new Date().toISOString()
    this.saveSession(session)
  }

  private saveSession(session: SessionRow): void {
    this.db.saveSession(session)
    this.publish({ type: 'session', session: toSessionView(session) })
  }

  private saveStep(step: StepView, folder: string | null = null): void {
    this.db.saveStep(step)
    const images = step.kind === 'text' && step.state !== 'running'
      ? toStepImageViews(extractStepImages(step.body, folder))
      : []
    this.publish({ type: 'step', step: images.length > 0 ? { ...step, images } : { ...step } })
  }
}

function toClaims(folder: string, writable: string[] | null): string[] {
  return writable === null ? [folder] : writable.map((x) => join(folder, x))
}

export function overlaps(first: string[], second: string[]): boolean {
  return first.some((x) => second.some((y) => isSameOrInside(x, y) || isSameOrInside(y, x)))
}

async function startProcess(
  provider: AgentProvider, options: ProviderOptions, request: AgentRequest, folder: string
): Promise<ChildProcess> {
  const command = await findCommand(options.command)
  if (command === undefined) {
    throw new BoardError('commandNotFound')
  }

  const child = spawn(command, provider.getArguments(request, options), {
    cwd: folder,
    env: { ...process.env, PATH: await getSearchPath(), ...provider.getEnvironment?.(request) },
    windowsHide: true
  })

  try {
    await once(child, 'spawn')
    return child
  } catch (error) {
    console.error(`Starting ${command} failed`, error)
    throw new BoardError('commandNotFound')
  }
}

async function readOutput(name: string, args: string[], folder: string): Promise<string> {
  const command = await findCommand(name)
  if (command === undefined) {
    throw new BoardError('commandNotFound')
  }

  const call = promisify(execFile)(command, args, {
    cwd: folder, env: { ...process.env, PATH: await getSearchPath() }, timeout: QUOTA_TIMEOUT, windowsHide: true
  })
  // With an open input, a tool that is signed out would wait for a code.
  call.child.stdin?.end()
  return (await call).stdout
}

// Only a step with a kind is new. Anything else belongs to a step that was left out.
function createStep(session: SessionRow, update: StepUpdate): StepView | undefined {
  return update.kind && {
    cardId: session.cardId, sessionId: session.id, key: update.key, parentKey: null,
    kind: update.kind, state: 'running', title: '', body: '', output: ''
  }
}

function parseLine(parser: AgentStreamParser, line: string): AgentUpdate[] {
  if (!line.trim()) {
    return []
  }

  try {
    return parser.parse(line)
  } catch (error) {
    if (error instanceof SyntaxError) {
      console.warn(`Skipped a line that is not JSON (${line.length} characters)`)
      return []
    }

    throw error
  }
}

function shorten(text: string): string {
  return text.length <= MAX_TEXT_LENGTH ? text : `${text.slice(0, MAX_TEXT_LENGTH)}\n[...]`
}
