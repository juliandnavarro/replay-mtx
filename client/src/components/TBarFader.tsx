import React from 'react';

interface TBarFaderProps {
  speed: number;
  onChangeSpeed: (speed: number) => void;
  disabled?: boolean;
}

const SCALE_MARKS = [1.5, 1.0, 0.75, 0.5, 0.25, 0];

export const TBarFader: React.FC<TBarFaderProps> = ({ speed, onChangeSpeed, disabled = false }) => {
  const clamped = Math.max(0, Math.min(1.5, Math.abs(speed)));
  const pct = (clamped / 1.5) * 100;

  return (
    <div className="tbar-unit">
      <div className="tbar-header">
        <span className="tbar-title">T-BAR VEL</span>
        <span className="tbar-pct mono">{Math.round(clamped * 100)}%</span>
      </div>
      <div className="tbar-body">
        <div className="tbar-scale mono">
          {SCALE_MARKS.map((m) => (
            <button
              key={m}
              type="button"
              className={`tbar-tick ${Math.abs(clamped - m) < 0.04 ? 'active' : ''}`}
              onClick={() => onChangeSpeed(m)}
              disabled={disabled}
            >
              {m === 0 ? '0%' : `${Math.round(m * 100)}%`}
            </button>
          ))}
        </div>
        <div className="tbar-track-wrap">
          <div className="tbar-groove">
            <div className="tbar-fill" style={{ height: `${pct}%` }} />
            <div className="tbar-handle" style={{ bottom: `calc(${pct}% - 10px)` }}>
              <div className="tbar-grip-line" />
              <div className="tbar-grip-line" />
            </div>
          </div>
          <input
            id="tbar-speed-slider"
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={clamped}
            disabled={disabled}
            onChange={(e) => onChangeSpeed(Number(e.target.value))}
            className="tbar-range-input"
            aria-label="Control T-Bar de velocidad de replay"
          />
        </div>
      </div>
    </div>
  );
};
