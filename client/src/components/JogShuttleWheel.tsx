import React, { useRef, useState } from 'react';

interface JogShuttleWheelProps {
  onStepFrame: (delta: number) => void;
  onShuttleSpeed: (speed: number) => void;
  currentSpeed: number;
  targetLabel: 'PGM' | 'PVW';
}

export const JogShuttleWheel: React.FC<JogShuttleWheelProps> = ({
  onStepFrame,
  onShuttleSpeed,
  currentSpeed,
  targetLabel,
}) => {
  const [wheelMode, setWheelMode] = useState<'jog' | 'shuttle'>('jog');
  const [angleDeg, setAngleDeg] = useState(0);
  const [shuttleVal, setShuttleVal] = useState(0);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const lastAngleRef = useRef(0);
  const accumDegRef = useRef(0);

  const getPointerAngle = (e: React.PointerEvent) => {
    const el = wheelRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    lastAngleRef.current = getPointerAngle(e);
    accumDegRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const curr = getPointerAngle(e);
    let delta = curr - lastAngleRef.current;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    lastAngleRef.current = curr;

    if (wheelMode === 'jog') {
      setAngleDeg((prev) => prev + delta);
      accumDegRef.current += delta;
      const stepThreshold = 14;
      while (accumDegRef.current >= stepThreshold) {
        accumDegRef.current -= stepThreshold;
        onStepFrame(1);
      }
      while (accumDegRef.current <= -stepThreshold) {
        accumDegRef.current += stepThreshold;
        onStepFrame(-1);
      }
    } else {
      // Shuttle spring ring: clamp -135 to +135 deg -> -2.0x to +2.0x
      setShuttleVal((prev) => {
        const nextDeg = Math.max(-135, Math.min(135, prev + delta));
        const normalized = nextDeg / 135;
        let speed = 0;
        if (Math.abs(normalized) > 0.08) {
          speed = Number((normalized * 2.0).toFixed(2));
        }
        onShuttleSpeed(speed);
        return nextDeg;
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (wheelMode === 'shuttle') {
      // Spring-return to center (freeze)
      setShuttleVal(0);
      onShuttleSpeed(0);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    setAngleDeg((prev) => prev + dir * 18);
    onStepFrame(dir);
  };

  const displayAngle = wheelMode === 'jog' ? angleDeg : shuttleVal;

  return (
    <div className="jog-unit">
      <div className="jog-header">
        <span className="jog-title">JOG / SHUTTLE</span>
        <div className="jog-mode-pills">
          <button
            type="button"
            id="btn-wheel-jog"
            className={`mini-pill ${wheelMode === 'jog' ? 'active' : ''}`}
            onClick={() => setWheelMode('jog')}
          >
            JOG
          </button>
          <button
            type="button"
            id="btn-wheel-shuttle"
            className={`mini-pill ${wheelMode === 'shuttle' ? 'active' : ''}`}
            onClick={() => setWheelMode('shuttle')}
          >
            SHUTTLE
          </button>
        </div>
      </div>

      <div className="jog-ring-stage">
        <div
          ref={wheelRef}
          id="jog-shuttle-dial"
          className={`jog-dial ${wheelMode}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          title={
            wheelMode === 'jog'
              ? 'Arrastra o usa la rueda del mouse para avanzar cuadro a cuadro'
              : 'Gira a izquierda/derecha para velocidad variable (regresa al centro al soltar)'
          }
        >
          <div
            className="jog-rotor"
            style={{ transform: `rotate(${displayAngle}deg)` }}
          >
            <div className="jog-dimple" />
            <div className="jog-index-notch" />
          </div>
          <div className="jog-center-readout">
            <span className="jog-target">{targetLabel}</span>
            <span className="jog-speed-val">
              {currentSpeed === 0 ? 'HOLD' : `${currentSpeed.toFixed(2)}×`}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
