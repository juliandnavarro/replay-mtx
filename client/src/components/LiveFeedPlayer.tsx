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

  // MediaMTX live mode: WebRTC WHEP with automatic HLS.js fallback
  useEffect(() => {
    if (mode !== 'mediamtx') return;
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let hls: Hls | null = null;

    const startHlsFallback = () => {
      if (cancelled || !camera.hlsUrl) {
        setConnState('offline');
        return;
      }
      if (Hls.isSupported()) {
        hls = new Hls({
          lowLatencyMode: true,
          liveSyncDurationCount: 1,
          liveMaxLatencyDurationCount: 3,
          backBufferLength: 10,
        });
        hls.loadSource(camera.hlsUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!cancelled) {
            setConnState('hls');
            video.play().catch(() => {});
          }
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal && !cancelled) setConnState('offline');
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = camera.hlsUrl;
        video.play().catch(() => {});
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
        pc.ontrack = (evt) => {
          if (cancelled) return;
          if (evt.streams[0]) {
            video.srcObject = evt.streams[0];
            video.play().catch(() => {});
            setConnState('live');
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

        const res = await fetch(`/api/mediamtx/whep/${encodeURIComponent(camera.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: pc.localDescription?.sdp || '',
        });
        if (!res.ok) throw new Error(`WHEP HTTP ${res.status}`);
        const answerSdp = await res.text();
        if (cancelled) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      } catch {
        pc?.close();
        pc = null;
        if (!cancelled) startHlsFallback();
      }
    };

    connectWhep();

    return () => {
      cancelled = true;
      pc?.close();
      hls?.destroy();
      video.srcObject = null;
    };
  }, [mode, camera.name, camera.hlsUrl]);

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
