import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Effort } from '../../shared/types'
import { getText, isObject } from '../agents/json'
import type { AgentDefinition, AgentOptions } from '../agents/options'

// Knows the reasoning effort chosen for every model. Read again for every start.
export class EffortStore {
  private readonly file: string
  private readonly options: AgentOptions

  constructor(file: string, options: AgentOptions) {
    this.file = file
    this.options = options
  }

  read(): Record<string, Effort> {
    const saved = this.load()
    return Object.fromEntries(this.options.list.flatMap((agent): [string, Effort][] => {
      const fallback = getDefault(agent)
      if (!fallback) {
        return []
      }

      const chosen = getText(saved, agent.id) as Effort | undefined
      return [[agent.id, chosen && agent.efforts?.includes(chosen) ? chosen : fallback]]
    }))
  }

  get(agentId: string): Effort | null {
    return this.read()[agentId] ?? null
  }

  // The effort an orchestrator asked for, as far as it is open. The one of the settings is the highest.
  resolve(agentId: string, wanted: Effort | null): Effort | null {
    const limit = this.get(agentId)
    return wanted && limit && this.getOpen(agentId).includes(wanted) ? wanted : limit
  }

  // Supported efforts up to the one of the settings. A model lists them from low to high.
  getOpen(agentId: string): Effort[] {
    const limit = this.get(agentId)
    const efforts = this.options.list.find((x) => x.id === agentId)?.efforts ?? []
    return limit ? efforts.slice(0, efforts.indexOf(limit) + 1) : []
  }

  set(agentId: string, effort: Effort): void {
    const agent = this.options.list.find((x) => x.id === agentId)
    if (!agent?.efforts?.includes(effort)) {
      return
    }

    const current = this.load()
    const saved = isObject(current) ? current : {}
    const draft = `${this.file}.new`
    writeFileSync(draft, `${JSON.stringify({ ...saved, [agentId]: effort }, null, 2)}\n`, { mode: 0o600 })
    renameSync(draft, this.file)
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

function getDefault({ efforts, defaultEffort }: AgentDefinition): Effort | null {
  if (!efforts || efforts.length === 0) {
    return null
  }

  return defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : efforts[0]
}
