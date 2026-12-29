import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, renameSync } from 'node:fs'
import { join, sep } from 'node:path'
import { promisify } from 'node:util'
import type { UpdateFailure, UpdatePhase, UpdateState } from '../shared/types'
import { BoardError } from './board/boardError'
import { findCommand, getSearchPath } from './board/commandLocator'
import { killTree } from './board/processes'

const APP_NAME = 'MultiAgentTool'
const MAX_OUTPUT_LENGTH = 4000

// Waits until the app has ended, so the new one does not run into its single instance lock.
const OPEN_WHEN_ENDED = 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; /usr/bin/open -n "$1"'

export interface UpdaterOptions {
  // Folder the app was built from.
  source: string
  // False when the app does not run as a packaged macOS app.
  isSupported: boolean
  // The program that is running now.
  execPath: string
  // Folder the app is installed in, such as "/Applications".
  applications: string
  arch: string
  // Whether agents run or wait, which would be lost by quitting.
  isBusy(): boolean
  // Keeps agents from starting while the app is replaced.
  block(isBlocked: boolean): void
  trash(path: string): Promise<void>
  // Quits and opens the app at the path.
  restart(app: string): void
  publish(state: UpdateState): void
  // Replaced by the tests.
  build?: (source: string, onOutput: (text: string) => void) => Promise<void>
  copy?: (from: string, to: string) => Promise<void>
}

// Builds the app from its source, puts it in the place of the installed one and starts it again.
export class Updater {
  private phase: UpdatePhase
  private failure: UpdateFailure | null = null
  private output = ''
  private process: ChildProcess | undefined

  constructor(private readonly options: UpdaterOptions) {
    this.phase = options.isSupported ? 'idle' : 'unavailable'
  }

  getState(): UpdateState {
    return { phase: this.phase, failure: this.failure, output: this.output, source: this.options.source }
  }

  // Throws when the update can not begin. What goes wrong later is part of the state.
  async install(): Promise<void> {
    this.ensureReady()
    const { source, applications, arch } = this.options
    const built = join(source, 'dist', `${APP_NAME}-darwin-${arch}`, `${APP_NAME}.app`)
    const target = join(applications, `${APP_NAME}.app`)
    this.failure = null
    this.output = ''
    this.setPhase('building')

    try {
      await (this.options.build ?? ((...values) => this.build(...values)))(source, (text) => this.addOutput(text))
    } catch (error) {
      return this.fail('build', error)
    }

    if (!existsSync(join(built, 'Contents', 'MacOS', APP_NAME))) {
      return this.fail('noApp', built)
    }

    // An agent may have been started while the app was built.
    if (this.options.isBusy()) {
      return this.fail('busy')
    }

    this.options.block(true)
    this.setPhase('installing')
    try {
      await this.replace(built, target)
      this.setPhase('restarting')
      this.options.restart(target)
    } catch (error) {
      this.options.block(false)
      this.fail('install', error)
    }
  }

  // A build must not go on after the app has quit.
  stop(): void {
    if (this.process) {
      killTree(this.process)
    }
  }

  private ensureReady(): void {
    const { source, execPath } = this.options
    if (this.phase === 'unavailable') {
      throw new BoardError('updateUnavailable')
    }

    if (this.phase !== 'idle' && this.phase !== 'failed') {
      throw new BoardError('updating')
    }

    if (!existsSync(join(source, 'package.json'))) {
      throw new BoardError('updateSourceMissing')
    }

    // Building would overwrite the app that is running.
    if (execPath.startsWith(join(source, 'dist') + sep)) {
      throw new BoardError('updateFromBuild')
    }

    if (this.options.isBusy()) {
      throw new BoardError('updateWhileBusy')
    }
  }

  // The installed app is only moved once a complete copy of the new one is next to it.
  private async replace(built: string, target: string): Promise<void> {
    const { applications, trash } = this.options
    const time = Date.now()
    const staged = join(applications, `${APP_NAME}-update-${time}.app`)
    const previous = join(applications, `${APP_NAME}-previous-${time}.app`)
    const hasPrevious = existsSync(target)

    try {
      await (this.options.copy ?? copyApp)(built, staged)
      if (hasPrevious) {
        renameSync(target, previous)
      }

      try {
        renameSync(staged, target)
      } catch (error) {
        if (hasPrevious) {
          renameSync(previous, target)
        }

        throw error
      }
    } catch (error) {
      if (existsSync(staged)) {
        await trash(staged).catch((reason: unknown) => console.warn(`Removing ${staged} failed`, reason))
      }

      throw error
    }

    // The new app is in place, so a leftover old one is no failure.
    if (hasPrevious) {
      await trash(previous).catch((error: unknown) => console.warn(`Moving ${previous} to the Trash failed`, error))
    }
  }

  private async build(source: string, onOutput: (text: string) => void): Promise<void> {
    const npm = await findCommand('npm')
    if (npm === undefined) {
      throw new Error('npm was not found')
    }

    const child = spawn(npm, ['run', 'package'], {
      cwd: source, env: { ...process.env, PATH: await getSearchPath() }, stdio: ['ignore', 'pipe', 'pipe']
    })
    this.process = child
    try {
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8').on('data', onOutput)
      }

      const [code, signal] = await once(child, 'close')
      if (code !== 0) {
        throw new Error(`npm run package ended with ${code ?? signal}`)
      }
    } finally {
      this.process = undefined
    }
  }

  private fail(failure: UpdateFailure, detail?: unknown): void {
    if (detail !== undefined) {
      this.addOutput(`\n${detail instanceof Error ? detail.message : String(detail)}`)
    }

    this.failure = failure
    this.setPhase('failed')
  }

  // Only the end is kept, because the reason of a failure is there.
  private addOutput(text: string): void {
    this.output = (this.output + text).slice(-MAX_OUTPUT_LENGTH)
    this.options.publish(this.getState())
  }

  private setPhase(phase: UpdatePhase): void {
    this.phase = phase
    this.options.publish(this.getState())
  }
}

// ditto keeps the symlinks inside the bundle, which its frameworks need.
async function copyApp(from: string, to: string): Promise<void> {
  await promisify(execFile)('/usr/bin/ditto', [from, to])
}

export function openWhenEnded(app: string): void {
  spawn('/bin/sh', ['-c', OPEN_WHEN_ENDED, String(process.pid), app], { detached: true, stdio: 'ignore' }).unref()
}
