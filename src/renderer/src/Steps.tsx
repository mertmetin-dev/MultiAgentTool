import {
  BookOpen, ChevronRight, Circle, CornerDownRight, FileText, Globe, KeyRound, type LucideIcon, Pencil, Plug, Search, Sparkles, SquareKanban, SquareTerminal
} from 'lucide-react'
import { memo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { StepView } from '../../shared/types'
import { describeNews, describeStep, describeStepGroup } from './texts'

// The tools of both providers have different names for the same kind of work.
const TOOL_ICONS: [string[], LucideIcon][] = [
  [['add_card'], SquareKanban],
  [['propose_decision'], BookOpen],
  [['propose_connection'], Plug],
  [['request_permission'], KeyRound],
  [['search', 'grep'], Search],
  [['url', 'webfetch'], Globe],
  [['bash', 'command'], SquareTerminal],
  [['edit', 'write'], Pencil],
  [['read', 'list', 'view'], FileText]
]

type GetTitle = (cardId: number) => string | undefined

// Only the steps of an orchestrator come with "getTitle", which finds the titles of its tasks.
export function Steps({ steps, getTitle }: { steps: StepView[]; getTitle?: GetTitle }) {
  const keys = new Set(steps.map((x) => x.key))
  // Steps of a sub-agent go below the step that started it.
  const children = Map.groupBy(steps, (x) => (x.parentKey !== null && keys.has(x.parentKey) ? x.parentKey : null))
  const list = children.get(null) ?? []
  return getTitle ? <Turns list={list} steps={children} getTitle={getTitle} /> : <StepList list={list} steps={children} />
}

// An orchestrator gets a message for everything that happens. Each one is folded together with what it led to, and only the
// latest answer stays in sight, because it can be a question to the user.
function Turns({ list, steps, getTitle }: { list: StepView[]; steps: Map<string | null, StepView[]>; getTitle: GetTitle }) {
  const turns: StepView[][] = []
  for (const step of list) {
    if (step.kind === 'user' || turns.length === 0) {
      turns.push([step])
    } else {
      turns.at(-1)!.push(step)
    }
  }

  const answer = turns.at(-1)?.findLast((x) => x.kind === 'text')
  return (
    <>
      {turns.map((turn) => {
        const [first] = turn
        const running = turn.findLast((x) => x.state === 'running' && x !== answer)
        const summary = first.kind === 'user' ? describeNews(first.body, getTitle) : describeStep(first)
        return (
          <details key={first.key} className="step stepGroup">
            <summary className="stepHeader">
              <ChevronRight size={15} />
              <span className="ellipsis">{running ? `${describeStep(running)} — ${summary}` : summary}</span>
              {running && <span className="pulse" />}
              <StepCounts steps={turn} />
            </summary>
            <div className="nested">
              <StepList list={turn.filter((x) => x !== answer)} steps={steps} />
            </div>
          </details>
        )
      })}
      {answer && <Answer text={answer.body} />}
    </>
  )
}

function StepList({ list, steps }: { list: StepView[]; steps: Map<string | null, StepView[]> }) {
  return groupSteps(list, steps).map((group) => {
    const [step] = group
    if (group.length > 1) {
      return <StepGroup key={`group-${step.key}`} group={group} steps={steps} />
    }

    switch (step.kind) {
      case 'user':
        return (
          <div key={step.key} className="prompt">
            {step.body}
            {step.title && <p className="muted contextNote"><BookOpen size={13} />{step.title}</p>}
          </div>
        )
      case 'text':
        return <Answer key={step.key} text={step.body} />
      default:
        return <FoldableStep key={step.key} step={step} steps={steps} />
    }
  })
}

// Steps that ask the user for something stay in sight.
const ASKING_TOOLS = ['request_permission', 'propose_decision', 'propose_connection']

// Puts tool and thinking steps that follow each other together. Every other step is alone.
function groupSteps(list: StepView[], steps: Map<string | null, StepView[]>): StepView[][] {
  const isGroupable = ({ key, kind, title }: StepView) =>
    (kind === 'thinking' || (kind === 'tool' && !ASKING_TOOLS.some((x) => title.endsWith(x)))) && !steps.has(key)
  const groups: StepView[][] = []
  for (const step of list) {
    const last = groups.at(-1)
    if (last && isGroupable(last[0]) && isGroupable(step)) {
      last.push(step)
    } else {
      groups.push([step])
    }
  }

  return groups
}

function StepGroup({ group, steps }: { group: StepView[]; steps: Map<string | null, StepView[]> }) {
  const running = group.findLast((x) => x.state === 'running')
  const summary = describeStepGroup(group)

  return (
    <details className="step stepGroup">
      <summary className="stepHeader">
        <ChevronRight size={15} />
        <span className="ellipsis">{running ? `${describeStep(running)} — ${summary}` : summary}</span>
        {running && <span className="pulse" />}
        <StepCounts steps={group} />
      </summary>
      <div className="nested">
        {group.map((step) => <FoldableStep key={step.key} step={step} steps={steps} />)}
      </div>
    </details>
  )
}

function StepCounts({ steps }: { steps: StepView[] }) {
  const failed = steps.filter((x) => x.state === 'failed').length
  const denied = steps.filter((x) => x.state === 'denied').length
  return (
    <>
      {failed > 0 && <span className="status failed">{failed} başarısız</span>}
      {denied > 0 && <span className="status">{denied} izin yok</span>}
    </>
  )
}

function FoldableStep({ step, steps }: { step: StepView; steps: Map<string | null, StepView[]> }) {
  // The steps of a sub-agent are what this app is for, so show them right away.
  const [isExpanded, setIsExpanded] = useState(step.kind === 'agent')
  const Icon = findIcon(step)

  return (
    <div className="step">
      <button className="plain stepHeader" aria-expanded={isExpanded} onClick={() => setIsExpanded(!isExpanded)}>
        <Icon size={15} />
        <span className="ellipsis">{describeStep(step)}</span>
        {step.state === 'running' && <span className="pulse" />}
        {step.state === 'failed' && <span className="status failed">başarısız</span>}
        {step.state === 'denied' && <span className="status">izin yok</span>}
      </button>
      {isExpanded && (
        <div className="nested">
          {step.body && <p className="muted stepBody">{step.body}</p>}
          <StepList list={steps.get(step.key) ?? []} steps={steps} />
          {step.output && <pre className="output">{step.output}</pre>}
        </div>
      )}
    </div>
  )
}

function findIcon({ kind, title }: StepView): LucideIcon {
  if (kind !== 'tool') {
    return kind === 'agent' ? CornerDownRight : kind === 'connection' ? Plug : Sparkles
  }

  const name = title.toLowerCase()
  return TOOL_ICONS.find(([parts]) => parts.some((x) => name.includes(x)))?.[1] ?? Circle
}

const Answer = memo(function Answer({ text }: { text: string }) {
  return (
    <div className="answer">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => <Link url={href}>{children}</Link>,
          // Pictures from the web are not loaded, so show where they are instead.
          img: ({ src, alt }) => <Link url={typeof src === 'string' ? src : undefined}>{alt || src}</Link>
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

// Agents can write any address, so only web pages can be opened. The address is shown before the click.
function Link({ url, children }: { url?: string; children?: React.ReactNode }) {
  return url && /^https?:\/\//i.test(url) ? <a href={url} title={url} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>
}
