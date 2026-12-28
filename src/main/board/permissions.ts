import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Permissions } from '../../shared/types'
import { get } from '../agents/json'

// Knows what the user opened for agents. Read again for every start.
export class PermissionStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  // Everything is blocked, unless the file clearly says that it is open.
  read(): Permissions {
    const saved = this.load()
    const isOpen = (name: keyof Permissions) => get(saved, name) === true
    return { deleteFiles: isOpen('deleteFiles'), commit: isOpen('commit'), push: isOpen('push') }
  }

  set(name: keyof Permissions, isOpen: boolean): void {
    const permissions = this.read()
    if (Object.hasOwn(permissions, name)) {
      const draft = `${this.file}.new`
      writeFileSync(draft, `${JSON.stringify({ ...permissions, [name]: isOpen }, null, 2)}\n`, { mode: 0o600 })
      renameSync(draft, this.file)
    }
  }

  private load(): unknown {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined
    } catch (error) {
      console.error(`Reading ${this.file} failed`, error)
      return undefined
    }
  }
}
