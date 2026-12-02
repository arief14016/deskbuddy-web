import { useCallback, useEffect, useRef, useState } from 'react'
import type { Device } from './devices'
import './App.css'

type Expression = 'happy' | 'curious' | 'thinking' | 'sleepy'
type TurnStatus = 'Menyiapkan respons' | 'Menunggu perangkat' | 'Sisi sudah bereaksi'
interface ChatTurn {
  id: string
  text: string
  replyText?: string
  expression?: Expression
  status: TurnStatus
  isExpression: boolean
}
interface LatestChat {
  id: string
  text: string
  replyText?: string | null
  expression: Expression
  status: 'Menunggu perangkat' | 'Sisi sudah bereaksi'
}
interface ApiDevice extends Device { latest_chat: LatestChat | null }

const expressionOptions = [
  { expression: 'happy', label: 'Senang' },
  { expression: 'curious', label: 'Penasaran' },
  { expression: 'thinking', label: 'Berpikir' },
  { expression: 'sleepy', label: 'Mengantuk' },
] as const
const expressionLabels: Record<Expression, string> = {
  happy: 'senang', curious: 'penasaran', thinking: 'berpikir', sleepy: 'mengantuk',
}

function Eyes({ expression = 'curious', waiting = false, compact = false }: { expression?: Expression; waiting?: boolean; compact?: boolean }) {
  return <span className={`eyes eyes-${expression}${waiting ? ' eyes-waiting' : ''}${compact ? ' eyes-compact' : ''}`} role="img" aria-label={`Mata Sisi, ekspresi ${expressionLabels[expression]}`}>
    <span className="eye" /><span className="eye" />
  </span>
}

function App() {
  const [devices, setDevices] = useState<ApiDevice[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [loadError, setLoadError] = useState('')
  const [text, setText] = useState('')
  const [turnsByDevice, setTurnsByDevice] = useState<Record<string, ChatTurn[]>>({})
  const [isPreparing, setIsPreparing] = useState(false)
  const [chatError, setChatError] = useState('')
  const [inputFocused, setInputFocused] = useState(false)
  const [previewExpression, setPreviewExpression] = useState<Expression | null>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const pendingId = useRef(0)
  const selected = devices.find((device) => device.id === selectedId)
  const turns = turnsByDevice[selectedId] ?? []
  const lastTurnId = turns.at(-1)?.id
  const lastReplyText = turns.at(-1)?.replyText
  const latest = selected?.latest_chat
  const expression = previewExpression ?? (isPreparing ? 'thinking' : latest?.expression ?? 'curious')

  const refreshDevices = useCallback(async () => {
    try {
      const response = await fetch('/api/devices')
      if (!response.ok) throw new Error()
      const data = await response.json() as ApiDevice[]
      setDevices(data)
      setLoadError('')
      setSelectedId((current) => current || data[0]?.id || '')
      setTurnsByDevice((current) => {
        const next = { ...current }
        for (const device of data) {
          const command = device.latest_chat
          if (!command) continue
          const list = next[device.id] ?? []
          const index = list.findIndex((turn) => turn.id === command.id)
          const status: TurnStatus = command.status === 'Sisi sudah bereaksi' ? 'Sisi sudah bereaksi' : 'Menunggu perangkat'
          if (index >= 0) {
            next[device.id] = list.map((turn, turnIndex) => turnIndex === index ? { ...turn, status } : turn)
          } else {
            next[device.id] = [...list, {
              id: command.id, text: command.text, replyText: command.replyText ?? undefined,
              expression: command.expression, status, isExpression: command.text.startsWith('/'),
            }]
          }
        }
        return next
      })
    } catch {
      setLoadError('Tidak dapat memuat perangkat. Pastikan API dan PostgreSQL lokal sedang berjalan.')
    }
  }, [])

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void refreshDevices(), 0)
    const interval = window.setInterval(() => void refreshDevices(), 3_000)
    return () => { window.clearTimeout(initialLoad); window.clearInterval(interval) }
  }, [refreshDevices])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const history = historyRef.current
      history?.scrollTo({ top: history.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [selectedId, turns.length, lastTurnId, lastReplyText])

  async function submitChat(message: string, isExpression: boolean) {
    if (!selected || !message.trim() || isPreparing) return
    const cleanText = message.trim()
    const temporaryId = `pending-${++pendingId.current}`
    setChatError('')
    setIsPreparing(true)
    if (!isExpression) setPreviewExpression('thinking')
    setTurnsByDevice((current) => ({
      ...current,
      [selected.id]: [...(current[selected.id] ?? []), { id: temporaryId, text: cleanText, status: 'Menyiapkan respons', isExpression }],
    }))
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(selected.id)}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: cleanText }),
      })
      const result = await response.json() as { id?: string; expression?: Expression; replyText?: string; error?: string }
      if (!response.ok || !result.id || !result.expression) throw new Error(result.error ?? 'Sisi belum bisa membalas. Coba lagi.')
      setPreviewExpression(null)
      setTurnsByDevice((current) => {
        const list = current[selected.id] ?? []
        const existing = list.find((turn) => turn.id === result.id)
        return {
          ...current,
          [selected.id]: list.filter((turn) => turn.id !== result.id).map((turn) => turn.id === temporaryId
            ? { ...turn, id: result.id!, expression: result.expression, replyText: result.replyText, status: existing?.status ?? 'Menunggu perangkat' }
            : turn),
        }
      })
      await refreshDevices()
    } catch (error) {
      setPreviewExpression(null)
      setTurnsByDevice((current) => ({ ...current, [selected.id]: (current[selected.id] ?? []).filter((turn) => turn.id !== temporaryId) }))
      if (!isExpression) setText(cleanText)
      setChatError(error instanceof TypeError ? 'Sisi belum bisa dihubungi. Coba lagi.' : error instanceof Error ? error.message : 'Sisi belum bisa membalas. Coba lagi.')
    } finally {
      setIsPreparing(false)
    }
  }

  function sendChat(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text
    setText('')
    void submitChat(message, false)
  }

  function chooseExpression(command: typeof expressionOptions[number]['expression']) {
    if (isPreparing) return
    setPreviewExpression(command)
    void submitChat(`/${command}`, true)
  }

  return <div className={`app-shell sisi-app${inputFocused ? ' input-focused' : ''}`}>
    <div className="app-wrap">
      <header className="site-header">
        <div className="header-identity"><span className="header-avatar"><Eyes expression={expression} compact /></span><div className="header-title"><strong>Sisi</strong><span className={`connection-status ${selected?.status === 'Online' ? 'is-online' : 'is-offline'}`}><i />{selected?.status === 'Online' ? 'Terhubung' : selected ? 'Offline' : 'Menunggu perangkat'}</span>{latest && <span className="header-expression">Ekspresi terakhir: {expressionLabels[latest.expression]}</span>}</div></div>
        <div className="header-device">{selected && <><span className="header-device-name">{selected.name}</span><label className="sr-only" htmlFor="device-select">Pilih perangkat</label><select id="device-select" value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setText(''); setChatError('') }}>{devices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}</select></>}</div>
      </header>
      {loadError && <p className="notice" role="alert">{loadError}</p>}
      {!selected && !loadError && <p className="notice">Belum ada perangkat yang tersedia.</p>}
      {selected && <main className="conversation-layout">
        <section className="chat-card" aria-label="Percakapan dengan Sisi">
          <div className="chat-history" ref={historyRef} aria-live="polite" aria-relevant="additions text">
            {!turns.length && <div className="chat-empty">Kirim pesan untuk mulai ngobrol dengan Sisi.</div>}
            {turns.map((turn) => <article className={`chat-turn${turn.isExpression ? ' expression-turn' : ''}`} key={turn.id}>
              <div className="user-message"><p>{turn.text}</p></div>
              {turn.expression && <p className={`command-status${turn.status === 'Sisi sudah bereaksi' ? ' command-acked' : ''}`}>{turn.status === 'Sisi sudah bereaksi' ? `Ekspresi ${expressionLabels[turn.expression]} tampil di Sisi` : `Ekspresi ${expressionLabels[turn.expression]} dikirim ke Sisi`}</p>}
              {turn.replyText && <div className="sisi-message"><span className="bubble-avatar"><Eyes expression={turn.expression ?? 'curious'} compact /></span><div><span className="bubble-author">Sisi</span><p>{turn.replyText}</p></div></div>}
            </article>)}
            {isPreparing && <div className="preparing-row"><span className="typing-dots"><i /><i /><i /></span><span>Sisi sedang membalas…</span></div>}
            {chatError && <p className="chat-error" role="alert">{chatError}</p>}

          </div>
          <div className="chat-composer">
            <div className="expression-toolbar"><span>Coba ekspresi</span><div className="expression-buttons">{expressionOptions.map((option) => <button className={`expression-button${previewExpression === option.expression ? ' selected-expression' : ''}`} type="button" key={option.expression} disabled={isPreparing} onClick={() => chooseExpression(option.expression)}>{option.label}</button>)}</div></div>
            <form className="chat-form" onSubmit={sendChat}><label className="sr-only" htmlFor="chat-input">Tulis pesan ke Sisi</label><input id="chat-input" value={text} maxLength={1000} onChange={(event) => setText(event.target.value)} onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} placeholder="Tulis pesan ke Sisi…" disabled={isPreparing} /><button className="send-button" type="submit" disabled={!text.trim() || isPreparing}>Kirim</button></form>
          </div>
        </section>
        <aside className="device-panel" aria-label="Perangkat Sisi">
          <h2>Perangkat Sisi</h2><p className="panel-device-name">{selected.name}</p>
          <div className="device-screen" aria-label={`Ekspresi ${expressionLabels[expression]}`}><Eyes expression={expression} waiting={isPreparing} /></div>
          <div className="last-expression"><span>Ekspresi terakhir</span><strong>{latest ? `Ekspresi ${expressionLabels[latest.expression]}` : 'Belum ada ekspresi'}</strong>{latest && <small>{latest.status === 'Sisi sudah bereaksi' ? `Ekspresi ${expressionLabels[latest.expression]} tampil di Sisi` : `Ekspresi ${expressionLabels[latest.expression]} dikirim ke Sisi`}</small>}</div>
        </aside>
      </main>}
      <footer className="site-footer"><span>DeskBuddy <b>/</b> Ngobrol dengan Sisi</span><span>Ruang perangkat lokal</span></footer>
    </div>
  </div>
}

export default App
