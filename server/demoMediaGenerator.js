import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DEMO_DIR, DEFAULT_DEMO_CAMERAS } from './configStore.js';

export const DEMO_DURATION_SEC = 24;
export const DEMO_FPS = 30;
const FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const FONT_MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf';

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/**
 * Generates a realistic synchronized sports broadcast angle video using FFmpeg.
 * All 4 cameras depict the same 24-second football sequence from distinct angles:
 *   0-8s:   Midfield buildup & wing progression
 *   8-12s:  Through-ball into the box & striker sprint
 *   12-15s: Shot on target, keeper dive & GOAL!
 *   15-24s: Celebration, net ripple & scoreboard update (1-0)
 */
function buildCameraFilter(camId) {
  const fBold = fs.existsSync(FONT_BOLD) ? `:fontfile=${FONT_BOLD}` : '';
  const fMono = fs.existsSync(FONT_MONO) ? `:fontfile=${FONT_MONO}` : '';

  if (camId === 'cam1_principal') {
    // Wide main broadcast pitch view
    return [
      // Alternating pitch turf stripes
      'drawbox=x=0:y=0:w=1280:h=130:color=0x0d141c@1:t=fill',
      'drawbox=x=0:y=130:w=1280:h=590:color=0x165b33@1:t=fill',
      'drawbox=x=160:y=130:w=160:h=590:color=0x1a693b@1:t=fill',
      'drawbox=x=480:y=130:w=160:h=590:color=0x1a693b@1:t=fill',
      'drawbox=x=800:y=130:w=160:h=590:color=0x1a693b@1:t=fill',
      'drawbox=x=1120:y=130:w=160:h=590:color=0x1a693b@1:t=fill',
      // Stadium LED ad board
      'drawbox=x=0:y=120:w=1280:h=24:color=0x0f172a@1:t=fill',
      `drawtext=text='COPA BROADCAST LIVE  |  MEDIAMTX ULTRA-LOW LATENCY  |  SRT DIRECT':x=mod(1280-t*140\\,1900)-500:y=125:fontsize=14:fontcolor=0x38bdf8${fBold}`,
      // Pitch boundary & markings
      'drawbox=x=40:y=170:w=1200:h=510:color=white@0.85:t=3',
      'drawbox=x=638:y=170:w=4:h=510:color=white@0.85:t=fill',
      'drawbox=x=40:y=290:w=165:h=270:color=white@0.85:t=3',
      'drawbox=x=1075:y=290:w=165:h=270:color=white@0.85:t=3',
      // Right goal net frame
      'drawbox=x=1236:y=350:w=28:h=150:color=white@0.95:t=4',
      // Home Attacking Players (Cyan/White jerseys)
      "drawbox=x='160+t*44':y='390+sin(t*2.1)*38':w=22:h=22:color=0x38bdf8@1:t=fill",
      "drawbox=x='240+min(t*56,830)':y='460-sin(t*1.4)*70':w=24:h=24:color=0x0ea5e9@1:t=fill",
      "drawbox=x='420+min(t*50,740)':y='330+cos(t*1.8)*45':w=22:h=22:color=0x38bdf8@1:t=fill",
      // Away Defenders (Red jerseys) & Keeper (Yellow)
      "drawbox=x='520+min(t*36,560)':y='410+sin(t*1.5)*50':w=22:h=22:color=0xef4444@1:t=fill",
      "drawbox=x='680+min(t*28,430)':y='360+cos(t*1.7)*40':w=22:h=22:color=0xef4444@1:t=fill",
      "drawbox=x='1212':y='415+if(gt(t,12.5),min((t-12.5)*48,45),sin(t*2.2)*28)':w=20:h=24:color=0xfacc15@1:t=fill",
      // Match Ball — accelerates into top-right corner between 12s and 14.2s
      "drawbox=x='if(lt(t,12.0),265+t*66,if(lt(t,14.2),1057+(t-12.0)*86,1244))':y='if(lt(t,12.0),455-sin(t*1.4)*64,if(lt(t,14.2),455-(t-12.0)*42,366))':w=14:h=14:color=white@1:t=fill",
      // Goal celebration flash banner (14.2s - 18.5s)
      "drawbox=x=0:y=612:w=1280:h=72:color=0xdc2626@0.92:t=fill:enable='between(t,14.2,18.8)'",
      `drawtext=text='GOOOOL!!  #9 MARTINEZ  ·  1 - 0':x=380:y=632:fontsize=34:fontcolor=white${fBold}:enable='between(t,14.2,18.8)'`,
      // Broadcast Scorebug top-left
      'drawbox=x=32:y=24:w=360:h=46:color=0x0b0f17@0.92:t=fill',
      'drawbox=x=32:y=24:w=6:h=46:color=0x0ea5e9@1:t=fill',
      `drawtext=text='LOC  0  -  0  VIS':x=54:y=37:fontsize=22:fontcolor=white${fBold}:enable='lt(t,14.2)'`,
      `drawtext=text='LOC  1  -  0  VIS':x=54:y=37:fontsize=22:fontcolor=0xfacc15${fBold}:enable='gte(t,14.2)'`,
      `drawtext=text='74\\:%{eif\\:floor(t+18)\\:d\\:2}':x=296:y=37:fontsize=21:fontcolor=0x38bdf8${fMono}`,
      // Camera ID + Frame Timecode top-right
      'drawbox=x=920:y=24:w=328:h=46:color=0x0b0f17@0.90:t=fill',
      `drawtext=text='CAM 1 · PLANO GENERAL':x=936:y=30:fontsize=14:fontcolor=0x38bdf8${fBold}`,
      `drawtext=text='TC %{pts\\:hms}':x=936:y=49:fontsize=16:fontcolor=white${fMono}`,
    ].join(',');
  }

  if (camId === 'cam2_porteria_izq') {
    // Behind-the-play reverse angle from left goal
    return [
      'drawbox=x=0:y=0:w=1280:h=160:color=0x111827@1:t=fill',
      'drawbox=x=0:y=160:w=1280:h=560:color=0x134e2c@1:t=fill',
      'drawbox=x=0:y=260:w=1280:h=90:color=0x175d35@1:t=fill',
      'drawbox=x=0:y=440:w=1280:h=95:color=0x175d35@1:t=fill',
      'drawbox=x=0:y=620:w=1280:h=100:color=0x175d35@1:t=fill',
      // Perspective penalty box lines
      'drawbox=x=210:y=200:w=860:h=390:color=white@0.8:t=3',
      'drawbox=x=460:y=170:w=360:h=120:color=white@0.9:t=4',
      // Distant stadium lights
      'drawbox=x=180:y=40:w=110:h=18:color=0xfef08a@0.75:t=fill',
      'drawbox=x=990:y=40:w=110:h=18:color=0xfef08a@0.75:t=fill',
      // Striker moving away toward far goal
      "drawbox=x='560+sin(t*0.9)*140':y='610-min(t*28,390)':w='max(18,46-t*1.2)':h='max(18,46-t*1.2)':color=0x0ea5e9@1:t=fill",
      // Defender chasing
      "drawbox=x='650+cos(t*1.1)*95':y='580-min(t*24,330)':w='max(16,42-t*1.1)':h='max(16,42-t*1.1)':color=0xef4444@1:t=fill",
      // Ball streaking into far goal
      "drawbox=x='if(lt(t,12.0),585+sin(t*0.9)*130,if(lt(t,14.2),620+(t-12.0)*72,778))':y='if(lt(t,12.0),590-t*26,if(lt(t,14.2),278-(t-12.0)*36,198))':w=14:h=14:color=white@1:t=fill",
      // Goal indicator
      "drawbox=x=420:y=620:w=440:h=58:color=0xdc2626@0.92:t=fill:enable='between(t,14.2,18.8)'",
      `drawtext=text='GOL CONFIRMADO · ANGULO INVERSO':x=448:y=638:fontsize=21:fontcolor=white${fBold}:enable='between(t,14.2,18.8)'`,
      // Camera ID + Timecode
      'drawbox=x=920:y=24:w=328:h=46:color=0x0b0f17@0.90:t=fill',
      `drawtext=text='CAM 2 · PORTERIA IZQ':x=936:y=30:fontsize=14:fontcolor=0x10b981${fBold}`,
      `drawtext=text='TC %{pts\\:hms}':x=936:y=49:fontsize=16:fontcolor=white${fMono}`,
    ].join(',');
  }

  if (camId === 'cam3_porteria_der') {
    // Tight behind-the-goal close-up angle (best for slow-mo goal & save!)
    return [
      'drawbox=x=0:y=0:w=1280:h=120:color=0x0c1220@1:t=fill',
      'drawbox=x=0:y=120:w=1280:h=600:color=0x155730@1:t=fill',
      'drawbox=x=0:y=380:w=1280:h=340:color=0x196639@1:t=fill',
      // Huge foreground goal frame + net mesh lines
      'drawbox=x=110:y=140:w=1060:h=480:color=white@0.95:t=10',
      'drawbox=x=260:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=420:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=580:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=740:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=900:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=1060:y=150:w=2:h=460:color=white@0.18:t=fill',
      'drawbox=x=120:y=260:w=1040:h=2:color=white@0.18:t=fill',
      'drawbox=x=120:y=380:w=1040:h=2:color=white@0.18:t=fill',
      'drawbox=x=120:y=500:w=1040:h=2:color=white@0.18:t=fill',
      // Goalkeeper foreground diving right after 12.2s
      "drawbox=x='590+if(gt(t,12.2),min((t-12.2)*190,340),sin(t*2.4)*95)':y='390+if(gt(t,12.2),min((t-12.2)*45,85),0)':w='if(gt(t,12.2),130,76)':h='if(gt(t,12.2),64,140)':color=0xfacc15@1:t=fill",
      // Incoming Striker growing bigger in center distance
      "drawbox=x='560-sin(t*1.2)*110':y='430-min(t*11,140)':w='26+min(t*3.2,46)':h='42+min(t*4.5,64)':color=0x0ea5e9@1:t=fill",
      // Ball flying straight toward top-right corner of the net (huge scale up!)
      "drawbox=x='if(lt(t,12.0),570-sin(t*1.2)*100,if(lt(t,14.2),570+(t-12.0)*185,976))':y='if(lt(t,12.0),540-t*8,if(lt(t,14.2),444-(t-12.0)*108,206))':w='if(lt(t,12.0),18,if(lt(t,14.2),18+(t-12.0)*16,52))':h='if(lt(t,12.0),18,if(lt(t,14.2),18+(t-12.0)*16,52))':color=white@1:t=fill",
      // Net impact highlight ring
      "drawbox=x=954:y=184:w=96:h=96:color=0xf59e0b@0.9:t=5:enable='between(t,14.1,16.5)'",
      `drawtext=text='IMPACTO EN RED · 108 KM/H':x=780:y=146:fontsize=20:fontcolor=0xfacc15${fBold}:enable='between(t,14.1,18.2)'`,
      // Camera ID + Timecode
      'drawbox=x=920:y=24:w=328:h=46:color=0x0b0f17@0.90:t=fill',
      `drawtext=text='CAM 3 · GOAL-CAM SUPER-SLO':x=936:y=30:fontsize=14:fontcolor=0xf59e0b${fBold}`,
      `drawtext=text='TC %{pts\\:hms}':x=936:y=49:fontsize=16:fontcolor=white${fMono}`,
    ].join(',');
  }

  // cam4_tactica: High overhead SkyCam tactical radar view
  return [
    'drawbox=x=0:y=0:w=1280:h=720:color=0x0c2e1c@1:t=fill',
    'drawbox=x=70:y=70:w=1140:h=580:color=0x12472a@1:t=fill',
    'drawbox=x=70:y=70:w=1140:h=580:color=white@0.85:t=3',
    'drawbox=x=638:y=70:w=4:h=580:color=white@0.85:t=fill',
    'drawbox=x=70:y=210:w=180:h=300:color=white@0.8:t=3',
    'drawbox=x=1030:y=210:w=180:h=300:color=white@0.8:t=3',
    // Offside VAR virtual blue line tracking last defender
    "drawbox=x='695+min(t*28,430)':y=70:w=3:h=580:color=0x38bdf8@0.95:t=fill",
    // Striker + teammates top-down dots
    "drawbox=x='240+min(t*56,820)':y='460-sin(t*1.4)*95':w=22:h=22:color=0x38bdf8@1:t=fill",
    "drawbox=x='400+min(t*48,680)':y='250+cos(t*1.6)*60':w=20:h=20:color=0x0ea5e9@1:t=fill",
    "drawbox=x='180+t*36':y='340+sin(t*1.9)*45':w=20:h=20:color=0x0ea5e9@1:t=fill",
    // Defenders top-down dots
    "drawbox=x='540+min(t*36,520)':y='380+sin(t*1.5)*65':w=20:h=20:color=0xef4444@1:t=fill",
    "drawbox=x='695+min(t*28,430)':y='310+cos(t*1.7)*50':w=20:h=20:color=0xef4444@1:t=fill",
    "drawbox=x='1185':y='350+if(gt(t,12.5),min((t-12.5)*50,55),sin(t*2.2)*32)':w=20:h=20:color=0xfacc15@1:t=fill",
    // Ball trajectory top-down
    "drawbox=x='if(lt(t,12.0),265+t*66,if(lt(t,14.2),1057+(t-12.0)*78,1222))':y='if(lt(t,12.0),455-sin(t*1.4)*90,if(lt(t,14.2),455-(t-12.0)*65,312))':w=14:h=14:color=white@1:t=fill",
    // VAR Line Badge
    'drawbox=x=32:y=24:w=310:h=36:color=0x0b0f17@0.9:t=fill',
    `drawtext=text='VAR TRACKING · POSICION HABILITADA':x=46:y=35:fontsize=14:fontcolor=0x10b981${fBold}`,
    // Camera ID + Timecode
    'drawbox=x=920:y=24:w=328:h=46:color=0x0b0f17@0.90:t=fill',
    `drawtext=text='CAM 4 · TACTICA ALTA':x=936:y=30:fontsize=14:fontcolor=0xef4444${fBold}`,
    `drawtext=text='TC %{pts\\:hms}':x=936:y=49:fontsize=16:fontcolor=white${fMono}`,
  ].join(',');
}

export function getDemoVideoPath(camId) {
  return path.join(DEMO_DIR, `${camId}.mp4`);
}

let generationPromise = null;

export async function ensureDemoMedia() {
  if (generationPromise) return generationPromise;

  const missing = DEFAULT_DEMO_CAMERAS.filter((c) => {
    const fp = getDemoVideoPath(c.id);
    return !fs.existsSync(fp) || fs.statSync(fp).size < 10_000;
  });

  if (missing.length === 0) {
    return { ready: true, generated: 0 };
  }

  generationPromise = (async () => {
    console.log(`[DemoMedia] Generating ${missing.length} synchronized 720p sports camera feeds via FFmpeg...`);
    await Promise.all(
      missing.map(async (cam, idx) => {
        const outPath = getDemoVideoPath(cam.id);
        const tmpPath = `${outPath}.tmp.mp4`;
        const vf = buildCameraFilter(cam.id);
        // Subtle distinct stadium ambience + whistle cue at t=14.2s
        const freq = 220 + idx * 45;
        await runFfmpeg([
          '-y',
          '-f', 'lavfi',
          '-i', `color=c=0x0b0f17:s=1280x720:r=${DEMO_FPS}:d=${DEMO_DURATION_SEC}`,
          '-f', 'lavfi',
          '-i', `anoisesrc=d=${DEMO_DURATION_SEC}:c=pink:a=0.025,aeval=val(0)+0.08*sin(2*PI*${freq}*t)*between(t\\,14.2\\,15.0)`,
          '-vf', vf,
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-pix_fmt', 'yuv420p',
          '-g', '15',
          '-keyint_min', '15',
          '-crf', '26',
          '-c:a', 'aac',
          '-ar', '48000',
          '-ac', '2',
          '-b:a', '128k',
          '-movflags', '+faststart',
          tmpPath,
        ]);
        fs.renameSync(tmpPath, outPath);
      })
    );
    console.log('[DemoMedia] Synchronized 4-camera sports feeds ready.');
    return { ready: true, generated: missing.length };
  })().finally(() => {
    generationPromise = null;
  });

  return generationPromise;
}
