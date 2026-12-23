# REPLAY·MTX — Consola Broadcast de Instant Replay SRT para MediaMTX

Aplicación web + motor de playout en tiempo real para realizar **repeticiones deportivas multicámara** sobre grabaciones en vivo de **MediaMTX**, enviando una señal **SRT continua directo al switcher** (vMix, OBS Studio, TriCaster, ATEM Streaming Bridge / decodificador SRT o de vuelta a MediaMTX).

## Arquitectura

```
[Cámaras SRT/RTMP/RTSP] ──► [MediaMTX]
                              ├── WebRTC WHEP (:8889) / HLS (:8888) ──► Multiview 4-Cam en UI
                              ├── Control API (:9997)               ──► Detección automática de paths y REC
                              └── Playback Server (:9996 fMP4)      ──► Extracción instantánea de clips
                                                                              │
                                                                              ▼
                                                      [Motor SRT Playout Persistente (FFmpeg)]
                                                       · Sin cortes al cambiar clip / freeze / ángulo
                                                       · Slow-mo en vivo (0.25×, 0.50×, 0.75×, 1×)
                                                       · Burn-in overlay "REPLAY | CAM | VEL"
                                                                              │
                                                                              ▼
                                                      [Feed MPEG-TS / SRT directo al Switcher]
```

### ¿Por qué el enlace SRT no se corta entre jugadas?
El motor ([`srtPlayoutEngine.js`](server/srtPlayoutEngine.js)) mantiene un proceso FFmpeg codificador SRT persistente alimentado por un pacer de cuadros exacto (`yuv420p` + `s16le` 48kHz).
- En **Standby**, transmite continuamente un *Slate Broadcast*, barras SMPTE o negro limpio.
- Al presionar **TAKE TO AIR**, inyecta los cuadros del clip a la velocidad solicitada (`0.25×`–`2.0×`), soporta **congelado (Freeze Frame)**, **paso cuadro a cuadro**, **reversa** y **corte de ángulo en vivo** sin cerrar jamás el socket SRT hacia el switcher.

## Inicio rápido en desarrollo

```bash
npm run install:all
npm run dev
```

- **Consola Web UI**: `http://localhost:5173`
- **Backend API + WebSocket**: `http://localhost:4000`
- **Ventana Clean Feed PGM opcional**: `http://localhost:5173/?view=clean`

Incluye **Modo Demo Multicámara** con 4 ángulos deportivos sincronizados generados automáticamente con FFmpeg para probar instant replay, slow-motion, cambio de ángulo y salida SRT real de inmediato.

## Despliegue con MediaMTX (Docker Compose)

```bash
docker compose up --build -d
```

Luego publica tus cámaras a MediaMTX (ejemplo con SRT o RTMP):
```bash
# Ejemplo publicando 2 cámaras por SRT a MediaMTX
ffmpeg -re -i cam1.mp4 -c copy -f mpegts "srt://127.0.0.1:8890?streamid=publish:cam1&pkt_size=1316"
ffmpeg -re -i cam2.mp4 -c copy -f mpegts "srt://127.0.0.1:8890?streamid=publish:cam2&pkt_size=1316"
```

En la consola web abre **Configuración (⚙)** → **Servidor MediaMTX** y cambia a **Servidor MediaMTX Real**.

## Conectar la salida SRT al Switcher

En **Configuración (⚙)** → **Salida SRT hacia Switcher** puedes elegir 3 topologías:

1. **SRT Listener (Recomendado en LAN)**:
   - Inicia SRT en la barra superior (`INICIAR SRT`).
   - En **vMix** (*Add Input → Stream / SRT → SRT Caller*), **OBS** (*Media Source*, desactivar *Local File*) o **TriCaster**:
     ```
     srt://<IP-DEL-SERVIDOR>:9000?mode=caller&latency=120000
     ```
2. **SRT Caller (Push directo al Switcher)**:
   - Pon tu switcher en modo **SRT Listener** en el puerto elegido (ej. `9000`).
   - Ingresa la IP y puerto del switcher en REPLAY·MTX y pulsa `INICIAR SRT`.
3. **Publicar SRT en MediaMTX (`replay_pgm`)**:
   - REPLAY·MTX empuja al puerto SRT `:8890` de MediaMTX (`streamid=publish:replay_pgm`).
   - Cualquier switcher o monitor puede leer desde MediaMTX:
     ```
     srt://<IP-MEDIAMTX>:8890?streamid=read:replay_pgm&latency=120000
     ```

## Atajos de teclado (Estilo EVS / LiveTouch)

| Tecla | Acción |
| --- | --- |
| `Enter` | **TAKE TO AIR** — Enviar jugada en PVW al feed SRT (PGM) |
| `Esc` | **EJECT** — Volver PGM a Standby sin cortar el stream SRT |
| `Espacio` | Play / Freeze (congelar cuadro actual en aire) |
| `1` – `4` | Cambiar ángulo de cámara (corte en vivo en PGM o selección en PVW) |
| `F1` / `F2` / `F3` | Instant Replay rápido: `-5s` / `-10s` / `-15s` atrás |
| `Q` / `W` / `E` / `R` | Velocidad `0.25×` / `0.50×` / `0.75×` / `1.00×` |
| `J` / `K` / `L` | Reversa `-0.5×` / Congelar `0×` / Normal `1.0×` |
| `←` / `→` | Paso cuadro a cuadro (`-1f` / `+1f`) |
| `I` / `O` / `S` | Marcar punto IN / OUT / Guardar clip al banco |
