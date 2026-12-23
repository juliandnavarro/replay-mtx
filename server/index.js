import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import {
  configStore,
  DEFAULT_DEMO_CAMERAS,
  ROOT_DIR,
} from './configStore.js';
import { MediaMtxClient } from './mediamtxClient.js';
import {
  ensureDemoMedia,
  getDemoVideoPath,
  DEMO_DURATION_SEC,
} from './demoMediaGenerator.js';
import { SrtPlayoutEngine, buildSrtUrls } from './srtPlayoutEngine.js';

const PORT = Number(process.env.PORT || 4000);
const app = express();

app.use(cors());
app.use(express.json({ limit: '2mb' }));

const mediamtxClient = new MediaMtxClient(() => configStore.getConfig());
const playoutEngine = new SrtPlayoutEngine(() => configStore.getConfig(), mediamtxClient);

let demoMediaReady = false;
ensureDemoMedia()
  .then(() => {
    demoMediaReady = true;
    broadcastWs({ type: 'demoReady', ready: true });
  })
  .catch((err) => {
    console.error('[DemoMedia] Failed to generate demo feeds:', err.message);
  });

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcastWs(payload) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

playoutEngine.on('state', (state) => {
  broadcastWs({ type: 'playoutState', state });
});

playoutEngine.on('log', (entry) => {
  broadcastWs({ type: 'log', entry });
});

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'init',
      config: configStore.getConfig(),
      playoutState: playoutEngine.getState(),
      clips: configStore.getClips(),
      playlist: configStore.getPlaylist(),
      logs: playoutEngine.getLogs(),
      demoReady: demoMediaReady,
    })
  );
});

// ---- Health & Config ----

app.get('/api/health', async (_req, res) => {
  const cfg = configStore.getConfig();
  const mtxHealth = await mediamtxClient.checkHealth();
  res.json({
    ok: true,
    mode: cfg.mode,
    demoReady: demoMediaReady,
    mediamtx: mtxHealth,
    playout: playoutEngine.getState(),
  });
});

app.get('/api/config', (_req, res) => {
  const cfg = configStore.getConfig();
  res.json({
    config: cfg,
    srtUrls: buildSrtUrls(cfg.srtOutput, cfg.mediamtx),
  });
});

app.put('/api/config', async (req, res) => {
  try {
    const prev = configStore.getConfig();
    const updated = configStore.updateConfig(req.body || {});
    const srtChanged = JSON.stringify(prev.srtOutput) !== JSON.stringify(updated.srtOutput) ||
      prev.mediamtx.srtHost !== updated.mediamtx.srtHost ||
      prev.mediamtx.srtPort !== updated.mediamtx.srtPort ||
      prev.mediamtx.replayPublishPath !== updated.mediamtx.replayPublishPath;

    // Update live overlay/end behavior immediately
    playoutEngine.setTransportOptions({
      autoEndBehavior: updated.srtOutput.autoEndBehavior,
      overlayEnabled: updated.srtOutput.overlayEnabled,
      overlayLabel: updated.srtOutput.overlayLabel,
    });

    if (srtChanged && playoutEngine.srtRunning) {
      await playoutEngine.startSrt();
    }

    broadcastWs({ type: 'config', config: updated });
    res.json({
      config: updated,
      srtUrls: buildSrtUrls(updated.srtOutput, updated.mediamtx),
      playout: playoutEngine.getState(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Cameras & MediaMTX Integration ----

app.get('/api/cameras', async (_req, res) => {
  const cfg = configStore.getConfig();
  if (cfg.mode === 'demo') {
    res.json({
      mode: 'demo',
      demoReady: demoMediaReady,
      demoDurationSec: DEMO_DURATION_SEC,
      cameras: DEFAULT_DEMO_CAMERAS.map((c) => ({
        ...c,
        demoVideoUrl: `/api/demo/video/${encodeURIComponent(c.id)}`,
      })),
    });
    return;
  }

  try {
    const cameras = await mediamtxClient.listPaths();
    res.json({ mode: 'mediamtx', cameras });
  } catch (err) {
    res.status(502).json({
      mode: 'mediamtx',
      error: `No se pudo consultar MediaMTX Control API (${cfg.mediamtx.controlApiUrl}): ${err.message}`,
      cameras: [],
    });
  }
});

app.post('/api/cameras/:pathName/record', async (req, res) => {
  const { pathName } = req.params;
  const { record } = req.body || {};
  const cfg = configStore.getConfig();
  if (cfg.mode === 'demo') {
    res.json({ ok: true, mode: 'demo', pathName, record: Boolean(record) });
    return;
  }
  try {
    await mediamtxClient.toggleRecording(pathName, Boolean(record));
    res.json({ ok: true, pathName, record: Boolean(record) });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/mediamtx/recordings', async (_req, res) => {
  const cfg = configStore.getConfig();
  if (cfg.mode === 'demo') {
    const now = Date.now();
    const startIso = new Date(now - DEMO_DURATION_SEC * 1000).toISOString();
    res.json({
      mode: 'demo',
      items: DEFAULT_DEMO_CAMERAS.map((c) => ({
        name: c.id,
        segments: [{ start: startIso, duration: DEMO_DURATION_SEC }],
      })),
    });
    return;
  }
  try {
    const items = await mediamtxClient.listRecordings();
    res.json({ mode: 'mediamtx', items });
  } catch (err) {
    res.status(502).json({ error: err.message, items: [] });
  }
});

app.get('/api/mediamtx/playback/list', async (req, res) => {
  const { path: pathName, start, end } = req.query;
  const cfg = configStore.getConfig();
  if (!pathName) {
    res.status(400).json({ error: 'Parámetro path requerido' });
    return;
  }
  if (cfg.mode === 'demo') {
    const now = Date.now();
    res.json([
      {
        start: new Date(now - DEMO_DURATION_SEC * 1000).toISOString(),
        duration: DEMO_DURATION_SEC,
        url: `/api/demo/video/${encodeURIComponent(String(pathName))}`,
      },
    ]);
    return;
  }
  try {
    const spans = await mediamtxClient.getRecordingSpans(
      String(pathName),
      start ? String(start) : undefined,
      end ? String(end) : undefined
    );
    res.json(spans);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/mediamtx/playback/get', (req, res) => {
  mediamtxClient.proxyPlaybackGet(req, res);
});

app.all('/api/mediamtx/whep/:pathName', (req, res) => {
  mediamtxClient.proxyWhep(req, res, req.params.pathName);
});

// ---- Demo Video Streaming (Byte-Range Enabled) ----

app.get('/api/demo/video/:camId', async (req, res) => {
  const camId = req.params.camId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!demoMediaReady) {
    await ensureDemoMedia();
    demoMediaReady = true;
  }
  const filePath = getDemoVideoPath(camId);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: `Demo camera ${camId} not found` });
    return;
  }
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;
  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : fileSize - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': 'video/mp4',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  }
});

// ---- Clip Bank & Playlist ----

app.get('/api/clips', (_req, res) => {
  res.json({ clips: configStore.getClips(), playlist: configStore.getPlaylist() });
});

app.post('/api/clips', (req, res) => {
  try {
    const clip = configStore.addClip(req.body || {});
    broadcastWs({ type: 'clips', clips: configStore.getClips(), playlist: configStore.getPlaylist() });
    res.status(201).json(clip);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/clips/:id', (req, res) => {
  const updated = configStore.updateClip(req.params.id, req.body || {});
  if (!updated) {
    res.status(404).json({ error: 'Clip no encontrado' });
    return;
  }
  broadcastWs({ type: 'clips', clips: configStore.getClips(), playlist: configStore.getPlaylist() });
  res.json(updated);
});

app.delete('/api/clips/:id', (req, res) => {
  const ok = configStore.deleteClip(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Clip no encontrado' });
    return;
  }
  broadcastWs({ type: 'clips', clips: configStore.getClips(), playlist: configStore.getPlaylist() });
  res.json({ ok: true });
});

app.post('/api/clips/:id/export', async (req, res) => {
  const clip = configStore.getClipById(req.params.id);
  if (!clip) {
    res.status(404).json({ error: 'Clip no encontrado' });
    return;
  }
  try {
    const { cameraId, speed, burnOverlay } = req.body || {};
    const { filename, filePath } = await playoutEngine.exportClipMp4(clip, {
      cameraId: cameraId || clip.cameraId,
      speed: speed ?? clip.defaultSpeed ?? 1.0,
      burnOverlay: burnOverlay ?? true,
    });
    res.download(filePath, filename, (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: err.message });
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/playlist', (req, res) => {
  const ids = Array.isArray(req.body?.clipIds) ? req.body.clipIds : [];
  const playlist = configStore.setPlaylist(ids);
  broadcastWs({ type: 'clips', clips: configStore.getClips(), playlist });
  res.json({ playlist });
});

// ---- SRT Playout Engine Control ----

app.get('/api/playout/state', (_req, res) => {
  res.json(playoutEngine.getState());
});

app.get('/api/playout/logs', (_req, res) => {
  res.json({ logs: playoutEngine.getLogs() });
});

app.post('/api/playout/srt/start', async (_req, res) => {
  try {
    const state = await playoutEngine.startSrt();
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/playout/srt/stop', async (_req, res) => {
  try {
    const state = await playoutEngine.stopSrt(true);
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/playout/take', async (req, res) => {
  try {
    const { clipId, clip: inlineClip, cameraId, speed, loop, startOffsetSec } = req.body || {};
    const clip = inlineClip || (clipId ? configStore.getClipById(clipId) : null);
    if (!clip) {
      res.status(400).json({ error: 'Se requiere un clip válido para salir al aire (PGM)' });
      return;
    }
    const state = await playoutEngine.takeToAir(clip, {
      cameraId: cameraId || clip.cameraId,
      speed,
      loop,
      startOffsetSec,
    });
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/playout/angle', async (req, res) => {
  try {
    const { cameraId } = req.body || {};
    if (!cameraId) {
      res.status(400).json({ error: 'cameraId requerido' });
      return;
    }
    const state = await playoutEngine.switchAngle(cameraId);
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/playout/speed', (req, res) => {
  const { speed } = req.body || {};
  res.json(playoutEngine.setSpeed(speed));
});

app.post('/api/playout/pause', (_req, res) => {
  res.json(playoutEngine.togglePause());
});

app.post('/api/playout/step', (req, res) => {
  const { delta = 1 } = req.body || {};
  res.json(playoutEngine.stepFrame(delta));
});

app.post('/api/playout/seek', (req, res) => {
  const { seconds = 0 } = req.body || {};
  res.json(playoutEngine.seekSeconds(seconds));
});

app.post('/api/playout/options', (req, res) => {
  res.json(playoutEngine.setTransportOptions(req.body || {}));
});

app.post('/api/playout/eject', (_req, res) => {
  res.json(playoutEngine.ejectToStandby());
});

app.post('/api/playout/playlist/play', async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.clipIds) ? req.body.clipIds : configStore.getPlaylist();
    const clips = ids.map((id) => configStore.getClipById(id)).filter(Boolean);
    const state = await playoutEngine.playPlaylist(clips, req.body?.speedOverride ?? null);
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Serve built frontend in production
const clientDist = path.join(ROOT_DIR, 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[ReplayMTX] Backend listening on http://0.0.0.0:${PORT}`);
});

async function handleShutdown() {
  console.log('\n[ReplayMTX] Shutting down cleanly...');
  await playoutEngine.shutdown();
  server.close(() => process.exit(0));
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
