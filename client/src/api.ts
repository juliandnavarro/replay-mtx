import type { AppConfig, CameraFeed, PlayoutState, ReplayClip, RecordingSpan } from './types';

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getHealth: () =>
    apiJson<{
      ok: boolean;
      mode: string;
      demoReady: boolean;
      mediamtx: { reachable: boolean; version?: string; pathCount?: number; readyCount?: number; error?: string };
      playout: PlayoutState;
    }>('/api/health'),

  getConfig: () => apiJson<{ config: AppConfig; srtUrls: { ffmpegUrl: string; switcherUrl: string; displayTarget: string } }>('/api/config'),

  updateConfig: (patch: Partial<AppConfig>) =>
    apiJson<{ config: AppConfig; srtUrls: { ffmpegUrl: string; switcherUrl: string; displayTarget: string }; playout: PlayoutState }>(
      '/api/config',
      { method: 'PUT', body: JSON.stringify(patch) }
    ),

  getCameras: () =>
    apiJson<{
      mode: 'demo' | 'mediamtx';
      demoReady?: boolean;
      demoDurationSec?: number;
      cameras: CameraFeed[];
      error?: string;
    }>('/api/cameras'),

  toggleCameraRecord: (pathName: string, record: boolean) =>
    apiJson<{ ok: boolean }>(`/api/cameras/${encodeURIComponent(pathName)}/record`, {
      method: 'POST',
      body: JSON.stringify({ record }),
    }),

  getRecordings: () =>
    apiJson<{
      mode: string;
      items: Array<{ name: string; segments: Array<{ start: string; duration?: number }> }>;
      error?: string;
    }>('/api/mediamtx/recordings'),

  getRecordingSpans: (pathName: string, startIso?: string, endIso?: string) => {
    const params = new URLSearchParams({ path: pathName });
    if (startIso) params.set('start', startIso);
    if (endIso) params.set('end', endIso);
    return apiJson<RecordingSpan[]>(`/api/mediamtx/playback/list?${params.toString()}`);
  },

  buildPlaybackMediaUrl: (pathName: string, startIso: string, durationSec: number) => {
    const params = new URLSearchParams({
      path: pathName,
      start: startIso,
      duration: String(Math.max(1, Math.round(durationSec * 100) / 100)),
      format: 'mp4',
    });
    return `/api/mediamtx/playback/get?${params.toString()}`;
  },

  getClips: () => apiJson<{ clips: ReplayClip[]; playlist: string[] }>('/api/clips'),

  createClip: (clip: Partial<ReplayClip>) =>
    apiJson<ReplayClip>('/api/clips', { method: 'POST', body: JSON.stringify(clip) }),

  updateClip: (id: string, patch: Partial<ReplayClip>) =>
    apiJson<ReplayClip>(`/api/clips/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  deleteClip: (id: string) =>
    apiJson<{ ok: boolean }>(`/api/clips/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  setPlaylist: (clipIds: string[]) =>
    apiJson<{ playlist: string[] }>('/api/playlist', { method: 'PUT', body: JSON.stringify({ clipIds }) }),

  exportClip: async (id: string, body: { cameraId?: string; speed?: number; burnOverlay?: boolean }) => {
    const res = await fetch(`/api/clips/${encodeURIComponent(id)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^"]+)"?/);
    const filename = match ? match[1] : `replay_${id}.mp4`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },

  startSrt: () => apiJson<PlayoutState>('/api/playout/srt/start', { method: 'POST' }),
  stopSrt: () => apiJson<PlayoutState>('/api/playout/srt/stop', { method: 'POST' }),

  takeToAir: (payload: {
    clipId?: string;
    clip?: ReplayClip;
    cameraId?: string;
    speed?: number;
    loop?: boolean;
    startOffsetSec?: number;
  }) => apiJson<PlayoutState>('/api/playout/take', { method: 'POST', body: JSON.stringify(payload) }),

  switchPgmAngle: (cameraId: string) =>
    apiJson<PlayoutState>('/api/playout/angle', { method: 'POST', body: JSON.stringify({ cameraId }) }),

  setPgmSpeed: (speed: number) =>
    apiJson<PlayoutState>('/api/playout/speed', { method: 'POST', body: JSON.stringify({ speed }) }),

  togglePgmPause: () => apiJson<PlayoutState>('/api/playout/pause', { method: 'POST' }),

  stepPgmFrame: (delta: number) =>
    apiJson<PlayoutState>('/api/playout/step', { method: 'POST', body: JSON.stringify({ delta }) }),

  seekPgm: (seconds: number) =>
    apiJson<PlayoutState>('/api/playout/seek', { method: 'POST', body: JSON.stringify({ seconds }) }),

  setPlayoutOptions: (opts: {
    loop?: boolean;
    autoEndBehavior?: string;
    overlayEnabled?: boolean;
    overlayLabel?: string;
  }) => apiJson<PlayoutState>('/api/playout/options', { method: 'POST', body: JSON.stringify(opts) }),

  ejectPgm: () => apiJson<PlayoutState>('/api/playout/eject', { method: 'POST' }),

  playPlaylist: (clipIds?: string[], speedOverride?: number | null) =>
    apiJson<PlayoutState>('/api/playout/playlist/play', {
      method: 'POST',
      body: JSON.stringify({ clipIds, speedOverride }),
    }),
};
