import React, { useState } from 'react';
import { X, Check, Copy, Radio, Server, RefreshCw } from 'lucide-react';
import type { AppConfig, SrtOutputMode } from '../types';
import { api } from '../api';

interface SettingsModalProps {
  config: AppConfig;
  switcherReceiveUrl: string;
  onSave: (next: AppConfig) => Promise<void>;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  config,
  switcherReceiveUrl,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<AppConfig>(() => structuredClone(config));
  const [tab, setTab] = useState<'srt' | 'mediamtx'>('srt');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(draft);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTestMediaMtx = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await api.updateConfig({ mediamtx: draft.mediamtx });
      const res = await api.getHealth();
      if (res.mediamtx.reachable) {
        setTestResult(
          `Conectado a MediaMTX ${res.mediamtx.version || ''} (${res.mediamtx.readyCount ?? 0} feeds activos / ${res.mediamtx.pathCount ?? 0} paths)`
        );
      } else {
        setTestResult(`Sin respuesta: ${res.mediamtx.error || 'Verifica puertos 9997 / 9996'}`);
      }
    } catch (err) {
      setTestResult(`Error: ${(err as Error).message}`);
    } finally {
      setTesting(false);
    }
  };

  const copyUrl = () => {
    navigator.clipboard?.writeText(switcherReceiveUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const updateSrt = <K extends keyof AppConfig['srtOutput']>(key: K, value: AppConfig['srtOutput'][K]) => {
    setDraft((prev) => ({
      ...prev,
      srtOutput: { ...prev.srtOutput, [key]: value },
    }));
  };

  const updateMtx = <K extends keyof AppConfig['mediamtx']>(key: K, value: AppConfig['mediamtx'][K]) => {
    setDraft((prev) => ({
      ...prev,
      mediamtx: { ...prev.mediamtx, [key]: value },
    }));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <h2>Configuración de Ingeniería Broadcast</h2>
            <p>Enlace SRT continuo al switcher y conexión con servidor MediaMTX</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <X size={18} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab ${tab === 'srt' ? 'active' : ''}`}
            onClick={() => setTab('srt')}
          >
            <Radio size={15} />
            Salida SRT hacia Switcher
          </button>
          <button
            type="button"
            className={`modal-tab ${tab === 'mediamtx' ? 'active' : ''}`}
            onClick={() => setTab('mediamtx')}
          >
            <Server size={15} />
            Servidor MediaMTX (Feeds & Grabación)
          </button>
        </div>

        <div className="modal-body">
          {tab === 'srt' ? (
            <div className="form-stack">
              <div className="srt-mode-cards">
                {(
                  [
                    {
                      id: 'listener',
                      title: 'SRT Listener (Recomendado LAN)',
                      desc: 'Esta app escucha en un puerto SRT; vMix, OBS, TriCaster o decodificador SRT se conecta como Caller.',
                    },
                    {
                      id: 'caller',
                      title: 'SRT Caller (Push directo al Switcher)',
                      desc: 'Envía el stream MPEG-TS/SRT directo a la IP y puerto Listener del switcher de video.',
                    },
                    {
                      id: 'mediamtx',
                      title: 'Publicar SRT en MediaMTX',
                      desc: 'Publica en el path replay_pgm de MediaMTX para que múltiples switchers lean vía SRT/WebRTC/RTSP.',
                    },
                  ] as Array<{ id: SrtOutputMode; title: string; desc: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`mode-card ${draft.srtOutput.mode === opt.id ? 'selected' : ''}`}
                    onClick={() => updateSrt('mode', opt.id)}
                  >
                    <div className="mode-card-title">{opt.title}</div>
                    <div className="mode-card-desc">{opt.desc}</div>
                  </button>
                ))}
              </div>

              <div className="form-grid-3">
                {draft.srtOutput.mode === 'caller' && (
                  <label className="field">
                    <span>IP / Host del Switcher</span>
                    <input
                      type="text"
                      value={draft.srtOutput.host}
                      onChange={(e) => updateSrt('host', e.target.value)}
                      placeholder="192.168.1.50"
                    />
                  </label>
                )}
                {draft.srtOutput.mode !== 'mediamtx' && (
                  <label className="field">
                    <span>Puerto SRT (UDP)</span>
                    <input
                      type="number"
                      value={draft.srtOutput.port}
                      onChange={(e) => updateSrt('port', Number(e.target.value))}
                    />
                  </label>
                )}
                <label className="field">
                  <span>Latencia SRT (ms)</span>
                  <input
                    type="number"
                    min={20}
                    max={2000}
                    step={20}
                    value={draft.srtOutput.latencyMs}
                    onChange={(e) => updateSrt('latencyMs', Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span>MTU / pkt_size</span>
                  <input
                    type="number"
                    value={draft.srtOutput.pktSize}
                    onChange={(e) => updateSrt('pktSize', Number(e.target.value))}
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field">
                  <span>StreamID (opcional)</span>
                  <input
                    type="text"
                    value={draft.srtOutput.streamId}
                    onChange={(e) => updateSrt('streamId', e.target.value)}
                    placeholder="#!::r=replay_pgm,m=publish"
                  />
                </label>
                <label className="field">
                  <span>Passphrase AES-128 (opcional, mín. 10 car.)</span>
                  <input
                    type="password"
                    value={draft.srtOutput.passphrase}
                    onChange={(e) => updateSrt('passphrase', e.target.value)}
                    placeholder="Vacío = sin cifrado"
                  />
                </label>
              </div>

              <div className="form-section-label">Perfil de Video MPEG-TS & Gráficos PGM</div>
              <div className="form-grid-4">
                <label className="field">
                  <span>Resolución</span>
                  <select
                    value={`${draft.srtOutput.width}x${draft.srtOutput.height}`}
                    onChange={(e) => {
                      const [w, h] = e.target.value.split('x').map(Number);
                      updateSrt('width', w);
                      updateSrt('height', h);
                    }}
                  >
                    <option value="1280x720">1280×720 (720p)</option>
                    <option value="1920x1080">1920×1080 (1080p)</option>
                  </select>
                </label>
                <label className="field">
                  <span>FPS</span>
                  <select
                    value={draft.srtOutput.fps}
                    onChange={(e) => updateSrt('fps', Number(e.target.value))}
                  >
                    <option value={25}>25 fps (PAL)</option>
                    <option value={30}>30 fps</option>
                    <option value={50}>50 fps (PAL 50p)</option>
                    <option value={60}>60 fps (Sport 60p)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Bitrate (kbps)</span>
                  <input
                    type="number"
                    min={1500}
                    max={25000}
                    step={500}
                    value={draft.srtOutput.bitrateKbps}
                    onChange={(e) => updateSrt('bitrateKbps', Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span>Encoder H.264</span>
                  <select
                    value={draft.srtOutput.encoder}
                    onChange={(e) => updateSrt('encoder', e.target.value as AppConfig['srtOutput']['encoder'])}
                  >
                    <option value="libx264">CPU · libx264 (zerolatency)</option>
                    <option value="h264_nvenc">GPU · NVIDIA NVENC</option>
                    <option value="h264_vaapi">GPU · Intel/AMD VAAPI</option>
                  </select>
                </label>
              </div>

              <div className="form-grid-3">
                <label className="field">
                  <span>Señal en Standby</span>
                  <select
                    value={draft.srtOutput.standbyMode}
                    onChange={(e) =>
                      updateSrt('standbyMode', e.target.value as AppConfig['srtOutput']['standbyMode'])
                    }
                  >
                    <option value="slate">Slate Broadcast REPLAY·MTX</option>
                    <option value="bars">Barras de Color SMPTE</option>
                    <option value="black">Negro Limpio (Black)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Al finalizar el clip</span>
                  <select
                    value={draft.srtOutput.autoEndBehavior}
                    onChange={(e) =>
                      updateSrt('autoEndBehavior', e.target.value as AppConfig['srtOutput']['autoEndBehavior'])
                    }
                  >
                    <option value="freeze">Congelar último cuadro (Hold)</option>
                    <option value="standby">Volver a Standby</option>
                    <option value="loop">Repetir en bucle (Loop)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Texto Bug "REPLAY" en SRT</span>
                  <input
                    type="text"
                    value={draft.srtOutput.overlayLabel}
                    onChange={(e) => updateSrt('overlayLabel', e.target.value)}
                    placeholder="REPLAY"
                  />
                </label>
              </div>

              <div className="switcher-copy-box">
                <div>
                  <span className="copy-box-label">URL para configurar en el Switcher (vMix / OBS / ATEM / SRT RX)</span>
                  <code className="mono">{switcherReceiveUrl}</code>
                </div>
                <button type="button" className="btn btn-secondary" onClick={copyUrl}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? 'Copiado' : 'Copiar'}
                </button>
              </div>
            </div>
          ) : (
            <div className="form-stack">
              <div className="form-grid-2">
                <label className="field">
                  <span>Modo de Fuente</span>
                  <select
                    value={draft.mode}
                    onChange={(e) => setDraft((p) => ({ ...p, mode: e.target.value as AppConfig['mode'] }))}
                  >
                    <option value="demo">Modo Demo Multicámara (4 ángulos sincronizados)</option>
                    <option value="mediamtx">Servidor MediaMTX Real (Live + Playback API)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Path de publicación Replay en MediaMTX</span>
                  <input
                    type="text"
                    value={draft.mediamtx.replayPublishPath}
                    onChange={(e) => updateMtx('replayPublishPath', e.target.value)}
                    placeholder="replay_pgm"
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field">
                  <span>Control API URL (:9997)</span>
                  <input
                    type="text"
                    value={draft.mediamtx.controlApiUrl}
                    onChange={(e) => updateMtx('controlApiUrl', e.target.value)}
                    placeholder="http://127.0.0.1:9997"
                  />
                </label>
                <label className="field">
                  <span>Playback Server URL (:9996)</span>
                  <input
                    type="text"
                    value={draft.mediamtx.playbackUrl}
                    onChange={(e) => updateMtx('playbackUrl', e.target.value)}
                    placeholder="http://127.0.0.1:9996"
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field">
                  <span>WebRTC / WHEP Base URL (:8889)</span>
                  <input
                    type="text"
                    value={draft.mediamtx.webrtcUrl}
                    onChange={(e) => updateMtx('webrtcUrl', e.target.value)}
                    placeholder="http://127.0.0.1:8889"
                  />
                </label>
                <label className="field">
                  <span>HLS Base URL (:8888)</span>
                  <input
                    type="text"
                    value={draft.mediamtx.hlsUrl}
                    onChange={(e) => updateMtx('hlsUrl', e.target.value)}
                    placeholder="http://127.0.0.1:8888"
                  />
                </label>
              </div>

              <div className="form-grid-4">
                <label className="field">
                  <span>MediaMTX SRT Host</span>
                  <input
                    type="text"
                    value={draft.mediamtx.srtHost}
                    onChange={(e) => updateMtx('srtHost', e.target.value)}
                    placeholder="127.0.0.1"
                  />
                </label>
                <label className="field">
                  <span>MediaMTX SRT Port</span>
                  <input
                    type="number"
                    value={draft.mediamtx.srtPort}
                    onChange={(e) => updateMtx('srtPort', Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span>Usuario (opcional)</span>
                  <input
                    type="text"
                    value={draft.mediamtx.username}
                    onChange={(e) => updateMtx('username', e.target.value)}
                    placeholder="admin"
                  />
                </label>
                <label className="field">
                  <span>Contraseña (opcional)</span>
                  <input
                    type="password"
                    value={draft.mediamtx.password}
                    onChange={(e) => updateMtx('password', e.target.value)}
                    placeholder="••••••"
                  />
                </label>
              </div>

              <label className="field">
                <span>Storage S3 URL (opcional · preparado para archivo de grabaciones)</span>
                <input
                  type="text"
                  value={draft.storage?.s3Url || ''}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      storage: { ...(prev.storage || { s3Url: '' }), s3Url: e.target.value },
                    }))
                  }
                  placeholder="s3://tu-bucket-replay/eventos (vacío = grabación en disco local)"
                />
              </label>

              <div className="test-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleTestMediaMtx}
                  disabled={testing}
                >
                  <RefreshCw size={14} className={testing ? 'spin' : ''} />
                  {testing ? 'Verificando MediaMTX...' : 'Probar conexión MediaMTX'}
                </button>
                {testResult && <span className="test-result mono">{testResult}</span>}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            id="btn-save-settings"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? 'Aplicando...' : 'Guardar y Aplicar'}
          </button>
        </div>
      </div>
    </div>
  );
};
