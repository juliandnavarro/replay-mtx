import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import type { AppMode, CameraFeed } from '../types';

interface LiveFeedPlayerProps {
  camera: CameraFeed;
  mode: AppMode;
  demoClockRef?: React.MutableRefObject<number>;
  muted?: boolean;
  className?: string;
}

export const LiveFeedPlayer: React.FC<LiveFeedPlayerProps> = ({
  camera,
  mode,
  demoClockRef,
  muted = true,
  className = '',
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [connState, setConnState] = useState<'connecting' | 'live' | 'hls' | 'offline'>('connecting');

  // Demo mode: keep video tightly synchronized with shared stadium clock
  useEffect(() => {
    if (mode !== 'demo') return;
    const video = videoRef.current;
    if (!video || !camera.demoVideoUrl) return;

    setConnState('live');
    video.src = camera.demoVideoUrl;
    video.loop = true;
    video.muted = muted;
    video.playsInline = true;

    const syncClock = () => {
      if (!demoClockRef || !video.duration || !Number.isFinite(video.duration)) return;
      const target = demoClockRef.current % video.duration;
      if (Math.abs(video.currentTime - target) > 0.35) {
        try {
          video.currentTime = target;
        } catch {}
      }
    };

    const onCanPlay = () => {
      syncClock();
      video.play().catch(() => {});
    };

    video.addEventListener('loadedmetadata', onCanPlay);
    video.addEventListener('canplay', onCanPlay);
    const interval = window.setInterval(syncClock, 1000);

    return () => {
      window.clearInterval(interval);
      video.removeEventListener('loadedmetadata', onCanPlay);
      video.removeEventListener('canplay', onCanPlay);
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [mode, camera.demoVideoUrl, demoClockRef, muted]);

  // MediaMTX live mode: WebRTC WHEP with automatic LL-HLS fallback & live reconnect on camera.ready
  useEffect(() => {
    if (mode !== 'mediamtx') return;
    const video = videoRef.current;
    if (!video) return;

    // Explicitly enforce DOM properties (React muted prop bug can block autoplay on audio tracks)
    video.autoplay = true;
    video.playsInline = true;
    video.muted = muted;

    if (!camera.ready) {
      video.pause();
      video.srcObject = null;
      video.removeAttribute('src');
      setConnState('offline');
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let hls: Hls | null = null;
    let videoCheckTimer: number | null = null;
    let fellBackToHls = false;

    const tryPlay = () => {
      if (cancelled) return;
      video.muted = muted;
      video.play().catch(() => {});
    };

    const onLoadedMeta = () => tryPlay();
    const onCanPlay = () => tryPlay();
    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('canplay', onCanPlay);

    const startHlsFallback = () => {
      if (cancelled || fellBackToHls) return;
      fellBackToHls = true;
      if (videoCheckTimer) {
        window.clearTimeout(videoCheckTimer);
        videoCheckTimer = null;
      }
      if (pc) {
        try {
          pc.ontrack = null;
          pc.onconnectionstatechange = null;
          pc.close();
        } catch {}
        pc = null;
      }
      video.srcObject = null;

      if (!camera.hlsUrl) {
        setConnState('offline');
        return;
      }
      if (Hls.isSupported()) {
        hls = new Hls({
          lowLatencyMode: true,
          liveSyncDurationCount: 1,
          liveMaxLatencyDurationCount: 3,
          backBufferLength: 10,
          xhrSetup: (xhr) => {
            xhr.withCredentials = true;
          },
        });
        hls.loadSource(camera.hlsUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!cancelled) {
            setConnState('hls');
            tryPlay();
          }
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal && !cancelled) setConnState('offline');
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = camera.hlsUrl;
        tryPlay();
        setConnState('hls');
      } else {
        setConnState('offline');
      }
    };

    const connectWhep = async () => {
      setConnState('connecting');
      try {
        pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });

        // Always collect all incoming tracks (video + audio) into a single MediaStream
        // so separate/empty evt.streams[] in MediaMTX WHEP never drop or overwrite video.
        const remoteStream = new MediaStream();

        pc.ontrack = (evt) => {
          if (cancelled) return;
          if (!remoteStream.getTracks().some((t) => t.id === evt.track.id)) {
            remoteStream.addTrack(evt.track);
          }
          if (video.srcObject !== remoteStream) {
            video.srcObject = remoteStream;
          }
          tryPlay();
          if (evt.track.kind === 'video') {
            setConnState('live');
          }
        };

        pc.onconnectionstatechange = () => {
          if (cancelled || !pc) return;
          if (pc.connectionState === 'connected') {
            setConnState('live');
            tryPlay();
          } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            startHlsFallback();
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        await new Promise<void>((resolve) => {
          if (!pc || pc.iceGatheringState === 'complete') return resolve();
          const timeout = window.setTimeout(resolve, 1200);
          pc.onicegatheringstatechange = () => {
            if (pc?.iceGatheringState === 'complete') {
              window.clearTimeout(timeout);
              resolve();
            }
          };
        });

        if (cancelled || !pc) return;

        const res = await fetch(`/api/mediamtx/whep/${encodeURIComponent(camera.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: pc.localDescription?.sdp || '',
        });
        if (!res.ok) throw new Error(`WHEP HTTP ${res.status}`);
        const answerSdp = await res.text();
        if (cancelled || !pc) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
        tryPlay();

        // Watchdog: if no video frames decode within 6.5s (e.g. unsupported codec in browser WebRTC),
        // fall back cleanly to LL-HLS.
        videoCheckTimer = window.setTimeout(() => {
          if (!cancelled && video.videoWidth === 0) {
            startHlsFallback();
          }
        }, 6500);
      } catch {
        if (!cancelled) startHlsFallback();
      }
    };

    connectWhep();

    return () => {
      cancelled = true;
      if (videoCheckTimer) window.clearTimeout(videoCheckTimer);
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('canplay', onCanPlay);
      if (pc) {
        try {
          pc.ontrack = null;
          pc.onconnectionstatechange = null;
          pc.close();
        } catch {}
        pc = null;
      }
      hls?.destroy();
      video.pause();
      video.srcObject = null;
    };
  }, [mode, camera.name, camera.hlsUrl, camera.ready, muted]);

  return (
    <div className={`live-video-wrap ${className}`}>
      <video ref={videoRef} muted={muted} autoPlay playsInline className="live-video-el" />
      {mode === 'mediamtx' && connState !== 'live' && (
        <span className={`feed-proto-tag ${connState}`}>
          {connState === 'connecting' ? 'WHEP…' : connState === 'hls' ? 'LL-HLS' : 'NO SIGNAL'}
        </span>
      )}
    </div>
  );
};
