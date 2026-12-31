import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

export class AppFolders {
  readonly data: string
  readonly database: string
  // MCP servers of the projects.
  readonly connections: string
  // All tools of those servers, as agents reported them.
  readonly knownTools: string
  readonly permissions: string
  readonly efforts: string
  readonly orchestrator: string
  readonly appearance: string
  // The server for the phone, with its key.
  readonly remote: string

  constructor(data: string) {
    this.data = data
    this.database = join(data, 'board.db')
    this.connections = join(data, 'mcp.json')
    this.knownTools = join(data, 'mcp-tools.json')
    this.permissions = join(data, 'permissions.json')
    this.efforts = join(data, 'efforts.json')
    this.orchestrator = join(data, 'orchestrator.json')
    this.appearance = join(data, 'appearance.json')
    this.remote = join(data, 'remote.json')
    mkdirSync(data, { recursive: true })
  }

  getWorkspace(cardId: number): string {
    return join(this.data, 'workspaces', String(cardId))
  }

  // A session without a folder works in an empty one of its own, away from the user's files.
  createWorkspace(cardId: number): string {
    const folder = this.getWorkspace(cardId)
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

  getAttachmentFolder(cardId: number): string {
    return join(this.data, 'attachments', String(cardId))
  }

  removeAttachments(cardId: number): void {
    rmSync(this.getAttachmentFolder(cardId), { recursive: true, force: true })
  }
}

// Collects every valid project folder from the configured parent folders and the given paths.
export function getProjects(roots: string[] = [], extra: (string | null)[] = []): string[] {
  const seen = new Set<string>()
  const folders: string[] = []

  for (const candidate of [...extra, ...roots.flatMap(readSubfolders)]) {
    const path = resolveProject(candidate)
    const target = path && tryRealpath(path)
    if (path && target && !seen.has(target)) {
      seen.add(target)
      folders.push(path)
    }
  }

  return folders.sort((a, b) => basename(a).localeCompare(basename(b)) || a.localeCompare(b))
}

function readSubfolders(folder: string): string[] {
  try {
    const path = expandHome(folder.trim())
    return existsSync(path)
      ? readdirSync(path, { withFileTypes: true })
          .filter((x) => !x.name.startsWith('.'))
          .map((x) => join(path, x.name))
      : []
  } catch {
    return []
  }
}

// The real path, also when its end does not exist yet, so a link on the way can not hide where it leads.
export function resolveLinks(path: string): string {
  return tryRealpath(path) ?? (dirname(path) === path ? path : join(resolveLinks(dirname(path)), basename(path)))
}

function tryRealpath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

// A full path to a folder that is not there now, or that the app is not allowed to look at.
export function isUnreachable(folder: string): boolean {
  const expanded = expandHome(folder.trim())
  return isAbsolute(expanded) && !isDirectory(expanded)
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// Returns the full path, or null when agents must not work there.
export function resolveProject(folder: string | null): string | null {
  const expanded = expandHome(folder?.trim() ?? '')
  if (!isAbsolute(expanded) || !isDirectory(expanded)) {
    return null
  }

  // The home folder and everything above it is too much to hand over to an agent.
  const path = resolve(expanded)
  return isSameOrInside(homedir(), path) ? null : path
}

// Returns the full path when an agent may read the folder, or null for the home folder and hidden folders.
export function resolveReadable(folder: string | null): string | null {
  const path = resolveProject(folder)
  const real = path && tryRealpath(path)
  const realHome = tryRealpath(homedir()) ?? homedir()
  return path && real && !isSameOrInside(realHome, real) && !hasHiddenPart(path) && !hasHiddenPart(real) ? path : null
}

export function collectReadable(folders: (string | null)[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const candidate of folders) {
    const path = resolveReadable(candidate)
    const target = path && tryRealpath(path)
    if (path && target && !seen.has(target)) {
      seen.add(target)
      result.push(path)
    }
  }

  return result
}

function hasHiddenPart(path: string): boolean {
  return path.split(/[\\/]/).some((x) => x.startsWith('.'))
}

export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path
}

export function isSameOrInside(path: string, folder: string): boolean {
  const [inner, outer] = [path.toLowerCase(), folder.toLowerCase()]
  // A root such as "/" already ends with a separator.
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep)
}
