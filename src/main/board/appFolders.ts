import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

const PROJECTS = join(homedir(), 'Projects')

export class AppFolders {
  readonly data: string
  readonly database: string
  // MCP servers of the projects.
  readonly connections: string
  // All tools of those servers, as agents reported them.
  readonly knownTools: string
  readonly permissions: string

  constructor(data: string) {
    this.data = data
    this.database = join(data, 'board.db')
    this.connections = join(data, 'mcp.json')
    this.knownTools = join(data, 'mcp-tools.json')
    this.permissions = join(data, 'permissions.json')
    mkdirSync(data, { recursive: true })
  }

  // General tasks run in an empty folder of their own, away from the user's files.
  createWorkspace(cardId: number): string {
    const folder = join(this.data, 'workspaces', String(cardId))
    mkdirSync(folder, { recursive: true })
    return folder
  }

  getSetupFolder(cardId: number): string {
    return join(this.data, 'setup', String(cardId))
  }

  // Only the user may read the files, because they can hold the token of a running agent.
  writeSetupFiles(cardId: number, files: Record<string, string>): void {
    const folder = this.getSetupFolder(cardId)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, name)), { recursive: true })
      writeFileSync(join(folder, name), content, { mode: 0o600 })
    }
  }

  removeSetupFiles(cardId: number): void {
    rmSync(this.getSetupFolder(cardId), { recursive: true, force: true })
  }
}

export function getProjects(): string[] {
  return existsSync(PROJECTS)
    ? readdirSync(PROJECTS, { withFileTypes: true })
        .filter((x) => x.isDirectory() && !x.name.startsWith('.'))
        .map((x) => join(PROJECTS, x.name))
        .sort((a, b) => a.localeCompare(b))
    : []
}

// Returns the full path, or null when agents must not work there.
export function resolveProject(folder: string | null): string | null {
  const expanded = expandHome(folder?.trim() ?? '')
  if (!isAbsolute(expanded) || !statSync(expanded, { throwIfNoEntry: false })?.isDirectory()) {
    return null
  }

  // The home folder and everything above it is too much to hand over to an agent.
  const path = resolve(expanded)
  return isSameOrInside(homedir(), path) ? null : path
}

export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path
}

export function isSameOrInside(path: string, folder: string): boolean {
  const [inner, outer] = [path.toLowerCase(), folder.toLowerCase()]
  // A root such as "/" already ends with a separator.
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep)
}
