import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BoardEvent, CardView, QuotaWindow, SessionView, StepView } from '../../shared/types'
import type { AgentDefinition, AgentOptions, ProviderOptions } from '../agents/options'
import type { AgentAccess, AgentProvider, AgentRequest, AgentStreamParser, AgentUpdate, StepUpdate } from '../agents/provider'
import { type AppFolders, isSameOrInside, resolveProject } from './appFolders'
import { BoardError } from './boardError'
import type { BoardTools, ToolAccess } from './boardTools'
import { findCommand, getSearchPath } from './commandLocator'
import type { Connections } from './connections'
import { type Database, type SessionRow, toSessionView } from './database'
import { killTree, readLines, readText } from './processes'
import type { Preface } from './projectContexts'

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
  // What is known about the quota of every provider, and when it was asked for.
  private readonly quotas = new Map<string, { windows: QuotaWindow[]; checkedAt: number }>()
  // Called after every run, when the card can be used again.
  onEnded: (session: SessionView) => void = () => {}
  // True when the app quits. Nothing starts from then on.
  isClosing = false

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

  isRunning(cardId: number): boolean {
    return this.runs.has(cardId)
  }

  // Whether no running agent may change these files. Null stands for the whole folder.
  isFree(folder: string, writable: string[] | null): boolean {
    return !overlaps(toClaims(folder, writable), [...this.runs.values()].flatMap((x) => x.claims))
  }

  // By the name of the provider. Providers without an answer are missing.
  async readQuotas(): Promise<Record<string, QuotaWindow[]>> {
    const used = new Set(this.options.list.map((x) => x.provider))
    await Promise.all([...used]
      .filter((x) => Date.now() - (this.quotas.get(x)?.checkedAt ?? 0) > QUOTA_AGE)
      .map((x) => this.updateQuota(x, this.providers[x])))
    return Object.fromEntries([...this.quotas].map(([name, { windows }]) => [this.options.providers[name].name, windows]))
  }

  // Sends the prompt to the agent. Continues the given session, or starts a new one when it is null.
  async start(
    card: CardView, agent: AgentDefinition, prompt: string, previous: SessionRow | null, preface: Preface | null,
    access: AgentAccess, isOrchestrated = false
  ): Promise<void> {
    // A conversation can only be continued in the folder it started in.
    const folder = card.kind === 'code' ? resolveProject(previous?.folder ?? card.folder) : this.folders.createWorkspace(card.id)
    if (folder === null) {
      throw new BoardError('folderNotFound')
    }

    const provider = this.providers[agent.provider]
    const run = this.reserve(card, folder, access, isOrchestrated)
    const request: AgentRequest = {
      model: agent.model, kind: card.kind, prompt: preface ? `${preface.text}\n\n${prompt}` : prompt, externalId: previous?.externalId ?? null,
      folder, tools: run.tools, setupFolder: this.folders.getSetupFolder(card.id),
      ...access
    }

    try {
      this.folders.writeSetupFiles(card.id, provider.getSetupFiles?.(request) ?? {})
      run.process = await startProcess(provider, this.options.providers[agent.provider], request, folder)
      const session = this.saveStart(card.id, agent, folder, prompt, previous, preface)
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
    { id: cardId, listId, orchestrates }: CardView, folder: string, { writable, canBuild, orchestratorTools }: AgentAccess, isOrchestrated: boolean
  ): Run {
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
      tools: this.tools.grant({ cardId, listId: listId ?? orchestrates, isOrchestrator: orchestratorTools.length > 0 }),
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
    cardId: number, agent: AgentDefinition, folder: string, prompt: string, previous: SessionRow | null, preface: Preface | null
  ): SessionRow {
    const session = previous ?? this.db.addSession(cardId, agent.id, agent.name, folder)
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
      const parser = provider.createParser(session.inputTokens, session.outputTokens)

      // The process can end before reading its input. Its exit code and error output explain why.
      child.stdin!.on('error', () => {})
      child.stdin!.end(provider.getInput(request, this.options.providers[providerName]) ?? '')

      for await (const line of readLines(child.stdout!)) {
        for (const update of parseLine(parser, line)) {
          error = update.type === 'failed' ? update.error : error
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

    this.onEnded(toSessionView(session))
    if (!hasQuota) {
      await this.updateQuota(providerName, provider)
    }
  }

  // Runs after an agent and before an orchestrator, never on a timer. A failure only leaves the old values.
  private async updateQuota(providerName: string, { quota }: AgentProvider): Promise<void> {
    if (!quota) {
      return
    }

    this.quotas.set(providerName, { windows: this.quotas.get(providerName)?.windows ?? [], checkedAt: Date.now() })
    try {
      const windows = quota.parse(await readOutput(this.options.providers[providerName].command, quota.args, this.folders.data))
      this.saveQuota(providerName, windows)
    } catch (error) {
      console.warn(`Reading the quota of ${providerName} failed`, error)
    }
  }

  // The output of a run does not say when a window starts again, so that is kept.
  private saveQuota(providerName: string, windows: QuotaWindow[]): void {
    const known = this.quotas.get(providerName)
    const merged = new Map([...(known?.windows ?? []), ...windows].map((x) => [x.name, x]))
    this.quotas.set(providerName, {
      windows: [...merged.values()].map((x) => ({ ...known?.windows.find((y) => y.name === x.name), ...x })),
      checkedAt: known?.checkedAt ?? 0
    })
    this.publish({ type: 'quota', provider: this.options.providers[providerName].name, windows })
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
          this.saveStep(step)
        }
        break
      }
    }
  }

  private close(session: SessionRow, steps: Map<string, StepView>, stopped: boolean, error: string | null): void {
    for (const step of steps.values()) {
      if (step.state === 'running') {
        step.state = 'failed'
        this.saveStep(step)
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

  private saveStep(step: StepView): void {
    this.db.saveStep(step)
    this.publish({ type: 'step', step: { ...step } })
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
