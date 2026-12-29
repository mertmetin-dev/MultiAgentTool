import { useEffect, useState } from 'react'
import type { AgentInfo, ProviderQuota, QuotaWindow } from '../../shared/types'
import { describeReset, formatTime, quotaName, sortWindows } from './texts'

const HIGH_QUOTA = 80

interface Props {
  agents: AgentInfo[]
  quotas: Record<string, ProviderQuota>
  isLoaded: boolean
  onRefresh(): Promise<void>
}

export function UsagePage({ agents, quotas, isLoaded, onRefresh }: Props) {
  const [isReading, setIsReading] = useState(true)
  const [now, setNow] = useState(Date.now)
  const providers = [...new Map(agents.map((x) => [x.provider, x.color]))]

  // Events that arrive before the board is loaded are dropped.
  useEffect(() => {
    if (isLoaded) {
      setIsReading(true)
      void onRefresh().finally(() => setIsReading(false))
    }
  }, [isLoaded])

  // Only keeps the time left up to date. Nothing is read.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  function renderWindow(provider: string, window: QuotaWindow) {
    const used = Math.round(window.utilization * 100)
    const name = quotaName(window.name)
    return (
      <div key={window.name} className="quota">
        <div className="quotaTitle">
          <strong>{name}</strong>
          <span>%{used} kullanıldı · %{100 - used} kaldı</span>
        </div>
        <progress className={used >= HIGH_QUOTA ? 'high' : ''} value={used} max={100} aria-label={`${provider} ${name}`} />
        <span className="muted">Sıfırlanma: {window.resets ? describeReset(window.resets, now) : 'bilinmiyor'}</span>
        {window.readAt && <span className="muted">Okunma: {formatTime(window.readAt)}</span>}
      </div>
    )
  }

  return (
    <div className="usage">
      {providers.map(([provider, color]) => {
        const quota = quotas[provider]
        const windows = sortWindows(quota?.windows ?? [])
        return (
          <section key={provider}>
            <h3>
              <span className="dot" style={{ background: color }} />
              {provider}
            </h3>
            {isReading && <span className="muted">Okunuyor…</span>}
            {!isReading && (quota?.isFailed ?? true) && (
              <p className="error">
                {windows.length > 0 ? 'Son okuma başarısız, aşağıdaki değerler eski.' : 'Kullanım bilgisi okunamadı.'}
              </p>
            )}
            {windows.map((x) => renderWindow(provider, x))}
          </section>
        )
      })}
    </div>
  )
}
