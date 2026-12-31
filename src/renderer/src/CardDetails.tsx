import { ArrowRightLeft, ArrowUp, ArrowUpRight, ChevronRight, CornerDownRight, ExternalLink, FileText, Image as ImageIcon, Paperclip, Trash2, X } from 'lucide-react'
import { type DragEvent, useEffect, useRef, useState } from 'react'
import type {
  AgentInfo, AttachmentView, BoardList, CardView, ConnectionProposal, Orchestration, PermissionRequest, ProviderQuota, SessionHistory
} from '../../shared/types'
import type { Selection } from './boardState'
import { CodeSettings } from './CodeSettings'
import { type StepImageLoader, type StepImagePreview, Steps } from './Steps'
import {
  ATTACHMENT_TEXTS, describeDelegatedFrom, describeDelegatedTo, describeServer, DETAILS_RESIZE_TEXTS, findDelegationsFrom, findTask,
  formatFileSize, formatStart, formatTokens, getVariables, HANDOFF_TEXTS, quotaGroupName
} from './texts'
import type { BoardActions } from './useBoard'
import { useResizableWidth } from './useResizableWidth'

const DETAILS_WIDTH_KEY = 'multiagenttool.detailsWidth'
const DETAILS_DEFAULT_WIDTH = 480
const DETAILS_MIN_WIDTH = 320
const DETAILS_MAX_WIDTH = 960

const PERMISSION_QUESTIONS: Record<PermissionRequest['action'], string> = {
  command: 'Ajan bu komutu çalıştırabilsin mi?',
  read: 'Ajan burayı okuyabilsin mi?',
  write: 'Ajan burayı değiştirebilsin mi?'
}

interface CardDetailsProps {
  card: CardView
  cards: Record<number, CardView>
  lists: BoardList[]
  agents: AgentInfo[]
  quotas: Record<string, ProviderQuota>
  selection: Selection
  orchestrations: Orchestration[]
  projects: string[]
  // Folder of the list the card is in.
  listFolder: string | null
  reply: string
  onReplyChange(text: string): void
  actions: BoardActions
}

export function CardDetails({
  card, cards, lists, agents, quotas, selection, orchestrations, projects, listFolder, reply, onReplyChange, actions
}: CardDetailsProps) {
  const { edits, history } = selection
  const { session } = card
  const isRunning = session?.state === 'running'
  const ownOrchestration = orchestrations.find((x) => x.cardId === card.id)
  const taskView = findTask(orchestrations, card.id)
  const task = taskView?.state
  const isQueued = task === 'new' || task === 'waiting'
  // Nothing can be changed while an agent or an orchestrator has the card.
  const isLocked = isRunning || isQueued || ownOrchestration !== undefined
  const isArchived = card.archivedAt !== null
  const isOrchestrator = card.orchestrates !== null
  const hasList = card.listId !== null || isOrchestrator
  const isReadOnly = isLocked || isArchived
  const canHandoff = session !== null && !isArchived && !isQueued && agents.length > 0
  const [isHandoffOpen, setIsHandoffOpen] = useState(false)
  const [handoffAgentId, setHandoffAgentId] = useState('')
  const [handoffNote, setHandoffNote] = useState('')
  const [isHandingOff, setIsHandingOff] = useState(false)
  const [previewImage, setPreviewImage] = useState<StepImagePreview | null>(null)
  const delegatedFrom = taskView?.delegatedFrom
  const delegatedTo = ownOrchestration ? ownOrchestration.delegations : findDelegationsFrom(orchestrations, card.id)
  const listName = (listId: number) => lists.find((x) => x.id === listId)?.name ?? `#${listId}`
  const detailsRef = useRef<HTMLElement>(null)
  const { closeCard } = actions
  const resize = useResizableWidth({
    storageKey: DETAILS_WIDTH_KEY,
    defaultWidth: DETAILS_DEFAULT_WIDTH,
    minWidth: DETAILS_MIN_WIDTH,
    maxWidth: DETAILS_MAX_WIDTH
  })
  const isResizingRef = useRef(false)
  isResizingRef.current = resize.isResizing

  useEffect(() => {
    setPreviewImage(null)
  }, [card.id])

  useEffect(() => {
    if (!previewImage) {
      return
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPreviewImage(null)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [previewImage])

  // Closes the panel on a press outside it. A text selection or drag that starts inside does not count.
  useEffect(() => {
    function closeOnOutsidePress(event: PointerEvent) {
      if (isResizingRef.current) {
        return
      }

      const target = event.target
      if (!(target instanceof Element) || detailsRef.current?.contains(target)) {
        return
      }

      // A card selects itself on click, so the press is left to it. Its marks only change the card.
      if (target.closest('.card') !== null && target.closest('.mark') === null) {
        return
      }

      // Closing here would move the message panel before the click reaches its buttons.
      if (target.closest('.startPanel') !== null) {
        return
      }

      void closeCard()
    }

    document.addEventListener('pointerdown', closeOnOutsidePress)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress)
  }, [closeCard])

  async function send() {
    if (reply.trim() && (await actions.reply(card.id, reply))) {
      onReplyChange('')
    }
  }

  function openHandoff() {
    setHandoffAgentId(pickDefaultHandoffAgent(agents, quotas, session?.agentId ?? null))
    setHandoffNote('')
    setIsHandoffOpen(true)
    void actions.refreshQuotas()
  }

  async function submitHandoff() {
    if (!handoffAgentId || isHandingOff) {
      return
    }

    setIsHandingOff(true)
    const ok = await actions.handoff(card.id, handoffAgentId, handoffNote)
    setIsHandingOff(false)
    if (ok) {
      setIsHandoffOpen(false)
      setHandoffNote('')
    }
  }

  return (
    <aside
      ref={detailsRef}
      className="details"
      style={{ width: `${resize.width}px` }}
      aria-label="Kart ayrıntıları"
    >
      <div
        className={`detailsResizeHandle${resize.isResizing ? ' active' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={DETAILS_RESIZE_TEXTS.handle}
        aria-valuemin={DETAILS_MIN_WIDTH}
        aria-valuemax={resize.maxWidth}
        aria-valuenow={Math.round(resize.width)}
        onPointerDown={resize.onPointerDown}
      />
      <div className="detailsHeader">
        <textarea
          className="title"
          value={edits.title}
          readOnly={isReadOnly}
          rows={1}
          aria-label="Başlık"
          onChange={(x) => actions.edit({ title: x.target.value })}
          onKeyDown={(x) => x.key === 'Enter' && x.preventDefault()}
        />
        <button className="plain round" onClick={() => void actions.closeCard()} aria-label="Kartı kapat"><X size={16} /></button>
      </div>

      <div className="detailsBody">
        {(delegatedFrom || delegatedTo.length > 0) && (
          <section className="delegationSection" aria-label="Bağlı kartlar">
            {delegatedFrom && (
              <button className="soft delegationCardLink" onClick={() => void actions.select(delegatedFrom.cardId)}>
                <CornerDownRight size={14} />
                {describeDelegatedFrom(listName(delegatedFrom.listId), cards[delegatedFrom.cardId]?.title ?? `#${delegatedFrom.cardId}`)}
              </button>
            )}
            {delegatedTo.map((x) => (
              <button key={x.cardId} className="soft delegationCardLink" onClick={() => void actions.select(x.cardId)}>
                <ArrowUpRight size={14} />
                {describeDelegatedTo(listName(x.listId), cards[x.cardId]?.title ?? `#${x.cardId}`, x.state)}
              </button>
            ))}
          </section>
        )}

        {card.decisions.map((x) => (
          <section
            key={x.id}
            className="decision"
            aria-label={x.permission ? 'Onay bekleyen izin' : x.connection ? 'Onay bekleyen MCP bağlantısı' : 'Onay bekleyen karar'}
          >
            <p className="muted">
              {x.permission ? PERMISSION_QUESTIONS[x.permission.action]
                : x.connection ? `${x.connection.name}, ${x.project} projesine bağlansın mı?` : `${x.project} hafızasına yazılsın mı?`}
            </p>
            {x.permission && <pre className="output">{x.permission.target}</pre>}
            {x.text && <p>{x.text}</p>}
            {x.permission && <PermissionScope permission={x.permission} hasList={hasList} />}
            {x.connection && <Connection connection={x.connection} />}
            <div className="buttons">
              <button className="primary" onClick={() => void actions.decide(x.id, true)}>{x.permission ? 'İzin ver' : 'Onayla'}</button>
              {x.permission && hasList && (
                <button className="soft" onClick={() => void actions.allowAlways(x.id)}>Bu listede hep izin ver</button>
              )}
              <button className="plain" onClick={() => void actions.decide(x.id, false)}>Reddet</button>
            </div>
          </section>
        ))}

        {/* A session without a card on the board already got its task when it was started. */}
        {card.listId !== null && (
          <>
            <textarea
              className="description"
              value={edits.description}
              readOnly={isReadOnly}
              placeholder="Ajana gidecek ayrıntılar"
              aria-label="Görev"
              onChange={(x) => actions.edit({ description: x.target.value })}
            />
            <CodeSettings
              folder={edits.folder}
              projects={projects}
              listFolder={listFolder}
              isDisabled={isReadOnly}
              onChange={actions.edit}
              onPickFolder={actions.pickFolder}
            />
            <AttachmentsSection
              cardId={card.id}
              attachments={card.attachments}
              isReadOnly={isReadOnly}
              actions={actions}
            />
          </>
        )}

        {!isLocked && (
          <div className="buttons">
            {!isArchived && <button className="soft" onClick={() => void actions.save()}>Kaydet</button>}
            {!isArchived && card.listId !== null && (
              <button className="soft" onClick={() => void actions.setDone(card.id, card.doneAt === null)}>
                {card.doneAt === null ? 'Yapıldı' : 'Yapılmadı'}
              </button>
            )}
            {card.doneAt !== null && (
              <button className="soft" onClick={() => void actions.setArchived(card.id, !isArchived)}>
                {isArchived ? 'Arşivden çıkar' : 'Arşivle'}
              </button>
            )}
            {canHandoff && (
              <button
                className={session?.state === 'failed' ? 'primary' : 'soft'}
                onClick={() => (isHandoffOpen ? setIsHandoffOpen(false) : openHandoff())}
              >
                <ArrowRightLeft size={14} />
                {HANDOFF_TEXTS.button}
              </button>
            )}
            <DeleteButton onDelete={() => void actions.remove(card.id)} />
          </div>
        )}

        {isHandoffOpen && canHandoff && (
          <HandoffPanel
            agents={agents}
            quotas={quotas}
            currentAgentId={session.agentId}
            selectedAgentId={handoffAgentId}
            note={handoffNote}
            hint={isOrchestrator ? HANDOFF_TEXTS.orchestratorHint : HANDOFF_TEXTS.hint}
            isRunning={isRunning}
            isSubmitting={isHandingOff}
            onSelectAgent={setHandoffAgentId}
            onNoteChange={setHandoffNote}
            onSubmit={() => void submitHandoff()}
            onCancel={() => setIsHandoffOpen(false)}
          />
        )}

        {session?.state === 'failed' && <p className="error">{session.error}</p>}

        {history?.map((x) => (
          <Session
            key={x.session.id}
            history={x}
            getTitle={card.orchestrates === null ? undefined : (id) => cards[id]?.title}
            getStepImage={actions.getStepImage}
            onPreviewImage={setPreviewImage}
            onDelete={x.session.state === 'running' ? undefined : () => void actions.removeSession(x.session.id)}
          />
        ))}
      </div>

      {previewImage && (
        <div className="imageLightbox" role="dialog" aria-modal="true" aria-label={previewImage.name} onClick={() => setPreviewImage(null)}>
          <div className="imageLightboxContent" onClick={(x) => x.stopPropagation()}>
            <div className="imageLightboxHeader">
              <span className="ellipsis" title={previewImage.name}>{previewImage.name}</span>
              <div className="imageLightboxActions">
                <button
                  className="plain"
                  onClick={() => void actions.openStepImage(previewImage.cardId, previewImage.id)}
                  title="Varsayılan uygulamada aç"
                >
                  <ExternalLink size={14} />
                  Aç
                </button>
                <button className="plain round" onClick={() => setPreviewImage(null)} aria-label="Önizlemeyi kapat">
                  <X size={16} />
                </button>
              </div>
            </div>
            <img className="imageLightboxImg" src={previewImage.dataUrl} alt={previewImage.name} />
          </div>
        </div>
      )}

      {isLocked && (
        <div className="detailsFooter lockedActions">
          <button className="soft danger" onClick={() => void actions.stop(card.id)}>
            {ownOrchestration ? "Orchestrator'ü ve alt ajanlarını durdur" : isQueued ? "Kartı orchestrator'den geri al" : 'Ajanı durdur'}
          </button>
          {(isRunning || ownOrchestration !== undefined) && canHandoff && (
            <button
              className={!isRunning && session?.state === 'failed' ? 'primary' : 'soft'}
              onClick={() => (isHandoffOpen ? setIsHandoffOpen(false) : openHandoff())}
            >
              <ArrowRightLeft size={14} />
              {isRunning ? HANDOFF_TEXTS.stopAndButton : HANDOFF_TEXTS.button}
            </button>
          )}
        </div>
      )}
      {!isRunning && !isQueued && !isArchived && !ownOrchestration?.isBusy && (session?.canContinue || (isOrchestrator && session !== null)) && (
        <div className="detailsFooter reply">
          <textarea
            value={reply}
            placeholder={card.orchestrates === null ? 'Ajana yaz, aynı oturum devam etsin' : "Orchestrator'e yaz, aynı oturum devam etsin"}
            aria-label="Yanıt"
            rows={1}
            onChange={(x) => onReplyChange(x.target.value)}
            onKeyDown={(x) => {
              if (x.key === 'Enter' && !x.shiftKey && !x.nativeEvent.isComposing) {
                x.preventDefault()
                void send()
              }
            }}
          />
          <button className="primary round" onClick={() => void send()} aria-label="Gönder"><ArrowUp size={16} /></button>
        </div>
      )}
    </aside>
  )
}

// "onDelete" is left out while the session runs.
function Session({ history: { session, steps }, getTitle, getStepImage, onPreviewImage, onDelete }: {
  history: SessionHistory
  getTitle?(cardId: number): string | undefined
  getStepImage: StepImageLoader
  onPreviewImage(image: StepImagePreview): void
  onDelete?(): void
}) {
  const [isExpanded, setIsExpanded] = useState(true)
  const [isConfirming, setIsConfirming] = useState(false)
  return (
    <section className="session">
      <div className="sessionHeader">
        <button className="plain sessionToggle" aria-expanded={isExpanded} onClick={() => setIsExpanded(!isExpanded)}>
          <ChevronRight size={15} />
          <span className="ellipsis">{`${session.agentName} · ${formatStart(session)} · ${formatTokens(session)}`}</span>
        </button>
        {onDelete && (isConfirming
          // The second click of a double click is not a confirmation.
          ? (
            <button className="plain danger" onClick={(x) => x.detail <= 1 && onDelete()} onBlur={() => setIsConfirming(false)}>
              Oturumu kalıcı olarak sil
            </button>
          )
          : (
            <button className="plain round" onClick={() => setIsConfirming(true)} aria-label="Oturumu sil" title="Oturumu sil">
              <X size={14} />
            </button>
          ))}
      </div>
      {isExpanded && <Steps steps={steps} getTitle={getTitle} getStepImage={getStepImage} onPreviewImage={onPreviewImage} />}
    </section>
  )
}

function PermissionScope({ permission: { action, isPrefix }, hasList }: { permission: PermissionRequest; hasList: boolean }) {
  return (
    <>
      {isPrefix && <p className="error">Bu ajanda komutun sonuna başka seçenekler eklenmiş halleri de açılır.</p>}
      <p className="muted">
        {`${action === 'command' ? '' : 'Klasörse içindekiler de açılır. '}“İzin ver” yalnızca bu oturumda geçerli. İzin verince ajan kaldığı yerden devam eder.`}
      </p>
      {hasList && (
        <p className="muted">
          {`“Bu listede hep izin ver” bu listenin sonraki bütün oturumlarında da geçerli olur; Ayarlar'dan kaldırabilirsin.${
            action === 'command' && !isPrefix ? ' Gemini ajanlarında komutun sonuna başka seçenekler eklenmiş halleri de açılır.' : ''}`}
        </p>
      )}
    </>
  )
}

// Everything that will be saved, because approving lets agents run this command and use these tools.
function Connection({ connection: { server, affects } }: { connection: ConnectionProposal }) {
  const variables = getVariables(server)
  return (
    <>
      <p className="muted">{server.url ? 'Bağlanılacak adres' : 'Bilgisayarında çalışacak komut'}</p>
      <pre className="output">{describeServer(server)}</pre>
      <p className="muted">Ajana açılacak araçlar</p>
      <p>{server.allowedTools.join(', ')}</p>
      {variables.length > 0 && <p className="muted">{`Okunacak ortam değişkenleri: ${variables.join(', ')}`}</p>}
      {affects.length > 0 && <p className="error">{`Şu projelerin ayarı da değişir: ${affects.join(', ')}`}</p>}
    </>
  )
}

function DeleteButton({ onDelete }: { onDelete(): void }) {
  const [isConfirming, setIsConfirming] = useState(false)
  return isConfirming
    ? <button className="plain danger" onClick={onDelete}>Kartı ve geçmişini sil</button>
    : <button className="plain" onClick={() => setIsConfirming(true)}>Sil</button>
}

function getAgentQuotaLeft(agent: AgentInfo, quotas: Record<string, ProviderQuota>): number | null {
  const quota = quotas[agent.provider]
  if (!quota || quota.isFailed) {
    return null
  }

  const windows = quota.windows.filter((x) => (x.group ?? undefined) === (agent.quotaGroup ?? undefined))
  if (windows.length === 0) {
    return null
  }

  const maxUsed = Math.max(...windows.map((x) => x.utilization))
  return Math.max(0, Math.round(100 - maxUsed * 100))
}

function pickDefaultHandoffAgent(
  agents: AgentInfo[],
  quotas: Record<string, ProviderQuota>,
  currentAgentId: string | null
): string {
  const current = agents.find((x) => x.id === currentAgentId)
  const quotaBucket = (agent: AgentInfo) => `${agent.provider}:${agent.quotaGroup ?? ''}`
  const currentBucket = current ? quotaBucket(current) : null

  const score = (agent: AgentInfo) => {
    const differentBucket = currentBucket !== null && quotaBucket(agent) !== currentBucket ? 1 : 0
    const differentAgent = agent.id !== currentAgentId ? 1 : 0
    const left = getAgentQuotaLeft(agent, quotas) ?? 50
    return differentBucket * 1000 + differentAgent * 100 + left
  }

  return agents.toSorted((a, b) => score(b) - score(a))[0]?.id ?? ''
}

function HandoffPanel({
  agents, quotas, currentAgentId, selectedAgentId, note, hint, isRunning, isSubmitting,
  onSelectAgent, onNoteChange, onSubmit, onCancel
}: {
  agents: AgentInfo[]
  quotas: Record<string, ProviderQuota>
  currentAgentId: string
  selectedAgentId: string
  note: string
  hint: string
  isRunning: boolean
  isSubmitting: boolean
  onSelectAgent(agentId: string): void
  onNoteChange(text: string): void
  onSubmit(): void
  onCancel(): void
}) {
  return (
    <section className="handoffPanel" aria-label={HANDOFF_TEXTS.title}>
      <div className="handoffHeader">
        <strong>{isRunning ? HANDOFF_TEXTS.stopTitle : HANDOFF_TEXTS.title}</strong>
        <button className="plain round" onClick={onCancel} aria-label={HANDOFF_TEXTS.cancel}><X size={14} /></button>
      </div>
      <p className="muted">{hint}</p>
      <div className="handoffAgents" role="radiogroup" aria-label={HANDOFF_TEXTS.title}>
        {agents.map((agent) => {
          const left = getAgentQuotaLeft(agent, quotas)
          const label = agent.quotaGroup ? quotaGroupName(agent.quotaGroup) : agent.provider
          const isCurrent = agent.id === currentAgentId
          return (
            <label key={agent.id} className="handoffAgent">
              <input
                type="radio"
                name="handoffAgent"
                checked={selectedAgentId === agent.id}
                onChange={() => onSelectAgent(agent.id)}
              />
              <span className="dot" style={{ background: agent.color }} />
              <span className="handoffAgentInfo">
                <span className="ellipsis">
                  <strong>{agent.name}</strong>
                  {isCurrent && <span className="muted"> (mevcut)</span>}
                </span>
                <span className="muted ellipsis">{label}</span>
              </span>
              {left !== null && (
                <span className={`handoffQuota${left <= 15 ? ' low' : ''}`}>
                  {HANDOFF_TEXTS.quotaLeft(left)}
                </span>
              )}
            </label>
          )
        })}
      </div>
      <textarea
        value={note}
        rows={2}
        placeholder={HANDOFF_TEXTS.notePlaceholder}
        aria-label={HANDOFF_TEXTS.noteLabel}
        onChange={(x) => onNoteChange(x.target.value)}
        onKeyDown={(x) => {
          if (x.key === 'Enter' && !x.shiftKey && !x.nativeEvent.isComposing) {
            x.preventDefault()
            onSubmit()
          }
        }}
      />
      <div className="buttons">
        <button className="primary" disabled={!selectedAgentId || isSubmitting} onClick={onSubmit}>
          {isRunning ? HANDOFF_TEXTS.stopSubmit : HANDOFF_TEXTS.submit}
        </button>
        <button className="plain" disabled={isSubmitting} onClick={onCancel}>{HANDOFF_TEXTS.cancel}</button>
      </div>
    </section>
  )
}

function AttachmentsSection({
  cardId, attachments, isReadOnly, actions
}: {
  cardId: number
  attachments: AttachmentView[]
  isReadOnly: boolean
  actions: BoardActions
}) {
  const [isDragOver, setIsDragOver] = useState(false)

  // Only react to OS file drags so internal card/list dragging stays unaffected.
  function hasFiles(event: DragEvent): boolean {
    return event.dataTransfer.types.includes('Files')
  }

  function onDragOver(event: DragEvent) {
    if (isReadOnly || !hasFiles(event)) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setIsDragOver(true)
  }

  function onDragLeave(event: DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragOver(false)
    }
  }

  function onDrop(event: DragEvent) {
    if (isReadOnly || !hasFiles(event)) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    setIsDragOver(false)
    const paths = [...event.dataTransfer.files].map((file) => window.board.getPathForFile(file)).filter(Boolean)
    if (paths.length > 0) {
      void actions.addAttachments(cardId, paths)
    }
  }

  return (
    <section
      className={`attachments${isDragOver ? ' dropTarget' : ''}`}
      aria-label={ATTACHMENT_TEXTS.title}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="attachmentsHeader">
        <span className="muted attachmentsTitle">
          <Paperclip size={13} />
          {ATTACHMENT_TEXTS.title}
          {attachments.length > 0 && ` (${attachments.length})`}
        </span>
        {!isReadOnly && (
          <button className="plain" onClick={() => void actions.pickAttachments(cardId)}>
            {ATTACHMENT_TEXTS.add}
          </button>
        )}
      </div>

      {attachments.length > 0 && (
        <ul className="attachmentList">
          {attachments.map((item) => (
            <AttachmentItem
              key={item.id}
              attachment={item}
              isReadOnly={isReadOnly}
              onOpen={() => void actions.openAttachment(item.id)}
              onRemove={() => void actions.removeAttachment(item.id)}
              getThumbnail={actions.getAttachmentThumbnail}
            />
          ))}
        </ul>
      )}

      {!isReadOnly && (
        <p className="muted attachmentHint">
          {isDragOver ? ATTACHMENT_TEXTS.dropActive : ATTACHMENT_TEXTS.dropHint}
        </p>
      )}
    </section>
  )
}

function AttachmentItem({
  attachment, isReadOnly, onOpen, onRemove, getThumbnail
}: {
  attachment: AttachmentView
  isReadOnly: boolean
  onOpen(): void
  onRemove(): void
  getThumbnail(attachmentId: number): Promise<string | null>
}) {
  const [thumbnail, setThumbnail] = useState<string | null>(null)

  useEffect(() => {
    if (!attachment.isImage) {
      return
    }

    let cancelled = false
    void getThumbnail(attachment.id).then((url) => {
      if (!cancelled) {
        setThumbnail(url)
      }
    })
    return () => {
      cancelled = true
    }
  }, [attachment.id, attachment.isImage, getThumbnail])

  return (
    <li className="attachmentItem">
      <button className="attachmentOpen" onClick={onOpen} title={ATTACHMENT_TEXTS.open}>
        {attachment.isImage
          ? thumbnail
            ? <img className="attachmentThumb" src={thumbnail} alt={attachment.name} />
            : <span className="attachmentIcon"><ImageIcon size={16} /></span>
          : <span className="attachmentIcon"><FileText size={16} /></span>}
        <span className="attachmentInfo">
          <span className="ellipsis" title={attachment.name}>{attachment.name}</span>
          <span className="muted">{formatFileSize(attachment.size)}</span>
        </span>
      </button>
      {!isReadOnly && (
        <button className="plain round" onClick={onRemove} aria-label={ATTACHMENT_TEXTS.remove} title={ATTACHMENT_TEXTS.remove}>
          <Trash2 size={14} />
        </button>
      )}
    </li>
  )
}
