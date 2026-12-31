import { type FocusEvent, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentInfo, ProviderQuota, QuotaWindow } from '../../shared/types'
import { quotaGroupName, quotaName, quotaShortName, sortWindows } from './texts'
import { HIGH_QUOTA, UsageDetails } from './UsagePage'

// Matches the backend cache window (QUOTA_AGE) so hovering does not trigger redundant reads.
const REFRESH_AGE = 120_000
const CLOSE_DELAY = 180

interface Props {
  agents: AgentInfo[]
  quotas: Record<string, ProviderQuota>
  isLoaded: boolean
  onRefresh(): Promise<void>
}

interface BarGroup {
  key: string
  label: string
  color: string
  windows: QuotaWindow[]
  isFailed: boolean
}

interface PopoverPosition {
  left: number
  bottom: number
}

export function UsageBars({ agents, quotas, isLoaded, onRefresh }: Props) {
  const [isReading, setIsReading] = useState(true)
  const [now, setNow] = useState(Date.now)
  const [isOpen, setIsOpen] = useState(false)
  const [position, setPosition] = useState<PopoverPosition | null>(null)
  const triggerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const isReadingRef = useRef(false)
  const lastRefreshRef = useRef(0)
  const isLoadedRef = useRef(isLoaded)
  isLoadedRef.current = isLoaded
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  const providers = useMemo(() => [...new Map(agents.map((x) => [x.provider, x.color]))], [agents])

  const latestReadAt = useMemo(() => {
    let latest = 0
    for (const quota of Object.values(quotas)) {
      for (const window of quota.windows) {
        if (window.readAt) {
          const parsed = Date.parse(window.readAt)
          if (!Number.isNaN(parsed) && parsed > latest) {
            latest = parsed
          }
        }
      }
    }

    return latest
  }, [quotas])

  const triggerRefresh = useCallback(() => {
    if (!isLoadedRef.current || isReadingRef.current) {
      return
    }

    isReadingRef.current = true
    lastRefreshRef.current = Date.now()
    setIsReading(true)
    void onRefreshRef.current().finally(() => {
      isReadingRef.current = false
      setIsReading(false)
    })
  }, [])

  // Events that arrive before the board is loaded are dropped.
  useEffect(() => {
    if (isLoaded) {
      triggerRefresh()
    }
  }, [isLoaded, triggerRefresh])

  // Only keeps the time left up to date. Nothing is read.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) {
      return
    }

    const rect = trigger.getBoundingClientRect()
    const menuRight = trigger.closest('.menu')?.getBoundingClientRect().right ?? rect.right
    const bottom = Math.min(Math.max(12, Math.round(window.innerHeight - rect.bottom)), Math.max(12, window.innerHeight - 120))
    setPosition({ left: Math.round(menuRight + 8), bottom })
  }, [])

  useEffect(() => {
    if (!isOpen) {
      return
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [isOpen, updatePosition])

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const openPopover = useCallback(() => {
    cancelClose()
    updatePosition()
    setIsOpen(true)

    const lastFresh = Math.max(lastRefreshRef.current, latestReadAt)
    if (Date.now() - lastFresh >= REFRESH_AGE) {
      triggerRefresh()
    }
  }, [cancelClose, latestReadAt, triggerRefresh, updatePosition])

  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setIsOpen(false)
    }, CLOSE_DELAY)
  }, [cancelClose])

  function handleBlur(event: FocusEvent) {
    const next = event.relatedTarget as Node | null
    if (next && (triggerRef.current?.contains(next) || popoverRef.current?.contains(next))) {
      return
    }

    cancelClose()
    setIsOpen(false)
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && isOpen) {
      event.stopPropagation()
      cancelClose()
      setIsOpen(false)
      if (popoverRef.current?.contains(document.activeElement)) {
        triggerRef.current?.focus()
      }
    }
  }

  if (providers.length === 0) {
    return null
  }

  const barGroups: BarGroup[] = []
  for (const [provider, color] of providers) {
    const quota = quotas[provider]
    const allWindows = quota?.windows ?? []
    const defaultWindows = sortWindows(allWindows.filter((x) => !x.group))
    const groups = [...new Set(allWindows.map((x) => x.group).filter((x): x is string => Boolean(x)))]
    const isFailed = !isReading && (quota?.isFailed ?? true)

    if (defaultWindows.length > 0 || groups.length === 0) {
      barGroups.push({ key: provider, label: provider, color, windows: defaultWindows, isFailed })
    }

    for (const group of groups) {
      barGroups.push({
        key: `${provider}:${group}`,
        label: quotaGroupName(group),
        color,
        windows: sortWindows(allWindows.filter((x) => x.group === group)),
        isFailed
      })
    }
  }

  return (
    <>
      <div
        ref={triggerRef}
        className="usageBars"
        tabIndex={0}
        role="region"
        aria-label="Kullanım"
        aria-expanded={isOpen}
        onMouseEnter={openPopover}
        onMouseLeave={scheduleClose}
        onFocus={openPopover}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      >
        {barGroups.map((group) => (
          <div key={group.key} className="usageBarGroup">
            <div className="usageBarHeader">
              <span className="dot" style={{ background: group.color }} />
              <span className="usageBarLabel ellipsis">{group.label}</span>
              {group.isFailed && group.windows.length > 0 && (
                <span className="usageBarWarn" aria-hidden="true">!</span>
              )}
            </div>

            {group.windows.length > 0 ? (
              group.windows.map((window) => {
                const used = Math.round(window.utilization * 100)
                return (
                  <div key={`${window.group ?? ''}:${window.name}`} className="usageBarRow">
                    <span className="usageBarWindow ellipsis">{quotaShortName(window.name)}</span>
                    <progress
                      className={used >= HIGH_QUOTA ? 'high' : ''}
                      value={used}
                      max={100}
                      aria-label={`${group.label} ${quotaName(window.name)}`}
                    />
                    <span className="usageBarPercent">%{used}</span>
                  </div>
                )
              })
            ) : isReading ? (
              <span className="usageBarState muted">Okunuyor…</span>
            ) : group.isFailed ? (
              <span className="usageBarState error">Okunamadı</span>
            ) : null}
          </div>
        ))}
      </div>

      {isOpen && position && createPortal(
        <div
          ref={popoverRef}
          className="usagePopover"
          role="region"
          aria-label="Kullanım ayrıntıları"
          style={{ left: position.left, bottom: position.bottom }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onFocus={cancelClose}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        >
          <UsageDetails
            providers={providers}
            quotas={quotas}
            isReading={isReading}
            now={now}
            onRefresh={triggerRefresh}
          />
        </div>,
        document.body
      )}
    </>
  )
}
