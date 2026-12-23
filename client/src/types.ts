export type AppMode = 'demo' | 'mediamtx';
export type SrtOutputMode = 'listener' | 'caller' | 'mediamtx';
export type AutoEndBehavior = 'freeze' | 'standby' | 'loop';
export type StandbyMode = 'slate' | 'bars' | 'black';

export interface MediaMtxConfig {
  controlApiUrl: string;
  playbackUrl: string;
  webrtcUrl: string;
  hlsUrl: string;
  srtHost: string;
  srtPort: number;
  username: string;
  password: string;
  replayPublishPath: string;
}

export interface SrtOutputConfig {
  mode: SrtOutputMode;
  host: string;
  port: number;
  latencyMs: number;
  pktSize: number;
  passphrase: string;
  streamId: string;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  encoder: 'libx264' | 'h264_nvenc' | 'h264_vaapi';
  standbyMode: StandbyMode;
  overlayEnabled: boolean;
  overlayLabel: string;
  autoEndBehavior: AutoEndBehavior;
}

export interface AppConfig {
  mode: AppMode;
  mediamtx: MediaMtxConfig;
  srtOutput: SrtOutputConfig;
  storage?: {
    s3Url: string;
  };
}

export interface CameraFeed {
  id: string;
  name: string;
  label: string;
  shortLabel: string;
  position: string;
  color: string;
  ready: boolean;
  recording: boolean;
  sourceType: string;
  tracks: string[];
  bytesReceived?: number;
  readersCount?: number;
  demoVideoUrl?: string;
  whepUrl?: string;
  hlsUrl?: string;
}

export type ClipTag = 'GOL' | 'FALTA' | 'ATAJADA' | 'TARJETA' | 'VAR' | 'HIGHLIGHT';

export interface ReplayClip {
  id: string;
  code: string;
  title: string;
  tag: ClipTag;
  sourceMode: AppMode;
  cameraId: string;
  angles: string[];
  inSec: number;
  outSec: number;
  durationSec: number;
  defaultSpeed: number;
  startIso: string | null;
  createdAt: string;
}

export interface PlayoutState {
  srtRunning: boolean;
  srtStatus: 'offline' | 'starting' | 'listening' | 'connecting' | 'streaming' | 'error';
  srtError: string | null;
  srtMode: SrtOutputMode;
  srtTargetDisplay: string;
  switcherReceiveUrl: string;
  uptimeSec: number;
  encoder: {
    width: number;
    height: number;
    fps: number;
    targetBitrateKbps: number;
    actualFps: number;
    actualBitrateKbps: number;
    framesSent: number;
    codec: string;
  };
  pgm: {
    state: 'standby' | 'loading' | 'playing' | 'frozen';
    activeClip: ReplayClip | null;
    cameraId: string | null;
    frameIndex: number;
    totalFrames: number;
    currentTimeSec: number;
    durationSec: number;
    speed: number;
    loop: boolean;
    autoEndBehavior: AutoEndBehavior;
    overlayEnabled: boolean;
    overlayLabel: string;
    decodingDone: boolean;
  };
  playlist: {
    active: boolean;
    index: number;
    total: number;
    currentClipId: string | null;
  };
}

export interface EngineLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface RecordingSpan {
  start: string;
  duration: number;
  url?: string;
}
