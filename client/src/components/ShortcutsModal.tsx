import React from 'react';
import { X, Keyboard } from 'lucide-react';

interface ShortcutsModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: 'Salida al Aire (PGM / SRT)',
    items: [
      { keys: 'Enter', desc: 'TAKE TO AIR — Enviar jugada en PVW al feed SRT' },
      { keys: 'Esc', desc: 'EJECT — Regresar PGM a Standby sin cortar SRT' },
      { keys: 'Space', desc: 'Play / Freeze (Pausar y congelar cuadro)' },
      { keys: '1 – 4', desc: 'Cambiar ángulo de cámara (en PGM si está al aire, o en PVW)' },
    ],
  },
  {
    title: 'Velocidad & Jog/Shuttle',
    items: [
      { keys: 'Q / W / E / R', desc: 'Velocidades rápidas: 0.25× / 0.50× / 0.75× / 1.00×' },
      { keys: 'J / K / L', desc: 'Reversa (-0.5×) / Congelar (0×) / Avanzar' },
      { keys: '← / →', desc: 'Paso cuadro a cuadro (-1f / +1f)' },
    ],
  },
  {
    title: 'Marcado Rápido & Instant Replay',
    items: [
      { keys: 'I / O', desc: 'Marcar punto IN / Marcar punto OUT en DVR' },
      { keys: 'S', desc: 'Guardar selección actual en el Banco de Clips' },
      { keys: 'F1 / F2 / F3', desc: 'Instant Replay rápido: -5s / -10s / -15s atrás' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel modal-compact" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <h2>
              <Keyboard size={18} style={{ verticalAlign: '-3px', marginRight: 8 }} />
              Atajos de Operador Broadcast
            </h2>
            <p>Operación rápida sin mouse inspirada en EVS LSM / LiveTouch</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="shortcuts-grid">
            {SHORTCUT_GROUPS.map((grp) => (
              <div key={grp.title} className="shortcut-section">
                <h3>{grp.title}</h3>
                <ul>
                  {grp.items.map((item) => (
                    <li key={item.keys}>
                      <kbd className="mono">{item.keys}</kbd>
                      <span>{item.desc}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
