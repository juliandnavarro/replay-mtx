import React, { useRef } from 'react';
import type { ReplayClip } from '../types';
import { formatShortTimecode } from '../utils/timecode';

interface TimelineScrubberProps {
  durationSec: number;
  currentSec: number;
  inSec: number;
  outSec: number;
  liveEdgeSec: number;
  clips: ReplayClip[];
  fps?: number;
  modeLabel: string;
  onSeek: (sec: number) => void;
  onChangeIn: (sec: number) => void;
  onChangeOut: (sec: number) => void;
  onSelectClip: (clip: ReplayClip) => void;
}

export const TimelineScrubber: React.FC<TimelineScrubberProps> = ({
  durationSec,
  currentSec,
  inSec,
  outSec,
  liveEdgeSec,
  clips,
  fps = 30,
  modeLabel,
  onSeek,
  onChangeIn,
  onChangeOut,
  onSelectClip,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const safeDur = Math.max(1, durationSec);

  const clientXToSec = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Number((ratio * safeDur).toFixed(2));
  };

  const handleTrackPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).dataset.handle) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    onSeek(clientXToSec(e.clientX));
  };

  const handleTrackPointerMove = (e: React.PointerEvent) => {
    if (e.buttons !== 1) return;
    if ((e.target as HTMLElement).dataset.handle) return;
    onSeek(clientXToSec(e.clientX));
  };

  const startHandleDrag = (which: 'in' | 'out') => (e: React.PointerEvent) => {
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      const sec = clientXToSec(ev.clientX);
      if (which === 'in') {
        onChangeIn(Math.min(sec, Math.max(0, outSec - 0.5)));
      } else {
        onChangeOut(Math.max(sec, Math.min(safeDur, inSec + 0.5)));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const inPct = (Math.max(0, Math.min(safeDur, inSec)) / safeDur) * 100;
  const outPct = (Math.max(0, Math.min(safeDur, outSec)) / safeDur) * 100;
  const playPct = (Math.max(0, Math.min(safeDur, currentSec)) / safeDur) * 100;
  const livePct = (Math.max(0, Math.min(safeDur, liveEdgeSec)) / safeDur) * 100;

  const ticks = [];
  const tickCount = 8;
  for (let i = 0; i <= tickCount; i++) {
    const s = (safeDur / tickCount) * i;
    ticks.push({ pct: (i / tickCount) * 100, label: formatShortTimecode(s, fps) });
  }

  return (
    <div className="timeline-strip">
      <div className="timeline-meta-row">
        <div className="timeline-meta-left">
          <span className="timeline-badge">DVR BUFFER · {modeLabel}</span>
          <span className="timeline-range-readout mono">
            IN <strong>{formatShortTimecode(inSec, fps)}</strong> — OUT{' '}
            <strong>{formatShortTimecode(outSec, fps)}</strong> ({Math.max(0.5, outSec - inSec).toFixed(1)}s)
          </span>
        </div>
        <div className="timeline-meta-right mono">
          <span>CUE TC: {formatShortTimecode(currentSec, fps)}</span>
          <span className="timeline-live-edge">LIVE EDGE: {formatShortTimecode(liveEdgeSec, fps)}</span>
        </div>
      </div>

      <div
        ref={trackRef}
        id="dvr-timeline-track"
        className="timeline-track"
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
      >
        {/* Recorded continuous fMP4 buffer bar */}
        <div className="timeline-buffer-fill" style={{ width: '100%' }} />

        {/* Ruler ticks */}
        <div className="timeline-ruler">
          {ticks.map((t, i) => (
            <div key={i} className="timeline-tick" style={{ left: `${t.pct}%` }}>
              <span className="timeline-tick-label mono">{t.label}</span>
            </div>
          ))}
        </div>

        {/* Saved clip markers */}
        {clips.map((c) => {
          const left = (Math.max(0, Math.min(safeDur, c.inSec)) / safeDur) * 100;
          const width = Math.max(1.5, ((c.outSec - c.inSec) / safeDur) * 100);
          return (
            <button
              key={c.id}
              type="button"
              className="timeline-clip-pip"
              style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
              title={`${c.code} · ${c.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectClip(c);
              }}
            >
              <span>{c.code}</span>
            </button>
          );
        })}

        {/* Active IN-OUT selection bracket */}
        <div
          className="timeline-inout-window"
          style={{ left: `${inPct}%`, width: `${Math.max(0.5, outPct - inPct)}%` }}
        />

        {/* Draggable IN handle */}
        <div
          data-handle="in"
          className="timeline-handle handle-in"
          style={{ left: `${inPct}%` }}
          onPointerDown={startHandleDrag('in')}
          title="Arrastrar punto IN"
        >
          <span>IN</span>
        </div>

        {/* Draggable OUT handle */}
        <div
          data-handle="out"
          className="timeline-handle handle-out"
          style={{ left: `${outPct}%` }}
          onPointerDown={startHandleDrag('out')}
          title="Arrastrar punto OUT"
        >
          <span>OUT</span>
        </div>

        {/* Live edge indicator */}
        <div className="timeline-live-needle" style={{ left: `${livePct}%` }} title="Live Edge" />

        {/* Playhead needle */}
        <div className="timeline-playhead" style={{ left: `${playPct}%` }}>
          <div className="timeline-playhead-cap" />
        </div>
      </div>
    </div>
  );
};
