import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const DEMO_DIR = path.join(DATA_DIR, 'demo');
export const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
export const CACHE_DIR = '/tmp/replay-mtx-cache';
const STATE_FILE = path.join(DATA_DIR, 'state.json');

for (const dir of [DATA_DIR, DEMO_DIR, EXPORTS_DIR, CACHE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const DEFAULT_DEMO_CAMERAS = [
  {
    id: 'cam1_principal',
    name: 'cam1_principal',
    label: 'CAM 1 · PLANO GENERAL',
    shortLabel: 'CAM 1',
    position: 'Tribuna Central',
    color: '#0ea5e9',
    ready: true,
    recording: true,
    sourceType: 'demo-srt',
    tracks: ['H264 1280x720@30', 'AAC 48kHz Stereo'],
  },
  {
    id: 'cam2_porteria_izq',
    name: 'cam2_porteria_izq',
    label: 'CAM 2 · PORTERÍA IZQ',
    shortLabel: 'CAM 2',
    position: 'Arco Norte',
    color: '#10b981',
    ready: true,
    recording: true,
    sourceType: 'demo-srt',
    tracks: ['H264 1280x720@30', 'AAC 48kHz Stereo'],
  },
  {
    id: 'cam3_porteria_der',
    name: 'cam3_porteria_der',
    label: 'CAM 3 · PORTERÍA DER',
    shortLabel: 'CAM 3',
    position: 'Arco Sur',
    color: '#f59e0b',
    ready: true,
    recording: true,
    sourceType: 'demo-srt',
    tracks: ['H264 1280x720@30', 'AAC 48kHz Stereo'],
  },
  {
    id: 'cam4_tactica',
    name: 'cam4_tactica',
    label: 'CAM 4 · TÁCTICA ALTA',
    shortLabel: 'CAM 4',
    position: 'SkyCam 18m',
    color: '#ef4444',
    ready: true,
    recording: true,
    sourceType: 'demo-srt',
    tracks: ['H264 1280x720@30', 'AAC 48kHz Stereo'],
  },
];

export const DEFAULT_CONFIG = {
  mode: process.env.REPLAY_DEFAULT_MODE === 'mediamtx' ? 'mediamtx' : 'demo', // 'demo' | 'mediamtx'
  mediamtx: {
    controlApiUrl: process.env.MEDIAMTX_CONTROL_URL || 'http://127.0.0.1:9997',
    playbackUrl: process.env.MEDIAMTX_PLAYBACK_URL || 'http://127.0.0.1:9996',
    webrtcUrl: process.env.MEDIAMTX_WEBRTC_URL || 'http://127.0.0.1:8889',
    hlsUrl: process.env.MEDIAMTX_HLS_URL || 'http://127.0.0.1:8888',
    srtHost: process.env.MEDIAMTX_SRT_HOST || '127.0.0.1',
    srtPort: Number(process.env.MEDIAMTX_SRT_PORT || 8890),
    username: process.env.MEDIAMTX_USERNAME || '',
    password: process.env.MEDIAMTX_PASSWORD || '',
    replayPublishPath: process.env.MEDIAMTX_REPLAY_PATH || 'replay_pgm',
  },
  storage: {
    s3Url: process.env.REPLAY_S3_URL || '',
  },
  srtOutput: {
    mode: 'listener', // 'listener' | 'caller' | 'mediamtx'
    host: '127.0.0.1',
    port: 9000,
    latencyMs: 120,
    pktSize: 1316,
    passphrase: '',
    streamId: '',
    width: 1280,
    height: 720,
    fps: 30,
    bitrateKbps: 6000,
    encoder: 'libx264', // 'libx264' | 'h264_nvenc' | 'h264_vaapi'
    standbyMode: 'slate', // 'slate' | 'bars' | 'black'
    overlayEnabled: true,
    overlayLabel: 'REPLAY',
    autoEndBehavior: 'freeze', // 'freeze' | 'standby' | 'loop'
  },
};

export const DEFAULT_DEMO_CLIPS = [
  {
    id: 'clip-demo-gol',
    code: '101A',
    title: 'GOL 1-0 · Remate cruzado al ángulo',
    tag: 'GOL',
    sourceMode: 'demo',
    cameraId: 'cam1_principal',
    angles: ['cam1_principal', 'cam2_porteria_izq', 'cam3_porteria_der', 'cam4_tactica'],
    inSec: 9.5,
    outSec: 17.5,
    durationSec: 8.0,
    defaultSpeed: 0.5,
    startIso: null,
    createdAt: new Date(Date.now() - 180000).toISOString(),
  },
  {
    id: 'clip-demo-atajada',
    code: '102A',
    title: 'ATAJADA · Vuelo bajo los tres palos',
    tag: 'ATAJADA',
    sourceMode: 'demo',
    cameraId: 'cam3_porteria_der',
    angles: ['cam1_principal', 'cam2_porteria_izq', 'cam3_porteria_der', 'cam4_tactica'],
    inSec: 11.0,
    outSec: 16.5,
    durationSec: 5.5,
    defaultSpeed: 0.25,
    startIso: null,
    createdAt: new Date(Date.now() - 120000).toISOString(),
  },
  {
    id: 'clip-demo-construccion',
    code: '103A',
    title: 'TÁCTICA · Salida desde fondo y pase filtrado',
    tag: 'HIGHLIGHT',
    sourceMode: 'demo',
    cameraId: 'cam4_tactica',
    angles: ['cam1_principal', 'cam2_porteria_izq', 'cam3_porteria_der', 'cam4_tactica'],
    inSec: 2.0,
    outSec: 11.0,
    durationSec: 9.0,
    defaultSpeed: 0.75,
    startIso: null,
    createdAt: new Date(Date.now() - 60000).toISOString(),
  },
];

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object') return structuredClone(base);
  const result = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      base[key] &&
      typeof base[key] === 'object' &&
      !Array.isArray(base[key])
    ) {
      result[key] = deepMerge(base[key], val);
    } else if (val !== undefined) {
      result[key] = val;
    }
  }
  return result;
}

class ConfigStore {
  constructor() {
    this.state = {
      config: structuredClone(DEFAULT_CONFIG),
      clips: structuredClone(DEFAULT_DEMO_CLIPS),
      playlist: ['clip-demo-construccion', 'clip-demo-gol', 'clip-demo-atajada'],
      nextClipNumber: 104,
    };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        this.state.config = deepMerge(DEFAULT_CONFIG, raw.config);
        if (Array.isArray(raw.clips)) this.state.clips = raw.clips;
        if (Array.isArray(raw.playlist)) this.state.playlist = raw.playlist;
        if (typeof raw.nextClipNumber === 'number') this.state.nextClipNumber = raw.nextClipNumber;
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[ConfigStore] Failed to read state.json, using defaults:', err.message);
    }
  }

  save() {
    try {
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      console.error('[ConfigStore] Failed to persist state.json:', err.message);
    }
  }

  getConfig() {
    return structuredClone(this.state.config);
  }

  updateConfig(patch) {
    this.state.config = deepMerge(this.state.config, patch);
    this.save();
    return this.getConfig();
  }

  getClips() {
    return structuredClone(this.state.clips);
  }

  getClipById(id) {
    return this.state.clips.find((c) => c.id === id) || null;
  }

  addClip(clipInput) {
    const codeNum = this.state.nextClipNumber++;
    const clip = {
      id: clipInput.id || `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: clipInput.code || `${codeNum}A`,
      title: clipInput.title || `Jugada ${codeNum}`,
      tag: clipInput.tag || 'HIGHLIGHT',
      sourceMode: clipInput.sourceMode || this.state.config.mode,
      cameraId: clipInput.cameraId,
      angles: Array.isArray(clipInput.angles) && clipInput.angles.length > 0
        ? clipInput.angles
        : [clipInput.cameraId],
      inSec: Number(clipInput.inSec ?? 0),
      outSec: Number(clipInput.outSec ?? 8),
      durationSec: Number(
        clipInput.durationSec ?? Math.max(1, Number(clipInput.outSec ?? 8) - Number(clipInput.inSec ?? 0))
      ),
      defaultSpeed: Number(clipInput.defaultSpeed ?? 0.5),
      startIso: clipInput.startIso || null,
      createdAt: new Date().toISOString(),
    };
    this.state.clips.unshift(clip);
    this.save();
    return clip;
  }

  updateClip(id, patch) {
    const idx = this.state.clips.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.state.clips[idx] = { ...this.state.clips[idx], ...patch, id };
    this.save();
    return this.state.clips[idx];
  }

  deleteClip(id) {
    const before = this.state.clips.length;
    this.state.clips = this.state.clips.filter((c) => c.id !== id);
    this.state.playlist = this.state.playlist.filter((cid) => cid !== id);
    if (this.state.clips.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getPlaylist() {
    return [...this.state.playlist];
  }

  setPlaylist(ids) {
    const validSet = new Set(this.state.clips.map((c) => c.id));
    this.state.playlist = ids.filter((id) => validSet.has(id));
    this.save();
    return this.getPlaylist();
  }
}

export const configStore = new ConfigStore();
