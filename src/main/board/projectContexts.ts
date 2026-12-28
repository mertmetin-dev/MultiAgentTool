import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ListContext } from '../../shared/types'
import type { AgentOptions } from '../agents/options'
import { expandHome, resolveProject } from './appFolders'
import { BoardError } from './boardError'

// About 100,000 tokens. More would leave the agent little room for the task itself.
const MAX_LENGTH = 400_000

// The line that names the folder with the code, such as "- **Proje klasörü:** `/path/to/project`".
const PROJECT_FOLDER = /^[\s>*-]*Proje klasörü\**\s*:\**\s*(?:`([^`\n]+)`|([^`\n]+?)\s*$)/gim

const MEMORY_FILE = 'MEMORY.md'
const DECISIONS_HEADING = '## Uygulamada onaylanan kararlar'

// Text for the agent that goes before the prompt of the user.
export interface Preface {
  // Where it comes from, such as "Claude · Projects/Universal3D". Empty when it is not from the notes.
  source: string
  text: string
}

// A folder with notes. The name starts at the main folder.
interface Source {
  name: string
  path: string
  files: string[]
}

// Every provider has a folder with notes of its own. The projects are next to them and shared by all providers.
// A list belongs to the project with its name.
// The only change ever made to the files is adding a decision the user approved.
export class ProjectContexts {
  private readonly options: AgentOptions

  constructor(options: AgentOptions) {
    this.options = options
  }

  // Names of all projects that have notes.
  getProjects(): string[] {
    return this.listProjects().filter((x) => this.findProject(x)).sort((a, b) => a.localeCompare(b))
  }

  // Code folders named in the notes of the projects.
  getProjectFolders(): string[] {
    return this.getProjects()
      .map((x) => this.describe(x).projectFolder)
      .filter((x) => x !== null)
  }

  describe(listName: string): ListContext {
    const project = this.findProject(listName)
    return { source: project?.name ?? null, projectFolder: project ? findProjectFolder(project) : null }
  }

  // The notes of the provider, and those of the project when there is one.
  read(listName: string | null, provider: string): Preface | null {
    const own = this.findSource(this.options.providers[provider].folder)
    const project = listName === null ? null : this.findProject(listName)
    const parts = [
      own && `These are the user's notes for you:\n\n<own_notes>\n${readNotes(own)}\n</own_notes>`,
      project && 'This task belongs to a project. These are the notes about it, shared by all agents:\n\n' +
        `<project_notes>\n${readNotes(project)}\n</project_notes>`
    ].filter((x) => x !== null)
    if (parts.length === 0) {
      return null
    }

    const text = [
      ...parts, 'The notes were read just now. You can not change these files here, whatever they say about keeping them up to date.'
    ].join('\n\n')
    if (text.length > MAX_LENGTH) {
      throw new BoardError('contextTooLarge')
    }

    return { source: [own, project].filter((x) => x !== null).map((x) => x.name).join(' · '), text }
  }

  // Everything already in the file stays as it is.
  addDecision(listName: string, agentName: string, text: string): void {
    const project = this.findProject(listName)
    if (!project) {
      throw new BoardError('noProject')
    }

    const found = project.files.find((x) => basename(x) === MEMORY_FILE)
    const file = found ? realpathSync(found) : join(project.path, MEMORY_FILE)
    const notes = found ? readFileSync(file, 'utf8') : `# ${listName}\n`
    // The Swedish format is year-month-day.
    const line = `- ${new Date().toLocaleDateString('sv-SE')} (${agentName}): ${text}`

    // Replaced in one go, so a crash can not leave half a file.
    const draft = `${file}.new`
    writeFileSync(draft, insertDecision(notes, line), { mode: found ? statSync(file).mode : 0o644 })
    renameSync(draft, file)
  }

  private findProject(listName: string): Source | null {
    // Compared with the folders that exist, so a name can not lead out of the main folder.
    const folder = this.listProjects().find((x) => x.toLowerCase() === listName.toLowerCase())
    return folder ? this.findSource(`${this.options.projectsFolder}/${folder}`) : null
  }

  private findSource(name: string): Source | null {
    const path = this.getPath(name)
    const files = this.options.contextFiles
      .map((x) => join(path, x))
      .filter((x) => statSync(x, { throwIfNoEntry: false })?.isFile())
    return files.length > 0 ? { name, path, files } : null
  }

  private listProjects(): string[] {
    const path = this.getPath(this.options.projectsFolder)
    return existsSync(path)
      ? readdirSync(path, { withFileTypes: true }).filter((x) => x.isDirectory() && !x.name.startsWith('.')).map((x) => x.name)
      : []
  }

  private getPath(name: string): string {
    return join(expandHome(this.options.mainFolder), name)
  }
}

// The newest decision comes first, right below the heading.
function insertDecision(notes: string, line: string): string {
  const lines = notes.trimEnd().split('\n')
  const heading = lines.findIndex((x) => x.trim() === DECISIONS_HEADING)
  return heading < 0
    ? `${lines.join('\n')}\n\n${DECISIONS_HEADING}\n\n${line}\n`
    : `${lines.toSpliced(heading + (lines[heading + 1]?.trim() ? 1 : 2), 0, line).join('\n')}\n`
}

function readNotes({ files }: Source): string {
  return files.map((x) => `File: ${x}\n\n${readFileSync(x, 'utf8').trim()}`).join('\n\n')
}

function findProjectFolder({ files }: Source): string | null {
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(PROJECT_FOLDER)) {
      const folder = resolveProject(match[1] ?? match[2])
      if (folder) {
        return folder
      }
    }
  }

  return null
}
