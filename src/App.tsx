import { useCallback, useEffect, useRef, useState } from 'react'
import { relaunch } from '@tauri-apps/plugin-process'
import { check } from '@tauri-apps/plugin-updater'
import {
  AudioLines,
  Check,
  ChevronDown,
  CircleHelp,
  Headphones,
  Mic,
  Play,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Volume2,
  Waves,
  type LucideIcon,
} from 'lucide-react'
import './App.css'

type PresetId = 'pilot' | 'studio' | 'radio' | 'robot'

interface VoicePreset {
  id: PresetId
  name: string
  description: string
  highPass: number
  lowPass: number
  presence: number
  drive: number
  tremolo: number
  tremoloRate: number
  compression: number
  icon: LucideIcon
}

interface AudioSession {
  context: AudioContext
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  highPass: BiquadFilterNode
  lowPass: BiquadFilterNode
  presence: BiquadFilterNode
  distortion: WaveShaperNode
  compressor: DynamicsCompressorNode
  tremolo: GainNode
  modulation: GainNode
  oscillator: OscillatorNode
  outputGain: GainNode
  analyser: AnalyserNode
  animationFrame: number
  lastLevelUpdate: number
  lastWaveformUpdate: number
}

const presets: VoicePreset[] = [
  {
    id: 'pilot',
    name: 'Pilote',
    description: 'Intercom net et concentré',
    highPass: 260,
    lowPass: 3600,
    presence: 3,
    drive: 2,
    tremolo: 0,
    tremoloRate: 1,
    compression: 3,
    icon: Radio,
  },
  {
    id: 'studio',
    name: 'Naturel',
    description: 'Voix équilibrée, sans effet',
    highPass: 70,
    lowPass: 15000,
    presence: 1,
    drive: 0,
    tremolo: 0,
    tremoloRate: 1,
    compression: 2,
    icon: Mic,
  },
  {
    id: 'radio',
    name: 'Radio',
    description: 'Bande passante chaude',
    highPass: 150,
    lowPass: 5200,
    presence: 2,
    drive: 5,
    tremolo: 0,
    tremoloRate: 1,
    compression: 5,
    icon: AudioLines,
  },
  {
    id: 'robot',
    name: 'Robot',
    description: 'Modulation et saturation',
    highPass: 180,
    lowPass: 4200,
    presence: 0,
    drive: 11,
    tremolo: 0.26,
    tremoloRate: 34,
    compression: 4,
    icon: Waves,
  },
]

const idleWaveform = Array.from({ length: 76 }, (_, index) => {
  const x = (index / 75) * 720
  const envelope = Math.sin((index / 75) * Math.PI) * 8 + 1
  const y = 55 + Math.sin(index * 0.77) * envelope * 0.62
  return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
}).join(' ')

function isSinkSelectable(element: HTMLMediaElement): element is HTMLMediaElement & {
  setSinkId: (deviceId: string) => Promise<void>
} {
  return 'setSinkId' in element && typeof element.setSinkId === 'function'
}

function makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 2048
  const curve = new Float32Array(new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT))
  const k = amount * 12

  for (let index = 0; index < samples; index += 1) {
    const x = (index * 2) / samples - 1
    curve[index] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x))
  }

  return curve
}

function applyPreset(session: AudioSession, preset: VoicePreset, volume: number) {
  const now = session.context.currentTime
  session.highPass.frequency.setTargetAtTime(preset.highPass, now, 0.025)
  session.lowPass.frequency.setTargetAtTime(preset.lowPass, now, 0.025)
  session.presence.gain.setTargetAtTime(preset.presence, now, 0.025)
  session.distortion.curve = preset.drive === 0 ? null : makeDistortionCurve(preset.drive)
  session.compressor.ratio.setTargetAtTime(preset.compression, now, 0.025)
  session.tremolo.gain.setTargetAtTime(1 - preset.tremolo, now, 0.025)
  session.modulation.gain.setTargetAtTime(preset.tremolo, now, 0.025)
  session.oscillator.frequency.setTargetAtTime(preset.tremoloRate, now, 0.025)
  session.outputGain.gain.setTargetAtTime(volume / 100, now, 0.025)
}

function readSavedPreset(): PresetId {
  const saved = localStorage.getItem('voxpilot.preset')
  return presets.find((preset) => preset.id === saved)?.id ?? 'pilot'
}

function audioErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return 'Accès au micro refusé. Autorisez le microphone dans les réglages de confidentialité de votre système, puis réessayez.'
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return 'Aucun micro disponible. Branchez ou activez un périphérique d’entrée, puis actualisez la liste.'
    }
    if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
      return 'Le micro ne peut pas démarrer. Vérifiez qu’aucune autre application ne le monopolise.'
    }
    if (error.name === 'OverconstrainedError') {
      return 'Le micro sélectionné a changé ou n’est plus disponible. Actualisez la liste et choisissez-en un autre.'
    }
  }

  return error instanceof Error
    ? `Le traitement n’a pas démarré : ${error.message}`
    : 'Le traitement n’a pas démarré. Vérifiez l’accès au micro et à la sortie audio.'
}

function App() {
  const [activePage, setActivePage] = useState<'studio' | 'guide'>('studio')
  const [selectedPreset, setSelectedPreset] = useState<PresetId>(readSavedPreset)
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([])
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedInput, setSelectedInput] = useState(
    () => localStorage.getItem('voxpilot.input') ?? '',
  )
  const [selectedOutput, setSelectedOutput] = useState(
    () => localStorage.getItem('voxpilot.output') ?? '',
  )
  const [volume, setVolume] = useState(() => {
    const saved = Number(localStorage.getItem('voxpilot.volume'))
    return Number.isFinite(saved) && saved >= 0 && saved <= 120 ? saved : 85
  })
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [running, setRunning] = useState(false)
  const [starting, setStarting] = useState(false)
  const [level, setLevel] = useState(0)
  const [waveform, setWaveform] = useState(idleWaveform)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const sessionRef = useRef<AudioSession | null>(null)
  const outputElementRef = useRef<HTMLAudioElement | null>(null)
  const canSelectOutput =
    typeof HTMLMediaElement !== 'undefined' &&
    isSinkSelectable(document.createElement('audio'))
  const userAgent = navigator.userAgent.toLowerCase()
  const isMacOS = userAgent.includes('macintosh') || userAgent.includes('mac os')
  const isTauriApp = '__TAURI_INTERNALS__' in window
  const activePreset = presets.find((preset) => preset.id === selectedPreset) ?? presets[0]
  const hasVirtualOutput = outputDevices.some((device) =>
    /voxpilot/i.test(device.label),
  )

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setError('L’accès aux périphériques audio n’est pas disponible dans cette fenêtre.')
      return null
    }

    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const inputs = devices.filter(
        (device) =>
          device.kind === 'audioinput' && !/^VoxPilot - /i.test(device.label),
      )
      const outputs = devices.filter((device) => device.kind === 'audiooutput')
      setInputDevices(inputs)
      setOutputDevices(outputs)
      setSelectedInput((current) =>
        current && inputs.some((device) => device.deviceId === current)
          ? current
          : inputs[0]?.deviceId ?? '',
      )
      setSelectedOutput((current) => {
        if (current && outputs.some((device) => device.deviceId === current)) return current
        const virtual = outputs.find((device) =>
          /voxpilot/i.test(device.label),
        )
        return virtual?.deviceId ?? outputs[0]?.deviceId ?? ''
      })
      return { inputs, outputs }
    } catch (deviceError) {
      setError(
        deviceError instanceof Error
          ? `Impossible de lire les périphériques audio : ${deviceError.message}`
          : 'Impossible de lire les périphériques audio.',
      )
      return null
    }
  }, [])

  const stopAudio = useCallback(async () => {
    const session = sessionRef.current
    sessionRef.current = null

    if (session) {
      cancelAnimationFrame(session.animationFrame)
      session.stream.getTracks().forEach((track) => track.stop())
      session.oscillator.stop()
      session.context.close().catch((closeError: unknown) => {
        console.error('Fermeture de la session audio impossible', closeError)
      })
    }

    if (outputElementRef.current) {
      outputElementRef.current.pause()
      outputElementRef.current.srcObject = null
    }

    setRunning(false)
    setLevel(0)
    setWaveform(idleWaveform)
  }, [])

  useEffect(() => {
    const audio = new Audio()
    outputElementRef.current = audio
    void Promise.resolve().then(refreshDevices)

    const onDeviceChange = () => void refreshDevices()
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)

    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
      void stopAudio()
    }
  }, [refreshDevices, stopAudio])

  const startAudio = useCallback(async () => {
    setStarting(true)
    setError('')
    let stream: MediaStream | null = null
    let context: AudioContext | null = null

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('La capture du micro n’est pas prise en charge par cet appareil.')
      }

      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(selectedInput ? { deviceId: { exact: selectedInput } } : {}),
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      })
      await refreshDevices()

      context = new AudioContext()
      await context.resume()

      const source = context.createMediaStreamSource(stream)
      const highPass = context.createBiquadFilter()
      highPass.type = 'highpass'
      const lowPass = context.createBiquadFilter()
      lowPass.type = 'lowpass'
      const presence = context.createBiquadFilter()
      presence.type = 'peaking'
      presence.frequency.value = 1800
      presence.Q.value = 0.8
      const distortion = context.createWaveShaper()
      distortion.oversample = '2x'
      const compressor = context.createDynamicsCompressor()
      compressor.threshold.value = -20
      compressor.knee.value = 12
      compressor.attack.value = 0.004
      compressor.release.value = 0.18
      const tremolo = context.createGain()
      const modulation = context.createGain()
      const oscillator = context.createOscillator()
      const outputGain = context.createGain()
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.78
      const destination = context.createMediaStreamDestination()

      source.connect(highPass)
      highPass.connect(lowPass)
      lowPass.connect(presence)
      presence.connect(distortion)
      distortion.connect(compressor)
      compressor.connect(tremolo)
      tremolo.connect(outputGain)
      oscillator.connect(modulation)
      modulation.connect(tremolo.gain)
      oscillator.start()
      outputGain.connect(analyser)
      analyser.connect(destination)

      const session: AudioSession = {
        context,
        stream,
        source,
        highPass,
        lowPass,
        presence,
        distortion,
        compressor,
        tremolo,
        modulation,
        oscillator,
        outputGain,
        analyser,
        animationFrame: 0,
        lastLevelUpdate: 0,
        lastWaveformUpdate: 0,
      }
      sessionRef.current = session
      stream.getAudioTracks().forEach((track) => {
        track.addEventListener(
          'ended',
          () => {
            if (sessionRef.current === session) {
              void stopAudio()
              setError('Le micro a été déconnecté. Rebranchez-le et démarrez à nouveau le traitement.')
            }
          },
          { once: true },
        )
      })
      applyPreset(session, activePreset, volume)

      const output = outputElementRef.current
      if (!output) throw new Error('La sortie audio n’a pas pu être initialisée.')
      output.srcObject = destination.stream
      if (selectedOutput && isSinkSelectable(output)) {
        await output.setSinkId(selectedOutput)
      }
      await output.play()

      const samples = new Float32Array(analyser.fftSize)
      const renderMeter = (timestamp: number) => {
        const currentSession = sessionRef.current
        if (!currentSession) return

        currentSession.analyser.getFloatTimeDomainData(samples)
        if (timestamp - currentSession.lastWaveformUpdate > 40) {
          const pointCount = 76
          const step = Math.floor(samples.length / pointCount)
          const nextWaveform = Array.from({ length: pointCount }, (_, index) => {
            const x = (index / (pointCount - 1)) * 720
            const y = 55 - samples[index * step] * 44
            return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
          }).join(' ')
          setWaveform(nextWaveform)
          currentSession.lastWaveformUpdate = timestamp
        }

        if (timestamp - currentSession.lastLevelUpdate > 120) {
          let sum = 0
          for (const sample of samples) sum += sample * sample
          const rms = Math.sqrt(sum / samples.length)
          const db = 20 * Math.log10(Math.max(rms, 0.001))
          setLevel(Math.max(0, Math.min(100, ((db + 48) / 42) * 100)))
          currentSession.lastLevelUpdate = timestamp
        }

        currentSession.animationFrame = requestAnimationFrame(renderMeter)
      }
      session.animationFrame = requestAnimationFrame(renderMeter)
      setRunning(true)
    } catch (audioError) {
      stream?.getTracks().forEach((track) => track.stop())
      if (context && context.state !== 'closed') {
        await context.close().catch((closeError: unknown) => {
          console.error('Fermeture de la session audio impossible', closeError)
        })
      }
      sessionRef.current = null
      if (outputElementRef.current) {
        outputElementRef.current.pause()
        outputElementRef.current.srcObject = null
      }
      setError(audioErrorMessage(audioError))
    } finally {
      setStarting(false)
    }
  }, [activePreset, refreshDevices, selectedInput, selectedOutput, stopAudio, volume])

  const choosePreset = (preset: VoicePreset) => {
    setSelectedPreset(preset.id)
    if (sessionRef.current) applyPreset(sessionRef.current, preset, volume)
  }

  const changeVolume = (nextVolume: number) => {
    setVolume(nextVolume)
    const session = sessionRef.current
    if (session) {
      session.outputGain.gain.setTargetAtTime(
        nextVolume / 100,
        session.context.currentTime,
        0.025,
      )
    }
  }

  const changeOutput = async (deviceId: string) => {
    const output = outputElementRef.current
    if (output && isSinkSelectable(output)) {
      try {
        await output.setSinkId(deviceId)
      } catch (outputError) {
        setError(
          outputError instanceof Error
            ? `Impossible de changer de sortie : ${outputError.message}`
            : 'Impossible de changer de sortie audio.',
        )
        return
      }
    }
    setSelectedOutput(deviceId)
  }

  const checkForUpdates = async () => {
    if (!isTauriApp || checkingUpdates) return
    setCheckingUpdates(true)
    setError('')
    setNotice('')
    let pendingUpdate: Awaited<ReturnType<typeof check>> = null

    try {
      pendingUpdate = await check()
      if (!pendingUpdate) {
        setNotice('VoxPilot est à jour.')
        return
      }

      const accepted = window.confirm(
        `La version ${pendingUpdate.version} est disponible.\n\n${pendingUpdate.body ?? ''}\n\nTélécharger et installer maintenant ?`,
      )
      if (!accepted) return

      setNotice(`Téléchargement de VoxPilot ${pendingUpdate.version}…`)
      await pendingUpdate.downloadAndInstall()
      await pendingUpdate.close()
      pendingUpdate = null
      if (isMacOS) await relaunch()
    } catch (updateError) {
      setError(
        `La mise à jour a échoué : ${
          updateError instanceof Error ? updateError.message : String(updateError)
        }`,
      )
    } finally {
      if (pendingUpdate) {
        await pendingUpdate.close().catch((closeError: unknown) => {
          console.error('Fermeture de la mise à jour impossible', closeError)
        })
      }
      setCheckingUpdates(false)
    }
  }

  useEffect(() => {
    localStorage.setItem('voxpilot.preset', selectedPreset)
    localStorage.setItem('voxpilot.input', selectedInput)
    localStorage.setItem('voxpilot.output', selectedOutput)
    localStorage.setItem('voxpilot.volume', String(volume))
  }, [selectedInput, selectedOutput, selectedPreset, volume])

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={() => setActivePage('studio')}>
          <span className="brand-mark" aria-hidden="true">
            <AudioLines size={19} strokeWidth={1.8} />
          </span>
          <span>VoxPilot</span>
        </a>

        <div className="sidebar-section-label">Espace audio</div>
        <nav className="primary-nav" aria-label="Navigation principale">
          <button
            className={`nav-item ${activePage === 'studio' ? 'is-active' : ''}`}
            onClick={() => setActivePage('studio')}
          >
            <SlidersHorizontal size={17} />
            <span>Studio</span>
          </button>
          <button
            className={`nav-item ${activePage === 'guide' ? 'is-active' : ''}`}
            onClick={() => setActivePage('guide')}
          >
            <CircleHelp size={17} />
            <span>Guide de connexion</span>
          </button>
        </nav>

        <div className="sidebar-divider" />
        <div className="route-summary">
          <div className="sidebar-section-label">Chemin audio</div>
          <div className="route-row">
            <span className={`route-dot ${running ? 'is-live' : ''}`} />
            <span>{running ? 'Traitement actif' : 'En attente'}</span>
          </div>
          <div className="route-note">
            {hasVirtualOutput ? 'Sortie virtuelle détectée' : 'Aucune sortie virtuelle détectée'}
          </div>
        </div>

        <div className="sidebar-footer">
          <span className="footer-mark" aria-hidden="true">
            <Waves size={15} />
          </span>
          <span>Audio local, rien n’est envoyé</span>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            <span>VoxPilot</span>
            <span className="breadcrumb-separator">/</span>
            <span>{activePage === 'studio' ? 'Studio' : 'Guide de connexion'}</span>
          </div>
          <div className="topbar-actions">
            <button
              className="update-button"
              onClick={() => void checkForUpdates()}
              disabled={!isTauriApp || checkingUpdates}
              title={isTauriApp ? 'Rechercher une mise à jour' : 'Disponible dans l’application installée'}
            >
              <RefreshCw size={14} className={checkingUpdates ? 'is-spinning' : undefined} />
              {checkingUpdates ? 'Recherche…' : 'Mise à jour'}
            </button>
            <div className={`session-status ${running ? 'is-live' : ''}`}>
              <span className="status-dot" />
              {running ? 'En direct' : 'Hors ligne'}
            </div>
          </div>
        </header>

        {activePage === 'studio' ? (
          <div className="page-wrap">
            <section className="page-heading">
              <div>
                <p className="eyebrow">STUDIO AUDIO</p>
                <h1>Votre voix, en direct</h1>
                <p className="page-description">
                  Choisissez un micro, un profil et la sortie virtuelle à utiliser
                </p>
              </div>
              <div className={`live-badge ${running ? 'is-live' : ''}`}>
                <span className="live-indicator" />
                {running ? 'Signal actif' : 'Signal arrêté'}
              </div>
            </section>

            <div className="workspace-grid">
              <div className="workspace-main">
                <section className="routing-section" aria-label="Périphériques audio">
                  <DeviceCard
                    title="Micro d’entrée"
                    description="La source de votre voix"
                    icon={Mic}
                    devices={inputDevices}
                    selected={selectedInput}
                    disabled={running || starting}
                    emptyLabel="Aucun micro détecté"
                    onChange={setSelectedInput}
                    onRefresh={() => void refreshDevices()}
                  />
                  <DeviceCard
                    title="Sortie audio"
                    description="Destination du signal traité"
                    icon={Headphones}
                    devices={outputDevices}
                    selected={selectedOutput}
                    disabled={!canSelectOutput || starting}
                    emptyLabel={
                      canSelectOutput ? 'Aucune sortie détectée' : 'Sortie système par défaut'
                    }
                    onChange={(value) => void changeOutput(value)}
                    onRefresh={() => void refreshDevices()}
                  />
                </section>

                <section className="virtual-mic-section">
                  <div className="virtual-mic-heading">
                    <span className="device-icon">
                      <Mic size={17} />
                    </span>
                    <div>
                      <h2>Microphone virtuel VoxPilot</h2>
                      <p>Le pilote audio natif VoxPilot n’est pas encore inclus dans cette version</p>
                    </div>
                    <span className="virtual-mic-status">En préparation</span>
                  </div>
                  <p className="virtual-mic-note">
                    La voix traitée peut être envoyée vers une sortie audio existante. Pour
                    l’exposer comme microphone dans d’autres applications, VoxPilot doit encore
                    intégrer et signer ses propres pilotes Windows et macOS.
                  </p>
                </section>

                <section className="preset-section">
                  <div className="section-heading">
                    <div>
                      <h2>Profil vocal</h2>
                      <p>Choisissez le caractère de votre voix</p>
                    </div>
                    <span className="preset-count">4 profils</span>
                  </div>

                  <div className="preset-grid">
                    {presets.map((preset) => {
                      const Icon = preset.icon
                      const selected = selectedPreset === preset.id
                      return (
                        <button
                          key={preset.id}
                          className={`preset-card ${selected ? 'is-selected' : ''}`}
                          aria-pressed={selected}
                          onClick={() => choosePreset(preset)}
                        >
                          <span className="preset-icon">
                            <Icon size={18} strokeWidth={1.8} />
                          </span>
                          <span className="preset-copy">
                            <span className="preset-name">{preset.name}</span>
                            <span className="preset-description">{preset.description}</span>
                          </span>
                          <span className="preset-check" aria-hidden="true">
                            {selected ? <Check size={14} /> : null}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="level-section">
                  <div className="section-heading level-heading">
                    <div>
                      <h2>Niveau de sortie</h2>
                      <p>Ajustez le volume envoyé vers la sortie</p>
                    </div>
                    <span className="volume-value">{volume}%</span>
                  </div>
                  <div className="volume-control">
                    <Volume2 size={17} aria-hidden="true" />
                    <input
                      aria-label="Niveau de sortie"
                      type="range"
                      min="0"
                      max="120"
                      step="1"
                      value={volume}
                      onChange={(event) => changeVolume(Number(event.target.value))}
                    />
                    <span>120%</span>
                  </div>
                </section>

                {error ? (
                  <div className="feedback-message is-error" role="alert">
                    <span>{error}</span>
                    <button aria-label="Fermer le message" onClick={() => setError('')}>
                      ×
                    </button>
                  </div>
                ) : null}
                {notice ? (
                  <div className="feedback-message" role="status">
                    <span>{notice}</span>
                  </div>
                ) : null}
                <div className="action-row">
                  <button
                    className={`start-button ${running ? 'is-running' : ''}`}
                    onClick={() => (running ? void stopAudio() : void startAudio())}
                    disabled={starting}
                  >
                    {running ? <Square size={16} fill="currentColor" /> : <Play size={17} />}
                    {starting
                      ? 'Connexion au micro…'
                      : running
                        ? 'Arrêter le traitement'
                        : 'Démarrer le traitement'}
                  </button>
                  <span className="action-hint">
                    {running ? 'La voix est envoyée vers la sortie choisie' : 'Le micro démarre à la demande'}
                  </span>
                </div>
              </div>

              <aside className="monitor-panel">
                <div className="monitor-heading">
                  <div>
                    <span className="monitor-overline">MONITEUR</span>
                    <h2>Signal vocal</h2>
                  </div>
                  <span className={`monitor-state ${running ? 'is-live' : ''}`}>
                    {running ? 'LIVE' : 'PRÊT'}
                  </span>
                </div>

                <div className="waveform-box" aria-label="Visualisation du signal audio">
                  <div className="waveform-grid" />
                  <svg viewBox="0 0 720 110" preserveAspectRatio="none" aria-hidden="true">
                    <path className={`waveform-line ${running ? 'is-live' : ''}`} d={waveform} />
                  </svg>
                  <div className="waveform-axis">
                    <span>−1</span>
                    <span>0</span>
                    <span>+1</span>
                  </div>
                </div>

                <div className="meter-block">
                  <div className="meter-label">
                    <span>Entrée micro</span>
                    <span>{running ? `${Math.round(level)}%` : '—'}</span>
                  </div>
                  <div className="meter-track" role="meter" aria-valuenow={Math.round(level)} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${running ? level : 0}%` }} />
                  </div>
                </div>

                <div className="monitor-divider" />
                <div className="monitor-profile">
                  <span className="profile-icon">
                    <activePreset.icon size={16} />
                  </span>
                  <div>
                    <span className="monitor-overline">PROFIL ACTIF</span>
                    <strong>{activePreset.name}</strong>
                  </div>
                </div>

                <div className="monitor-tip">
                  <span className="tip-mark">
                    <Check size={13} />
                  </span>
                  <p>
                    {hasVirtualOutput
                      ? 'Périphérique VoxPilot détecté dans les sorties audio'
                      : 'Le pilote virtuel VoxPilot n’est pas encore inclus; choisissez une sortie disponible'}
                  </p>
                </div>
              </aside>
            </div>

            <footer className="page-footer">
              <span>Le traitement audio reste sur cet appareil</span>
              <button onClick={() => setActivePage('guide')}>
                Configurer la sortie
                <ChevronDown size={14} className="footer-chevron" />
              </button>
            </footer>
          </div>
        ) : (
          <GuidePage />
        )}
      </main>
      <audio ref={outputElementRef} className="audio-output" aria-hidden="true" />
    </div>
  )
}

interface DeviceCardProps {
  title: string
  description: string
  icon: LucideIcon
  devices: MediaDeviceInfo[]
  selected: string
  disabled: boolean
  emptyLabel: string
  onChange: (deviceId: string) => void
  onRefresh: () => void
}

function DeviceCard({
  title,
  description,
  icon: Icon,
  devices,
  selected,
  disabled,
  emptyLabel,
  onChange,
  onRefresh,
}: DeviceCardProps) {
  const hasOptions = devices.length > 0

  return (
    <div className="device-card">
      <div className="device-card-heading">
        <span className="device-icon">
          <Icon size={17} />
        </span>
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <button className="refresh-button" aria-label={`Actualiser ${title}`} onClick={onRefresh}>
          <Waves size={15} />
        </button>
      </div>
      <div className="select-wrap">
        <select
          aria-label={title}
          value={selected}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled || !hasOptions}
        >
          {!hasOptions ? <option value="">{emptyLabel}</option> : null}
          {devices.map((device, index) => (
            <option key={device.deviceId || `${device.kind}-${index}`} value={device.deviceId}>
              {device.label || `${title} ${index + 1}`}
            </option>
          ))}
        </select>
        <ChevronDown className="select-chevron" size={15} aria-hidden="true" />
      </div>
      <p className="device-footnote">
        {disabled
          ? title === 'Sortie audio'
            ? 'Gérée par les réglages audio de votre appareil'
            : 'Arrêtez le traitement pour changer de micro'
          : hasOptions
            ? `${devices.length} ${devices.length > 1 ? 'périphériques trouvés' : 'périphérique trouvé'}`
            : 'Autorisez le micro pour afficher les périphériques'}
      </p>
    </div>
  )
}

function GuidePage() {
  return (
    <div className="page-wrap guide-wrap">
      <section className="page-heading">
        <div>
          <p className="eyebrow">PILOTE AUDIO</p>
          <h1>Micro virtuel VoxPilot</h1>
          <p className="page-description">
            Une entrée système dédiée pour vos applications Windows et macOS
          </p>
        </div>
      </section>

      <div className="guide-list">
        <GuideStep
          number="01"
          title="Windows"
          device="Pilote VoxPilot"
          instructions={[
            'Le pilote audio VoxPilot n’est pas encore inclus dans cette version.',
            'Windows demande un pilote signé par Microsoft pour créer une entrée audio système.',
          ]}
        />
        <GuideStep
          number="02"
          title="macOS"
          device="Pilote VoxPilot"
          instructions={[
            'Le pilote audio VoxPilot n’est pas encore inclus dans cette version.',
            'L’extension audio devra être signée et notarisée par Apple pour être distribuée.',
          ]}
        />
      </div>

      <div className="guide-callout">
        <Radio size={17} />
        <p>
          En attendant le pilote VoxPilot, le traitement fonctionne uniquement vers une sortie
          disponible dans le système. Aucun logiciel de routage audio tiers n’est requis par
          l’application.
        </p>
      </div>
    </div>
  )
}

function GuideStep({
  number,
  title,
  device,
  instructions,
}: {
  number: string
  title: string
  device: string
  instructions: string[]
}) {
  return (
    <section className="guide-step">
      <div className="step-number">{number}</div>
      <div className="step-content">
        <div className="step-heading">
          <h2>{title}</h2>
          <span>{device}</span>
        </div>
        <ol>
          {instructions.map((instruction) => (
            <li key={instruction}>{instruction}</li>
          ))}
        </ol>
      </div>
    </section>
  )
}

export default App
