import { useEffect, useRef, useState } from 'react'
import type { NetworkView, PairedDevice, PairingOffer, RemoteState } from '../../shared/types'
import { DEVICE_LABELS, describeNetwork, describeTimeLeft, formatTime, REMOTE_PROBLEM_TEXTS, REMOTE_TEXTS } from './texts'
import type { BoardActions } from './useBoard'

const DEVICE_FIELDS = Object.keys(DEVICE_LABELS) as (keyof PairedDevice)[]
const TIMES: (keyof PairedDevice)[] = ['pairedAt', 'lastConnectedAt']
// Light modules a reader needs around the code.
const QUIET_ZONE = 4

// Turns the server for the phone on and off, pairs a phone and removes it.
export function RemoteSection({ remote, actions }: { remote: RemoteState; actions: BoardActions }) {
  const { isEnabled, allowsBuilds, problem, addresses, pairingEndsAt, device, isConnected } = remote
  const [offer, setOffer] = useState<PairingOffer | null>(null)
  // The code is shown only as long as the server accepts it.
  const shown = offer !== null && offer.endsAt === pairingEndsAt ? offer : null
  const isShown = useRef(false)
  isShown.current = shown !== null

  // Nobody sees the code any more.
  useEffect(() => () => {
    if (isShown.current) {
      void actions.closePairing()
    }
  }, [])

  return (
    <>
      <p className="muted">{REMOTE_TEXTS.description}</p>
      <label className="switchRow">
        <span>
          <strong>{REMOTE_TEXTS.enabledTitle}</strong>
          <span className="muted">{REMOTE_TEXTS.enabledDescription}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={isEnabled}
          onChange={(x) => void actions.setRemoteEnabled(x.target.checked)}
        />
      </label>
      <label className="switchRow">
        <span>
          <strong>{REMOTE_TEXTS.buildsTitle}</strong>
          <span className="muted">{REMOTE_TEXTS.buildsDescription}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={allowsBuilds}
          onChange={(x) => void actions.setRemoteBuilds(x.target.checked)}
        />
      </label>
      {problem && <p className="error" role="alert">{REMOTE_PROBLEM_TEXTS[problem]}</p>}
      {addresses.length > 0 && <p className="muted">{`${REMOTE_TEXTS.addresses}: ${addresses.join(', ')}`}</p>}

      <Networks remote={remote} actions={actions} />

      {addresses.length > 0 && !device && (
        <div className="pairing">
          {shown && <QrCode modules={shown.modules} />}
          {shown && <p className="muted">{REMOTE_TEXTS.scan} <TimeLeft endsAt={shown.endsAt} /></p>}
          <div className="pairingActions">
            <button className="soft" onClick={() => void actions.openPairing().then(setOffer)}>
              {shown ? REMOTE_TEXTS.newCode : REMOTE_TEXTS.pair}
            </button>
            {shown && <button className="soft" onClick={() => void actions.closePairing()}>{REMOTE_TEXTS.cancel}</button>}
          </div>
        </div>
      )}

      {device && (
        <>
          <h4>{`${REMOTE_TEXTS.device} · ${isConnected ? REMOTE_TEXTS.connected : REMOTE_TEXTS.disconnected}`}</h4>
          <dl className="device">
            {DEVICE_FIELDS.map((name) => (
              <div key={name}>
                <dt className="muted">{DEVICE_LABELS[name]}</dt>
                <dd>{TIMES.includes(name) ? formatTime(device[name]) : device[name]}</dd>
              </div>
            ))}
          </dl>
          <div>
            <button className="danger" onClick={() => void actions.unpair()}>{REMOTE_TEXTS.unpair}</button>
          </div>
        </>
      )}
    </>
  )
}

// The networks the computer is in, and the trusted ones it is not in now.
function Networks({ remote: { isEnabled, networks, trustedNetworks }, actions }: { remote: RemoteState; actions: BoardActions }) {
  const others = trustedNetworks.filter((x) => !networks.some((y) => y.id === x.id))
  if (!isEnabled && others.length === 0) {
    return null
  }

  return (
    <>
      <h4>{REMOTE_TEXTS.networksTitle}</h4>
      <p className="muted">{REMOTE_TEXTS.networksDescription}</p>
      {isEnabled && networks.length === 0 && <p className="muted">{REMOTE_TEXTS.noNetwork}</p>}
      {networks.map((x) => (
        <div key={x.id} className="switchRow">
          <span>
            <strong>{`${REMOTE_TEXTS.currentNetwork} · ${x.isTrusted ? REMOTE_TEXTS.trusted : REMOTE_TEXTS.notTrusted}`}</strong>
            <span className="muted">{describeNetwork(x)}</span>
          </span>
          {x.isTrusted
            ? <button className="danger" onClick={() => void actions.distrustNetwork(x.id)}>{REMOTE_TEXTS.forget}</button>
            : <button className="soft" onClick={() => void actions.trustNetwork(x.id)}>{REMOTE_TEXTS.trust}</button>}
        </div>
      ))}
      {others.map((x) => (
        <div key={x.id} className="switchRow">
          <span>
            <strong>{describeNetwork(x)}</strong>
            <span className="muted">{`${REMOTE_TEXTS.trusted} · ${formatTime(x.trustedAt)}`}</span>
          </span>
          <button className="danger" onClick={() => void actions.distrustNetwork(x.id)}>{REMOTE_TEXTS.forget}</button>
        </div>
      ))}
    </>
  )
}

// Asks on every page, because the computer can enter a new network at any time.
export function NetworkQuestion({ network, actions }: { network: NetworkView; actions: BoardActions }) {
  return (
    <div className="message networkQuestion" role="alert">
      <span>
        <strong>{REMOTE_TEXTS.confirmTitle}</strong>
        <span>{describeNetwork(network)}</span>
        <span className="muted">{REMOTE_TEXTS.confirmDescription}</span>
      </span>
      <div className="buttons">
        <button className="soft" onClick={() => void actions.distrustNetwork(network.id)}>{REMOTE_TEXTS.decline}</button>
        <button className="primary" onClick={() => void actions.trustNetwork(network.id)}>{REMOTE_TEXTS.trust}</button>
      </div>
    </div>
  )
}

function QrCode({ modules }: { modules: string[] }) {
  const size = modules.length + 2 * QUIET_ZONE
  const path = modules.flatMap((row, y) => [...row].map((x, i) => (x === '1' ? `M${i + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z` : ''))).join('')
  return (
    <svg className="qrCode" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={REMOTE_TEXTS.qrLabel} shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  )
}

function TimeLeft({ endsAt }: { endsAt: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  return <span>{describeTimeLeft(Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000)))}</span>
}
