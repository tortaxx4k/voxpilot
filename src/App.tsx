import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  AudioLines,
  Cable,
  Check,
  ChevronDown,
  CircleHelp,
  Headphones,
  Mic,
  Play,
  Radio,
  SlidersHorizontal,
  Square,
  Trash2,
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

interface VirtualMicDevice {
  name: string
  sinkName: string
  sourceName: string
  sinkLabel: string
  sourceLabel: string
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

function isValidVirtualMicName(name: string): boolean {
  const characters = Array.from(name.trim())
  return (
    characters.length > 0 &&
    characters.length <= 48 &&
    characters.every((character) => /^[\p{L}\p{N} ._-]$/u.test(character))
  )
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
  const [virtualMicName, setVirtualMicName] = useState(
    () => localStorage.getItem('voxpilot.virtualMicName') ?? 'VoxPilot',
  )
  const [createdVirtualMic, setCreatedVirtualMic] = useState<VirtualMicDevice | null>(null)
  const [virtualMicBusy, setVirtualMicBusy] = useState(false)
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
  const isAndroid = userAgent.includes('android')
  const isWindows = userAgent.includes('windows')
  const isMacOS = userAgent.includes('macintosh') || userAgent.includes('mac os')
  const isLinux = userAgent.includes('linux') && !isAndroid
  const isTauriApp = '__TAURI_INTERNALS__' in window
  const canCreateVirtualMic = isTauriApp && isLinux
  const activePreset = presets.find((preset) => preset.id === selectedPreset) ?? presets[0]
  const hasVirtualOutput = outputDevices.some((device) =>
    /cable|blackhole|loopback|pipewire|virtual|vb-audio|voxpilot/i.test(device.label),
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
          /cable|blackhole|loopback|pipewire|virtual|vb-audio|voxpilot/i.test(device.label),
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

  const createVirtualMicrophone = async () => {
    if (!canCreateVirtualMic || running || starting) return
    setVirtualMicBusy(true)
    setError('')
    setNotice('')

    try {
      const device = await invoke<VirtualMicDevice>('create_virtual_microphone', {
        name: virtualMicName,
      })
      setCreatedVirtualMic(device)
      const devices = await refreshDevices()
      const sink = devices?.outputs.find(
        (output) => output.label === device.sinkLabel,
      )

      if (sink && canSelectOutput) {
        await changeOutput(sink.deviceId)
      } else if (!canSelectOutput) {
        setNotice(
          `Le micro « ${device.sourceLabel} » est créé. Dans le contrôle audio de Linux, routez la sortie de VoxPilot vers « ${device.sinkLabel} ».`,
        )
      } else if (!sink) {
        setNotice(
          `Le micro « ${device.sourceLabel} » est créé. Actualisez la liste des sorties si « ${device.sinkLabel} » n’apparaît pas encore.`,
        )
      }
    } catch (deviceError) {
      setError(
        `Création du micro virtuel impossible : ${
          deviceError instanceof Error ? deviceError.message : String(deviceError)
        }`,
      )
    } finally {
      setVirtualMicBusy(false)
    }
  }

  const removeVirtualMicrophone = async () => {
    if (!createdVirtualMic || running || starting) return
    setVirtualMicBusy(true)
    setError('')
    setNotice('')

    try {
      await invoke('remove_virtual_microphone')
      setCreatedVirtualMic(null)
      await refreshDevices()
    } catch (deviceError) {
      setError(
        `Suppression du micro virtuel impossible : ${
          deviceError instanceof Error ? deviceError.message : String(deviceError)
        }`,
      )
    } finally {
      setVirtualMicBusy(false)
    }
  }

  useEffect(() => {
    localStorage.setItem('voxpilot.preset', selectedPreset)
    localStorage.setItem('voxpilot.input', selectedInput)
    localStorage.setItem('voxpilot.output', selectedOutput)
    localStorage.setItem('voxpilot.volume', String(volume))
    localStorage.setItem('voxpilot.virtualMicName', virtualMicName)
  }, [selectedInput, selectedOutput, selectedPreset, virtualMicName, volume])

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
          <div className={`session-status ${running ? 'is-live' : ''}`}>
            <span className="status-dot" />
            {running ? 'En direct' : 'Hors ligne'}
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
                    title="Sortie virtuelle"
                    description="Vers votre application de chat"
                    icon={Headphones}
                    devices={outputDevices}
                    selected={selectedOutput}
                    disabled={!canSelectOutput || isAndroid || starting}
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
                      <Cable size={17} />
                    </span>
                    <div>
                      <h2>Micro virtuel</h2>
                      <p>
                        {createdVirtualMic
                          ? `Source disponible : ${createdVirtualMic.sourceLabel}`
                          : 'Expose la voix traitée comme entrée micro pour les autres applications'}
                      </p>
                    </div>
                    <span className={`virtual-mic-status ${createdVirtualMic ? 'is-ready' : ''}`}>
                      {createdVirtualMic ? 'Créé' : canCreateVirtualMic ? 'Linux' : 'Pilote requis'}
                    </span>
                  </div>

                  {canCreateVirtualMic ? (
                    <>
                      <label className="virtual-mic-name">
                        <span>Nom du périphérique</span>
                        <input
                          value={virtualMicName}
                          maxLength={48}
                          onChange={(event) => setVirtualMicName(event.target.value)}
                          placeholder="VoxPilot"
                          title="1 à 48 lettres, chiffres, espaces, points, tirets ou soulignés"
                          disabled={virtualMicBusy || running || starting}
                        />
                      </label>
                      <div className="virtual-mic-actions">
                        <button
                          className="virtual-mic-create"
                          onClick={() => void createVirtualMicrophone()}
                          disabled={
                            virtualMicBusy ||
                            running ||
                            starting ||
                            !isValidVirtualMicName(virtualMicName)
                          }
                        >
                          <Cable size={15} />
                          {virtualMicBusy
                            ? 'Configuration…'
                            : createdVirtualMic
                              ? 'Recréer le périphérique'
                              : 'Créer le micro virtuel'}
                        </button>
                        {createdVirtualMic ? (
                          <button
                            className="virtual-mic-remove"
                            onClick={() => void removeVirtualMicrophone()}
                            disabled={virtualMicBusy || running || starting}
                          >
                            <Trash2 size={15} />
                            Supprimer
                          </button>
                        ) : null}
                      </div>
                      <p className="virtual-mic-note">
                        Nécessite PipeWire-Pulse ou PulseAudio. Sélectionnez ensuite «{' '}
                        {createdVirtualMic?.sourceLabel ?? `VoxPilot - ${virtualMicName}`} » comme
                        micro dans votre application.
                      </p>
                    </>
                  ) : (
                    <p className="virtual-mic-note">
                      {isAndroid
                        ? 'Android ne permet pas aux applications ordinaires de créer une entrée micro virtuelle.'
                        : isWindows
                          ? 'Windows exige un pilote audio virtuel signé. Son nom se configure dans les réglages du pilote.'
                          : isMacOS
                            ? 'macOS exige un pilote audio virtuel signé. Son nom se configure dans le pilote ou Audio MIDI Setup.'
                            : isLinux
                              ? 'La création est disponible dans la version de bureau VoxPilot, avec PipeWire-Pulse ou PulseAudio.'
                              : 'La création d’un périphérique virtuel dépend d’un pilote audio pris en charge par le système.'}
                    </p>
                  )}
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
                      ? 'Sortie virtuelle prête à être sélectionnée dans votre application'
                      : 'Installez un câble audio virtuel pour transmettre la voix à une autre application'}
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
          <GuidePage isAndroid={isAndroid} isLinux={isLinux} />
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
          ? title === 'Sortie virtuelle'
            ? 'Gérée par les réglages audio de votre appareil'
            : 'Arrêtez le traitement pour changer de micro'
          : hasOptions
            ? `${devices.length} ${devices.length > 1 ? 'périphériques trouvés' : 'périphérique trouvé'}`
            : 'Autorisez le micro pour afficher les périphériques'}
      </p>
    </div>
  )
}

function GuidePage({ isAndroid, isLinux }: { isAndroid: boolean; isLinux: boolean }) {
  return (
    <div className="page-wrap guide-wrap">
      <section className="page-heading">
        <div>
          <p className="eyebrow">AIDE AUDIO</p>
          <h1>Connecter le micro virtuel</h1>
          <p className="page-description">
            Le périphérique virtuel relie VoxPilot au micro de vos applications
          </p>
        </div>
      </section>

      {isAndroid ? (
        <div className="android-note">
          <div className="guide-icon">
            <Headphones size={19} />
          </div>
          <div>
            <h2>Écoute sur Android</h2>
            <p>
              Android permet de traiter et d’écouter la voix dans VoxPilot. Le système ne permet
              pas à une application ordinaire de présenter sa sortie comme micro d’entrée pour
              les autres applications.
            </p>
          </div>
        </div>
      ) : null}

      <div className="guide-list">
        <GuideStep
          number="01"
          title="Windows"
          device="VB-CABLE"
          instructions={[
            'Installez VB-CABLE depuis vb-audio.com et redémarrez VoxPilot',
            'Choisissez CABLE Input comme sortie virtuelle',
            'Dans Discord ou votre logiciel, sélectionnez CABLE Output comme micro',
          ]}
        />
        <GuideStep
          number="02"
          title="macOS"
          device="BlackHole"
          instructions={[
            'Installez BlackHole 2ch depuis existential.audio/blackhole',
            'Sélectionnez BlackHole 2ch comme sortie dans VoxPilot',
            'Choisissez BlackHole 2ch comme entrée micro dans votre application',
          ]}
        />
        <GuideStep
          number="03"
          title="Linux"
          device="PipeWire ou PulseAudio"
          instructions={
            isLinux
              ? [
                  'Dans le Studio, entrez le nom souhaité et créez le micro virtuel',
                  'Sélectionnez la sortie VoxPilot créée, si la sélection de sortie est prise en charge',
                  'Dans votre application, choisissez la source « VoxPilot - nom choisi » comme micro',
                ]
              : [
                  'Installez ou activez PipeWire-Pulse ou PulseAudio',
                  'Créez un périphérique virtuel dans le Studio VoxPilot',
                  'Choisissez sa source de moniteur comme micro dans votre application',
                ]
          }
        />
        <GuideStep
          number="04"
          title="Android"
          device="Écoute locale"
          instructions={[
            'Autorisez VoxPilot à accéder au micro',
            'Démarrez le traitement pour écouter la voix transformée',
            'Le routage vers le micro d’une autre application n’est pas pris en charge par Android',
          ]}
        />
      </div>

      <div className="guide-callout">
        <Radio size={17} />
        <p>
          Sous Linux, VoxPilot crée un sink et sa source de moniteur via pactl, puis les supprime à
          la fermeture. Windows et macOS nécessitent toujours un pilote audio signé. Android ne
          permet pas ce routage entre applications.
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
