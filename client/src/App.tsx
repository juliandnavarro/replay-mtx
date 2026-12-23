import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Radio,
  Settings,
  Keyboard,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Rewind,
  Repeat,
  BookmarkPlus,
  Download,
  Trash2,
  ListVideo,
  Film,
  Database,
  Terminal,
  ExternalLink,
  Copy,
  Check,
  Power,
  Tv,
  Layers,
  ArrowUp,
  ArrowDown,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { api } from './api';
import type {
  AppConfig,
  AutoEndBehavior,
  CameraFeed,
  ClipTag,
  EngineLogEntry,
  PlayoutState,
  RecordingSpan,
  ReplayClip,
} from './types';
import { LiveFeedPlayer } from './components/LiveFeedPlayer';
import { JogShuttleWheel } from './components/JogShuttleWheel';
import { TBarFader } from './components/TBarFader';
import { TimelineScrubber } from './components/TimelineScrubber';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { CleanFeedView } from './components/CleanFeedView';
import { formatShortTimecode, formatUptime, formatWallClockSmpte } from './utils/timecode';

const CLIP_TAGS: ClipTag[] = ['GOL', 'ATAJADA', 'FALTA', 'VAR', 'TARJETA', 'HIGHLIGHT'];
const SPEED_PRESETS = [0.25, 0.5, 0.75, 1.0];
const DEMO_DURATION = 24;

export function App() {
  // Check if opened in frameless Clean Feed mode (?view=clean)
  const isCleanView = useMemo(
    () => new URLSearchParams(window.location.search).get('view') === 'clean',
    []
  );
  if (isCleanView) {
    return <CleanFeedView />;
  }

  return <ReplayConsole />;
}

const ReplayConsole: React.FC = () => {
  // Core system state
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [playout, setPlayout] = useState<PlayoutState | null>(null);
  const [cameras, setCameras] = useState<CameraFeed[]>([]);
  const [clips, setClips] = useState<ReplayClip[]>([]);
  const [playlistIds, setPlaylistIds] = useState<string[]>([]);
  const [logs, setLogs] = useState<EngineLogEntry[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [demoReady, setDemoReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'success' | 'error' } | null>(null);

  // House clock
  const [wallClock, setWallClock] = useState(() => formatWallClockSmpte(new Date()));
  const demoClockRef = useRef<number>(4.0);
  const [liveEdgeSec, setLiveEdgeSec] = useState<number>(4.0);

  // PVW (Cue / Preview) Deck State
  const [pvwCameraId, setPvwCameraId] = useState<string>('cam1_principal');
  const [pvwInSec, setPvwInSec] = useState<number>(9.5);
  const [pvwOutSec, setPvwOutSec] = useState<number>(17.5);
  const [pvwCurrentSec, setPvwCurrentSec] = useState<number>(9.5);
  const [pvwSpeed, setPvwSpeed] = useState<number>(0.5);
  const [pvwPlaying, setPvwPlaying] = useState<boolean>(false);
  const [pvwClip, setPvwClip] = useState<ReplayClip | null>(null);
  const [pvwMediaMtxStartIso, setPvwMediaMtxStartIso] = useState<string | null>(null);
  const [pvwMediaMtxDuration, setPvwMediaMtxDuration] = useState<number>(10);
  const [autoTakeOnInstant, setAutoTakeOnInstant] = useState<boolean>(false);
  const [selectedTag, setSelectedTag] = useState<ClipTag>('GOL');
  const [clipTitleInput, setClipTitleInput] = useState<string>('');
  const [controlTarget, setControlTarget] = useState<'pvw' | 'pgm'>('pvw');

  // Bottom drawer tabs & sub-states
  const [bottomTab, setBottomTab] = useState<'clips' | 'playlist' | 'recordings' | 'logs'>('clips');
  const [tagFilter, setTagFilter] = useState<ClipTag | 'ALL'>('ALL');
  const [exportingClipId, setExportingClipId] = useState<string | null>(null);
  const [recPathFilter, setRecPathFilter] = useState<string>('');
  const [recSpans, setRecSpans] = useState<RecordingSpan[]>([]);
  const [loadingRecs, setLoadingRecs] = useState(false);

  // Modals & UI helpers
  const [showSettings, setShowSettings] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [copiedSrtUrl, setCopiedSrtUrl] = useState(false);
  const [busySrt, setBusySrt] = useState(false);
  const [busyTake, setBusyTake] = useState(false);

  const pvwVideoRef = useRef<HTMLVideoElement | null>(null);
  const pgmVideoRef = useRef<HTMLVideoElement | null>(null);
  const pgmSrcRef = useRef<string>('');

  const showToast = useCallback((text: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ text, tone });
    window.clearTimeout((showToast as unknown as { _t?: number })._t);
    (showToast as unknown as { _t?: number })._t = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const fetchCameras = useCallback(async () => {
    try {
      const res = await api.getCameras();
      setCameras(res.cameras || []);
      setCameraError(res.error || null);
      if (res.demoReady !== undefined) setDemoReady(res.demoReady);
      if (res.cameras && res.cameras.length > 0) {
        setPvwCameraId((prev) =>
          res.cameras.some((c) => c.id === prev) ? prev : res.cameras[0].id
        );
        setRecPathFilter((prev) =>
          prev && res.cameras.some((c) => c.id === prev) ? prev : res.cameras[0].id
        );
      }
    } catch (err) {
      setCameraError((err as Error).message);
    }
  }, []);

  // WebSocket live connection
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let unmounted = false;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        if (!unmounted) setWsConnected(true);
      };
      ws.onclose = () => {
        if (unmounted) return;
        setWsConnected(false);
        reconnectTimer = window.setTimeout(connect, 1800);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'init') {
            if (msg.config) setConfig(msg.config);
            if (msg.playoutState) setPlayout(msg.playoutState);
            if (msg.clips) setClips(msg.clips);
            if (msg.playlist) setPlaylistIds(msg.playlist);
            if (msg.logs) setLogs(msg.logs);
            if (msg.demoReady !== undefined) setDemoReady(msg.demoReady);
          } else if (msg.type === 'playoutState') {
            setPlayout(msg.state);
          } else if (msg.type === 'clips') {
            setClips(msg.clips);
            setPlaylistIds(msg.playlist);
          } else if (msg.type === 'config') {
            setConfig(msg.config);
          } else if (msg.type === 'log') {
            setLogs((prev) => [...prev.slice(-179), msg.entry]);
          } else if (msg.type === 'demoReady') {
            setDemoReady(Boolean(msg.ready));
            fetchCameras();
          }
        } catch {}
      };
    };

    connect();
    fetchCameras();

    return () => {
      unmounted = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchCameras]);

  // Refetch cameras when mode changes + live auto-scan every 6s in MediaMTX mode
  useEffect(() => {
    if (!config?.mode) return;
    fetchCameras();
    if (config.mode !== 'mediamtx') return;
    const poll = window.setInterval(() => {
      fetchCameras();
    }, 6000);
    return () => window.clearInterval(poll);
  }, [config?.mode, fetchCameras]);

  // Master broadcast house clock & synchronized Demo DVR clock
  useEffect(() => {
    let lastTs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      demoClockRef.current = (demoClockRef.current + dt) % DEMO_DURATION;
      setLiveEdgeSec(Number(demoClockRef.current.toFixed(2)));
      setWallClock(formatWallClockSmpte(new Date(), config?.srtOutput.fps || 30));
    }, 100);
    return () => window.clearInterval(timer);
  }, [config?.srtOutput.fps]);

  // Auto-switch control target to PGM when going ON AIR (operator can always switch back to PVW)
  const pgmIsOnAir = Boolean(playout && playout.pgm.state !== 'standby' && playout.pgm.activeClip);
  const prevOnAirRef = useRef(false);
  useEffect(() => {
    if (pgmIsOnAir && !prevOnAirRef.current) {
      setControlTarget('pgm');
    } else if (!pgmIsOnAir && prevOnAirRef.current) {
      setControlTarget('pvw');
    }
    prevOnAirRef.current = pgmIsOnAir;
  }, [pgmIsOnAir]);

  // Sync PVW HTML5 video playback
  const pvwMediaUrl = useMemo(() => {
    if (!config) return '';
    if (config.mode === 'demo') {
      return demoReady ? `/api/demo/video/${encodeURIComponent(pvwCameraId)}` : '';
    }
    if (pvwMediaMtxStartIso) {
      return api.buildPlaybackMediaUrl(pvwCameraId, pvwMediaMtxStartIso, pvwMediaMtxDuration);
    }
    return '';
  }, [config, demoReady, pvwCameraId, pvwMediaMtxStartIso, pvwMediaMtxDuration]);

  useEffect(() => {
    const v = pvwVideoRef.current;
    if (!v || !pvwMediaUrl) return;
    const prevTime = pvwCurrentSec;
    v.src = pvwMediaUrl;
    v.load();
    const onLoaded = () => {
      const target = config?.mode === 'demo' ? Math.min(prevTime, v.duration || DEMO_DURATION) : 0;
      try {
        v.currentTime = Math.max(0, target);
      } catch {}
      v.playbackRate = Math.max(0.1, Math.min(2.0, Math.abs(pvwSpeed) || 0.5));
      if (pvwPlaying && pvwSpeed > 0) {
        v.play().catch(() => {});
      }
    };
    v.addEventListener('loadedmetadata', onLoaded, { once: true });
    return () => v.removeEventListener('loadedmetadata', onLoaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pvwMediaUrl]);

  // PVW play/pause/speed/reverse loop
  useEffect(() => {
    const v = pvwVideoRef.current;
    if (!v || !pvwMediaUrl) return;
    if (!pvwPlaying || pvwSpeed === 0) {
      v.pause();
      return;
    }
    if (pvwSpeed > 0) {
      v.playbackRate = Math.max(0.1, Math.min(2.0, pvwSpeed));
      v.play().catch(() => {});
      return;
    }
    // Reverse playback in PVW via stepped frame timer
    v.pause();
    const revTimer = window.setInterval(() => {
      const next = Math.max(pvwInSec, v.currentTime + pvwSpeed * 0.05);
      v.currentTime = next;
      setPvwCurrentSec(Number(next.toFixed(2)));
      if (next <= pvwInSec) setPvwPlaying(false);
    }, 50);
    return () => window.clearInterval(revTimer);
  }, [pvwPlaying, pvwSpeed, pvwMediaUrl, pvwInSec]);

  // Keep PVW timecode synced and bounded to IN-OUT when playing
  const handlePvwTimeUpdate = () => {
    const v = pvwVideoRef.current;
    if (!v) return;
    const t = v.currentTime;
    setPvwCurrentSec(Number(t.toFixed(2)));
    if (config?.mode === 'demo' && pvwPlaying && pvwSpeed > 0 && t >= pvwOutSec) {
      if (playout?.pgm.loop) {
        v.currentTime = pvwInSec;
      } else {
        v.pause();
        v.currentTime = pvwOutSec;
        setPvwPlaying(false);
      }
    }
  };

  // Sync PGM confidence monitor video strictly to backend SRT playout state
  useEffect(() => {
    const v = pgmVideoRef.current;
    if (!v || !playout) return;
    const { pgm } = playout;
    if (pgm.state === 'standby' || !pgm.activeClip || !pgm.cameraId) {
      v.pause();
      return;
    }

    const src =
      pgm.activeClip.sourceMode === 'mediamtx' && pgm.activeClip.startIso
        ? api.buildPlaybackMediaUrl(pgm.cameraId, pgm.activeClip.startIso, pgm.activeClip.durationSec)
        : `/api/demo/video/${encodeURIComponent(pgm.cameraId)}`;

    if (pgmSrcRef.current !== src) {
      pgmSrcRef.current = src;
      v.src = src;
      v.load();
    }

    const baseOffset = pgm.activeClip.sourceMode === 'demo' ? pgm.activeClip.inSec : 0;
    const targetTime = baseOffset + pgm.currentTimeSec;
    if (v.readyState >= 1 && Math.abs(v.currentTime - targetTime) > 0.16) {
      try {
        v.currentTime = Math.max(0, targetTime);
      } catch {}
    }

    if (pgm.state === 'playing' && pgm.speed > 0) {
      const rate = Math.max(0.1, Math.min(2.0, pgm.speed));
      if (Math.abs(v.playbackRate - rate) > 0.02) v.playbackRate = rate;
      if (v.paused && v.readyState >= 2) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (v.readyState >= 1 && Math.abs(v.currentTime - targetTime) > 0.03) {
        try {
          v.currentTime = Math.max(0, targetTime);
        } catch {}
      }
    }
  }, [playout]);

  // ---- Operator Actions ----

  const seekPvw = useCallback((sec: number) => {
    const clamped = Math.max(0, Math.min(DEMO_DURATION, sec));
    setPvwCurrentSec(clamped);
    if (pvwVideoRef.current) {
      try {
        pvwVideoRef.current.currentTime = clamped;
      } catch {}
    }
  }, []);

  const stepPvwFrame = useCallback(
    (delta: number) => {
      const fps = config?.srtOutput.fps || 30;
      setPvwPlaying(false);
      setPvwCurrentSec((prev) => {
        const next = Math.max(0, Math.min(DEMO_DURATION, prev + delta / fps));
        if (pvwVideoRef.current) {
          try {
            pvwVideoRef.current.currentTime = next;
          } catch {}
        }
        return Number(next.toFixed(3));
      });
    },
    [config?.srtOutput.fps]
  );

  const buildPendingClipFromPvw = useCallback((): ReplayClip => {
    const mode = config?.mode || 'demo';
    const dur =
      mode === 'demo'
        ? Math.max(1, Number((pvwOutSec - pvwInSec).toFixed(2)))
        : Math.max(1, pvwMediaMtxDuration);
    return {
      id: pvwClip?.id || `instant-${Date.now()}`,
      code: pvwClip?.code || 'LIVE',
      title: clipTitleInput.trim() || pvwClip?.title || `${selectedTag} · ${pvwCameraId.toUpperCase()}`,
      tag: selectedTag,
      sourceMode: mode,
      cameraId: pvwCameraId,
      angles: cameras.map((c) => c.id),
      inSec: mode === 'demo' ? pvwInSec : 0,
      outSec: mode === 'demo' ? pvwOutSec : dur,
      durationSec: dur,
      defaultSpeed: pvwSpeed || 0.5,
      startIso: mode === 'mediamtx' ? pvwMediaMtxStartIso || new Date(Date.now() - dur * 1000).toISOString() : null,
      createdAt: new Date().toISOString(),
    };
  }, [
    config?.mode,
    pvwOutSec,
    pvwInSec,
    pvwMediaMtxDuration,
    pvwClip,
    clipTitleInput,
    selectedTag,
    pvwCameraId,
    cameras,
    pvwSpeed,
    pvwMediaMtxStartIso,
  ]);

  const handleTakeToAir = useCallback(
    async (clipOverride?: ReplayClip, camOverride?: string, speedOverride?: number) => {
      setBusyTake(true);
      try {
        const clip = clipOverride || buildPendingClipFromPvw();
        const cam = camOverride || clip.cameraId;
        const spd = speedOverride !== undefined ? speedOverride : (clipOverride ? clipOverride.defaultSpeed : pvwSpeed || 0.5);
        await api.takeToAir({ clip, cameraId: cam, speed: spd });
        showToast(`ON AIR -> ${clip.title} (${spd.toFixed(2)}×)`, 'success');
      } catch (err) {
        showToast((err as Error).message, 'error');
      } finally {
        setBusyTake(false);
      }
    },
    [buildPendingClipFromPvw, pvwSpeed, showToast]
  );

  const handleCueClip = useCallback(
    (clip: ReplayClip, camOverride?: string) => {
      const cam = camOverride || clip.cameraId;
      setPvwClip(clip);
      setPvwCameraId(cam);
      setSelectedTag(clip.tag);
      setPvwSpeed(clip.defaultSpeed || 0.5);
      if (clip.sourceMode === 'mediamtx' && clip.startIso) {
        setPvwMediaMtxStartIso(clip.startIso);
        setPvwMediaMtxDuration(clip.durationSec);
        setPvwInSec(0);
        setPvwOutSec(clip.durationSec);
        setPvwCurrentSec(0);
      } else {
        setPvwInSec(clip.inSec);
        setPvwOutSec(clip.outSec);
        seekPvw(clip.inSec);
      }
      setPvwPlaying(true);
      setControlTarget('pvw');
      showToast(`CUE PVW -> ${clip.code} · ${clip.title}`, 'info');
    },
    [seekPvw, showToast]
  );

  const handleInstantReplay = useCallback(
    async (backSeconds: number) => {
      const mode = config?.mode || 'demo';
      setPvwClip(null);
      if (mode === 'demo') {
        const edge = demoClockRef.current;
        let outS = edge;
        let inS = edge - backSeconds;
        if (inS < 0) {
          // Provide a rich dramatic window from the synchronized demo sequence
          inS = Math.max(0, 15.5 - backSeconds);
          outS = Math.min(DEMO_DURATION, inS + backSeconds);
        }
        inS = Number(inS.toFixed(2));
        outS = Number(outS.toFixed(2));
        setPvwInSec(inS);
        setPvwOutSec(outS);
        seekPvw(inS);
        setPvwSpeed(0.5);
        setPvwPlaying(true);

        if (autoTakeOnInstant) {
          const instantClip: ReplayClip = {
            id: `instant-${Date.now()}`,
            code: `-${backSeconds}S`,
            title: `Instant Replay -${backSeconds}s`,
            tag: selectedTag,
            sourceMode: 'demo',
            cameraId: pvwCameraId,
            angles: cameras.map((c) => c.id),
            inSec: inS,
            outSec: outS,
            durationSec: Math.max(1, outS - inS),
            defaultSpeed: 0.5,
            startIso: null,
            createdAt: new Date().toISOString(),
          };
          await handleTakeToAir(instantClip, pvwCameraId, 0.5);
        } else {
          showToast(`Instant Replay -${backSeconds}s listo en PVW`, 'info');
        }
      } else {
        // Real MediaMTX Playback instant jump N seconds behind live edge
        const startIso = new Date(Date.now() - (backSeconds + 1) * 1000).toISOString();
        setPvwMediaMtxStartIso(startIso);
        setPvwMediaMtxDuration(backSeconds);
        setPvwInSec(0);
        setPvwOutSec(backSeconds);
        setPvwCurrentSec(0);
        setPvwSpeed(0.5);
        setPvwPlaying(true);
        if (autoTakeOnInstant) {
          const instantClip: ReplayClip = {
            id: `instant-${Date.now()}`,
            code: `-${backSeconds}S`,
            title: `Instant Replay -${backSeconds}s`,
            tag: selectedTag,
            sourceMode: 'mediamtx',
            cameraId: pvwCameraId,
            angles: cameras.map((c) => c.id),
            inSec: 0,
            outSec: backSeconds,
            durationSec: backSeconds,
            defaultSpeed: 0.5,
            startIso,
            createdAt: new Date().toISOString(),
          };
          await handleTakeToAir(instantClip, pvwCameraId, 0.5);
        } else {
          showToast(`MediaMTX Replay -${backSeconds}s cargado en PVW`, 'info');
        }
      }
    },
    [config?.mode, seekPvw, autoTakeOnInstant, selectedTag, pvwCameraId, cameras, handleTakeToAir, showToast]
  );

  const handleSaveClip = useCallback(async () => {
    try {
      const pending = buildPendingClipFromPvw();
      const created = await api.createClip({
        title: clipTitleInput.trim() || `${selectedTag} · ${formatShortTimecode(pending.inSec)}`,
        tag: selectedTag,
        sourceMode: pending.sourceMode,
        cameraId: pending.cameraId,
        angles: pending.angles,
        inSec: pending.inSec,
        outSec: pending.outSec,
        durationSec: pending.durationSec,
        defaultSpeed: pvwSpeed || 0.5,
        startIso: pending.startIso,
      });
      setPvwClip(created);
      setClipTitleInput('');
      showToast(`Clip guardado: ${created.code} · ${created.title}`, 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  }, [buildPendingClipFromPvw, clipTitleInput, selectedTag, pvwSpeed, showToast]);

  const handleToggleSrt = async () => {
    setBusySrt(true);
    try {
      if (playout?.srtRunning) {
        await api.stopSrt();
        showToast('Salida SRT detenida', 'info');
      } else {
        await api.startSrt();
        showToast('Salida SRT iniciada hacia switcher', 'success');
      }
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setBusySrt(false);
    }
  };

  // Unified transport handlers (routed to PGM or PVW depending on controlTarget)
  const handleTransportSpeed = useCallback(
    (spd: number) => {
      if (controlTarget === 'pgm' && pgmIsOnAir) {
        api.setPgmSpeed(spd).catch((e) => showToast(e.message, 'error'));
      } else {
        if (spd > 0 && pvwCurrentSec >= pvwOutSec - 0.08) {
          seekPvw(pvwInSec);
        }
        setPvwSpeed(spd);
        setPvwPlaying(spd !== 0);
      }
    },
    [controlTarget, pgmIsOnAir, pvwCurrentSec, pvwOutSec, pvwInSec, seekPvw, showToast]
  );

  const handleTransportPlayPause = useCallback(() => {
    if (controlTarget === 'pgm' && pgmIsOnAir) {
      api.togglePgmPause().catch((e) => showToast(e.message, 'error'));
    } else {
      setPvwPlaying((p) => {
        if (!p) {
          if (pvwSpeed === 0) setPvwSpeed(0.5);
          if (pvwCurrentSec >= pvwOutSec - 0.08) seekPvw(pvwInSec);
        }
        return !p;
      });
    }
  }, [controlTarget, pgmIsOnAir, pvwSpeed, pvwCurrentSec, pvwOutSec, pvwInSec, seekPvw, showToast]);

  const handleTransportStep = useCallback(
    (delta: number) => {
      if (controlTarget === 'pgm' && pgmIsOnAir) {
        api.stepPgmFrame(delta).catch((e) => showToast(e.message, 'error'));
      } else {
        stepPvwFrame(delta);
      }
    },
    [controlTarget, pgmIsOnAir, stepPvwFrame, showToast]
  );

  const handleJumpEdge = useCallback(
    (which: 'in' | 'out') => {
      if (controlTarget === 'pgm' && pgmIsOnAir && playout) {
        const target = which === 'in' ? 0 : Math.max(0, playout.pgm.durationSec - 0.05);
        api.seekPgm(target).catch(() => {});
      } else {
        seekPvw(which === 'in' ? pvwInSec : pvwOutSec);
      }
    },
    [controlTarget, pgmIsOnAir, playout, seekPvw, pvwInSec, pvwOutSec]
  );

  const handleSwitchCamera = useCallback(
    async (camId: string, forcePgm = false) => {
      if ((forcePgm || (controlTarget === 'pgm' && pgmIsOnAir)) && pgmIsOnAir) {
        try {
          await api.switchPgmAngle(camId);
          showToast(`Ángulo PGM -> ${camId.toUpperCase()}`, 'info');
        } catch (err) {
          showToast((err as Error).message, 'error');
        }
      } else {
        setPvwCameraId(camId);
      }
    },
    [controlTarget, pgmIsOnAir, showToast]
  );

  const loadRecordingsForPath = useCallback(async (pathName: string) => {
    if (!pathName) return;
    setLoadingRecs(true);
    try {
      const spans = await api.getRecordingSpans(pathName);
      setRecSpans(Array.isArray(spans) ? spans : []);
    } catch (err) {
      setRecSpans([]);
      showToast((err as Error).message, 'error');
    } finally {
      setLoadingRecs(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (bottomTab === 'recordings' && recPathFilter) {
      loadRecordingsForPath(recPathFilter);
    }
  }, [bottomTab, recPathFilter, loadRecordingsForPath]);

  // Broadcast Operator Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (showSettings || showShortcuts) {
        if (e.key === 'Escape') {
          setShowSettings(false);
          setShowShortcuts(false);
        }
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        handleTransportPlayPause();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleTakeToAir();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        api.ejectPgm().catch(() => {});
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleTransportStep(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleTransportStep(1);
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        setPvwInSec(Math.min(pvwCurrentSec, Math.max(0, pvwOutSec - 0.5)));
        showToast(`Punto IN marcado: ${formatShortTimecode(pvwCurrentSec)}`, 'info');
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        setPvwOutSec(Math.max(pvwCurrentSec, Math.min(DEMO_DURATION, pvwInSec + 0.5)));
        showToast(`Punto OUT marcado: ${formatShortTimecode(pvwCurrentSec)}`, 'info');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        handleSaveClip();
      } else if (e.key === 'q' || e.key === 'Q') {
        handleTransportSpeed(0.25);
      } else if (e.key === 'w' || e.key === 'W') {
        handleTransportSpeed(0.5);
      } else if (e.key === 'e' || e.key === 'E') {
        handleTransportSpeed(0.75);
      } else if (e.key === 'r' || e.key === 'R') {
        handleTransportSpeed(1.0);
      } else if (e.key === 'j' || e.key === 'J') {
        handleTransportSpeed(-0.5);
      } else if (e.key === 'k' || e.key === 'K') {
        handleTransportSpeed(0);
      } else if (e.key === 'l' || e.key === 'L') {
        handleTransportSpeed(1.0);
      } else if (e.key === 'F1') {
        e.preventDefault();
        handleInstantReplay(5);
      } else if (e.key === 'F2') {
        e.preventDefault();
        handleInstantReplay(10);
      } else if (e.key === 'F3') {
        e.preventDefault();
        handleInstantReplay(15);
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (cameras[idx]) {
          handleSwitchCamera(cameras[idx].id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showSettings,
    showShortcuts,
    handleTransportPlayPause,
    handleTakeToAir,
    handleTransportStep,
    handleSaveClip,
    handleTransportSpeed,
    handleInstantReplay,
    handleSwitchCamera,
    cameras,
    pvwCurrentSec,
    pvwInSec,
    pvwOutSec,
    showToast,
  ]);

  const activeSpeed = controlTarget === 'pgm' && pgmIsOnAir ? playout?.pgm.speed ?? 0 : pvwPlaying ? pvwSpeed : 0;
  const activeIsPlaying =
    controlTarget === 'pgm' && pgmIsOnAir
      ? playout?.pgm.state === 'playing' && (playout?.pgm.speed ?? 0) !== 0
      : pvwPlaying && pvwSpeed !== 0;

  const filteredClips = useMemo(
    () => (tagFilter === 'ALL' ? clips : clips.filter((c) => c.tag === tagFilter)),
    [clips, tagFilter]
  );

  const playlistClips = useMemo(
    () => playlistIds.map((id) => clips.find((c) => c.id === id)).filter((c): c is ReplayClip => Boolean(c)),
    [playlistIds, clips]
  );

  const srtStatusBadge = useMemo(() => {
    const st = playout?.srtStatus || 'offline';
    if (st === 'streaming') return { label: 'SRT EN VIVO', cls: 'live' };
    if (st === 'listening') return { label: 'SRT LISTENER', cls: 'listening' };
    if (st === 'connecting' || st === 'starting') return { label: 'CONECTANDO SRT', cls: 'connecting' };
    if (st === 'error') return { label: 'ERROR SRT', cls: 'error' };
    return { label: 'SRT OFF', cls: 'offline' };
  }, [playout?.srtStatus]);

  const copySwitcherUrl = () => {
    if (!playout?.switcherReceiveUrl) return;
    navigator.clipboard?.writeText(playout.switcherReceiveUrl).catch(() => {});
    setCopiedSrtUrl(true);
    showToast('URL SRT para Switcher copiada al portapapeles', 'success');
    setTimeout(() => setCopiedSrtUrl(false), 1800);
  };

  const cycleEndBehavior = () => {
    const order: AutoEndBehavior[] = ['freeze', 'standby', 'loop'];
    const cur = playout?.pgm.autoEndBehavior || 'freeze';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    api.setPlayoutOptions({ autoEndBehavior: next, loop: next === 'loop' }).catch(() => {});
  };

  const handleToggleMode = async (nextMode: 'demo' | 'mediamtx') => {
    if (!config || config.mode === nextMode) return;
    try {
      await api.updateConfig({ mode: nextMode });
      showToast(
        nextMode === 'demo' ? 'Modo Demo Multicámara activado' : 'Modo MediaMTX Live activado',
        'info'
      );
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const addToPlaylist = (clipId: string) => {
    const next = [...playlistIds, clipId];
    api.setPlaylist(next).then(() => showToast('Clip agregado a la Playlist Highlights', 'info')).catch(() => {});
  };

  const movePlaylistItem = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= playlistIds.length) return;
    const next = [...playlistIds];
    [next[index], next[target]] = [next[target], next[index]];
    api.setPlaylist(next).catch(() => {});
  };

  const removePlaylistItem = (index: number) => {
    const next = playlistIds.filter((_, i) => i !== index);
    api.setPlaylist(next).catch(() => {});
  };

  const handleExportClip = async (clip: ReplayClip) => {
    setExportingClipId(clip.id);
    try {
      await api.exportClip(clip.id, {
        cameraId: clip.cameraId,
        speed: clip.defaultSpeed || 1.0,
        burnOverlay: true,
      });
      showToast(`Exportado MP4: ${clip.code}`, 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setExportingClipId(null);
    }
  };

  return (
    <div className="console-shell">
      {/* TOP BROADCAST TELEMETRY BAR */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-lockup">
            <span className="brand-mark" />
            <h1>REPLAY·MTX</h1>
            <span className="brand-edition mono">SRT PGM</span>
          </div>

          <div className="mode-switcher" role="group" aria-label="Fuente de video">
            <button
              type="button"
              id="btn-mode-demo"
              className={`mode-seg ${config?.mode === 'demo' ? 'active' : ''}`}
              onClick={() => handleToggleMode('demo')}
            >
              DEMO 4-CAM
            </button>
            <button
              type="button"
              id="btn-mode-mediamtx"
              className={`mode-seg ${config?.mode === 'mediamtx' ? 'active' : ''}`}
              onClick={() => handleToggleMode('mediamtx')}
            >
              MEDIAMTX LIVE
            </button>
          </div>

          <div className="clock-readout mono" title="Reloj Maestro House Sync">
            <span className="clock-label">SYNC</span>
            <span>{wallClock}</span>
          </div>
        </div>

        {/* CENTER/RIGHT: DIRECT SRT SWITCHER CARRIER CONTROLS */}
        <div className="topbar-right">
          <div className={`srt-carrier-bar ${srtStatusBadge.cls}`}>
            <span className={`srt-dot ${srtStatusBadge.cls}`} />
            <span className="srt-status-txt mono">{srtStatusBadge.label}</span>
            <span className="srt-divider" />
            <span className="srt-target mono" title={playout?.switcherReceiveUrl || ''}>
              {playout?.srtTargetDisplay || 'Listener :9000'}
            </span>
            {playout?.srtRunning && (
              <>
                <span className="srt-divider" />
                <span className="srt-metrics mono">
                  {playout.encoder.actualBitrateKbps > 0
                    ? `${playout.encoder.actualBitrateKbps}k · ${playout.encoder.actualFps.toFixed(0)}fps`
                    : `${playout.encoder.width}×${playout.encoder.height}@${playout.encoder.fps}`}
                  {' · '}
                  {formatUptime(playout.uptimeSec)}
                </span>
              </>
            )}
            <button
              type="button"
              id="btn-copy-srt-url"
              className="srt-copy-btn"
              onClick={copySwitcherUrl}
              title={`Copiar URL SRT para Switcher: ${playout?.switcherReceiveUrl || ''}`}
            >
              {copiedSrtUrl ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>

          <button
            type="button"
            id="btn-toggle-srt"
            className={`btn-srt-power ${playout?.srtRunning ? 'running' : ''}`}
            onClick={handleToggleSrt}
            disabled={busySrt}
          >
            <Power size={14} />
            {playout?.srtRunning ? 'DETENER SRT' : 'INICIAR SRT'}
          </button>

          <button
            type="button"
            id="btn-open-clean"
            className="icon-btn"
            onClick={() => window.open(`${window.location.origin}/?view=clean`, '_blank', 'width=1280,height=720')}
            title="Abrir ventana Clean Feed PGM"
          >
            <ExternalLink size={15} />
          </button>

          <button
            type="button"
            id="btn-open-shortcuts"
            className="icon-btn"
            onClick={() => setShowShortcuts(true)}
            title="Atajos de teclado"
          >
            <Keyboard size={15} />
          </button>

          <button
            type="button"
            id="btn-open-settings"
            className="icon-btn"
            onClick={() => setShowSettings(true)}
            title="Configurar SRT y MediaMTX"
          >
            <Settings size={15} />
          </button>

          <span
            className={`ws-indicator ${wsConnected ? 'ok' : 'down'}`}
            title={wsConnected ? 'Backend WebSocket conectado' : 'Reconectando WebSocket...'}
          />
        </div>
      </header>

      {/* MAIN WORKSPACE */}
      <main className="workspace">
        {/* UPPER DECK: DUAL PVW/PGM MONITORS + 4-CAM MULTIVIEW */}
        <section className="monitors-deck">
          {/* PVW MONITOR (CUE / PREVIEW) */}
          <div className={`monitor-panel pvw-panel ${controlTarget === 'pvw' ? 'target-focused' : ''}`}>
            <div className="monitor-tally-bar pvw">
              <div className="tally-left">
                <span className="tally-lamp green" />
                <span className="tally-title">PVW · CUE REPLAY</span>
                <span className="tally-cam-chip mono">
                  {cameras.find((c) => c.id === pvwCameraId)?.shortLabel || pvwCameraId}
                </span>
              </div>
              <div className="tally-right mono">
                <span>{formatShortTimecode(pvwCurrentSec, config?.srtOutput.fps || 30)}</span>
                <span className="tally-speed">{pvwPlaying ? `${pvwSpeed.toFixed(2)}×` : 'HOLD'}</span>
              </div>
            </div>

            <div className="monitor-screen" onClick={() => setControlTarget('pvw')}>
              {pvwMediaUrl ? (
                <video
                  ref={pvwVideoRef}
                  muted
                  playsInline
                  className="monitor-video"
                  onTimeUpdate={handlePvwTimeUpdate}
                />
              ) : (
                <div className="monitor-empty">
                  <Tv size={28} />
                  <span>
                    {config?.mode === 'mediamtx'
                      ? 'Presiona -5s / -10s / -15s o selecciona una grabación de MediaMTX para hacer CUE'
                      : 'Generando feeds deportivos sincronizados...'}
                  </span>
                </div>
              )}

              <div className="monitor-hud-overlay">
                <span className="hud-corner-tag pvw-tag mono">
                  IN {formatShortTimecode(pvwInSec)} · OUT {formatShortTimecode(pvwOutSec)}
                </span>
                {pvwClip && <span className="hud-clip-name">{pvwClip.code} · {pvwClip.title}</span>}
              </div>
            </div>

            <div className="monitor-footer">
              <div className="angle-strip">
                <span className="strip-label">ÁNGULO PVW:</span>
                {cameras.slice(0, 4).map((cam, idx) => (
                  <button
                    key={cam.id}
                    type="button"
                    className={`angle-key ${pvwCameraId === cam.id ? 'active-pvw' : ''}`}
                    onClick={() => setPvwCameraId(cam.id)}
                  >
                    <span className="mono">{idx + 1}</span>
                    <span>{cam.shortLabel}</span>
                  </button>
                ))}
              </div>
              <span className="monitor-dur mono">
                DUR {(Math.max(0.5, pvwOutSec - pvwInSec)).toFixed(1)}s
              </span>
            </div>
          </div>

          {/* PGM MONITOR (PROGRAM / SRT SWITCHER OUTPUT) */}
          <div className={`monitor-panel pgm-panel ${pgmIsOnAir ? 'on-air' : ''} ${controlTarget === 'pgm' ? 'target-focused' : ''}`}>
            <div className={`monitor-tally-bar ${pgmIsOnAir ? 'pgm-live' : 'pgm-standby'}`}>
              <div className="tally-left">
                <span className={`tally-lamp ${pgmIsOnAir ? 'red' : 'dim'}`} />
                <span className="tally-title">
                  PGM · SRT OUT {pgmIsOnAir ? (playout?.pgm.state === 'frozen' ? '· FREEZE' : '· ON AIR') : '· STANDBY'}
                </span>
                {playout?.pgm.cameraId && (
                  <span className="tally-cam-chip red mono">
                    {cameras.find((c) => c.id === playout.pgm.cameraId)?.shortLabel || playout.pgm.cameraId}
                  </span>
                )}
              </div>
              <div className="tally-right mono">
                {pgmIsOnAir && playout ? (
                  <>
                    <span>
                      {formatShortTimecode(playout.pgm.currentTimeSec, playout.encoder.fps)} /{' '}
                      {formatShortTimecode(playout.pgm.durationSec, playout.encoder.fps)}
                    </span>
                    <span className="tally-speed red">
                      {playout.pgm.speed === 0 ? 'FREEZE' : `${playout.pgm.speed.toFixed(2)}×`}
                    </span>
                  </>
                ) : (
                  <span>CARRIER {playout?.srtRunning ? 'LOCKED' : 'IDLE'}</span>
                )}
              </div>
            </div>

            <div className="monitor-screen" onClick={() => setControlTarget('pgm')}>
              <video
                ref={pgmVideoRef}
                muted
                playsInline
                className={`monitor-video ${pgmIsOnAir ? '' : 'hidden-video'}`}
              />

              {!pgmIsOnAir && (
                <div className="pgm-standby-display">
                  <div className="smpte-micro-bar" />
                  <div className="standby-center">
                    <Radio size={26} className={playout?.srtRunning ? 'srt-pulse-icon' : ''} />
                    <div className="standby-heading">PGM EN STANDBY</div>
                    <div className="standby-sub mono">
                      {playout?.srtRunning
                        ? `Transmitiendo Slate SRT continuo (${playout.srtTargetDisplay})`
                        : 'Inicia SRT o presiona TAKE TO AIR [Enter] para lanzar replay'}
                    </div>
                  </div>
                </div>
              )}

              {pgmIsOnAir && playout && (
                <>
                  {playout.pgm.overlayEnabled && (
                    <div className="broadcast-bug">
                      <span className="bug-dot" />
                      <span className="bug-label">{playout.pgm.overlayLabel || 'REPLAY'}</span>
                      <span className="bug-sep">|</span>
                      <span className="bug-cam">
                        {(cameras.find((c) => c.id === playout.pgm.cameraId)?.shortLabel || playout.pgm.cameraId || '').toUpperCase()}
                      </span>
                      <span className="bug-sep">|</span>
                      <span className="bug-speed mono">
                        {playout.pgm.speed === 0 ? 'HOLD' : `${playout.pgm.speed.toFixed(2)}×`}
                      </span>
                    </div>
                  )}

                  {playout.playlist.active && (
                    <div className="playlist-onair-badge mono">
                      PLAYLIST {playout.playlist.index + 1}/{playout.playlist.total}
                    </div>
                  )}

                  <div className="pgm-progress-bar">
                    <div
                      className="pgm-progress-fill"
                      style={{
                        width: `${Math.min(
                          100,
                          (playout.pgm.currentTimeSec / Math.max(0.1, playout.pgm.durationSec)) * 100
                        )}%`,
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="monitor-footer">
              <div className="angle-strip">
                <span className="strip-label">CORTE EN VIVO:</span>
                {cameras.slice(0, 4).map((cam, idx) => (
                  <button
                    key={cam.id}
                    type="button"
                    disabled={!pgmIsOnAir}
                    className={`angle-key ${playout?.pgm.cameraId === cam.id ? 'active-pgm' : ''}`}
                    onClick={() => handleSwitchCamera(cam.id, true)}
                  >
                    <span className="mono">{idx + 1}</span>
                    <span>{cam.shortLabel}</span>
                  </button>
                ))}
              </div>
              <span className="monitor-dur mono">
                {playout?.srtRunning
                  ? `${playout.encoder.codec} · ${playout.encoder.framesSent}f`
                  : 'SRT STANDBY'}
              </span>
            </div>
          </div>

          {/* 4-CAMERA LIVE MULTIVIEW */}
          <aside className="multiview-panel">
            <div className="mv-header">
              <span className="mv-title">
                <Layers size={13} /> MULTIVIEW EN VIVO ({cameras.length})
              </span>
              <button
                type="button"
                className="mv-refresh"
                onClick={fetchCameras}
                title="Actualizar paths de MediaMTX"
              >
                <RefreshCw size={12} />
              </button>
            </div>

            {cameraError && (
              <div className="mv-error">
                <AlertTriangle size={14} />
                <span>{cameraError}</span>
              </div>
            )}

            <div className="mv-grid">
              {cameras.slice(0, 4).map((cam, idx) => {
                const isPgm = playout?.pgm.cameraId === cam.id && pgmIsOnAir;
                const isPvw = pvwCameraId === cam.id;
                return (
                  <div
                    key={cam.id}
                    id={`mv-cam-${idx + 1}`}
                    className={`mv-tile ${isPgm ? 'tally-pgm' : isPvw ? 'tally-pvw' : ''}`}
                    onClick={(e) => handleSwitchCamera(cam.id, e.shiftKey)}
                    title="Clic: enviar a PVW · Shift+Clic: cortar en vivo en PGM"
                  >
                    {config?.mode === 'demo' && !demoReady ? (
                      <div className="mv-loading mono">RENDERING CAM {idx + 1}…</div>
                    ) : (
                      <LiveFeedPlayer
                        camera={cam}
                        mode={config?.mode || 'demo'}
                        demoClockRef={demoClockRef}
                        muted
                      />
                    )}

                    <div className="mv-overlay-top">
                      <span className="mv-cam-badge mono">
                        {idx + 1} · {cam.shortLabel}
                      </span>
                      <span className={`mv-rec-badge mono ${cam.recording ? 'on' : ''}`}>
                        <span className="rec-dot" />
                        {cam.recording ? 'REC' : 'IDLE'}
                      </span>
                    </div>

                    <div className="mv-overlay-bottom">
                      <span className="mv-cam-pos">{cam.position}</span>
                      {isPgm ? (
                        <span className="mv-tally-pill pgm">PGM</span>
                      ) : isPvw ? (
                        <span className="mv-tally-pill pvw">PVW</span>
                      ) : null}
                    </div>
                  </div>
                );
              })}

              {cameras.length === 0 && !cameraError && (
                <div className="mv-empty-state">
                  <span>Sin feeds activos en MediaMTX.</span>
                  <button type="button" className="btn btn-secondary" onClick={() => handleToggleMode('demo')}>
                    Usar Demo 4-Cam
                  </button>
                </div>
              )}
            </div>
          </aside>
        </section>

        {/* MIDDLE DECK: DVR TIMELINE + EVS-STYLE OPERATOR SURFACE */}
        <section className="control-deck">
          <TimelineScrubber
            durationSec={config?.mode === 'demo' ? DEMO_DURATION : pvwMediaMtxDuration}
            currentSec={pvwCurrentSec}
            inSec={pvwInSec}
            outSec={pvwOutSec}
            liveEdgeSec={config?.mode === 'demo' ? liveEdgeSec : pvwMediaMtxDuration}
            clips={config?.mode === 'demo' ? clips.filter((c) => c.sourceMode === 'demo') : []}
            fps={config?.srtOutput.fps || 30}
            modeLabel={config?.mode === 'demo' ? 'SYNC 4-CAM' : `MEDIAMTX · ${pvwCameraId}`}
            onSeek={(sec) => {
              setPvwPlaying(false);
              seekPvw(sec);
            }}
            onChangeIn={(sec) => setPvwInSec(sec)}
            onChangeOut={(sec) => setPvwOutSec(sec)}
            onSelectClip={(c) => handleCueClip(c)}
          />

          <div className="operator-surface">
            {/* LEFT POD: INSTANT REPLAY & MARKING */}
            <div className="surface-pod pod-marking">
              <div className="pod-row">
                <span className="pod-label">INSTANT REPLAY</span>
                <button
                  type="button"
                  id="btn-autotake"
                  className={`mini-toggle ${autoTakeOnInstant ? 'armed' : ''}`}
                  onClick={() => setAutoTakeOnInstant((v) => !v)}
                  title="Al presionar -5s/-10s/-15s salir directo a PGM SRT"
                >
                  AUTO-TAKE {autoTakeOnInstant ? 'ON' : 'OFF'}
                </button>
              </div>
              <div className="instant-btn-row">
                {[5, 10, 15].map((sec, idx) => (
                  <button
                    key={sec}
                    type="button"
                    id={`btn-instant-${sec}s`}
                    className="hw-key key-amber"
                    onClick={() => handleInstantReplay(sec)}
                  >
                    <span className="key-main mono">-{sec}s</span>
                    <span className="key-sub mono">F{idx + 1}</span>
                  </button>
                ))}
              </div>

              <div className="pod-row" style={{ marginTop: 8 }}>
                <span className="pod-label">MARCAR & GUARDAR CLIP</span>
              </div>
              <div className="mark-row">
                <button
                  type="button"
                  id="btn-mark-in"
                  className="hw-key key-compact"
                  onClick={() => {
                    setPvwInSec(Math.min(pvwCurrentSec, Math.max(0, pvwOutSec - 0.5)));
                    showToast(`IN -> ${formatShortTimecode(pvwCurrentSec)}`, 'info');
                  }}
                >
                  <span className="key-main">IN</span>
                  <span className="key-sub mono">I</span>
                </button>
                <button
                  type="button"
                  id="btn-mark-out"
                  className="hw-key key-compact"
                  onClick={() => {
                    setPvwOutSec(Math.max(pvwCurrentSec, Math.min(DEMO_DURATION, pvwInSec + 0.5)));
                    showToast(`OUT -> ${formatShortTimecode(pvwCurrentSec)}`, 'info');
                  }}
                >
                  <span className="key-main">OUT</span>
                  <span className="key-sub mono">O</span>
                </button>
                <input
                  type="text"
                  id="input-clip-title"
                  className="clip-title-input"
                  value={clipTitleInput}
                  onChange={(e) => setClipTitleInput(e.target.value)}
                  placeholder="Descripción jugada (opcional)..."
                />
                <button
                  type="button"
                  id="btn-save-clip"
                  className="hw-key key-save"
                  onClick={handleSaveClip}
                  title="Guardar clip en Banco [S]"
                >
                  <BookmarkPlus size={15} />
                  <span>GUARDAR</span>
                </button>
              </div>

              <div className="tag-chip-row">
                {CLIP_TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`tag-chip tag-${t.toLowerCase()} ${selectedTag === t ? 'selected' : ''}`}
                    onClick={() => setSelectedTag(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {/* CENTER POD: TRANSPORT & SLOW-MOTION SPEED DECK */}
            <div className="surface-pod pod-transport">
              <div className="pod-row">
                <span className="pod-label">TRANSPORTE & SLOW-MOTION</span>
                <div className="target-switch">
                  <button
                    type="button"
                    className={`target-btn ${controlTarget === 'pvw' ? 'active-pvw' : ''}`}
                    onClick={() => setControlTarget('pvw')}
                  >
                    PVW
                  </button>
                  <button
                    type="button"
                    className={`target-btn ${controlTarget === 'pgm' ? 'active-pgm' : ''}`}
                    onClick={() => setControlTarget('pgm')}
                    disabled={!pgmIsOnAir}
                  >
                    PGM
                  </button>
                </div>
              </div>

              <div className="transport-keys">
                <button type="button" className="hw-key" onClick={() => handleJumpEdge('in')} title="Ir a IN">
                  <SkipBack size={15} />
                  <span className="key-sub">IN</span>
                </button>
                <button
                  type="button"
                  id="btn-step-back"
                  className="hw-key"
                  onClick={() => handleTransportStep(-1)}
                  title="Retroceder 1 cuadro [←]"
                >
                  <ChevronLeft size={16} />
                  <span className="key-sub mono">-1f</span>
                </button>
                <button
                  type="button"
                  className={`hw-key ${activeSpeed < 0 ? 'lit-amber' : ''}`}
                  onClick={() => handleTransportSpeed(-0.5)}
                  title="Reversa -0.5x [J]"
                >
                  <Rewind size={15} />
                  <span className="key-sub">REV</span>
                </button>
                <button
                  type="button"
                  id="btn-play-pause"
                  className={`hw-key key-wide ${activeIsPlaying ? 'lit-green' : 'lit-amber'}`}
                  onClick={handleTransportPlayPause}
                  title="Play / Congelar [Espacio]"
                >
                  {activeIsPlaying ? <Pause size={17} /> : <Play size={17} />}
                  <span className="key-sub">{activeIsPlaying ? 'FREEZE' : 'PLAY'}</span>
                </button>
                <button
                  type="button"
                  id="btn-step-fwd"
                  className="hw-key"
                  onClick={() => handleTransportStep(1)}
                  title="Avanzar 1 cuadro [→]"
                >
                  <ChevronRight size={16} />
                  <span className="key-sub mono">+1f</span>
                </button>
                <button type="button" className="hw-key" onClick={() => handleJumpEdge('out')} title="Ir a OUT">
                  <SkipForward size={15} />
                  <span className="key-sub">OUT</span>
                </button>
              </div>

              <div className="speed-keys">
                {SPEED_PRESETS.map((spd, idx) => (
                  <button
                    key={spd}
                    type="button"
                    id={`btn-speed-${Math.round(spd * 100)}`}
                    className={`hw-key key-speed ${Math.abs(activeSpeed - spd) < 0.04 ? 'lit-cyan' : ''}`}
                    onClick={() => handleTransportSpeed(spd)}
                  >
                    <span className="key-main mono">{spd.toFixed(2)}×</span>
                    <span className="key-sub mono">{['Q', 'W', 'E', 'R'][idx]}</span>
                  </button>
                ))}
              </div>

              <div className="broadcast-flags-row">
                <button
                  type="button"
                  className={`flag-btn ${playout?.pgm.loop ? 'active' : ''}`}
                  onClick={() => api.setPlayoutOptions({ loop: !playout?.pgm.loop }).catch(() => {})}
                >
                  <Repeat size={12} /> LOOP
                </button>
                <button type="button" className="flag-btn" onClick={cycleEndBehavior}>
                  FIN: {(playout?.pgm.autoEndBehavior || 'freeze').toUpperCase()}
                </button>
                <button
                  type="button"
                  id="btn-toggle-overlay"
                  className={`flag-btn ${playout?.pgm.overlayEnabled ? 'active' : ''}`}
                  onClick={() =>
                    api.setPlayoutOptions({ overlayEnabled: !playout?.pgm.overlayEnabled }).catch(() => {})
                  }
                >
                  BUG "REPLAY": {playout?.pgm.overlayEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* RIGHT POD: JOG/SHUTTLE + T-BAR + TAKE TO AIR */}
            <div className="surface-pod pod-hardware">
              <JogShuttleWheel
                onStepFrame={handleTransportStep}
                onShuttleSpeed={handleTransportSpeed}
                currentSpeed={activeSpeed}
                targetLabel={controlTarget === 'pgm' && pgmIsOnAir ? 'PGM' : 'PVW'}
              />

              <TBarFader speed={activeSpeed} onChangeSpeed={handleTransportSpeed} />

              <div className="take-column">
                <button
                  type="button"
                  id="btn-take-to-air"
                  className={`take-air-btn ${pgmIsOnAir ? 'live' : ''}`}
                  onClick={() => handleTakeToAir()}
                  disabled={busyTake}
                >
                  <Radio size={18} />
                  <span className="take-label">{busyTake ? 'CARGANDO...' : 'TAKE TO AIR'}</span>
                  <span className="take-sub mono">PGM SRT · [ENTER]</span>
                </button>

                <button
                  type="button"
                  id="btn-eject-pgm"
                  className="eject-btn"
                  onClick={() => api.ejectPgm().catch(() => {})}
                  disabled={!pgmIsOnAir}
                >
                  <span>EJECT / STANDBY</span>
                  <span className="mono">[ESC]</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* BOTTOM DECK: CLIP BANK, HIGHLIGHT PLAYLIST, MEDIAMTX RECORDINGS, SRT LOGS */}
        <section className="bank-deck">
          <div className="bank-tabs-bar">
            <div className="bank-tabs">
              <button
                type="button"
                id="tab-clips"
                className={`bank-tab ${bottomTab === 'clips' ? 'active' : ''}`}
                onClick={() => setBottomTab('clips')}
              >
                <Film size={14} /> Banco de Clips ({clips.length})
              </button>
              <button
                type="button"
                id="tab-playlist"
                className={`bank-tab ${bottomTab === 'playlist' ? 'active' : ''}`}
                onClick={() => setBottomTab('playlist')}
              >
                <ListVideo size={14} /> Playlist Highlights ({playlistClips.length})
              </button>
              <button
                type="button"
                id="tab-recordings"
                className={`bank-tab ${bottomTab === 'recordings' ? 'active' : ''}`}
                onClick={() => setBottomTab('recordings')}
              >
                <Database size={14} /> Grabaciones MediaMTX
              </button>
              <button
                type="button"
                id="tab-logs"
                className={`bank-tab ${bottomTab === 'logs' ? 'active' : ''}`}
                onClick={() => setBottomTab('logs')}
              >
                <Terminal size={14} /> Logs SRT / FFmpeg ({logs.length})
              </button>
            </div>

            {bottomTab === 'clips' && (
              <div className="bank-filters">
                <button
                  type="button"
                  className={`filter-pill ${tagFilter === 'ALL' ? 'active' : ''}`}
                  onClick={() => setTagFilter('ALL')}
                >
                  TODOS
                </button>
                {CLIP_TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`filter-pill ${tagFilter === t ? 'active' : ''}`}
                    onClick={() => setTagFilter(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}

            {bottomTab === 'playlist' && (
              <button
                type="button"
                id="btn-play-playlist"
                className="btn btn-danger-sm"
                disabled={playlistClips.length === 0}
                onClick={() =>
                  api
                    .playPlaylist(playlistIds)
                    .then(() => showToast('Playlist de highlights saliendo al aire por SRT', 'success'))
                    .catch((e) => showToast(e.message, 'error'))
                }
              >
                <Play size={13} /> ENVIAR PLAYLIST A SRT ({playlistClips.length})
              </button>
            )}

            {bottomTab === 'recordings' && (
              <div className="rec-toolbar">
                <select
                  value={recPathFilter}
                  onChange={(e) => setRecPathFilter(e.target.value)}
                  className="rec-select"
                >
                  {cameras.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-secondary-sm"
                  onClick={() => loadRecordingsForPath(recPathFilter)}
                  disabled={loadingRecs}
                >
                  <RefreshCw size={12} className={loadingRecs ? 'spin' : ''} /> Consultar /list
                </button>
              </div>
            )}
          </div>

          <div className="bank-content">
            {bottomTab === 'clips' && (
              <table className="broadcast-table">
                <thead>
                  <tr>
                    <th style={{ width: 68 }}>CÓD</th>
                    <th style={{ width: 92 }}>EVENTO</th>
                    <th>DESCRIPCIÓN</th>
                    <th style={{ width: 150 }}>ÁNGULO</th>
                    <th style={{ width: 145 }}>IN — OUT</th>
                    <th style={{ width: 72 }}>VEL</th>
                    <th style={{ width: 255, textAlign: 'right' }}>ACCIONES</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClips.map((clip) => {
                    const isActivePgm = playout?.pgm.activeClip?.id === clip.id && pgmIsOnAir;
                    const isActivePvw = pvwClip?.id === clip.id;
                    return (
                      <tr key={clip.id} className={isActivePgm ? 'row-pgm' : isActivePvw ? 'row-pvw' : ''}>
                        <td className="mono clip-code">{clip.code}</td>
                        <td>
                          <span className={`tag-badge tag-${clip.tag.toLowerCase()}`}>{clip.tag}</span>
                        </td>
                        <td className="clip-title-cell">{clip.title}</td>
                        <td className="mono muted-cell">
                          {cameras.find((c) => c.id === clip.cameraId)?.shortLabel || clip.cameraId} ·{' '}
                          {clip.angles.length} cam
                        </td>
                        <td className="mono muted-cell">
                          {formatShortTimecode(clip.inSec)} ({clip.durationSec.toFixed(1)}s)
                        </td>
                        <td className="mono">{clip.defaultSpeed.toFixed(2)}×</td>
                        <td>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="act-btn act-cue"
                              onClick={() => handleCueClip(clip)}
                            >
                              CUE
                            </button>
                            <button
                              type="button"
                              className="act-btn act-air"
                              onClick={() => handleTakeToAir(clip)}
                            >
                              AIR
                            </button>
                            <button
                              type="button"
                              className="act-btn"
                              onClick={() => addToPlaylist(clip.id)}
                              title="Agregar a Playlist Highlights"
                            >
                              +PL
                            </button>
                            <button
                              type="button"
                              className="act-btn"
                              onClick={() => handleExportClip(clip)}
                              disabled={exportingClipId === clip.id}
                              title="Exportar clip MP4 con cámara lenta y bug"
                            >
                              <Download size={12} />
                            </button>
                            <button
                              type="button"
                              className="act-btn act-del"
                              onClick={() => api.deleteClip(clip.id).catch(() => {})}
                              title="Eliminar clip"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredClips.length === 0 && (
                    <tr>
                      <td colSpan={7} className="empty-cell">
                        No hay clips en esta categoría. Marca IN / OUT y presiona GUARDAR [S].
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {bottomTab === 'playlist' && (
              <table className="broadcast-table">
                <thead>
                  <tr>
                    <th style={{ width: 48 }}>#</th>
                    <th style={{ width: 68 }}>CÓD</th>
                    <th style={{ width: 92 }}>EVENTO</th>
                    <th>JUGADA</th>
                    <th style={{ width: 100 }}>DURACIÓN</th>
                    <th style={{ width: 72 }}>VEL</th>
                    <th style={{ width: 190, textAlign: 'right' }}>ORDEN / CONTROL</th>
                  </tr>
                </thead>
                <tbody>
                  {playlistClips.map((clip, i) => {
                    const isPlayingNow = playout?.playlist.active && playout.playlist.index === i;
                    return (
                      <tr key={`${clip.id}-${i}`} className={isPlayingNow ? 'row-pgm' : ''}>
                        <td className="mono">{String(i + 1).padStart(2, '0')}</td>
                        <td className="mono clip-code">{clip.code}</td>
                        <td>
                          <span className={`tag-badge tag-${clip.tag.toLowerCase()}`}>{clip.tag}</span>
                        </td>
                        <td className="clip-title-cell">{clip.title}</td>
                        <td className="mono">{clip.durationSec.toFixed(1)}s</td>
                        <td className="mono">{clip.defaultSpeed.toFixed(2)}×</td>
                        <td>
                          <div className="row-actions">
                            <button type="button" className="act-btn" onClick={() => movePlaylistItem(i, -1)}>
                              <ArrowUp size={12} />
                            </button>
                            <button type="button" className="act-btn" onClick={() => movePlaylistItem(i, 1)}>
                              <ArrowDown size={12} />
                            </button>
                            <button type="button" className="act-btn act-air" onClick={() => handleTakeToAir(clip)}>
                              AIR
                            </button>
                            <button
                              type="button"
                              className="act-btn act-del"
                              onClick={() => removePlaylistItem(i)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {playlistClips.length === 0 && (
                    <tr>
                      <td colSpan={7} className="empty-cell">
                        La playlist está vacía. Agrega jugadas con "+PL" desde el Banco de Clips.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {bottomTab === 'recordings' && (
              <table className="broadcast-table">
                <thead>
                  <tr>
                    <th>PATH MEDIAMTX</th>
                    <th>INICIO (RFC3339)</th>
                    <th style={{ width: 120 }}>DURACIÓN</th>
                    <th style={{ width: 180, textAlign: 'right' }}>ACCIONES</th>
                  </tr>
                </thead>
                <tbody>
                  {recSpans.map((sp, i) => (
                    <tr key={`${sp.start}-${i}`}>
                      <td className="mono">{recPathFilter}</td>
                      <td className="mono">{sp.start}</td>
                      <td className="mono">{Number(sp.duration || 0).toFixed(1)}s</td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="act-btn act-cue"
                            onClick={() => {
                              const recClip: ReplayClip = {
                                id: `rec-${Date.now()}`,
                                code: 'REC',
                                title: `Grabación ${recPathFilter}`,
                                tag: 'HIGHLIGHT',
                                sourceMode: config?.mode || 'demo',
                                cameraId: recPathFilter,
                                angles: cameras.map((c) => c.id),
                                inSec: 0,
                                outSec: Math.min(15, Number(sp.duration || 10)),
                                durationSec: Math.min(15, Number(sp.duration || 10)),
                                defaultSpeed: 0.5,
                                startIso: sp.start,
                                createdAt: new Date().toISOString(),
                              };
                              handleCueClip(recClip);
                            }}
                          >
                            CUE PVW
                          </button>
                          <button
                            type="button"
                            className="act-btn act-air"
                            onClick={() => {
                              const recClip: ReplayClip = {
                                id: `rec-${Date.now()}`,
                                code: 'REC',
                                title: `Grabación ${recPathFilter}`,
                                tag: 'HIGHLIGHT',
                                sourceMode: config?.mode || 'demo',
                                cameraId: recPathFilter,
                                angles: cameras.map((c) => c.id),
                                inSec: 0,
                                outSec: Math.min(15, Number(sp.duration || 10)),
                                durationSec: Math.min(15, Number(sp.duration || 10)),
                                defaultSpeed: 0.5,
                                startIso: sp.start,
                                createdAt: new Date().toISOString(),
                              };
                              handleTakeToAir(recClip);
                            }}
                          >
                            AIR SRT
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {recSpans.length === 0 && (
                    <tr>
                      <td colSpan={4} className="empty-cell">
                        {loadingRecs
                          ? 'Consultando Playback Server de MediaMTX...'
                          : 'No se encontraron segmentos grabados para este path.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {bottomTab === 'logs' && (
              <div className="logs-console mono">
                {logs.length === 0 ? (
                  <div className="log-line info">Esperando actividad del motor SRT / MediaMTX...</div>
                ) : (
                  [...logs].reverse().map((l, idx) => (
                    <div key={`${l.ts}-${idx}`} className={`log-line ${l.level}`}>
                      <span className="log-ts">{l.ts.slice(11, 23)}</span>
                      <span className="log-lvl">{l.level.toUpperCase()}</span>
                      <span className="log-msg">{l.message}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* TOAST FEEDBACK */}
      {toast && <div className={`toast-banner ${toast.tone}`}>{toast.text}</div>}

      {/* MODALS */}
      {showSettings && config && (
        <SettingsModal
          config={config}
          switcherReceiveUrl={playout?.switcherReceiveUrl || ''}
          onSave={async (next) => {
            await api.updateConfig(next);
            showToast('Configuración SRT y MediaMTX aplicada', 'success');
            fetchCameras();
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
    </div>
  );
};

export default App;
