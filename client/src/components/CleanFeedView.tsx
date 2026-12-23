import React, { useEffect, useRef, useState } from 'react';
import type { PlayoutState } from '../types';
import { api } from '../api';

export const CleanFeedView: React.FC = () => {
  const [playout, setPlayout] = useState<PlayoutState | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const currentSrcRef = useRef<string>('');

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'init' && msg.playoutState) setPlayout(msg.playoutState);
        if (msg.type === 'playoutState' && msg.state) setPlayout(msg.state);
      } catch {}
    };
    return () => ws.close();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playout) return;
    const { pgm } = playout;
    if (pgm.state === 'standby' || !pgm.activeClip || !pgm.cameraId) {
      video.pause();
      return;
    }

    const src =
      pgm.activeClip.sourceMode === 'mediamtx' && pgm.activeClip.startIso
        ? api.buildPlaybackMediaUrl(pgm.cameraId, pgm.activeClip.startIso, pgm.activeClip.durationSec)
        : `/api/demo/video/${encodeURIComponent(pgm.cameraId)}`;

    if (currentSrcRef.current !== src) {
      currentSrcRef.current = src;
      video.src = src;
      video.load();
    }

    const baseOffset = pgm.activeClip.sourceMode === 'demo' ? pgm.activeClip.inSec : 0;
    const targetTime = baseOffset + pgm.currentTimeSec;
    if (Math.abs(video.currentTime - targetTime) > 0.18) {
      try {
        video.currentTime = targetTime;
      } catch {}
    }

    if (pgm.state === 'playing' && pgm.speed > 0) {
      video.playbackRate = Math.max(0.1, Math.min(2.0, pgm.speed));
      if (video.paused) video.play().catch(() => {});
    } else {
      if (!video.paused) video.pause();
    }
  }, [playout]);

  const isOnAir = playout && playout.pgm.state !== 'standby' && playout.pgm.activeClip;

  return (
    <div className="clean-feed-root">
      {isOnAir ? (
        <>
          <video ref={videoRef} muted playsInline className="clean-feed-video" />
          {playout.pgm.overlayEnabled && (
            <div className="broadcast-bug on-clean">
              <span className="bug-dot" />
              <span className="bug-label">{playout.pgm.overlayLabel || 'REPLAY'}</span>
              <span className="bug-sep">|</span>
              <span className="bug-cam">{(playout.pgm.cameraId || '').replace(/_/g, ' ').toUpperCase()}</span>
              <span className="bug-sep">|</span>
              <span className="bug-speed mono">
                {playout.pgm.speed === 0 ? 'FREEZE' : `${playout.pgm.speed.toFixed(2)}×`}
              </span>
            </div>
          )}
        </>
      ) : (
        <div className="clean-standby-slate">
          <div className="smpte-bar" />
          <div className="slate-card">
            <div className="slate-title">REPLAY · MTX</div>
            <div className="slate-sub mono">CLEAN FEED PGM · STANDBY</div>
          </div>
        </div>
      )}
    </div>
  );
};
