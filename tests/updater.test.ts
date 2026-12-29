import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Updater, type UpdaterOptions } from '../src/main/updater'
import type { UpdateState } from '../src/shared/types'

let root: string
let source: string
let applications: string
let installed: string
let built: string
let trashed: string[]
let states: UpdateState[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'multiagenttool-update-')))
  source = join(root, 'source')
  applications = join(root, 'Applications')
  installed = join(applications, 'MultiAgentTool.app')
  built = join(source, 'dist', 'MultiAgentTool-darwin-arm64', 'MultiAgentTool.app')
  mkdirSync(source)
  mkdirSync(applications)
  writeFileSync(join(source, 'package.json'), '{}')
  writeApp(installed, 'old')
  trashed = []
  states = []
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function writeApp(app: string, version: string): void {
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'MacOS', 'MultiAgentTool'), version)
}

const readVersion = (app: string) => readFileSync(join(app, 'Contents', 'MacOS', 'MultiAgentTool'), 'utf8')

function createUpdater(options: Partial<UpdaterOptions> = {}) {
  const fakes = {
    build: vi.fn(async (_: string, onOutput: (text: string) => void) => {
      onOutput('building\n')
      writeApp(built, 'new')
    }),
    restart: vi.fn(),
    block: vi.fn()
  }
  const updater = new Updater({
    source, applications, isSupported: true, execPath: join(installed, 'Contents', 'MacOS', 'MultiAgentTool'), arch: 'arm64',
    isBusy: () => false,
    trash: async (path) => {
      trashed.push(readVersion(path))
      rmSync(path, { recursive: true })
    },
    publish: (state) => states.push(state),
    ...fakes,
    ...options
  })
  return { updater, ...fakes }
}

test.runIf(process.platform === 'darwin')('installs the new app, moves the old one away and restarts', async () => {
  const { updater, restart, block } = createUpdater({
    build: async () => {
      writeApp(built, 'new')
      symlinkSync('MacOS', join(built, 'Contents', 'Current'))
    }
  })

  await updater.install()

  expect(readVersion(installed)).toBe('new')
  expect(readlinkSync(join(installed, 'Contents', 'Current'))).toBe('MacOS')
  expect(readdirSync(applications)).toEqual(['MultiAgentTool.app'])
  expect(trashed).toEqual(['old'])
  expect(block.mock.calls).toEqual([[true]])
  expect(restart).toHaveBeenCalledWith(installed)
  expect(states.map((x) => x.phase)).toEqual(['building', 'installing', 'restarting'])
})

test('leaves the installed app alone when the build fails', async () => {
  const { updater, restart } = createUpdater({
    build: async (_, onOutput) => {
      onOutput('error TS2322\n')
      throw new Error('npm run package ended with 1')
    }
  })

  await updater.install()

  expect(updater.getState()).toMatchObject({ phase: 'failed', failure: 'build' })
  expect(updater.getState().output).toContain('error TS2322')
  expect(readVersion(installed)).toBe('old')
  expect(restart).not.toHaveBeenCalled()
})

test('leaves the installed app alone when the build leaves no app', async () => {
  const { updater, restart } = createUpdater({ build: async () => {} })

  await updater.install()

  expect(updater.getState()).toMatchObject({ phase: 'failed', failure: 'noApp' })
  expect(readVersion(installed)).toBe('old')
  expect(restart).not.toHaveBeenCalled()
})

test('keeps the installed app when the copy fails, and can be tried again', async () => {
  const { updater, restart, block } = createUpdater({
    copy: async (_, to) => {
      writeApp(to, 'half')
      throw new Error('disk full')
    }
  })

  await updater.install()

  expect(updater.getState()).toMatchObject({ phase: 'failed', failure: 'install' })
  expect(updater.getState().output).toContain('disk full')
  expect(readdirSync(applications)).toEqual(['MultiAgentTool.app'])
  expect(readVersion(installed)).toBe('old')
  expect(trashed).toEqual(['half'])
  expect(block.mock.calls).toEqual([[true], [false]])
  expect(restart).not.toHaveBeenCalled()
  await expect(updater.install()).resolves.toBeUndefined()
})

test('does not install when an agent started during the build', async () => {
  let isBusy = false
  const { updater, restart } = createUpdater({
    isBusy: () => isBusy,
    build: async () => {
      writeApp(built, 'new')
      isBusy = true
    }
  })

  await updater.install()

  expect(updater.getState()).toMatchObject({ phase: 'failed', failure: 'busy' })
  expect(readVersion(installed)).toBe('old')
  expect(restart).not.toHaveBeenCalled()
})

test('refuses before building', async () => {
  const refuses = async (options: Partial<UpdaterOptions>, code: string) => {
    const { updater, build } = createUpdater(options)
    await expect(updater.install()).rejects.toMatchObject({ code })
    expect(build).not.toHaveBeenCalled()
  }

  await refuses({ isSupported: false }, 'updateUnavailable')
  await refuses({ isBusy: () => true }, 'updateWhileBusy')
  await refuses({ source: join(root, 'moved') }, 'updateSourceMissing')
  await refuses({ execPath: join(built, 'Contents', 'MacOS', 'MultiAgentTool') }, 'updateFromBuild')
  expect(existsSync(built)).toBe(false)
})

test('refuses a second update while one runs', async () => {
  const gate = Promise.withResolvers<void>()
  const { updater } = createUpdater({ build: () => gate.promise })

  const first = updater.install()
  await expect(updater.install()).rejects.toMatchObject({ code: 'updating' })
  gate.resolve()
  await first
})

test.runIf(process.platform !== 'win32')('runs the package script of the source folder and keeps its output', async () => {
  writeFileSync(join(source, 'package.json'), JSON.stringify({ scripts: { package: 'echo from-script && exit 3' } }))
  const { updater } = createUpdater({ build: undefined })

  await updater.install()

  expect(updater.getState()).toMatchObject({ phase: 'failed', failure: 'build' })
  expect(updater.getState().output).toContain('from-script')
  expect(updater.getState().output).toContain('ended with 3')
}, 30_000)
