import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import type { AgentOptions } from '../src/main/agents/options'
import { parseSkillFrontmatter, readSkills } from '../src/main/board/skills'
import { describeSkillSource } from '../src/renderer/src/texts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'multiagenttool-skills-'))
  tempDirs.push(dir)
  return dir
}

function writeSkill(dir: string, content: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf8')
}

function createOptions(overrides: Partial<AgentOptions> = {}): AgentOptions {
  return {
    maxParallel: 2,
    orchestrator: { agent: 'a', maxAgents: 3 },
    mainFolder: '~/Agents',
    projectsFolder: 'Projects',
    contextFiles: ['MEMORY.md'],
    list: [],
    providers: {
      claude: {
        name: 'Claude',
        folder: 'Claude',
        color: '#D0673F',
        command: 'claude',
        codeArgs: [],
        limits: { args: [], builds: [] },
        skillFolders: ['~/.claude/skills'],
        projectSkillFolders: ['.claude/skills']
      },
      antigravity: {
        name: 'Gemini',
        folder: 'Gemini',
        color: '#4C7DF0',
        command: 'agy',
        codeArgs: [],
        limits: { args: [], builds: [] },
        skillFolders: ['~/.gemini/config/skills', '~/.agents/skills'],
        projectSkillFolders: ['.agents/skills', '.agent/skills']
      }
    },
    ...overrides
  }
}

test('parses single-line, quoted, and multi-line YAML front matter', () => {
  expect(
    parseSkillFrontmatter(
      '\uFEFF---\r\nname: "generate-image"\r\ndescription: \'Creates an \'\'icon\'\' file\'\r\n---\r\n# Body\r\n'
    )
  ).toEqual({
    name: 'generate-image',
    description: "Creates an 'icon' file"
  })

  expect(
    parseSkillFrontmatter(`---
name: folded-skill
description: >-
  First line of the folded
  description.

  Second paragraph here.
---
Body`)
  ).toEqual({
    name: 'folded-skill',
    description: 'First line of the folded description.\nSecond paragraph here.'
  })

  expect(
    parseSkillFrontmatter(`---
name: literal-skill
description: |
  Step one
  Step two
---`)
  ).toEqual({
    name: 'literal-skill',
    description: 'Step one\nStep two'
  })

  expect(
    parseSkillFrontmatter(`---
name: plain-multiline
description: First plain line
  continued on second line
other: ignored
---`)
  ).toEqual({
    name: 'plain-multiline',
    description: 'First plain line continued on second line'
  })

  expect(
    parseSkillFrontmatter(`---
name: quoted-multiline
description: "First quoted line
  with \\"escaped\\" words"
---`)
  ).toEqual({
    name: 'quoted-multiline',
    description: 'First quoted line with "escaped" words'
  })
})

test('copes with missing or broken front matter', () => {
  expect(parseSkillFrontmatter('# No front matter')).toEqual({ name: '', description: '' })
  expect(parseSkillFrontmatter('---\nname: unclosed\ndescription: missing end')).toEqual({ name: '', description: '' })
  expect(parseSkillFrontmatter('')).toEqual({ name: '', description: '' })
})

test('reads global, notes, and project skills per provider and handles edge cases', () => {
  const root = makeTempDir()
  const home = join(root, 'home')
  const project = join(root, 'MyApp')
  const notes = join(home, 'Agents', 'Projects', 'Universal')
  const externalSkill = join(root, 'external-skill')

  // Claude global skill + hidden dir + non-skill dir + broken symlink + valid symlink
  writeSkill(join(home, '.claude', 'skills', 'generate-image'), '---\nname: generate-image\ndescription: Makes images.\n---\n')
  writeSkill(join(home, '.claude', 'skills', '.trash', 'deleted-skill'), '---\nname: deleted-skill\ndescription: Hidden.\n---\n')
  mkdirSync(join(home, '.claude', 'skills', 'synced', 'nested'), { recursive: true })
  writeSkill(join(home, '.claude', 'skills', 'synced', 'nested'), '---\nname: nested\ndescription: Not direct child.\n---\n')
  mkdirSync(join(home, '.claude', 'skills', 'broken-dir', 'SKILL.md'), { recursive: true })
  symlinkSync(join(root, 'does-not-exist'), join(home, '.claude', 'skills', 'broken-link'))

  writeSkill(externalSkill, '---\nname: linked-skill\ndescription: >-\n  Loaded via\n  symlink.\n---\n')
  symlinkSync(externalSkill, join(home, '.claude', 'skills', 'linked-skill'))
  // Duplicate symlink to the same target should only be listed once.
  symlinkSync(externalSkill, join(home, '.claude', 'skills', 'linked-skill-copy'))

  // Claude notes skill without explicit name in front matter (falls back to folder name)
  writeSkill(join(notes, '.claude', 'skills', 'notes-helper'), '# Just markdown without front matter\n')

  // Gemini project skill
  writeSkill(join(project, '.agents', 'skills', 'deploy-app'), '---\nname: deploy-app\ndescription: Deploys the app.\n---\n')

  const result = readSkills(
    createOptions(),
    [project, join(root, 'missing-project')],
    (provider) => (provider === 'claude' ? [{ name: 'Universal', path: notes }] : []),
    home
  )

  expect(result).toHaveLength(2)

  const [claude, gemini] = result
  expect(claude.provider).toBe('Claude')
  expect(claude.skills).toEqual([
    {
      name: 'generate-image',
      description: 'Makes images.',
      scope: 'global',
      source: '',
      path: '~/.claude/skills/generate-image/SKILL.md'
    },
    {
      name: 'linked-skill',
      description: 'Loaded via symlink.',
      scope: 'global',
      source: '',
      path: '~/.claude/skills/linked-skill/SKILL.md'
    },
    {
      name: 'notes-helper',
      description: '',
      scope: 'notes',
      source: 'Universal',
      path: '~/Agents/Projects/Universal/.claude/skills/notes-helper/SKILL.md'
    }
  ])

  expect(gemini.provider).toBe('Gemini')
  expect(gemini.skills).toEqual([
    {
      name: 'deploy-app',
      description: 'Deploys the app.',
      scope: 'project',
      source: 'MyApp',
      path: join(project, '.agents', 'skills', 'deploy-app', 'SKILL.md')
    }
  ])
})

test('returns an empty list per provider when no skill folders exist', () => {
  const home = makeTempDir()
  const result = readSkills(createOptions(), [], () => [], home)
  expect(result.map((x) => ({ provider: x.provider, count: x.skills.length }))).toEqual([
    { provider: 'Claude', count: 0 },
    { provider: 'Gemini', count: 0 }
  ])
})

test('describes skill sources in Turkish', () => {
  expect(describeSkillSource({ scope: 'global', source: '' })).toBe('Genel')
  expect(describeSkillSource({ scope: 'notes', source: 'Agents' })).toBe('Notlar · Agents')
  expect(describeSkillSource({ scope: 'project', source: 'MultiAgentToolElectron' })).toBe('Proje · MultiAgentToolElectron')
})
