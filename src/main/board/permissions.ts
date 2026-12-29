import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { GitPermission, PermissionChoice, Permissions, ProjectPermissions } from '../../shared/types'
import { get, getText, isObject } from '../agents/json'

const GENERAL_NAMES: (keyof Permissions)[] = ['deleteFiles', 'commit', 'push', 'publishArtifacts']
const PROJECT_NAMES: GitPermission[] = ['commit', 'push']
const CHOICES: PermissionChoice[] = ['inherit', 'open', 'blocked']

// Knows what the user opened for agents, in general and per project. Read again for every start.
export class PermissionStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  // Everything is blocked, unless the file clearly says that it is open.
  read(): Permissions {
    return readGeneral(this.load())
  }

  readProjects(listIds: number[]): Record<number, ProjectPermissions> {
    const saved = readSavedProjects(this.load())
    return Object.fromEntries(listIds.map((id) => [id, saved[id] ?? { commit: 'inherit', push: 'inherit' }]))
  }

  // What counts for a start in the given project, or the general settings when there is no project.
  resolve(listId: number | null): Permissions {
    const saved = this.load()
    const general = readGeneral(saved)
    if (listId === null) {
      return general
    }

    const project = readSavedProjects(saved)[listId]
    return {
      deleteFiles: general.deleteFiles,
      commit: applyChoice(general.commit, project?.commit),
      push: applyChoice(general.push, project?.push),
      publishArtifacts: general.publishArtifacts
    }
  }

  set(name: keyof Permissions, isOpen: boolean): void {
    const saved = this.load()
    const permissions = readGeneral(saved)
    if (Object.hasOwn(permissions, name)) {
      this.save({ ...permissions, [name]: isOpen === true }, readSavedProjects(saved))
    }
  }

  setProject(listId: number, name: GitPermission, choice: PermissionChoice): void {
    if (!PROJECT_NAMES.includes(name) || !CHOICES.includes(choice)) {
      return
    }

    const saved = this.load()
    const projects = readSavedProjects(saved)
    const current = projects[listId] ?? { commit: 'inherit', push: 'inherit' }
    this.save(readGeneral(saved), { ...projects, [listId]: { ...current, [name]: choice } })
  }

  removeProject(listId: number): void {
    const saved = this.load()
    const projects = readSavedProjects(saved)
    if (Object.hasOwn(projects, listId)) {
      const { [listId]: _, ...rest } = projects
      this.save(readGeneral(saved), rest)
    }
  }

  private save(permissions: Permissions, projects: Record<number, ProjectPermissions>): void {
    const savedProjects = Object.fromEntries(
      Object.entries(projects).filter(([, x]) => x.commit !== 'inherit' || x.push !== 'inherit'))
    const content = Object.keys(savedProjects).length > 0 ? { ...permissions, projects: savedProjects } : permissions
    const draft = `${this.file}.new`
    writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 })
    renameSync(draft, this.file)
  }

  private load(): Record<string, unknown> | undefined {
    try {
      const parsed: unknown = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined
      return isValidGeneral(parsed) ? parsed : undefined
    } catch (error) {
      console.error(`Reading ${this.file} failed`, error)
      return undefined
    }
  }
}

function readGeneral(saved: Record<string, unknown> | undefined): Permissions {
  const isOpen = (name: keyof Permissions) => get(saved, name) === true
  return { deleteFiles: isOpen('deleteFiles'), commit: isOpen('commit'), push: isOpen('push'), publishArtifacts: isOpen('publishArtifacts') }
}

function readSavedProjects(saved: Record<string, unknown> | undefined): Record<number, ProjectPermissions> {
  const projects = get(saved, 'projects')
  if (!isObject(projects)) {
    return {}
  }

  return Object.fromEntries(Object.entries(projects).flatMap(([key, value]): [number, ProjectPermissions][] => {
    const id = Number(key)
    if (!Number.isInteger(id) || id <= 0 || String(id) !== key) {
      return []
    }

    const commit = readChoice(getText(value, 'commit'))
    const push = readChoice(getText(value, 'push'))
    return commit === 'inherit' && push === 'inherit' ? [] : [[id, { commit, push }]]
  }))
}

function isValidGeneral(value: unknown): value is Record<string, unknown> {
  return isObject(value) && GENERAL_NAMES.every((name) => get(value, name) === undefined || typeof get(value, name) === 'boolean')
}

function readChoice(value: string | undefined): PermissionChoice {
  return value === 'open' || value === 'blocked' ? value : 'inherit'
}

function applyChoice(general: boolean, choice: PermissionChoice = 'inherit'): boolean {
  return choice === 'inherit' ? general : choice === 'open'
}
