import { RefreshCw } from 'lucide-react'
import type { ProviderQuota, QuotaWindow } from '../../shared/types'
import { describeReset, formatTime, quotaGroupName, quotaName, sortWindows } from './texts'

export const HIGH_QUOTA = 80

interface Props {
  providers: [string, string][]
  quotas: Record<string, ProviderQuota>
  isReading: boolean
  now: number
  onRefresh(): void
}

export function UsageDetails({ providers, quotas, isReading, now, onRefresh }: Props) {
  function renderWindow(provider: string, window: QuotaWindow) {
    const used = Math.round(window.utilization * 100)
    const name = quotaName(window.name)
    const label = window.group ? `${quotaGroupName(window.group)} ${name}` : `${provider} ${name}`
    return (
      <div key={`${window.group ?? ''}:${window.name}`} className="quota">
        <div className="quotaTitle">
          <strong>{name}</strong>
          <span>%{used} kullanıldı · %{100 - used} kaldı</span>
        </div>
        <progress className={used >= HIGH_QUOTA ? 'high' : ''} value={used} max={100} aria-label={label} />
        <span className="muted">Sıfırlanma: {window.resets ? describeReset(window.resets, now) : 'bilinmiyor'}</span>
        {window.readAt && <span className="muted">Okunma: {formatTime(window.readAt)}</span>}
      </div>
    )
  }

  return (
    <div className="usageDetails">
      <div className="usageDetailsHeader">
        <strong>Kullanım</strong>
        <button
          type="button"
          className="plain round usageRefresh"
          onClick={onRefresh}
          disabled={isReading}
          aria-label="Kullanımı yenile"
          title="Yenile"
        >
          <RefreshCw size={14} className={isReading ? 'spin' : undefined} />
        </button>
      </div>

      {providers.map(([provider, color]) => {
        const quota = quotas[provider]
        const allWindows = quota?.windows ?? []
        const defaultWindows = sortWindows(allWindows.filter((x) => !x.group))
        const groups = [...new Set(allWindows.map((x) => x.group).filter((x): x is string => Boolean(x)))]
        return (
          <section key={provider}>
            <h3>
              <span className="dot" style={{ background: color }} />
              {provider}
            </h3>
            {isReading && <span className="muted">Okunuyor…</span>}
            {!isReading && (quota?.isFailed ?? true) && (
              <p className="error">
                {allWindows.length > 0 ? 'Son okuma başarısız, aşağıdaki değerler eski.' : 'Kullanım bilgisi okunamadı.'}
              </p>
            )}
            {defaultWindows.map((x) => renderWindow(provider, x))}
            {groups.map((group) => (
              <div key={group} className="quotaGroup">
                <h4>{quotaGroupName(group)}</h4>
                {sortWindows(allWindows.filter((x) => x.group === group)).map((x) => renderWindow(provider, x))}
              </div>
            ))}
          </section>
        )
      })}
    </div>
  )
}
