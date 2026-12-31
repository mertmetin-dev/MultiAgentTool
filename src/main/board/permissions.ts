import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { GitPermission, PermissionChoice, PermissionRequest, Permissions, ProjectPermissions } from '../../shared/types'
import { get, getList, getText, isObject } from '../agents/json'
import { isSameRequest } from './permissionRequests'

const GENERAL_NAMES: (keyof Permissions)[] = ['deleteFiles', 'commit', 'push', 'publishArtifacts']
const PROJECT_NAMES: GitPermission[] = ['commit', 'push']
const CHOICES: PermissionChoice[] = ['inherit', 'open', 'blocked']

// Knows what the user opened for agents, in general and per project. Read again for every start.
export class PermissionStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  // The data folder of the app.
  get folder(): string {
    return dirname(this.file)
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
      this.save({ ...permissions, [name]: isOpen === true }, readSavedProjects(saved), readSavedRequests(saved))
    }
  }

  setProject(listId: number, name: GitPermission, choice: PermissionChoice): void {
    if (!PROJECT_NAMES.includes(name) || !CHOICES.includes(choice)) {
      return
    }

    const saved = this.load()
    const projects = readSavedProjects(saved)
    const current = projects[listId] ?? { commit: 'inherit', push: 'inherit' }
    this.save(readGeneral(saved), { ...projects, [listId]: { ...current, [name]: choice } }, readSavedRequests(saved))
  }

  // What the user always allows for the cards of a list. Whether it still counts is checked when it is applied.
  readAlways(listId: number): PermissionRequest[] {
    return readSavedRequests(this.load())[listId] ?? []
  }

  addAlways(listId: number, { action, target }: PermissionRequest): void {
    const saved = this.load()
    const requests = readSavedRequests(saved)
    const current = requests[listId] ?? []
    if (!current.some((x) => isSameRequest(x, { action, target }))) {
      this.save(readGeneral(saved), readSavedProjects(saved), { ...requests, [listId]: [...current, { action, target }] })
    }
  }

  removeAlways(listId: number, request: PermissionRequest): void {
    const saved = this.load()
    const requests = readSavedRequests(saved)
    const current = requests[listId] ?? []
    const left = current.filter((x) => !isSameRequest(x, request))
    if (left.length < current.length) {
      this.save(readGeneral(saved), readSavedProjects(saved), { ...requests, [listId]: left })
    }
  }

  removeProject(listId: number): void {
    const saved = this.load()
    const projects = readSavedProjects(saved)
    const requests = readSavedRequests(saved)
    if (Object.hasOwn(projects, listId) || Object.hasOwn(requests, listId)) {
      const { [listId]: _, ...otherProjects } = projects
      const { [listId]: __, ...otherRequests } = requests
      this.save(readGeneral(saved), otherProjects, otherRequests)
    }
  }

  private save(
    permissions: Permissions, projects: Record<number, ProjectPermissions>, requests: Record<number, PermissionRequest[]>
  ): void {
    const savedProjects = Object.fromEntries(
      Object.entries(projects).filter(([, x]) => x.commit !== 'inherit' || x.push !== 'inherit'))
    const savedRequests = Object.fromEntries(Object.entries(requests).filter(([, x]) => x.length > 0))
    const content = {
      ...permissions,
      ...(Object.keys(savedProjects).length > 0 && { projects: savedProjects }),
      ...(Object.keys(savedRequests).length > 0 && { always: savedRequests })
    }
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
  return Object.fromEntries(getListEntries(get(saved, 'projects')).flatMap(([id, value]): [number, ProjectPermissions][] => {
    const commit = readChoice(getText(value, 'commit'))
    const push = readChoice(getText(value, 'push'))
    return commit === 'inherit' && push === 'inherit' ? [] : [[id, { commit, push }]]
  }))
}

function readSavedRequests(saved: Record<string, unknown> | undefined): Record<number, PermissionRequest[]> {
  const always = get(saved, 'always')
  return Object.fromEntries(getListEntries(always).flatMap(([id]): [number, PermissionRequest[]][] => {
    const requests = getList(always, String(id)).flatMap((x): PermissionRequest[] => {
      const action = getText(x, 'action')
      const target = getText(x, 'target')
      return (action === 'command' || action === 'read' || action === 'write') && target ? [{ action, target }] : []
    })
    return requests.length > 0 ? [[id, requests]] : []
  }))
}

// The entries of an object that is keyed by list ids.
function getListEntries(value: unknown): [number, unknown][] {
  if (!isObject(value)) {
    return []
  }

  return Object.entries(value).flatMap(([key, entry]): [number, unknown][] => {
    const id = Number(key)
    return Number.isInteger(id) && id > 0 && String(id) === key ? [[id, entry]] : []
  })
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
