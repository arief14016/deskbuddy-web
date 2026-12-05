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
interface ChatHistoryMessage { role: 'user' | 'assistant'; text: string }
interface FailedChat { deviceId: string; text: string; history?: ChatHistoryMessage[]; error: string }

function buildChatHistory(turns: ChatTurn[]): ChatHistoryMessage[] {
  const pairs = turns
    .filter((turn) => !turn.isExpression && !turn.id.startsWith('pending-') && Boolean(turn.replyText))
    .map((turn) => [
      { role: 'user' as const, text: turn.text },
      { role: 'assistant' as const, text: turn.replyText! },
    ])
    .slice(-3)
  let totalCharacters = pairs.reduce((total, pair) => total + pair.reduce((sum, message) => sum + message.text.length, 0), 0)
  while (pairs.length && totalCharacters > 3_000) {
    const oldest = pairs.shift()!
    totalCharacters -= oldest.reduce((sum, message) => sum + message.text.length, 0)
  }
  return pairs.flat()
}

type AppScreen = 'home' | 'chat' | 'profile'

const expressionOptions = [
  { expression: 'happy', label: 'Senang' },
  { expression: 'curious', label: 'Penasaran' },
  { expression: 'thinking', label: 'Berpikir' },
  { expression: 'sleepy', label: 'Mengantuk' },
] as const
const deviceDisplayName = (name: string | null | undefined) => name?.trim() || 'Sisi'

const expressionLabels: Record<Expression | 'neutral', string> = {
  happy: 'senang', curious: 'penasaran', thinking: 'berpikir', sleepy: 'mengantuk', neutral: 'netral',
}

function Eyes({ expression = 'neutral', waiting = false, compact = false }: { expression?: Expression | 'neutral'; waiting?: boolean; compact?: boolean }) {
  return <span className={`eyes eyes-${expression}${waiting ? ' eyes-waiting' : ''}${compact ? ' eyes-compact' : ''}`} role="img" aria-label={`Mata Sisi, ekspresi ${expressionLabels[expression]}`}>
    <span className="eye" /><span className="eye" />
  </span>
}

function App() {
  const [devices, setDevices] = useState<ApiDevice[]>([])
  const [account, setAccount] = useState<{ id: string; email?: string } | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [activationCode, setActivationCode] = useState('')
  const [activationMessage, setActivationMessage] = useState('')
  const [activationError, setActivationError] = useState('')
  const [activationBusy, setActivationBusy] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [screen, setScreen] = useState<AppScreen>('home')
  const [homeExpressionsOpen, setHomeExpressionsOpen] = useState(false)
  const [wifiGuideOpen, setWifiGuideOpen] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [profileError, setProfileError] = useState('')
  const [profileSaving, setProfileSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [text, setText] = useState('')
  const [turnsByDevice, setTurnsByDevice] = useState<Record<string, ChatTurn[]>>({})
  const [acknowledgedExpressions, setAcknowledgedExpressions] = useState<Record<string, Expression>>({})
  const [isPreparing, setIsPreparing] = useState(false)
  const [failedChat, setFailedChat] = useState<FailedChat | null>(null)
  const [inputFocused, setInputFocused] = useState(false)
  const [previewExpression, setPreviewExpression] = useState<Expression | null>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const profileDialogRef = useRef<HTMLDialogElement>(null)
  const editProfileButtonRef = useRef<HTMLButtonElement>(null)
  const optionsRef = useRef<HTMLDivElement>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const pendingId = useRef(0)
  const sessionVersions = useRef<Record<string, number>>({})
  const ignoredCommandIds = useRef<Record<string, Set<string>>>({})
  const selected = devices.find((device) => device.id === selectedId)
  const turns = turnsByDevice[selectedId] ?? []
  const lastTurnId = turns.at(-1)?.id
  const lastReplyText = turns.at(-1)?.replyText
  const latest = selected?.latest_chat
  const expression = previewExpression ?? (isPreparing ? 'thinking' : latest?.expression ?? 'curious')
  const confirmedExpression = selected ? acknowledgedExpressions[selected.id] : undefined

  const refreshDevices = useCallback(async () => {
    if (!account) return
    try {
      const response = await fetch('/api/devices')
      if (!response.ok) throw new Error()
      const data = await response.json() as ApiDevice[]
      setDevices(data)
      setLoadError('')
      setSelectedId((current) => current || data[0]?.id || '')
      setAcknowledgedExpressions((current) => {
        const next = { ...current }
        for (const device of data) {
          if (device.latest_chat?.status === 'Sisi sudah bereaksi') next[device.id] = device.latest_chat.expression
        }
        return next
      })
      setTurnsByDevice((current) => {
        const next = { ...current }
        for (const device of data) {
          const command = device.latest_chat
          if (!command || ignoredCommandIds.current[device.id]?.has(command.id)) continue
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
  }, [account])

  useEffect(() => {
    void fetch('/api/auth/me').then(async (response) => {
      if (response.ok) setAccount(await response.json() as { id: string; email?: string })
    }).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!account) return
    const initialLoad = window.setTimeout(() => void refreshDevices(), 0)
    const interval = window.setInterval(() => void refreshDevices(), 3_000)
    return () => { window.clearTimeout(initialLoad); window.clearInterval(interval) }
  }, [account, refreshDevices])

  useEffect(() => {
    if (!optionsOpen) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !optionsRef.current?.contains(event.target)) setOptionsOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOptionsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [optionsOpen])

  useEffect(() => {
    if (screen !== 'profile') return
    const dialog = profileDialogRef.current
    dialog?.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [screen])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const history = historyRef.current
      history?.scrollTo({ top: history.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [selectedId, turns.length, lastTurnId, lastReplyText])

  async function submitChat(message: string, isExpression: boolean, retryHistory?: ChatHistoryMessage[], isRetry = false) {
    if (!selected || !message.trim() || isPreparing) return
    const deviceId = selected.id
    const cleanText = message.trim()
    const sessionVersion = sessionVersions.current[deviceId] ?? 0
    const temporaryId = `pending-${++pendingId.current}`
    const history = isExpression ? undefined : retryHistory ?? buildChatHistory(turnsByDevice[deviceId] ?? [])
    setFailedChat(null)
    setIsPreparing(true)
    if (!isExpression) setPreviewExpression('thinking')
    setTurnsByDevice((current) => ({
      ...current,
      [deviceId]: [...(current[deviceId] ?? []), { id: temporaryId, text: cleanText, status: 'Menyiapkan respons', isExpression }],
    }))
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: cleanText, ...(history ? { history } : {}) }),
      })
      const result = await response.json() as { id?: string; expression?: Expression; replyText?: string; error?: string }
      if ((sessionVersions.current[deviceId] ?? 0) !== sessionVersion) {
        if (result.id) {
          (ignoredCommandIds.current[deviceId] ??= new Set()).add(result.id)
          setTurnsByDevice((current) => ({
            ...current,
            [deviceId]: (current[deviceId] ?? []).filter((turn) => turn.id !== result.id),
          }))
        }
        return
      }
      if (!response.ok || !result.id || !result.expression) throw new Error(result.error ?? 'Sisi belum bisa membalas. Coba lagi.')
      setPreviewExpression(null)
      setTurnsByDevice((current) => {
        const list = current[deviceId] ?? []
        const existing = list.find((turn) => turn.id === result.id)
        return {
          ...current,
          [deviceId]: list.filter((turn) => turn.id !== result.id && !(isRetry && turn.id !== temporaryId && !turn.isExpression && turn.text === cleanText)).map((turn) => turn.id === temporaryId
            ? { ...turn, id: result.id!, expression: result.expression, replyText: result.replyText, status: existing?.status ?? 'Menunggu perangkat' }
            : turn),
        }
      })
      await refreshDevices()
    } catch (error) {
      if ((sessionVersions.current[deviceId] ?? 0) !== sessionVersion) return
      setPreviewExpression(null)
      setTurnsByDevice((current) => ({ ...current, [deviceId]: (current[deviceId] ?? []).filter((turn) => turn.id !== temporaryId) }))
      const rawError = error instanceof Error ? error.message : ''
      const friendlyError = error instanceof TypeError
        ? 'Sisi sedang sulit dihubungi. Periksa koneksi lalu coba lagi.'
        : /timeout|8 detik|tidak merespons/i.test(rawError)
          ? 'Sisi belum sempat membalas. Coba lagi sebentar.'
          : 'Sisi sedang mengalami kendala. Coba lagi sebentar.'
      if (!isExpression) setFailedChat({ deviceId, text: cleanText, history, error: friendlyError })
    } finally {
      if ((sessionVersions.current[deviceId] ?? 0) === sessionVersion) setIsPreparing(false)
    }
  }

  function startNewChat() {
    if (!selectedId) return
    sessionVersions.current[selectedId] = (sessionVersions.current[selectedId] ?? 0) + 1
    if (selected?.latest_chat?.id) (ignoredCommandIds.current[selectedId] ??= new Set()).add(selected.latest_chat.id)
    setTurnsByDevice((current) => ({ ...current, [selectedId]: [] }))
    setText('')
    setFailedChat(null)
    setPreviewExpression(null)
    setIsPreparing(false)
  }

  function sendChat(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isPreparing || !text.trim()) return
    const message = text
    setText('')
    void submitChat(message, false)
  }

  function retryChat() {
    if (!failedChat || failedChat.deviceId !== selectedId || isPreparing) return
    void submitChat(failedChat.text, false, failedChat.history, true)
  }

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAuthError('')
    try {
      const response = await fetch(`/api/auth/${authMode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: authEmail, password: authPassword }) })
      const result = await response.json() as { id?: string; email?: string; error?: string }
      if (!response.ok || !result.id) throw new Error(result.error ?? 'Akun belum dapat diproses.')
      setAccount({ id: result.id, email: result.email })
      setAuthPassword('')
    } catch (error) { setAuthError(error instanceof Error ? error.message : 'Akun belum dapat diproses.') }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' })
    setAccount(null)
    setDevices([])
    setSelectedId('')
    setTurnsByDevice({})
  }

  async function claimDevice(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setActivationBusy(true)
    setActivationError('')
    setActivationMessage('')
    try {
      const response = await fetch('/api/activation/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: activationCode }) })
      const result = await response.json() as { id?: string; error?: string }
      if (!response.ok || !result.id) throw new Error(result.error ?? 'Kode tidak valid atau sudah digunakan.')
      setActivationCode('')
      setActivationMessage('DeskBuddy berhasil ditambahkan. Atur nama panggilan perangkat Anda.')
      const refreshed = await fetch('/api/devices')
      if (refreshed.ok) {
        const list = await refreshed.json() as ApiDevice[]
        setDevices(list)
        setSelectedId(result.id)
        const device = list.find((item) => item.id === result.id)
        if (device) setProfileName(device.name ?? '')
        setProfileError('')
        setScreen('profile')
      }
    } catch (error) { setActivationError(error instanceof Error ? error.message : 'Aktivasi belum berhasil. Coba lagi.') }
    finally { setActivationBusy(false) }
  }

  function openProfile() {
    if (!selected) return
    setProfileName(selected.name ?? '')
    setProfileError('')
    setScreen('profile')
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || profileSaving) return
    const name = profileName.trim()
    if (name.length < 1 || name.length > 24) {
      setProfileError('Nama panggilan harus berisi 1–24 karakter.')
      return
    }
    setProfileSaving(true)
    setProfileError('')
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(selected.id)}/profile`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      })
      if (!response.ok) {
        const result = await response.json() as { error?: string }
        throw new Error(result.error ?? 'Profil belum dapat disimpan. Coba lagi.')
      }
      await refreshDevices()
      closeProfile()
    } catch (error) {
      setProfileError(error instanceof TypeError ? 'Tidak dapat menghubungi server. Nama masih tersimpan di formulir.' : error instanceof Error ? error.message : 'Profil belum dapat disimpan. Coba lagi.')
    } finally {
      setProfileSaving(false)
    }
  }

  function closeProfile() {
    setProfileError('')
    setScreen('home')
    window.requestAnimationFrame(() => editProfileButtonRef.current?.focus())
  }

  function cancelProfile() {
    if (!profileSaving) closeProfile()
  }

  function chooseExpression(command: typeof expressionOptions[number]['expression']) {
    if (isPreparing) return
    setPreviewExpression(command)
    void submitChat(`/${command}`, true)
  }

  return <div className={`app-shell sisi-app${inputFocused ? ' input-focused' : ''}`}>
    <div className="app-wrap">
      <header className="site-header">
        <div className="header-identity"><span className="header-avatar"><Eyes expression={confirmedExpression ?? 'neutral'} compact /></span><div className="header-title"><strong>Sisi</strong>{screen === 'chat' && <span className={`connection-status ${selected?.status === 'Online' ? 'is-online' : 'is-offline'}`}><i />{selected?.status === 'Online' ? 'Terhubung' : selected ? 'Offline' : 'Menunggu perangkat'}</span>}</div></div>
        <div className="header-device">{selected && <>{devices.length === 1 ? <span className="header-device-name">{deviceDisplayName(selected.name)}</span> : <><label className="sr-only" htmlFor="device-select">Pilih perangkat</label><select id="device-select" value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setText(''); setOptionsOpen(false) }}>{devices.map((device) => <option key={device.id} value={device.id}>{deviceDisplayName(device.name)}</option>)}</select></>}<div className="conversation-options" ref={optionsRef}><button className="options-trigger" type="button" aria-label="Opsi percakapan" aria-haspopup="menu" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((open) => !open)}>⋯</button>{optionsOpen && <div className="options-menu" role="menu"><button type="button" role="menuitem" onClick={() => { startNewChat(); setOptionsOpen(false) }}>Chat baru</button></div>}</div></>}</div>
      </header>
      {!account ? <main className="home-screen"><form className="profile-form account-form" onSubmit={submitAuth}><h1>{authMode === 'login' ? 'Masuk ke DeskBuddy' : 'Buat akun DeskBuddy'}</h1><label htmlFor="account-email">Email</label><input id="account-email" type="email" autoComplete="email" required value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} /><label htmlFor="account-password">Kata sandi</label><input id="account-password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} minLength={10} required value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} />{authError && <p className="profile-error" role="alert">{authError}</p>}<button className="profile-save" type="submit">{authMode === 'login' ? 'Masuk' : 'Daftar'}</button><button className="profile-cancel" type="button" onClick={() => { setAuthMode(authMode === 'login' ? 'register' : 'login'); setAuthError('') }}>{authMode === 'login' ? 'Buat akun baru' : 'Saya sudah punya akun'}</button></form></main> : <><div className="account-bar"><span>{account.email ?? 'Akun DeskBuddy'}</span><button type="button" onClick={() => void logout()}>Keluar</button></div>{loadError && <p className="notice" role="alert">{loadError}</p>}</>}
      {account && (screen === 'home' || screen === 'profile') && <main className="home-screen">
        {!selected ? <section className="home-empty"><span className="home-face"><Eyes expression="neutral" /></span><h1>Mulai dengan Sisi</h1><p>{loadError ? 'Perangkat belum dapat dimuat. Pastikan API dan database lokal aktif.' : 'Tambahkan perangkat DeskBuddy dengan kode aktivasi dari admin lokal.'}</p></section> : <>
          <section className="home-hero" aria-label="Status Sisi">
            <div className="home-face"><Eyes expression={confirmedExpression ?? 'neutral'} /></div>
            <div className={`home-status ${selected.status === 'Online' ? 'is-online' : 'is-offline'}`}><i />{selected.status === 'Online' ? 'Terhubung' : 'Offline'}</div>
            <div className="home-title-row"><h1>{deviceDisplayName(selected.name)}</h1><button ref={editProfileButtonRef} className="edit-profile-button" type="button" aria-label="Edit profil DeskBuddy" title="Edit profil DeskBuddy" onClick={openProfile}><span aria-hidden="true">✎</span></button></div>
            <p className="home-device-name">{selected.id}</p>
            {confirmedExpression && <p className="home-last-expression">Ekspresi terakhir: {expressionLabels[confirmedExpression]}</p>}
            <button className="home-primary" type="button" onClick={() => setScreen('chat')}>Chat dengan Sisi</button>
          </section>
          <section className="home-actions" aria-label="Aksi perangkat">
            <button className="home-action" type="button" aria-expanded={homeExpressionsOpen} onClick={() => setHomeExpressionsOpen((open) => !open)}><span className="action-icon" aria-hidden="true">☺</span><span><strong>Coba ekspresi</strong><small>Kirim pose ke Sisi</small></span><span className="action-chevron">{homeExpressionsOpen ? '−' : '+'}</span></button>
            {homeExpressionsOpen && <div className="home-expression-list">{expressionOptions.map((option) => <button key={option.expression} type="button" className="expression-button" disabled={isPreparing} onClick={() => chooseExpression(option.expression)}>{option.label}</button>)}</div>}
            <button className="home-action" type="button" aria-expanded={wifiGuideOpen} onClick={() => setWifiGuideOpen((open) => !open)}><span className="action-icon" aria-hidden="true">⌁</span><span><strong>Panduan Wi-Fi</strong><small>Sambungkan ponsel ke Sisi</small></span><span className="action-chevron">{wifiGuideOpen ? '−' : '+'}</span></button>
            {wifiGuideOpen && <div className="wifi-guide"><p>Hubungkan HP ke jaringan setup yang ditampilkan perangkat DeskBuddy. Setelah terhubung, buka alamat ini di browser:</p><a href="http://192.168.4.1">192.168.4.1</a><p>Ikuti instruksi pada halaman perangkat untuk memilih Wi-Fi rumah.</p></div>}
          </section>
        </>}
        <form className="activation-form" onSubmit={claimDevice}><label htmlFor="activation-code">Tambah DeskBuddy</label><div><input id="activation-code" value={activationCode} maxLength={18} autoCapitalize="characters" autoComplete="off" placeholder="Kode aktivasi" onChange={(event) => setActivationCode(event.target.value.toUpperCase())} /><button className="home-primary" type="submit" disabled={activationBusy || activationCode.trim().length !== 18}>{activationBusy ? 'Memproses…' : 'Tambah'}</button></div>{activationError && <p className="profile-error" role="alert">{activationError}</p>}{activationMessage && <p className="activation-success" role="status">{activationMessage}</p>}</form>
      </main>}
      {account && screen === 'chat' && selected && <main className="conversation-layout chat-screen">
        <section className="chat-card" aria-label="Percakapan dengan Sisi">
          <div className="chat-history" ref={historyRef} aria-live="polite" aria-relevant="additions text">
            {!turns.length && <div className="chat-empty">Kirim pesan untuk mulai ngobrol dengan Sisi.</div>}
            {turns.map((turn) => <article className={`chat-turn${turn.isExpression ? ' expression-turn' : ''}`} key={turn.id}>
              <div className="user-message"><p>{turn.text}</p></div>
              {turn.expression && <p className={`command-status${turn.status === 'Sisi sudah bereaksi' ? ' command-acked' : ''}`}>{turn.status === 'Sisi sudah bereaksi' ? `Ekspresi ${expressionLabels[turn.expression]} tampil di Sisi` : `Ekspresi ${expressionLabels[turn.expression]} dikirim ke Sisi`}</p>}
              {turn.replyText && <div className="sisi-message"><span className="bubble-avatar"><Eyes expression="neutral" compact /></span><div><span className="bubble-author">Sisi</span><p>{turn.replyText}</p></div></div>}
            </article>)}
            {isPreparing && <div className="preparing-row" role="status" aria-live="polite"><span className="typing-dots"><i /><i /><i /></span><span>Sisi sedang menyiapkan balasan…</span></div>}
            {failedChat?.deviceId === selectedId && <div className="chat-error" role="alert" aria-live="assertive"><p>{failedChat.error}</p><button type="button" className="retry-button" onClick={retryChat} disabled={isPreparing}>Coba lagi</button></div>}

          </div>
          <div className="chat-composer">
            <div className="expression-toolbar"><span>Coba ekspresi</span><div className="expression-buttons">{expressionOptions.map((option) => <button className={`expression-button${previewExpression === option.expression ? ' selected-expression' : ''}`} type="button" key={option.expression} disabled={isPreparing} onClick={() => chooseExpression(option.expression)}>{option.label}</button>)}</div></div>
            <form className="chat-form" onSubmit={sendChat}><label className="sr-only" htmlFor="chat-input">Tulis pesan ke Sisi</label><input id="chat-input" value={text} maxLength={1000} onChange={(event) => setText(event.target.value)} onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} placeholder="Tulis pesan ke Sisi…" /><button className="send-button" type="submit" disabled={!text.trim() || isPreparing}>Kirim</button></form>
          </div>
        </section>
        <aside className="device-panel" aria-label="Perangkat Sisi">
          <h2>Perangkat Sisi</h2><p className="panel-device-name">{selected.name}</p>
          <div className="device-screen" aria-label={`Ekspresi ${expressionLabels[expression]}`}><Eyes expression={expression} waiting={isPreparing} /></div>
          <div className="last-expression"><span>Ekspresi terakhir</span><strong>{confirmedExpression ? `Ekspresi ${expressionLabels[confirmedExpression]}` : 'Belum ada ekspresi'}</strong>{latest && <small>{latest.status === 'Sisi sudah bereaksi' ? `Ekspresi ${expressionLabels[latest.expression]} tampil di Sisi` : `Ekspresi ${expressionLabels[latest.expression]} dikirim ke Sisi`}</small>}</div>
        </aside>
      </main>}
      {account && screen === 'profile' && selected && <dialog ref={profileDialogRef} className="profile-dialog" aria-labelledby="profile-title" onCancel={(event) => { event.preventDefault(); cancelProfile() }}>
        <form className="profile-form" onSubmit={saveProfile}>
          <h1 id="profile-title">Edit profil</h1>
          <label htmlFor="profile-name">Nama panggilan</label>
          <input id="profile-name" value={profileName} maxLength={24} autoFocus aria-invalid={Boolean(profileError)} aria-describedby={profileError ? 'profile-error' : undefined} onChange={(event) => { setProfileName(event.target.value); setProfileError('') }} />
          {profileError && <p id="profile-error" className="profile-error" role="alert">{profileError}</p>}
          <div className="profile-device-id"><span>Device ID</span><code>{selected.id}</code></div>
          <div className="profile-actions"><button className="profile-cancel" type="button" onClick={cancelProfile} disabled={profileSaving}>Batal</button><button className="profile-save" type="submit" disabled={profileSaving}>{profileSaving ? 'Menyimpan…' : 'Simpan'}</button></div>
        </form>
      </dialog>}
      {account && screen !== 'profile' && <nav className="bottom-nav" aria-label="Navigasi utama">
        <button type="button" className={screen === 'home' ? 'active' : ''} aria-current={screen === 'home' ? 'page' : undefined} onClick={() => { setScreen('home'); setProfileError('') }}><span aria-hidden="true">⌂</span><span>Beranda</span></button>
        <button type="button" className={screen === 'chat' ? 'active' : ''} aria-current={screen === 'chat' ? 'page' : undefined} disabled={!selected} onClick={() => setScreen('chat')}><span aria-hidden="true">◌</span><span>Chat</span></button>
      </nav>}
      <footer className="site-footer"><span>DeskBuddy <b>/</b> Ngobrol dengan Sisi</span><span>Ruang perangkat lokal</span></footer>
    </div>
  </div>
}

export default App
