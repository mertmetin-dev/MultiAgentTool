import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { PermissionRequest, Permissions } from '../../shared/types'
import { isSameOrInside, resolveLinks } from './appFolders'

const MAX_TARGET_LENGTH = 1000
// The user approves one command as it is written. These would run more than one, or not exactly what is shown.
const COMMAND_CHARACTERS = /[*;&|<>`$()\\\p{Cc}]/u
// These have a meaning in the permissions of the command-line tools.
const PATH_CHARACTERS = /[*?[\]{}()!,\\\p{Cc}]/u

// Keys, and what runs by itself later, in the home folder. No approval opens them.
const PROTECTED_PATHS = [
  '.ssh', '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.profile', 'Library/LaunchAgents'
]
// Commands that run or write whatever their arguments or files say. A list like this is never complete.
const OPEN_ENDED_COMMANDS = new Set([
  '.', 'source', 'exec', 'eval', 'env', 'sudo', 'nohup', 'xargs', 'find', 'awk', 'sed', 'open', 'curl', 'wget',
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'osascript', 'java', 'swift', 'swiftc', 'php', 'lua',
  'deno', 'bun', 'npm', 'npx', 'pnpm', 'yarn', 'uv', 'uvx', 'dotnet', 'make', 'cmake', 'gradle', 'gradlew', 'mvn', 'cargo', 'go'
])
const INTERPRETER = /^(python|pip|node|nodejs|ruby|perl)[\d.]*$/
// What "limits.builds" in agents.json closes.
const BUILD_COMMANDS = ['dotnet', 'npm', 'node']

// Says why the user is not asked, in words for the agent. Null when the request is fine.
export function findRequestProblem(
  { action, target }: PermissionRequest, permissions: Permissions, dataFolder: string
): string | null {
  if (!target || target.length > MAX_TARGET_LENGTH) {
    return `The target must have 1 to ${MAX_TARGET_LENGTH} characters.`
  }

  return action === 'command' ? findCommandProblem(target, permissions) : findPathProblem(target, dataFolder)
}

export function isBuildCommand({ action, target }: PermissionRequest): boolean {
  return action === 'command' && BUILD_COMMANDS.includes(basename(target.trim().split(/\s+/)[0]))
}

// Whether a phone may save the permission for good. Reading is fine, changing only inside the project, and of the
// commands only those that do not run or write whatever they are given.
export function canAllowAlwaysRemotely({ action, target }: PermissionRequest, folder: string | null): boolean {
  if (action === 'read') {
    return true
  }

  if (action === 'write') {
    if (folder === null) {
      return false
    }

    const [path, project] = [resolveLinks(target), resolveLinks(folder)]
    // Hidden files of a project hold hooks and the settings of the agents.
    return isSameOrInside(path, project) && !relative(project, path).split(/[\\/]/).some((x) => x.startsWith('.'))
  }

  const words = target.trim().split(/\s+/)
  const [command] = words
  // With the start of "git" alone, anything may follow, and "-c" can name a program to run.
  const isOpenGit = command === 'git' && (words.length === 1 || words.includes('-c'))
  return !/[\\/]/.test(command) && !OPEN_ENDED_COMMANDS.has(command) && !INTERPRETER.test(command) && !isOpenGit
}

// A saved permission has to pass the same checks as when it was asked for, with the settings as they are now. The file
// can be edited by hand, and the settings can close something later.
export function isStillAllowed(request: PermissionRequest, permissions: Permissions, dataFolder: string): boolean {
  const { action, target } = request
  return findRequestProblem(request, permissions, dataFolder) === null && (action === 'command' || resolve(target) === target)
}

export function isSameRequest(first: PermissionRequest, second: PermissionRequest): boolean {
  return first.action === second.action && first.target === second.target
}

function findCommandProblem(command: string, permissions: Permissions): string | null {
  if (COMMAND_CHARACTERS.test(command)) {
    return 'The user can only allow a single plain command, without wildcards, variables, pipes, redirection, brackets, line breaks or ' +
      'several commands in one. Ask for exactly the command you will run, and for each one separately.'
  }

  const words = command.split(/\s+/)
  const isGit = basename(words[0]) === 'git'
  if (isGit && words.includes('-C')) {
    return 'Git with -C is always closed. Ask for the command without it.'
  }

  // The settings are the decision of the user, so nobody asks again for what they close.
  const gitCommand = isGit ? words.slice(1).find((x) => !/^-|=/.test(x)) : undefined
  const isClosed = (/(^|[\s/"'])(rm|rmdir)(\s|$)/.test(command) && !permissions.deleteFiles)
    || (gitCommand === 'commit' && !permissions.commit) || (gitCommand === 'push' && !permissions.push)
  return isClosed
    ? 'The user closed this in the settings of the app, so it can not be requested. Go on without it and say in your answer what is left to do.'
    : null
}

function findPathProblem(path: string, dataFolder: string): string | null {
  if (!isAbsolute(path) || PATH_CHARACTERS.test(path)) {
    return 'Name one file or folder by its absolute path, without wildcards or brackets.'
  }

  if (isSameOrInside(homedir(), path)) {
    return 'That is too much. Name only the file or folder the task needs.'
  }

  const real = resolveLinks(path)
  const isProtected = [...PROTECTED_PATHS.map((x) => join(homedir(), x)), dataFolder]
    .map(resolveLinks)
    // Also a folder that holds one of them.
    .some((x) => isSameOrInside(real, x) || isSameOrInside(x, real))
  return isProtected
    ? 'This is always closed: it holds keys, the data of this app, or files that run by themselves. Go on without it.'
    : null
}
