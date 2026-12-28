import {
  BookOpen, Circle, CornerDownRight, FileText, Globe, type LucideIcon, Pencil, Plug, Search, Sparkles, SquareKanban, SquareTerminal
} from 'lucide-react'
import { memo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { StepView } from '../../shared/types'
import { describeStep } from './texts'

// The tools of both providers have different names for the same kind of work.
const TOOL_ICONS: [string[], LucideIcon][] = [
  [['add_card'], SquareKanban],
  [['propose_decision'], BookOpen],
  [['propose_connection'], Plug],
  [['search', 'grep'], Search],
  [['url', 'webfetch'], Globe],
  [['bash', 'command'], SquareTerminal],
  [['edit', 'write'], Pencil],
  [['read', 'list', 'view'], FileText]
]

export function Steps({ steps }: { steps: StepView[] }) {
  const keys = new Set(steps.map((x) => x.key))
  // Steps of a sub-agent go below the step that started it.
  const children = Map.groupBy(steps, (x) => (x.parentKey !== null && keys.has(x.parentKey) ? x.parentKey : null))
  return <StepList parentKey={null} steps={children} />
}

function StepList({ parentKey, steps }: { parentKey: string | null; steps: Map<string | null, StepView[]> }) {
  return steps.get(parentKey)?.map((step) => {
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
          <StepList parentKey={step.key} steps={steps} />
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
