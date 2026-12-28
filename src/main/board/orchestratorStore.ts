import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { OrchestratorSettings } from '../../shared/types'
import { get, getText } from '../agents/json'
import type { AgentOptions } from '../agents/options'

const MAX_AGENTS = 6

// Knows which agent runs the orchestrator of a project, and how many agents they may have.
export class OrchestratorStore {
  private readonly file: string
  private readonly options: AgentOptions

  constructor(file: string, options: AgentOptions) {
    this.file = file
    this.options = options
  }

  read(listIds: number[]): OrchestratorSettings {
    const saved = this.load()
    const { list, orchestrator } = this.options
    const count = get(saved, 'maxAgents')
    const isKnown = (id: string | undefined) => list.some((x) => x.id === id)
    const usual = isKnown(orchestrator.agent) ? orchestrator.agent : list[0].id
    return {
      maxAgents: isCount(count) ? count : orchestrator.maxAgents,
      agents: Object.fromEntries(listIds.map((id) => {
        const agentId = getText(get(saved, 'agents'), String(id))
        return [id, agentId !== undefined && isKnown(agentId) ? agentId : usual]
      }))
    }
  }

  setMaxAgents(maxAgents: number): void {
    if (isCount(maxAgents)) {
      this.save({ maxAgents })
    }
  }

  setAgent(listId: number, agentId: string): void {
    this.save({ agents: { ...(get(this.load(), 'agents') as object | undefined), [listId]: agentId } })
  }

  private save(change: object): void {
    const draft = `${this.file}.new`
    writeFileSync(draft, `${JSON.stringify({ ...(this.load() as object | undefined), ...change }, null, 2)}\n`, { mode: 0o600 })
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

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= MAX_AGENTS
}
