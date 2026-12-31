import { existsSync, lstatSync, mkdirSync, readdirSync,readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ListContext } from '../../shared/types'
import type { AgentOptions } from '../agents/options'
import { collectReadable, expandHome, isSameOrInside, isUnreachable, resolveProject, resolveReadable } from './appFolders'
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
// The only changes ever made to the files are adding a decision the user approved, and creating empty notes
// for a new project when the user asks for it.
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

  // Notes folders that may hold skills for a provider: the main folder, the provider's own folder, and every project folder.
  getSkillNoteFolders(provider: string): { name: string; path: string }[] {
    const main = expandHome(this.options.mainFolder)
    const own = this.options.providers[provider]?.folder
    return [
      { name: basename(main), path: main },
      ...(own ? [{ name: own, path: join(main, own) }] : []),
      ...this.listProjects().map((name) => ({ name, path: this.getPath(`${this.options.projectsFolder}/${name}`) }))
    ]
  }

  describe(listName: string): ListContext {
    const project = this.findProject(listName)
    const folders = project ? findProjectFolder(project) : { projectFolder: null, missingFolder: null }
    // Without code, the agents work where the notes of the project are.
    const folder = folders.projectFolder ?? folders.missingFolder ?? this.findNotesFolder(listName)
    return { source: project?.name ?? null, ...folders, folder }
  }

  // Folders with notes that a general session without a project may read and search.
  getNotesFolders(): string[] {
    const main = resolveReadable(this.options.mainFolder)
    const realMain = main && realpathSync(main)
    const outsideProjects = this.listProjects()
      .map((x) => this.findSource(`${this.options.projectsFolder}/${x}`)?.path ?? null)
      .filter((x) => {
        const path = resolveReadable(x)
        return path !== null && (!realMain || !isSameOrInside(realpathSync(path), realMain))
      })
    const fallbacks = main
      ? []
      : [this.getPath(this.options.projectsFolder), ...Object.values(this.options.providers).map((x) => this.getPath(x.folder))]
    return collectReadable([main, ...fallbacks, ...outsideProjects])
  }

  // Tells a session without a project where the notes and the code folders are, so it can find them itself.
  describeOverview(codeFolders: string[]): string | null {
    const notesFolders = this.getNotesFolders()
    const projects = this.getProjects().flatMap((name) => {
      const source = this.findProject(name)
      const notesPath = resolveReadable(source?.path ?? null)
      const codePath = resolveReadable(source ? findProjectFolder(source).projectFolder : null)
      return notesPath ? [{ name, notesPath, codePath }] : []
    })
    const listedCode = new Set(projects.flatMap(({ codePath }) => (codePath ? [realpathSync(codePath)] : [])))
    const otherCode = codeFolders.filter((x) => !listedCode.has(realpathSync(x)))
    if (notesFolders.length === 0 && projects.length === 0 && otherCode.length === 0) {
      return null
    }

    return [
      'This session belongs to no single project. You may read and search these folders (read-only):',
      ...notesFolders.map((x) => `- Main folder with notes: ${x}`),
      ...(projects.length > 0
        ? [
            'Projects with notes:',
            ...projects.map(({ name, notesPath, codePath }) =>
              `- ${name}: notes in ${notesPath}${codePath ? `, code in ${codePath}` : ''}`)
          ]
        : []),
      ...(otherCode.length > 0
        ? [
            projects.length > 0 ? 'Other code folders:' : 'Code folders:',
            ...otherCode.map((x) => `- ${x}`)
          ]
        : [])
    ].join('\n')
  }

  // The notes of the provider, and those of the project when there is one. The agent may change the files in
  // "workFolder", which is null when it may change none.
  read(listName: string | null, provider: string, workFolder: string | null = null): Preface | null {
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

    const canChangeOwn = own !== null && workFolder !== null && isSameOrInside(own.path, workFolder)
    const canChangeProject = project !== null && workFolder !== null && isSameOrInside(project.path, workFolder)
    const text = [
      ...parts, canChangeOwn
        ? 'The notes were read just now. They are files of your current folder: you may change them when the task asks for it.'
        : canChangeProject
          ? 'The notes were read just now. The project notes are files of your current folder: change them only when the task asks ' +
            'for it. You can not change the other files of notes.'
          : 'The notes were read just now. You can not change these files here, whatever they say about keeping them up to date.'
    ].join('\n\n')
    if (text.length > MAX_LENGTH) {
      throw new BoardError('contextTooLarge')
    }

    return { source: [own, project].filter((x) => x !== null).map((x) => x.name).join(' · '), text }
  }

  // The folder of a new project with an empty file of notes. What is already there stays as it is.
  createProject(listName: string): void {
    if (!isFolderName(listName)) {
      throw new BoardError('invalidFolderName')
    }

    const path = this.getPath(this.findProjectName(listName) ?? `${this.options.projectsFolder}/${listName}`)
    const file = join(path, MEMORY_FILE)
    try {
      mkdirSync(path, { recursive: true })
      // A link is not listed as a project, so its notes would never be read.
      if (!lstatSync(path).isDirectory()) {
        throw new Error(`${path} is not a folder`)
      }

      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
        // Fails instead of writing over something that has this name.
        writeFileSync(file, '', { flag: 'wx' })
      }
    } catch (error) {
      console.error(`Creating the project folder ${path} failed`, error)
      throw new BoardError('folderNotCreated')
    }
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
    const name = this.findProjectName(listName)
    return name ? this.findSource(name) : null
  }

  // The folder of the project with the name of the list, also when it has no notes yet.
  private findNotesFolder(listName: string): string | null {
    const name = this.findProjectName(listName)
    return name ? resolveProject(this.getPath(name)) : null
  }

  // Compared with the folders that exist, so a name can not lead out of the main folder.
  private findProjectName(listName: string): string | null {
    const folder = this.listProjects().find((x) => x.toLowerCase() === listName.toLowerCase())
    return folder ? `${this.options.projectsFolder}/${folder}` : null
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

// A single folder that is not hidden, with a name that macOS and Windows both accept.
function isFolderName(name: string): boolean {
  return !/[\\/:*?"<>|\x00-\x1f]/.test(name) && !name.startsWith('.') && !name.endsWith('.')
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

// The first folder of the notes that agents may work in. Without one, the first that can not be reached.
function findProjectFolder({ files }: Source): Pick<ListContext, 'projectFolder' | 'missingFolder'> {
  let missingFolder: string | null = null
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(PROJECT_FOLDER)) {
      const named = match[1] ?? match[2]
      const projectFolder = resolveProject(named)
      if (projectFolder) {
        return { projectFolder, missingFolder: null }
      }

      missingFolder ??= isUnreachable(named) ? expandHome(named.trim()) : null
    }
  }

  return { projectFolder: null, missingFolder }
}
