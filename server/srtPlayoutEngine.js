import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { CACHE_DIR, EXPORTS_DIR } from './configStore.js';
import { getDemoVideoPath } from './demoMediaGenerator.js';

const FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const FONT_MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf';
const HUD_TEXT_FILE = path.join(CACHE_DIR, 'srt_hud.txt');
const MAX_CACHED_CLIPS = 5;

function writeHudTextAtomic(text) {
  try {
    const tmp = `${HUD_TEXT_FILE}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, HUD_TEXT_FILE);
  } catch {
    // Non-fatal
  }
}

export function buildSrtUrls(srtCfg, mtxCfg) {
  const latencyUs = Math.max(20, Number(srtCfg.latencyMs || 120)) * 1000;
  const pktSize = Number(srtCfg.pktSize || 1316);
  const passphrase = (srtCfg.passphrase || '').trim();
  const extraParams = [`latency=${latencyUs}`, `pkt_size=${pktSize}`, 'transtype=live'];
  if (passphrase.length >= 10) {
    extraParams.push(`passphrase=${encodeURIComponent(passphrase)}`, 'pbkeylen=16');
  }

  const publicHost = (process.env.REPLAY_PUBLIC_HOST || '').trim();

  if (srtCfg.mode === 'mediamtx') {
    const host = mtxCfg.srtHost || '127.0.0.1';
    const port = Number(mtxCfg.srtPort || 8890);
    const pubPath = (mtxCfg.replayPublishPath || 'replay_pgm').replace(/^\/+/, '');
    const streamId = `publish:${pubPath}`;
    const ffmpegUrl = `srt://${host}:${port}?mode=caller&connect_timeout=5000&streamid=${encodeURIComponent(streamId)}&${extraParams.join('&')}`;
    const externalHost = publicHost || host;
    const switcherUrl = `srt://${externalHost}:${port}?mode=caller&streamid=read:${pubPath}&latency=${latencyUs}`;
    return { ffmpegUrl, switcherUrl, displayTarget: `MediaMTX SRT -> ${pubPath}` };
  }

  if (srtCfg.mode === 'caller') {
    const host = srtCfg.host || '127.0.0.1';
    const port = Number(srtCfg.port || 9000);
    const sid = (srtCfg.streamId || '').trim();
    const sidParam = sid ? `&streamid=${encodeURIComponent(sid)}` : '';
    const ffmpegUrl = `srt://${host}:${port}?mode=caller&connect_timeout=5000${sidParam}&${extraParams.join('&')}`;
    const switcherUrl = `srt://0.0.0.0:${port}?mode=listener&latency=${latencyUs}`;
    return { ffmpegUrl, switcherUrl, displayTarget: `Caller -> ${host}:${port}` };
  }

  // Default: 'listener' mode — switcher connects as SRT Caller to this server
  const port = Number(srtCfg.port || 9000);
  const sid = (srtCfg.streamId || '').trim();
  const sidParam = sid ? `&streamid=${encodeURIComponent(sid)}` : '';
  const ffmpegUrl = `srt://0.0.0.0:${port}?mode=listener${sidParam}&${extraParams.join('&')}`;
  const switcherUrl = `srt://${publicHost || '<IP-SERVIDOR>'}:${port}?mode=caller&latency=${latencyUs}${sidParam}`;
  return { ffmpegUrl, switcherUrl, displayTarget: `Listener :${port}` };
}

function runFfmpegSimple(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 3000) err = err.slice(-3000);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-400) || `exit ${code}`))));
  });
}

export class SrtPlayoutEngine extends EventEmitter {
  constructor(getConfig, mediamtxClient) {
    super();
    this.getConfig = getConfig;
    this.mediamtxClient = mediamtxClient;

    // SRT carrier state
    this.srtRunning = false;
    this.srtStatus = 'offline'; // 'offline' | 'starting' | 'listening' | 'connecting' | 'streaming' | 'error'
    this.srtError = null;
    this.srtProc = null;
    this.srtStartedAt = null;
    this.restartTimer = null;
    this.manualStop = true;

    // Encoder telemetry
    this.encoderStats = {
      fps: 0,
      bitrateKbps: 0,
      framesSent: 0,
      speedRatio: '0x',
      lastFrameAt: 0,
    };

    // Frame geometry
    this.width = 1280;
    this.height = 720;
    this.fps = 30;
    this.videoFrameBytes = 1280 * 720 * 1.5;
    this.audioFrameBytes = Math.round(48000 / 30) * 4;
    this.reusableVideoBuf = Buffer.alloc(this.videoFrameBytes);
    this.reusableAudioBuf = Buffer.alloc(this.audioFrameBytes);
    this.silenceBuf = Buffer.alloc(this.audioFrameBytes);
    this.standbyBuffers = new Map(); // key `${mode}_${W}x${H}` -> Buffer

    // Backpressure state for dual pipes
    this.videoBackpressure = false;
    this.audioBackpressure = false;

    // PGM Replay Transport State
    this.pgmState = 'standby'; // 'standby' | 'loading' | 'playing' | 'frozen'
    this.activeClip = null;
    this.activeCameraId = null;
    this.activeCacheEntry = null;
    this.frameCursor = 0;
    this.lastLoadedFrameIdx = -1;
    this.speed = 0.5;
    this.lastNonZeroSpeed = 0.5;
    this.loop = false;
    this.autoEndBehavior = 'freeze';
    this.overlayEnabled = true;
    this.overlayLabel = 'REPLAY';

    // Playlist Playout State
    this.playlistQueue = [];
    this.playlistIndex = -1;
    this.playlistActive = false;

    // Decoded Clip Cache (disk-backed raw yuv420p + s16le)
    this.clipCache = new Map(); // cacheKey -> entry

    // Logs ring buffer
    this.logs = [];

    // High-precision pacer loop
    this.pacerTimer = null;
    this.nextTickNs = 0n;
    this.lastHudString = '';
    this.lastTelemetryEmit = 0;

    writeHudTextAtomic('');
    this._startPacerLoop();
  }

  _log(level, message) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 180) this.logs.shift();
    this.emit('log', entry);
  }

  getLogs() {
    return this.logs;
  }

  getState() {
    const cfg = this.getConfig();
    const urls = buildSrtUrls(cfg.srtOutput, cfg.mediamtx);
    const totalFrames = this.activeCacheEntry?.decodedFrames || 0;
    const totalDurationSec = this.activeClip?.durationSec || (totalFrames / this.fps);
    const currentTimeSec = this.frameCursor / this.fps;

    return {
      srtRunning: this.srtRunning,
      srtStatus: this.srtStatus,
      srtError: this.srtError,
      srtMode: cfg.srtOutput.mode,
      srtTargetDisplay: urls.displayTarget,
      switcherReceiveUrl: urls.switcherUrl,
      uptimeSec: this.srtStartedAt ? Math.floor((Date.now() - this.srtStartedAt) / 1000) : 0,
      encoder: {
        width: this.width,
        height: this.height,
        fps: this.fps,
        targetBitrateKbps: cfg.srtOutput.bitrateKbps,
        actualFps: this.encoderStats.fps,
        actualBitrateKbps: this.encoderStats.bitrateKbps,
        framesSent: this.encoderStats.framesSent,
        codec: cfg.srtOutput.encoder,
      },
      pgm: {
        state: this.pgmState,
        activeClip: this.activeClip,
        cameraId: this.activeCameraId,
        frameIndex: Math.floor(this.frameCursor),
        totalFrames,
        currentTimeSec: Number(currentTimeSec.toFixed(3)),
        durationSec: Number(totalDurationSec.toFixed(3)),
        speed: this.speed,
        loop: this.loop,
        autoEndBehavior: this.autoEndBehavior,
        overlayEnabled: this.overlayEnabled,
        overlayLabel: this.overlayLabel,
        decodingDone: Boolean(this.activeCacheEntry?.done),
      },
      playlist: {
        active: this.playlistActive,
        index: this.playlistIndex,
        total: this.playlistQueue.length,
        currentClipId: this.playlistActive ? this.playlistQueue[this.playlistIndex]?.id || null : null,
      },
    };
  }

  _emitState(force = false) {
    const now = Date.now();
    if (!force && now - this.lastTelemetryEmit < 65) return;
    this.lastTelemetryEmit = now;
    this.emit('state', this.getState());
  }

  async _ensureStandbyBuffer(mode, width, height) {
    const key = `${mode}_${width}x${height}`;
    if (this.standbyBuffers.has(key)) return this.standbyBuffers.get(key);

    const outPath = path.join(CACHE_DIR, `standby_${key}.yuv`);
    const fBold = fs.existsSync(FONT_BOLD) ? `:fontfile=${FONT_BOLD}` : '';
    const fMono = fs.existsSync(FONT_MONO) ? `:fontfile=${FONT_MONO}` : '';

    let inputArg = `color=c=0x0b0e14:s=${width}x${height}:r=1:d=1`;
    let vf = null;

    if (mode === 'bars') {
      inputArg = `smptebars=s=${width}x${height}:r=1:d=1`;
      vf = `drawbox=x=0:y=${Math.floor(height * 0.82)}:w=${width}:h=64:color=0x000000@0.78:t=fill,` +
        `drawtext=text='REPLAY-MTX  |  SRT CARRIER LOCKED  |  STANDBY':x=(w-text_w)/2:y=${Math.floor(height * 0.82) + 20}:fontsize=24:fontcolor=white${fBold}`;
    } else if (mode === 'slate') {
      vf = [
        `drawbox=x=0:y=0:w=${width}:h=${height}:color=0x0c1017@1:t=fill`,
        // Subtle SMPTE top reference bar
        `drawbox=x=0:y=0:w=${Math.floor(width / 6)}:h=8:color=0xe5e7eb@1:t=fill`,
        `drawbox=x=${Math.floor(width / 6)}:y=0:w=${Math.floor(width / 6)}:h=8:color=0xfacc15@1:t=fill`,
        `drawbox=x=${Math.floor((width * 2) / 6)}:y=0:w=${Math.floor(width / 6)}:h=8:color=0x06b6d4@1:t=fill`,
        `drawbox=x=${Math.floor((width * 3) / 6)}:y=0:w=${Math.floor(width / 6)}:h=8:color=0x10b981@1:t=fill`,
        `drawbox=x=${Math.floor((width * 4) / 6)}:y=0:w=${Math.floor(width / 6)}:h=8:color=0xdc2626@1:t=fill`,
        `drawbox=x=${Math.floor((width * 5) / 6)}:y=0:w=${Math.floor(width / 6) + 8}:h=8:color=0x2563eb@1:t=fill`,
        // Center broadcast frame card
        `drawbox=x=${Math.floor(width * 0.2)}:y=${Math.floor(height * 0.34)}:w=${Math.floor(width * 0.6)}:h=${Math.floor(height * 0.32)}:color=0x141923@1:t=fill`,
        `drawbox=x=${Math.floor(width * 0.2)}:y=${Math.floor(height * 0.34)}:w=${Math.floor(width * 0.6)}:h=${Math.floor(height * 0.32)}:color=0x2a3342@1:t=2`,
        `drawtext=text='REPLAY · MTX':x=(w-text_w)/2:y=${Math.floor(height * 0.40)}:fontsize=44:fontcolor=white${fBold}`,
        `drawtext=text='SRT PROGRAM FEED  ·  STANDBY':x=(w-text_w)/2:y=${Math.floor(height * 0.50)}:fontsize=20:fontcolor=0x38bdf8${fMono}`,
        `drawtext=text='READY FOR INSTANT REPLAY TAKE':x=(w-text_w)/2:y=${Math.floor(height * 0.57)}:fontsize=15:fontcolor=0x94a3b8${fMono}`,
      ].join(',');
    }

    const args = ['-y', '-f', 'lavfi', '-i', inputArg];
    if (vf) args.push('-vf', vf);
    args.push('-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', outPath);

    await runFfmpegSimple(args);
    const buf = fs.readFileSync(outPath);
    this.standbyBuffers.set(key, buf);
    return buf;
  }

  _updateHudOverlay() {
    if (!this.overlayEnabled || this.pgmState === 'standby' || !this.activeClip) {
      if (this.lastHudString !== '') {
        this.lastHudString = '';
        writeHudTextAtomic('');
      }
      return;
    }
    const camShort = (this.activeCameraId || 'CAM').toUpperCase().replace(/_/g, ' ');
    const spdStr = this.speed === 0 ? 'FREEZE' : `${this.speed.toFixed(2)}x`;
    const label = (this.overlayLabel || 'REPLAY').toUpperCase();
    const hud = `  ${label}  |  ${camShort}  |  ${spdStr}  `;
    if (hud !== this.lastHudString) {
      this.lastHudString = hud;
      writeHudTextAtomic(hud);
    }
  }

  async startSrt() {
    const cfg = this.getConfig();
    const srtCfg = cfg.srtOutput;
    const mtxCfg = cfg.mediamtx;

    this.manualStop = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.srtProc) {
      await this.stopSrt(false);
    }

    this.width = Number(srtCfg.width || 1280);
    this.height = Number(srtCfg.height || 720);
    this.fps = Number(srtCfg.fps || 30);
    this.videoFrameBytes = Math.floor(this.width * this.height * 1.5);
    this.audioFrameBytes = Math.round(48000 / this.fps) * 4;
    this.reusableVideoBuf = Buffer.alloc(this.videoFrameBytes);
    this.reusableAudioBuf = Buffer.alloc(this.audioFrameBytes);
    this.silenceBuf = Buffer.alloc(this.audioFrameBytes);
    this.autoEndBehavior = srtCfg.autoEndBehavior || 'freeze';
    this.overlayEnabled = Boolean(srtCfg.overlayEnabled);
    this.overlayLabel = srtCfg.overlayLabel || 'REPLAY';

    await this._ensureStandbyBuffer(srtCfg.standbyMode || 'slate', this.width, this.height);
    this._updateHudOverlay();

    const { ffmpegUrl, displayTarget } = buildSrtUrls(srtCfg, mtxCfg);
    const fBold = fs.existsSync(FONT_BOLD) ? `:fontfile=${FONT_BOLD}` : '';
    const bitrate = `${Number(srtCfg.bitrateKbps || 6000)}k`;
    const maxrate = `${Math.round(Number(srtCfg.bitrateKbps || 6000) * 1.15)}k`;
    const bufsize = `${Math.round(Number(srtCfg.bitrateKbps || 6000) * 1.5)}k`;
    const gop = Math.max(15, this.fps);

    // Dynamic broadcast HUD overlay driven by atomic textfile reload
    const hudVf = `drawtext=textfile=${HUD_TEXT_FILE}:reload=1:x=32:y=28:fontsize=22:fontcolor=white:box=1:boxcolor=0xdc2626@0.92:boxborderw=10${fBold}`;

    const videoEncoderArgs =
      srtCfg.encoder === 'h264_nvenc'
        ? ['-c:v', 'h264_nvenc', '-preset', 'p2', '-tune', 'll', '-zerolatency', '1']
        : srtCfg.encoder === 'h264_vaapi'
          ? ['-c:v', 'h264_vaapi']
          : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'main'];

    const args = [
      '-hide_banner',
      '-loglevel', 'info',
      '-fflags', '+genpts+nobuffer',
      '-probesize', '32',
      '-analyzeduration', '0',
      '-thread_queue_size', '64',
      '-f', 'rawvideo',
      '-pix_fmt', 'yuv420p',
      '-s', `${this.width}x${this.height}`,
      '-r', String(this.fps),
      '-i', 'pipe:3',
      '-probesize', '32',
      '-analyzeduration', '0',
      '-thread_queue_size', '64',
      '-f', 's16le',
      '-ar', '48000',
      '-ac', '2',
      '-i', 'pipe:4',
      '-vf', hudVf,
      ...videoEncoderArgs,
      '-b:v', bitrate,
      '-maxrate', maxrate,
      '-bufsize', bufsize,
      '-g', String(gop),
      '-keyint_min', String(gop),
      '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-ar', '48000',
      '-ac', '2',
      '-f', 'mpegts',
      '-mpegts_flags', '+resend_headers',
      '-muxdelay', '0',
      '-muxpreload', '0',
      ffmpegUrl,
    ];

    this.srtRunning = true;
    this.srtStatus = srtCfg.mode === 'listener' ? 'listening' : 'connecting';
    this.srtError = null;
    this.srtStartedAt = Date.now();
    this.videoBackpressure = false;
    this.audioBackpressure = false;
    this.encoderStats = { fps: 0, bitrateKbps: 0, framesSent: 0, speedRatio: '0x', lastFrameAt: 0 };

    this._log('info', `Iniciando SRT Playout (${displayTarget}) ${this.width}x${this.height}@${this.fps}fps ${bitrate}`);

    const proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    });
    this.srtProc = proc;

    const vPipe = proc.stdio[3];
    const aPipe = proc.stdio[4];
    vPipe.on('drain', () => {
      this.videoBackpressure = false;
    });
    aPipe.on('drain', () => {
      this.audioBackpressure = false;
    });
    vPipe.on('error', () => {});
    aPipe.on('error', () => {});

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      for (const rawLine of text.split(/[\r\n]+/)) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('frame=')) {
          const frameMatch = line.match(/frame=\s*(\d+)/);
          const fpsMatch = line.match(/fps=\s*([\d.]+)/);
          const brMatch = line.match(/bitrate=\s*([\d.]+)kbits\/s/);
          const spdMatch = line.match(/speed=\s*([\d.]+x)/);
          if (frameMatch) this.encoderStats.framesSent = Number(frameMatch[1]);
          if (fpsMatch) this.encoderStats.fps = Number(fpsMatch[1]);
          if (brMatch) this.encoderStats.bitrateKbps = Math.round(Number(brMatch[1]));
          if (spdMatch) this.encoderStats.speedRatio = spdMatch[1];
          this.encoderStats.lastFrameAt = Date.now();
          if (this.srtStatus !== 'streaming') {
            this.srtStatus = 'streaming';
            this.srtError = null;
            this._log('success', `SRT enlazado y transmitiendo hacia switcher (${displayTarget})`);
          }
          this._emitState();
        } else if (
          line.includes('Error') ||
          line.includes('Connection') ||
          line.includes('refused') ||
          line.includes('timed out') ||
          line.includes('SRT') ||
          line.includes('Output #0')
        ) {
          const isErr = /error|refused|timed out|failed|broken pipe/i.test(line);
          this._log(isErr ? 'error' : 'info', `[FFmpeg] ${line}`);
          if (isErr) this.srtError = line;
        }
      }
    });

    proc.on('error', (err) => {
      this._log('error', `Error al lanzar FFmpeg SRT: ${err.message}`);
      this.srtError = err.message;
      this.srtStatus = 'error';
      this.srtRunning = false;
      this.srtProc = null;
      this._emitState(true);
    });

    proc.on('close', (code) => {
      if (this.srtProc !== proc) return;
      this.srtProc = null;
      if (this.manualStop) {
        this.srtRunning = false;
        this.srtStatus = 'offline';
        this.srtStartedAt = null;
        this._log('info', 'SRT Playout detenido por operador.');
        this._emitState(true);
        return;
      }

      // If listener client disconnected or caller lost switcher, auto-recover!
      const isListener = this.getConfig().srtOutput.mode === 'listener';
      this._log(
        'warn',
        isListener
          ? `Switcher desconectado del SRT Listener (code=${code}). Reabriendo puerto SRT...`
          : `Conexión SRT cerrada (code=${code}). Reintentando en 2.5s...`
      );
      this.srtStatus = isListener ? 'listening' : 'connecting';
      this._emitState(true);
      this.restartTimer = setTimeout(() => {
        if (!this.manualStop) {
          this.startSrt().catch((e) => this._log('error', `Fallo reinicio SRT: ${e.message}`));
        }
      }, isListener ? 600 : 2500);
    });

    this._emitState(true);
    return this.getState();
  }

  async stopSrt(isManual = true) {
    if (isManual) this.manualStop = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const proc = this.srtProc;
    this.srtProc = null;
    if (proc) {
      try {
        proc.stdio[3]?.end();
        proc.stdio[4]?.end();
      } catch {}
      try {
        proc.kill('SIGTERM');
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
      try {
        if (proc.exitCode === null) proc.kill('SIGKILL');
      } catch {}
    }
    if (isManual) {
      this.srtRunning = false;
      this.srtStatus = 'offline';
      this.srtStartedAt = null;
      this.srtError = null;
      this.encoderStats = { fps: 0, bitrateKbps: 0, framesSent: 0, speedRatio: '0x', lastFrameAt: 0 };
      this._emitState(true);
    }
    return this.getState();
  }

  /**
   * Decodes a clip angle (either from MediaMTX Playback API or Demo MP4)
   * into disk-backed raw yuv420p + s16le so random-access slow-mo/freeze/reverse uses <2MB RAM.
   */
  async prepareClipAngle(clip, cameraId) {
    const camId = cameraId || clip.cameraId;
    const keyHash = crypto
      .createHash('md5')
      .update(
        JSON.stringify({
          sourceMode: clip.sourceMode || 'demo',
          camId,
          inSec: clip.inSec,
          durationSec: clip.durationSec,
          startIso: clip.startIso,
          w: this.width,
          h: this.height,
          fps: this.fps,
        })
      )
      .digest('hex')
      .slice(0, 14);

    if (this.clipCache.has(keyHash)) {
      const existing = this.clipCache.get(keyHash);
      existing.lastUsedAt = Date.now();
      return existing;
    }

    // Evict oldest cache entries if needed
    while (this.clipCache.size >= MAX_CACHED_CLIPS) {
      let oldestKey = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.clipCache.entries()) {
        if (v === this.activeCacheEntry) continue;
        if (v.lastUsedAt < oldestTs) {
          oldestTs = v.lastUsedAt;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const old = this.clipCache.get(oldestKey);
      this.clipCache.delete(oldestKey);
      this._disposeCacheEntry(old);
    }

    const yuvPath = path.join(CACHE_DIR, `clip_${keyHash}.yuv`);
    const pcmPath = path.join(CACHE_DIR, `clip_${keyHash}.pcm`);

    // Build FFmpeg input source
    const inputArgs = [];
    const duration = Math.max(1, Math.min(60, Number(clip.durationSec || 8)));
    if (clip.sourceMode === 'mediamtx' && clip.startIso) {
      const url = this.mediamtxClient.buildAuthenticatedPlaybackUrlForFfmpeg(camId, clip.startIso, duration, 'mp4');
      inputArgs.push('-i', url, '-t', String(duration));
    } else {
      const demoPath = getDemoVideoPath(camId);
      if (!fs.existsSync(demoPath)) {
        throw new Error(`Video demo no encontrado para ${camId}`);
      }
      const inSec = Math.max(0, Number(clip.inSec || 0));
      inputArgs.push('-ss', String(inSec), '-i', demoPath, '-t', String(duration));
    }

    const entry = {
      key: keyHash,
      cameraId: camId,
      yuvPath,
      pcmPath,
      yuvFd: null,
      pcmFd: null,
      decodedFrames: 0,
      done: false,
      error: null,
      lastUsedAt: Date.now(),
      readyPromise: null,
      proc: null,
    };
    this.clipCache.set(keyHash, entry);

    const scaleVf = `scale=${this.width}:${this.height}:force_original_aspect_ratio=decrease,pad=${this.width}:${this.height}:(ow-iw)/2:(oh-ih)/2:black,fps=${this.fps},format=yuv420p`;

    const args = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      ...inputArgs,
      '-map', '0:v:0',
      '-vf', scaleVf,
      '-f', 'rawvideo',
      '-pix_fmt', 'yuv420p',
      yuvPath,
      '-map', '0:a:0?',
      '-ar', '48000',
      '-ac', '2',
      '-f', 's16le',
      pcmPath,
    ];

    this._log('info', `Decodificando ángulo ${camId} (${duration.toFixed(1)}s) para playout SRT...`);

    entry.readyPromise = new Promise((resolve, reject) => {
      let resolved = false;
      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      entry.proc = proc;
      let errOut = '';

      const pollSize = setInterval(() => {
        try {
          if (fs.existsSync(yuvPath)) {
            const sz = fs.statSync(yuvPath).size;
            entry.decodedFrames = Math.floor(sz / this.videoFrameBytes);
            if (!entry.yuvFd && sz >= this.videoFrameBytes) {
              entry.yuvFd = fs.openSync(yuvPath, 'r');
            }
            if (!entry.pcmFd && fs.existsSync(pcmPath) && fs.statSync(pcmPath).size >= this.audioFrameBytes) {
              entry.pcmFd = fs.openSync(pcmPath, 'r');
            }
            if (!resolved && entry.decodedFrames >= 12) {
              resolved = true;
              resolve(entry);
            }
          }
        } catch {}
      }, 60);

      proc.stderr.on('data', (d) => {
        errOut += d.toString();
      });

      proc.on('error', (err) => {
        clearInterval(pollSize);
        entry.error = err.message;
        if (!resolved) {
          resolved = true;
          reject(err);
        }
      });

      proc.on('close', (code) => {
        clearInterval(pollSize);
        entry.proc = null;
        if (code === 0 && fs.existsSync(yuvPath)) {
          const sz = fs.statSync(yuvPath).size;
          entry.decodedFrames = Math.floor(sz / this.videoFrameBytes);
          if (!entry.yuvFd && entry.decodedFrames > 0) entry.yuvFd = fs.openSync(yuvPath, 'r');
          if (!entry.pcmFd && fs.existsSync(pcmPath) && fs.statSync(pcmPath).size > 0) {
            entry.pcmFd = fs.openSync(pcmPath, 'r');
          }
          entry.done = true;
          this._log('info', `Clip listo en caché (${camId}: ${entry.decodedFrames} cuadros)`);
          if (!resolved) {
            resolved = true;
            resolve(entry);
          }
        } else {
          const msg = errOut.trim() || `FFmpeg decode failed (code ${code})`;
          entry.error = msg;
          this._log('error', `Error decodificando ${camId}: ${msg}`);
          this.clipCache.delete(keyHash);
          this._disposeCacheEntry(entry);
          if (!resolved) {
            resolved = true;
            reject(new Error(msg));
          }
        }
      });
    });

    return entry.readyPromise;
  }

  _disposeCacheEntry(entry) {
    if (!entry) return;
    try {
      if (entry.proc) entry.proc.kill('SIGKILL');
    } catch {}
    try {
      if (entry.yuvFd !== null) fs.closeSync(entry.yuvFd);
    } catch {}
    try {
      if (entry.pcmFd !== null) fs.closeSync(entry.pcmFd);
    } catch {}
    try {
      if (fs.existsSync(entry.yuvPath)) fs.unlinkSync(entry.yuvPath);
    } catch {}
    try {
      if (fs.existsSync(entry.pcmPath)) fs.unlinkSync(entry.pcmPath);
    } catch {}
  }

  async takeToAir(clip, options = {}) {
    const camId = options.cameraId || clip.cameraId;
    const speed = options.speed !== undefined ? Number(options.speed) : Number(clip.defaultSpeed ?? 0.5);
    const startOffsetSec = Math.max(0, Number(options.startOffsetSec || 0));

    if (!options.fromPlaylist) {
      this.playlistActive = false;
      this.playlistQueue = [];
      this.playlistIndex = -1;
    }

    this.pgmState = 'loading';
    this.activeClip = clip;
    this.activeCameraId = camId;
    this.speed = speed;
    if (speed !== 0) this.lastNonZeroSpeed = speed;
    if (options.loop !== undefined) this.loop = Boolean(options.loop);
    this._emitState(true);

    const entry = await this.prepareClipAngle(clip, camId);
    this.activeCacheEntry = entry;
    this.frameCursor = Math.min(startOffsetSec * this.fps, Math.max(0, entry.decodedFrames - 1));
    this.lastLoadedFrameIdx = -1;
    this.pgmState = speed === 0 ? 'frozen' : 'playing';
    this._updateHudOverlay();
    this._log('success', `ON AIR -> ${clip.title || clip.code} [${camId}] @ ${speed.toFixed(2)}x`);
    this._emitState(true);

    // Pre-warm alternate angles in background for instant angle cuts
    const altAngles = (clip.angles || []).filter((a) => a !== camId).slice(0, 3);
    for (const alt of altAngles) {
      this.prepareClipAngle(clip, alt).catch(() => {});
    }

    return this.getState();
  }

  async switchAngle(cameraId) {
    if (!this.activeClip) {
      throw new Error('No hay replay activo en PGM');
    }
    const savedCursor = this.frameCursor;
    const entry = await this.prepareClipAngle(this.activeClip, cameraId);
    this.activeCameraId = cameraId;
    this.activeCacheEntry = entry;
    this.frameCursor = Math.min(savedCursor, Math.max(0, entry.decodedFrames - 1));
    this.lastLoadedFrameIdx = -1;
    this._updateHudOverlay();
    this._log('info', `Corte de ángulo en vivo PGM -> ${cameraId}`);
    this._emitState(true);
    return this.getState();
  }

  setSpeed(newSpeed) {
    const s = Math.max(-2.0, Math.min(2.0, Number(newSpeed)));
    this.speed = Number(s.toFixed(2));
    if (this.speed !== 0) this.lastNonZeroSpeed = this.speed;
    if (this.activeClip && this.pgmState !== 'standby') {
      this.pgmState = this.speed === 0 ? 'frozen' : 'playing';
    }
    this._updateHudOverlay();
    this._emitState(true);
    return this.getState();
  }

  togglePause() {
    if (!this.activeClip || this.pgmState === 'standby') return this.getState();
    if (this.speed === 0) {
      // If at very end, rewind to start before resuming
      if (this.activeCacheEntry && this.frameCursor >= this.activeCacheEntry.decodedFrames - 1) {
        this.frameCursor = 0;
      }
      this.speed = this.lastNonZeroSpeed || 0.5;
      this.pgmState = 'playing';
    } else {
      this.lastNonZeroSpeed = this.speed;
      this.speed = 0;
      this.pgmState = 'frozen';
    }
    this._updateHudOverlay();
    this._emitState(true);
    return this.getState();
  }

  stepFrame(delta) {
    if (!this.activeCacheEntry) return this.getState();
    this.speed = 0;
    this.pgmState = 'frozen';
    const maxFrame = Math.max(0, this.activeCacheEntry.decodedFrames - 1);
    this.frameCursor = Math.max(0, Math.min(maxFrame, Math.floor(this.frameCursor) + Number(delta)));
    this._updateHudOverlay();
    this._emitState(true);
    return this.getState();
  }

  seekSeconds(seconds) {
    if (!this.activeCacheEntry) return this.getState();
    const maxFrame = Math.max(0, this.activeCacheEntry.decodedFrames - 1);
    this.frameCursor = Math.max(0, Math.min(maxFrame, Number(seconds) * this.fps));
    this._emitState(true);
    return this.getState();
  }

  setTransportOptions({ loop, autoEndBehavior, overlayEnabled, overlayLabel }) {
    if (loop !== undefined) this.loop = Boolean(loop);
    if (autoEndBehavior) this.autoEndBehavior = autoEndBehavior;
    if (overlayEnabled !== undefined) this.overlayEnabled = Boolean(overlayEnabled);
    if (overlayLabel !== undefined) this.overlayLabel = String(overlayLabel);
    this._updateHudOverlay();
    this._emitState(true);
    return this.getState();
  }

  ejectToStandby() {
    this.playlistActive = false;
    this.playlistQueue = [];
    this.playlistIndex = -1;
    this.pgmState = 'standby';
    this.activeClip = null;
    this.activeCameraId = null;
    this.activeCacheEntry = null;
    this.frameCursor = 0;
    this.lastLoadedFrameIdx = -1;
    this._updateHudOverlay();
    this._log('info', 'PGM regresado a STANDBY (SRT carrier activo sin cortes)');
    this._emitState(true);
    return this.getState();
  }

  async playPlaylist(clips, speedOverride = null) {
    if (!Array.isArray(clips) || clips.length === 0) {
      throw new Error('La playlist está vacía');
    }
    this.playlistQueue = clips;
    this.playlistIndex = 0;
    this.playlistActive = true;
    const first = clips[0];
    this._log('success', `Iniciando Playlist Highlights (${clips.length} jugadas) hacia SRT`);
    return this.takeToAir(first, {
      cameraId: first.cameraId,
      speed: speedOverride ?? first.defaultSpeed ?? 0.5,
      loop: false,
      fromPlaylist: true,
    });
  }

  async exportClipMp4(clip, { cameraId, speed = 1.0, burnOverlay = true } = {}) {
    const camId = cameraId || clip.cameraId;
    const spd = Math.max(0.25, Math.min(2.0, Number(speed || 1.0)));
    const duration = Math.max(1, Math.min(60, Number(clip.durationSec || 8)));
    const safeName = `${(clip.code || 'CLIP').replace(/[^a-zA-Z0-9_-]/g, '')}_${camId}_${Date.now()}.mp4`;
    const outPath = path.join(EXPORTS_DIR, safeName);

    const inputArgs = [];
    if (clip.sourceMode === 'mediamtx' && clip.startIso) {
      const url = this.mediamtxClient.buildAuthenticatedPlaybackUrlForFfmpeg(camId, clip.startIso, duration, 'mp4');
      inputArgs.push('-t', String(duration), '-i', url);
    } else {
      const demoPath = getDemoVideoPath(camId);
      const inSec = Math.max(0, Number(clip.inSec || 0));
      inputArgs.push('-ss', String(inSec), '-t', String(duration), '-i', demoPath);
    }

    const vfParts = [`setpts=${(1 / spd).toFixed(4)}*PTS`];
    if (burnOverlay) {
      const fBold = fs.existsSync(FONT_BOLD) ? `:fontfile=${FONT_BOLD}` : '';
      const txt = `REPLAY  |  ${camId.toUpperCase()}  |  ${spd.toFixed(2)}x`;
      vfParts.push(
        `drawtext=text='${txt.replace(/:/g, '\\:')}':x=28:y=24:fontsize=22:fontcolor=white:box=1:boxcolor=0xdc2626@0.9:boxborderw=10${fBold}`
      );
    }

    const args = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      ...inputArgs,
      '-vf', vfParts.join(','),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
    ];

    if (Math.abs(spd - 1.0) < 0.05) {
      args.push('-c:a', 'aac', '-b:a', '128k');
    } else {
      args.push('-an');
    }
    args.push('-movflags', '+faststart', outPath);

    await runFfmpegSimple(args);
    return { filename: safeName, filePath: outPath };
  }

  _startPacerLoop() {
    this.nextTickNs = process.hrtime.bigint();
    const tick = () => {
      const frameIntervalNs = BigInt(Math.round(1_000_000_000 / this.fps));
      this._onFrameTick();

      this.nextTickNs += frameIntervalNs;
      const now = process.hrtime.bigint();
      let delayMs = Number(this.nextTickNs - now) / 1_000_000;
      if (delayMs < -120) {
        // Re-sync clock if event loop stalled
        this.nextTickNs = now;
        delayMs = 0;
      }
      this.pacerTimer = setTimeout(tick, Math.max(1, Math.floor(delayMs)));
    };
    this.pacerTimer = setTimeout(tick, 33);
  }

  _onFrameTick() {
    const cfg = this.getConfig();
    const standbyKey = `${cfg.srtOutput.standbyMode || 'slate'}_${this.width}x${this.height}`;
    let videoToSend = this.standbyBuffers.get(standbyKey) || this.reusableVideoBuf;
    let audioToSend = this.silenceBuf;

    // Advance replay frame cursor if clip is active on PGM
    if (
      (this.pgmState === 'playing' || this.pgmState === 'frozen') &&
      this.activeCacheEntry &&
      this.activeCacheEntry.yuvFd !== null &&
      this.activeCacheEntry.decodedFrames > 0
    ) {
      const entry = this.activeCacheEntry;
      const maxIdx = Math.max(0, entry.decodedFrames - 1);
      const frameIdx = Math.max(0, Math.min(maxIdx, Math.floor(this.frameCursor)));

      // Read from disk only when frame index changed (zero disk I/O during slow-mo repeat or freeze!)
      if (frameIdx !== this.lastLoadedFrameIdx) {
        try {
          const bytesRead = fs.readSync(
            entry.yuvFd,
            this.reusableVideoBuf,
            0,
            this.videoFrameBytes,
            frameIdx * this.videoFrameBytes
          );
          if (bytesRead === this.videoFrameBytes) {
            this.lastLoadedFrameIdx = frameIdx;
          }
        } catch {}
      }
      videoToSend = this.reusableVideoBuf;

      // Feed real clip audio at 1.0x normal speed; clean silence during slow-motion/reverse/freeze
      if (Math.abs(this.speed - 1.0) < 0.05 && entry.pcmFd !== null) {
        try {
          const aRead = fs.readSync(
            entry.pcmFd,
            this.reusableAudioBuf,
            0,
            this.audioFrameBytes,
            frameIdx * this.audioFrameBytes
          );
          if (aRead === this.audioFrameBytes) {
            audioToSend = this.reusableAudioBuf;
          }
        } catch {}
      }

      if (this.pgmState === 'playing' && this.speed !== 0) {
        const nextCursor = this.frameCursor + this.speed;
        if (nextCursor >= entry.decodedFrames) {
          if (entry.done) {
            this._handleClipBoundaryReached('end');
          } else {
            // Wait for progressive decoder to catch up
            this.frameCursor = maxIdx;
          }
        } else if (nextCursor < 0) {
          this._handleClipBoundaryReached('start');
        } else {
          this.frameCursor = nextCursor;
        }
      }
      this._emitState();
    }

    // Write video and audio frames independently with backpressure protection
    if (this.srtProc) {
      const vPipe = this.srtProc.stdio[3];
      const aPipe = this.srtProc.stdio[4];
      if (vPipe && !vPipe.destroyed && !this.videoBackpressure) {
        if (!vPipe.write(videoToSend)) this.videoBackpressure = true;
      }
      if (aPipe && !aPipe.destroyed && !this.audioBackpressure) {
        if (!aPipe.write(audioToSend)) this.audioBackpressure = true;
      }
    }
  }

  _handleClipBoundaryReached(edge) {
    // Playlist auto-advance
    if (edge === 'end' && this.playlistActive) {
      const nextIdx = this.playlistIndex + 1;
      if (nextIdx < this.playlistQueue.length) {
        this.playlistIndex = nextIdx;
        const nextClip = this.playlistQueue[nextIdx];
        this.takeToAir(nextClip, {
          cameraId: nextClip.cameraId,
          speed: nextClip.defaultSpeed ?? 0.5,
          loop: false,
          fromPlaylist: true,
        }).catch((err) => {
          this._log('error', `Error avanzando playlist: ${err.message}`);
          this.ejectToStandby();
        });
        return;
      } else {
        this.playlistActive = false;
        this._log('success', 'Playlist de highlights finalizada.');
      }
    }

    if (this.loop || this.autoEndBehavior === 'loop') {
      this.frameCursor = edge === 'end' ? 0 : Math.max(0, (this.activeCacheEntry?.decodedFrames || 1) - 1);
      return;
    }

    if (this.autoEndBehavior === 'standby') {
      this.ejectToStandby();
      return;
    }

    // Default broadcast sports behavior: HOLD LAST FRAME (FREEZE)
    this.speed = 0;
    this.pgmState = 'frozen';
    this.frameCursor = edge === 'end' ? Math.max(0, (this.activeCacheEntry?.decodedFrames || 1) - 1) : 0;
    this._updateHudOverlay();
    this._emitState(true);
  }

  async shutdown() {
    if (this.pacerTimer) clearTimeout(this.pacerTimer);
    await this.stopSrt(true);
    for (const entry of this.clipCache.values()) {
      this._disposeCacheEntry(entry);
    }
    this.clipCache.clear();
  }
}
