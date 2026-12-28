import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { McpServer, ServerSettings } from '../../shared/types'
import { getList, isObject } from '../agents/json'
import { TOOL_SERVER } from '../agents/provider'
import { BoardError } from './boardError'

// Names become part of a permission such as "mcp__UnityMCP__manage_scene".
// Anything else in them could add permissions the user never saw.
const NAME = /^[A-Za-z0-9_-]{1,64}$/
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/
const CONTROL_CHARACTERS = /\p{Cc}|\p{Cf}/u

interface ConnectionFile {
  // Every server is described once, and used by the projects that name it.
  mcpServers: Record<string, McpServer>
  projects: Record<string, { mcpServers: string[] }>
}

// Knows which MCP servers the agents of a project can use. The file is read again every time, so the user can edit it.
export class Connections {
  private readonly file: string
  private readonly toolsFile: string

  constructor(file: string, toolsFile: string) {
    this.file = file
    this.toolsFile = toolsFile
  }

  // Empty when the file can not be read, so agents keep their other tools.
  getServers(): Record<string, McpServer> {
    try {
      return this.load().mcpServers
    } catch {
      return {}
    }
  }

  read(project: string): Record<string, McpServer> {
    const { mcpServers, projects } = this.load()
    const names = projects[findProject(projects, project) ?? '']?.mcpServers ?? []
    return Object.fromEntries(names.map((name) => {
      const server = Object.hasOwn(mcpServers, name) ? mcpServers[name] : undefined
      if (!server || findProblem(name, server) !== null) {
        throw new BoardError('invalidConnections')
      }

      return [name, server]
    }))
  }

  // Only the tools an agent reported before are known.
  getClosedTools(servers: Record<string, McpServer>): Record<string, string[]> {
    const known = this.loadTools()
    return Object.fromEntries(Object.entries(servers).map(([name, { allowedTools }]) =>
      [name, getList(known, name).map(String).filter((x) => !allowedTools.includes(x))]))
  }

  // Returns null when the file can not be read.
  describe(): ServerSettings[] | null {
    try {
      const { mcpServers, projects } = this.load()
      const knownTools = this.loadTools()
      return Object.entries(mcpServers).map(([name, { allowedTools = [] }]) => {
        const known = getList(knownTools, name).map(String)
        return {
          name,
          projects: Object.keys(projects).filter((x) => projects[x].mcpServers.includes(name)),
          tools: [...new Set([...known, ...allowedTools])].sort().map((x) => ({ name: x, isOpen: allowedTools.includes(x) })),
          isComplete: known.length > 0
        }
      })
    } catch {
      return null
    }
  }

  // Counts for every project that uses the server.
  setTool(name: string, tool: string, isOpen: boolean): void {
    const content = this.load()
    if (!Object.hasOwn(content.mcpServers, name) || !NAME.test(tool)) {
      return
    }

    const server = content.mcpServers[name]
    const others = (server.allowedTools ?? []).filter((x) => x !== tool)
    this.save({
      ...content,
      mcpServers: { ...content.mcpServers, [name]: { ...server, allowedTools: isOpen ? [...others, tool] : others } }
    })
  }

  rememberTools(name: string, tools: string[]): void {
    const names = tools.filter((x) => NAME.test(x)).sort()
    const known = this.loadTools()
    if (names.length > 0 && getList(known, name).join() !== names.join()) {
      replaceFile(this.toolsFile, { ...known, [name]: names })
    }
  }

  // Projects that would get other settings when the server is saved for the given one.
  getAffected(project: string, name: string, server: McpServer): string[] {
    const { mcpServers, projects } = this.load()
    return Object.hasOwn(mcpServers, name) && !isSame(mcpServers[name], server)
      ? Object.keys(projects).filter((x) => !isSameName(x, project) && projects[x].mcpServers.includes(name))
      : []
  }

  // Only called when the user approved exactly these settings.
  add(project: string, name: string, server: McpServer): void {
    const { mcpServers, projects } = this.load()
    const key = findProject(projects, project) ?? project
    const names = projects[key]?.mcpServers ?? []
    this.save({
      mcpServers: { ...mcpServers, [name]: server },
      projects: { ...projects, [key]: { ...projects[key], mcpServers: [...new Set([...names, name])] } }
    })
  }

  private save(content: ConnectionFile): void {
    replaceFile(this.file, content)
  }

  // Only used to show the tools, so agents can work without it.
  private loadTools(): object {
    try {
      const tools: unknown = existsSync(this.toolsFile) ? JSON.parse(readFileSync(this.toolsFile, 'utf8')) : {}
      return isObject(tools) ? tools : {}
    } catch {
      return {}
    }
  }

  private load(): ConnectionFile {
    if (!existsSync(this.file)) {
      return { mcpServers: {}, projects: {} }
    }

    try {
      const { mcpServers = {}, projects = {} } = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<ConnectionFile>
      if (Object.values(projects).every((x) => Array.isArray(x.mcpServers))) {
        return { mcpServers, projects }
      }
    } catch (error) {
      console.error(`Reading ${this.file} failed`, error)
    }

    throw new BoardError('invalidConnections')
  }
}

// Returns what is wrong with the settings, or null when agents can use them.
export function findProblem(name: string, server: McpServer): string | null {
  const { command, args = [], env = {}, url, headers = {}, allowedTools } = server
  if (!NAME.test(name) || name === TOOL_SERVER) {
    return 'The name may only have letters, digits, "-" and "_"'
  }

  if (!Array.isArray(allowedTools) || !allowedTools.every((x) => NAME.test(x))) {
    return 'Name every tool to allow, without wildcards'
  }

  if (!Array.isArray(args)) {
    return 'The arguments must be a list'
  }

  if (!command === !url) {
    return 'Give either a command or a url'
  }

  if (url && !/^https?:\/\/\S+$/.test(url)) {
    return 'The url must start with http:// or https://'
  }

  if (!Object.keys(env).every((x) => VARIABLE.test(x))) {
    return 'The name of an environment variable is not valid'
  }

  // They would not be visible when the user looks at the settings.
  const texts = [command ?? '', url ?? '', ...args, ...Object.values(env), ...Object.entries(headers).flat()]
  return texts.some((x) => typeof x !== 'string' || CONTROL_CHARACTERS.test(x)) ? 'Texts may not have control characters' : null
}

// Replaced in one go, so a crash can not leave half a file.
function replaceFile(file: string, content: object): void {
  const draft = `${file}.new`
  writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 })
  renameSync(draft, file)
}

export function isSame(first: McpServer, second: McpServer): boolean {
  return describe(first) === describe(second)
}

function describe({ command, args = [], env = {}, url, headers = {}, allowedTools = [] }: McpServer): string {
  const sort = (values: Record<string, string>) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([command, args, sort(env), url, sort(headers), [...allowedTools].sort()])
}

function findProject(projects: ConnectionFile['projects'], name: string): string | undefined {
  return Object.keys(projects).find((x) => isSameName(x, name))
}

// Compared in the same way as the folders with the notes.
function isSameName(first: string, second: string): boolean {
  return first.toLowerCase() === second.toLowerCase()
}
