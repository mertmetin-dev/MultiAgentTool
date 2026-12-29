import { homedir } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import type { PermissionRequest, Permissions } from '../../shared/types'
import { isSameOrInside } from './appFolders'

const MAX_TARGET_LENGTH = 1000
// The user approves one command as it is written. These would run more than one, or not exactly what is shown.
const COMMAND_CHARACTERS = /[*;&|<>`$()\\\p{Cc}]/u
// These have a meaning in the permissions of the command-line tools.
const PATH_CHARACTERS = /[*?[\]{}()!,\\\p{Cc}]/u

// Says why the user is not asked, in words for the agent. Null when the request is fine.
export function findRequestProblem({ action, target }: PermissionRequest, permissions: Permissions): string | null {
  if (!target || target.length > MAX_TARGET_LENGTH) {
    return `The target must have 1 to ${MAX_TARGET_LENGTH} characters.`
  }

  return action === 'command' ? findCommandProblem(target, permissions) : findPathProblem(target)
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

function findPathProblem(path: string): string | null {
  if (!isAbsolute(path) || PATH_CHARACTERS.test(path)) {
    return 'Name one file or folder by its absolute path, without wildcards or brackets.'
  }

  return isSameOrInside(homedir(), path) ? 'That is too much. Name only the file or folder the task needs.' : null
}
