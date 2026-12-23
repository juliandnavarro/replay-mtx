import { Readable } from 'node:stream';

const CAM_COLORS = ['#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#84cc16'];

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

export class MediaMtxClient {
  constructor(getConfig) {
    this.getConfig = getConfig;
  }

  _mtx() {
    return this.getConfig().mediamtx;
  }

  _authHeaders(extra = {}) {
    const { username, password } = this._mtx();
    const headers = { ...extra };
    if (username) {
      const token = Buffer.from(`${username}:${password || ''}`).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }
    return headers;
  }

  async _fetchJson(url, options = {}, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...options,
        headers: this._authHeaders(options.headers || {}),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 160)}`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        return await res.json();
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth() {
    const { controlApiUrl } = this._mtx();
    const base = trimSlash(controlApiUrl);
    try {
      const [info, paths] = await Promise.allSettled([
        this._fetchJson(`${base}/v3/info`, {}, 2200),
        this._fetchJson(`${base}/v3/paths/list`, {}, 2200),
      ]);
      if (paths.status === 'fulfilled') {
        const items = paths.value?.items || [];
        return {
          reachable: true,
          version: info.status === 'fulfilled' ? info.value?.version || 'v1.x' : 'v1.x',
          pathCount: items.length,
          readyCount: items.filter((p) => p.ready).length,
        };
      }
      return {
        reachable: false,
        error: paths.reason?.message || 'No se pudo conectar a MediaMTX Control API',
      };
    } catch (err) {
      return { reachable: false, error: err.message };
    }
  }

  async listPaths() {
    const { controlApiUrl, webrtcUrl, hlsUrl, replayPublishPath } = this._mtx();
    const data = await this._fetchJson(`${trimSlash(controlApiUrl)}/v3/paths/list`);
    const items = Array.isArray(data?.items) ? data.items : [];

    // Fetch path configs to determine recording status if available
    let recordMap = new Map();
    try {
      const cfgRes = await this._fetchJson(`${trimSlash(controlApiUrl)}/v3/config/paths/list`);
      const cfgItems = Array.isArray(cfgRes?.items) ? cfgRes.items : [];
      for (const c of cfgItems) {
        if (c.name) recordMap.set(c.name, Boolean(c.record));
      }
    } catch {
      // Optional endpoint fallback
    }

    return items
      .filter((item) => item.name !== replayPublishPath)
      .map((item, idx) => {
        const encPath = item.name.split('/').map(encodeURIComponent).join('/');
        const recConfigured = recordMap.has(item.name)
          ? recordMap.get(item.name)
          : recordMap.get('all_others') ?? true;
        return {
          id: item.name,
          name: item.name,
          label: `CAM ${idx + 1} · ${item.name.toUpperCase()}`,
          shortLabel: `CAM ${idx + 1}`,
          position: item.source?.type || 'live',
          color: CAM_COLORS[idx % CAM_COLORS.length],
          ready: Boolean(item.ready),
          recording: Boolean(item.ready && recConfigured),
          sourceType: item.source?.type || 'unknown',
          tracks: Array.isArray(item.tracks) ? item.tracks : [],
          bytesReceived: Number(item.bytesReceived || 0),
          readersCount: Array.isArray(item.readers) ? item.readers.length : 0,
          readyTime: item.readyTime || null,
          whepUrl: `${trimSlash(webrtcUrl)}/${encPath}/whep`,
          hlsUrl: `${trimSlash(hlsUrl)}/${encPath}/index.m3u8`,
        };
      });
  }

  async listRecordings() {
    const { controlApiUrl } = this._mtx();
    const data = await this._fetchJson(`${trimSlash(controlApiUrl)}/v3/recordings/list`);
    return Array.isArray(data?.items) ? data.items : [];
  }

  async getRecordingSpans(pathName, startIso, endIso) {
    const { playbackUrl } = this._mtx();
    const params = new URLSearchParams({ path: pathName });
    if (startIso) params.set('start', startIso);
    if (endIso) params.set('end', endIso);
    const url = `${trimSlash(playbackUrl)}/list?${params.toString()}`;
    const data = await this._fetchJson(url, {}, 5000);
    return Array.isArray(data) ? data : [];
  }

  buildPlaybackGetUrl(pathName, startIso, durationSec, format = 'mp4') {
    const { playbackUrl } = this._mtx();
    const params = new URLSearchParams({
      path: pathName,
      start: startIso,
      duration: String(Math.max(1, Math.round(durationSec * 100) / 100)),
      format,
    });
    return `${trimSlash(playbackUrl)}/get?${params.toString()}`;
  }

  buildAuthenticatedPlaybackUrlForFfmpeg(pathName, startIso, durationSec, format = 'mp4') {
    const rawUrl = this.buildPlaybackGetUrl(pathName, startIso, durationSec, format);
    const { username, password } = this._mtx();
    if (!username) return rawUrl;
    const u = new URL(rawUrl);
    u.username = username;
    u.password = password || '';
    return u.toString();
  }

  async toggleRecording(pathName, enabled) {
    const { controlApiUrl } = this._mtx();
    const enc = encodeURIComponent(pathName);
    return this._fetchJson(`${trimSlash(controlApiUrl)}/v3/config/paths/patch/${enc}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ record: Boolean(enabled) }),
    });
  }

  async proxyPlaybackGet(req, res) {
    const { path: pathName, start, duration, format = 'mp4' } = req.query;
    if (!pathName || !start || !duration) {
      res.status(400).json({ error: 'Faltan parámetros path, start o duration' });
      return;
    }
    const targetUrl = this.buildPlaybackGetUrl(String(pathName), String(start), Number(duration), String(format));
    try {
      const headers = this._authHeaders();
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(targetUrl, { headers });
      res.status(upstream.status);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }
      if (!upstream.body) {
        res.end();
        return;
      }
      Readable.fromWeb(upstream.body).pipe(res);
    } catch (err) {
      res.status(502).json({ error: `MediaMTX Playback error: ${err.message}` });
    }
  }

  async proxyWhep(req, res, pathName) {
    const { webrtcUrl } = this._mtx();
    const encPath = pathName.split('/').map(encodeURIComponent).join('/');
    const targetUrl = `${trimSlash(webrtcUrl)}/${encPath}/whep`;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: this._authHeaders({
          'Content-Type': req.headers['content-type'] || 'application/sdp',
        }),
        body: ['POST', 'PATCH', 'PUT'].includes(req.method) ? body : undefined,
      });
      res.status(upstream.status);
      const ct = upstream.headers.get('content-type');
      if (ct) res.setHeader('Content-Type', ct);
      const loc = upstream.headers.get('location');
      if (loc) res.setHeader('Location', loc);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch (err) {
      res.status(502).json({ error: `MediaMTX WHEP error: ${err.message}` });
    }
  }
}
