const express = require('express');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const http = require('http');
const os = require('os');

// ─── Paths ───────────────────────────────────────────────────────
const TOOLS_DIR = path.join(__dirname, 'tools');
const FFMPEG_PATH = path.join(TOOLS_DIR, 'ffmpeg.exe');
const FFPROBE_PATH = path.join(TOOLS_DIR, 'ffprobe.exe');
const MEDIAMTX_PATH = path.join(TOOLS_DIR, 'mediamtx.exe');
const MEDIAMTX_YML = path.join(__dirname, 'mediamtx-custom.yml');
const BUFFER_DIR = path.join(__dirname, 'buffer');
const REPLAY_DIR = path.join(__dirname, 'replays');
const SAVED_REPLAYS_DIR = path.join(__dirname, 'saved_replays');
const HLS_DIR = path.join(__dirname, 'hls');
const CONFIG_PATH = path.join(__dirname, 'config.json');

// ─── State ───────────────────────────────────────────────────────
let config = loadConfig();
let cameraProcesses = {};    // { cam1: { segment: ChildProcess, mjpeg: ChildProcess } }
let mjpegClients = {};       // { cam1: Set<Response> }
let latestFrames = {};       // { cam1: Buffer }
let mediamtxProcess = null;
let replayState = {
  active: false,
  cameraId: null,
  duration: 0,
  process: null,
  startedAt: null,
  replayFile: null
};
let wsClients = new Set();

// ─── Helpers ─────────────────────────────────────────────────────
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    console.error('Config load error:', e.message);
    return { cameras: [], bufferDurationSeconds: 300, segmentDurationSeconds: 5, serverPort: 3000, mediamtxRtspPort: 8554, replayStreamName: 'replay', defaultReplayDuration: 15 };
  }
}

function saveConfig() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function broadcast(data) {
  const msg = JSON.stringify(data);
  wsClients.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  });
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

function buildRtspUrl(cam) {
  let url = cam.rtspUrl;
  if (cam.username && cam.password) {
    // Insert credentials into RTSP URL: rtsp://user:pass@host:port/path
    url = url.replace('rtsp://', `rtsp://${encodeURIComponent(cam.username)}:${encodeURIComponent(cam.password)}@`);
  }
  return url;
}

function log(msg) {
  const ts = new Date().toLocaleTimeString('tr-TR');
  console.log(`[${ts}] ${msg}`);
}

// ─── MediaMTX ────────────────────────────────────────────────────
function generateMediaMTXConfig() {
  const yml = `
# MediaMTX - Camera Replay System Config
logLevel: warn
logDestinations: [stdout]

api: yes
apiAddress: :9997

rtsp: yes
rtspAddress: :${config.mediamtxRtspPort}
rtspTransports: [tcp, udp]

rtmp: no
hls: no
webrtc: no
srt: no

paths:
  replay:
    source: publisher
    sourceOnDemand: no
`.trim();
  fs.writeFileSync(MEDIAMTX_YML, yml, 'utf8');
}

function startMediaMTX() {
  return new Promise((resolve) => {
    generateMediaMTXConfig();
    log('MediaMTX başlatılıyor...');

    mediamtxProcess = spawn(MEDIAMTX_PATH, [MEDIAMTX_YML], {
      cwd: TOOLS_DIR,
      windowsHide: true
    });

    mediamtxProcess.stdout.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg) log(`[MediaMTX] ${msg}`);
    });

    mediamtxProcess.stderr.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg) log(`[MediaMTX] ${msg}`);
    });

    mediamtxProcess.on('error', (err) => {
      log(`[MediaMTX] Hata: ${err.message}`);
    });

    mediamtxProcess.on('close', (code) => {
      log(`[MediaMTX] Kapandı (kod: ${code})`);
      mediamtxProcess = null;
    });

    // Give it a moment to start
    setTimeout(() => {
      log('MediaMTX hazır');
      resolve();
    }, 2000);
  });
}

function stopMediaMTX() {
  if (mediamtxProcess) {
    mediamtxProcess.kill('SIGTERM');
    mediamtxProcess = null;
  }
}

// ─── Camera Buffer (Segment Recording) ──────────────────────────
function startCameraBuffer(cam) {
  if (!cam.enabled || !cam.rtspUrl) return;

  const camBufferDir = path.join(BUFFER_DIR, cam.id);
  ensureDir(camBufferDir);

  const rtspUrl = buildRtspUrl(cam);
  log(`[${cam.id}] Buffer başlatılıyor: ${cam.rtspUrl}`);

  // Segment recording - no re-encode, just copy
  const segmentArgs = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-rtsp_transport', 'tcp',
    '-use_wallclock_as_timestamps', '1',
    '-timeout', '10000000',     // 10s connection timeout
    '-i', rtspUrl,
    '-c', 'copy',
    '-an',                       // No audio for lower disk usage
    '-f', 'segment',
    '-segment_time', String(config.segmentDurationSeconds),
    '-segment_format', 'mkv',
    '-reset_timestamps', '1',
    '-strftime', '1',
    path.join(camBufferDir, '%Y-%m-%d_%H-%M-%S.mkv')
  ];

  const segProcess = spawn(FFMPEG_PATH, segmentArgs, { windowsHide: true });

  segProcess.stderr.on('data', (data) => {
    const msg = data.toString().trim();
    if (msg && !msg.includes('Last message repeated')) {
      log(`[${cam.id}/seg] ${msg.substring(0, 200)}`);
    }
  });

  segProcess.on('error', (err) => {
    log(`[${cam.id}] Segment FFmpeg hata: ${err.message}`);
    broadcast({ type: 'camera_status', cameraId: cam.id, status: 'error', message: err.message });
  });

  segProcess.on('close', (code) => {
    log(`[${cam.id}] Segment process kapandı (kod: ${code})`);
    broadcast({ type: 'camera_status', cameraId: cam.id, status: 'disconnected' });

    // Auto-restart after 5 seconds if camera is still enabled
    const currentCam = config.cameras.find(c => c.id === cam.id);
    if (currentCam && currentCam.enabled) {
      log(`[${cam.id}] 5 saniye sonra yeniden başlatılacak...`);
      setTimeout(() => startCameraBuffer(currentCam), 5000);
    }
  });

  // Store process reference
  if (!cameraProcesses[cam.id]) cameraProcesses[cam.id] = {};
  cameraProcesses[cam.id].segment = segProcess;

  // Start MJPEG for live preview (low latency)
  startCameraMJPEG(cam);

  // Mark as connected after a delay
  setTimeout(() => {
    if (segProcess.exitCode === null) {
      broadcast({ type: 'camera_status', cameraId: cam.id, status: 'connected' });
      log(`[${cam.id}] Buffer aktif`);
    }
  }, 3000);
}

function startCameraMJPEG(cam) {
  const rtspUrl = buildRtspUrl(cam);

  // MJPEG for web preview - ultra low latency
  const mjpegArgs = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-rtsp_transport', 'tcp',
    '-use_wallclock_as_timestamps', '1',
    '-timeout', '10000000',
    '-i', rtspUrl,
    '-vf', 'scale=640:360,fps=15',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '5',
    'pipe:1'
  ];

  const mjpegProcess = spawn(FFMPEG_PATH, mjpegArgs, { windowsHide: true });

  // Parse JPEG frames from pipe
  let frameBuffer = Buffer.alloc(0);
  const JPEG_START = Buffer.from([0xFF, 0xD8]);
  const JPEG_END = Buffer.from([0xFF, 0xD9]);

  mjpegProcess.stdout.on('data', (chunk) => {
    frameBuffer = Buffer.concat([frameBuffer, chunk]);

    // Extract complete JPEG frames
    while (true) {
      const start = frameBuffer.indexOf(JPEG_START);
      if (start === -1) { frameBuffer = Buffer.alloc(0); break; }
      const end = frameBuffer.indexOf(JPEG_END, start + 2);
      if (end === -1) break;

      const frame = frameBuffer.slice(start, end + 2);
      latestFrames[cam.id] = frame;
      frameBuffer = frameBuffer.slice(end + 2);

      // Push to all connected MJPEG clients
      if (mjpegClients[cam.id]) {
        mjpegClients[cam.id].forEach(res => {
          try {
            res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
            res.write(frame);
            res.write('\r\n');
          } catch (e) { /* client disconnected */ }
        });
      }
    }
  });

  mjpegProcess.stderr.on('data', (data) => {
    const msg = data.toString().trim();
    if (msg && !msg.includes('Last message repeated') && !msg.includes('Past duration') && !msg.includes('deprecated pixel format')) {
      log(`[${cam.id}/mjpeg] ${msg.substring(0, 200)}`);
    }
  });

  mjpegProcess.on('error', (err) => {
    log(`[${cam.id}] MJPEG FFmpeg hata: ${err.message}`);
  });

  mjpegProcess.on('close', (code) => {
    log(`[${cam.id}] MJPEG process kapandı (kod: ${code})`);
  });

  if (!cameraProcesses[cam.id]) cameraProcesses[cam.id] = {};
  cameraProcesses[cam.id].mjpeg = mjpegProcess;
}

function stopCameraBuffer(camId) {
  if (cameraProcesses[camId]) {
    if (cameraProcesses[camId].segment) {
      cameraProcesses[camId].segment.kill('SIGTERM');
    }
    if (cameraProcesses[camId].mjpeg) {
      cameraProcesses[camId].mjpeg.kill('SIGTERM');
    }
    delete cameraProcesses[camId];
  }
}

function stopAllCameras() {
  Object.keys(cameraProcesses).forEach(camId => stopCameraBuffer(camId));
}

// ─── Buffer Cleanup ──────────────────────────────────────────────
function cleanupOldSegments() {
  const maxAge = config.bufferDurationSeconds * 1000; // to ms
  const now = Date.now();

  config.cameras.forEach(cam => {
    const camDir = path.join(BUFFER_DIR, cam.id);
    if (!fs.existsSync(camDir)) return;

    try {
      const files = fs.readdirSync(camDir);
      files.forEach(file => {
        const filePath = path.join(camDir, file);
        try {
          const stat = fs.statSync(filePath);
          if (now - stat.mtimeMs > maxAge) {
            fs.unlinkSync(filePath);
          }
        } catch (e) { /* skip locked files */ }
      });
    } catch (e) { /* skip errors */ }
  });
}

// ─── Replay ──────────────────────────────────────────────────────
function getBufferSegments(camId, durationSeconds) {
  const camDir = path.join(BUFFER_DIR, camId);
  if (!fs.existsSync(camDir)) return [];

  const files = fs.readdirSync(camDir)
    .filter(f => f.endsWith('.mkv'))
    .map(f => ({
      name: f,
      path: path.join(camDir, f),
      mtime: fs.statSync(path.join(camDir, f)).mtimeMs
    }))
    .sort((a, b) => b.mtime - a.mtime);

  // Get the most recent segments that cover the requested duration
  const segDuration = config.segmentDurationSeconds;
  const neededSegments = Math.ceil(durationSeconds / segDuration) + 1; // +1 for safety
  const selected = files.slice(0, neededSegments).reverse(); // oldest first

  return selected;
}

async function startReplay(cameraId, durationSeconds) {
  // Stop any existing replay
  if (replayState.active) {
    await stopReplay();
    // Small delay to let MediaMTX clean up
    await new Promise(r => setTimeout(r, 1000));
  }

  const segments = getBufferSegments(cameraId, durationSeconds);
  if (segments.length === 0) {
    throw new Error('Buffer boş - henüz yeterli kayıt yok');
  }

  log(`[Replay] ${cameraId} için ${durationSeconds}s replay başlatılıyor (${segments.length} segment)`);

  ensureDir(REPLAY_DIR);

  // Create concat file list
  const concatListPath = path.join(REPLAY_DIR, 'concat_list.txt');
  const concatContent = segments.map(s => `file '${s.path.replace(/\\/g, '/')}'`).join('\n');
  fs.writeFileSync(concatListPath, concatContent, 'utf8');

  // Save replay permanently in saved_replays folder
  ensureDir(SAVED_REPLAYS_DIR);
  const now = new Date();
  const timestamp = now.toISOString().replace(/[:.]/g, '-').substring(0, 19);
  const cam = config.cameras.find(c => c.id === cameraId);
  const camLabel = cam ? cam.name.replace(/\s+/g, '_') : cameraId;
  const savedFile = path.join(SAVED_REPLAYS_DIR, `${camLabel}_${timestamp}_${durationSeconds}s.mp4`);
  const replayFile = savedFile;

  return new Promise((resolve, reject) => {
    const concatArgs = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', concatListPath,
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an',
      replayFile
    ];

    log(`[Replay] Segmentler birleştiriliyor...`);
    const concatProcess = spawn(FFMPEG_PATH, concatArgs, { windowsHide: true });

    concatProcess.stderr.on('data', (data) => {
      log(`[Replay/concat] ${data.toString().trim().substring(0, 200)}`);
    });

    concatProcess.on('close', (code) => {
      if (code !== 0) {
        reject(new Error('Segment birleştirme başarısız'));
        return;
      }

      log(`[Replay] Birleştirme tamamlandı, RTSP push başlatılıyor...`);

      // Now push the concatenated file as RTSP stream to MediaMTX
      const rtspUrl = `rtsp://localhost:${config.mediamtxRtspPort}/${config.replayStreamName}`;

      const pushArgs = [
        '-hide_banner',
        '-loglevel', 'warning',
        '-stream_loop', '-1',     // Loop forever until stopped
        '-re',                    // Read at native framerate (real-time playback)
        '-i', replayFile,
        '-c', 'copy',
        '-f', 'rtsp',
        '-rtsp_transport', 'tcp',
        rtspUrl
      ];

      const pushProcess = spawn(FFMPEG_PATH, pushArgs, { windowsHide: true });

      pushProcess.stderr.on('data', (data) => {
        log(`[Replay/push] ${data.toString().trim().substring(0, 200)}`);
      });

      pushProcess.on('error', (err) => {
        log(`[Replay] Push hata: ${err.message}`);
        replayState.active = false;
        broadcast({ type: 'replay_status', active: false, error: err.message });
      });

      pushProcess.on('close', (pushCode) => {
        log(`[Replay] Push tamamlandı (kod: ${pushCode})`);
        replayState.active = false;
        replayState.process = null;
        broadcast({ type: 'replay_status', active: false, finished: true });

        // Replay file kept permanently in saved_replays
        log(`[Replay] Dosya kaydedildi: ${replayFile}`);
      });

      replayState = {
        active: true,
        cameraId: cameraId,
        duration: durationSeconds,
        process: pushProcess,
        startedAt: Date.now(),
        replayFile: replayFile
      };

      const localIP = getLocalIP();
      broadcast({
        type: 'replay_status',
        active: true,
        cameraId: cameraId,
        duration: durationSeconds,
        rtspUrl: `rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}`
      });

      resolve({
        rtspUrl: `rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}`,
        cameraId: cameraId,
        duration: durationSeconds,
        segments: segments.length
      });
    });
  });
}

async function stopReplay() {
  if (replayState.process) {
    replayState.process.kill('SIGTERM');
    replayState.process = null;
  }
  // Replay file is kept permanently, no deletion
  replayState = { active: false, cameraId: null, duration: 0, process: null, startedAt: null, replayFile: null };
  broadcast({ type: 'replay_status', active: false });
  log('[Replay] Durduruldu');
}

// ─── Express App ─────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// MJPEG live stream endpoint
app.get('/api/stream/:camId/mjpeg', (req, res) => {
  const camId = req.params.camId;

  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    'Connection': 'close',
    'Access-Control-Allow-Origin': '*'
  });

  if (!mjpegClients[camId]) mjpegClients[camId] = new Set();
  mjpegClients[camId].add(res);

  // Send latest frame immediately if available
  if (latestFrames[camId]) {
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${latestFrames[camId].length}\r\n\r\n`);
    res.write(latestFrames[camId]);
    res.write('\r\n');
  }

  req.on('close', () => {
    if (mjpegClients[camId]) mjpegClients[camId].delete(res);
  });
});

// ─── API Routes ──────────────────────────────────────────────────

// Get system status
app.get('/api/status', (req, res) => {
  const localIP = getLocalIP();
  const cameraStatuses = config.cameras.map(cam => ({
    ...cam,
    password: cam.password ? '***' : '',
    bufferActive: !!(cameraProcesses[cam.id] && cameraProcesses[cam.id].segment && cameraProcesses[cam.id].segment.exitCode === null),
    hlsReady: fs.existsSync(path.join(HLS_DIR, cam.id, 'index.m3u8')),
    segmentCount: fs.existsSync(path.join(BUFFER_DIR, cam.id)) ? fs.readdirSync(path.join(BUFFER_DIR, cam.id)).filter(f => f.endsWith('.mkv')).length : 0
  }));

  res.json({
    serverTime: new Date().toISOString(),
    localIP: localIP,
    mediamtxRunning: mediamtxProcess !== null && mediamtxProcess.exitCode === null,
    cameras: cameraStatuses,
    replay: {
      active: replayState.active,
      cameraId: replayState.cameraId,
      duration: replayState.duration,
      startedAt: replayState.startedAt,
      rtspUrl: replayState.active ? `rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}` : null
    },
    config: {
      bufferDurationSeconds: config.bufferDurationSeconds,
      segmentDurationSeconds: config.segmentDurationSeconds,
      defaultReplayDuration: config.defaultReplayDuration,
      replayRtspUrl: `rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}`
    }
  });
});

// Get cameras list
app.get('/api/cameras', (req, res) => {
  res.json(config.cameras.map(cam => ({
    ...cam,
    password: cam.password ? '***' : ''
  })));
});

// Update cameras config
app.post('/api/cameras', (req, res) => {
  const { cameras } = req.body;
  if (!Array.isArray(cameras)) {
    return res.status(400).json({ error: 'cameras must be an array' });
  }

  // Stop all current buffers
  stopAllCameras();

  // Update config
  config.cameras = cameras;
  saveConfig();

  // Restart buffers for enabled cameras
  config.cameras.forEach(cam => {
    if (cam.enabled && cam.rtspUrl) {
      startCameraBuffer(cam);
    }
  });

  res.json({ success: true, message: 'Kameralar güncellendi ve yeniden başlatıldı' });
});

// Update settings
app.post('/api/settings', (req, res) => {
  const { bufferDurationSeconds, segmentDurationSeconds, defaultReplayDuration } = req.body;
  if (bufferDurationSeconds) config.bufferDurationSeconds = bufferDurationSeconds;
  if (segmentDurationSeconds) config.segmentDurationSeconds = segmentDurationSeconds;
  if (defaultReplayDuration) config.defaultReplayDuration = defaultReplayDuration;
  saveConfig();
  res.json({ success: true });
});

// Start replay
app.post('/api/replay', async (req, res) => {
  try {
    const { cameraId, duration } = req.body;
    if (!cameraId) {
      return res.status(400).json({ error: 'cameraId gerekli' });
    }

    const cam = config.cameras.find(c => c.id === cameraId);
    if (!cam) {
      return res.status(404).json({ error: 'Kamera bulunamadı' });
    }

    const replayDuration = duration || config.defaultReplayDuration;
    const result = await startReplay(cameraId, replayDuration);
    res.json({ success: true, ...result });
  } catch (err) {
    log(`[Replay] Hata: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Stop replay
app.post('/api/replay/stop', async (req, res) => {
  await stopReplay();
  res.json({ success: true });
});

// Get replay status
app.get('/api/replay/status', (req, res) => {
  const localIP = getLocalIP();
  res.json({
    active: replayState.active,
    cameraId: replayState.cameraId,
    duration: replayState.duration,
    startedAt: replayState.startedAt,
    rtspUrl: replayState.active ? `rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}` : null
  });
});

// ─── WebSocket ───────────────────────────────────────────────────
const wss = new WebSocket.Server({ server, path: '/ws' });

wss.on('connection', (ws) => {
  wsClients.add(ws);
  log('WebSocket client bağlandı');

  // Send current status
  ws.send(JSON.stringify({
    type: 'connected',
    localIP: getLocalIP(),
    replay: {
      active: replayState.active,
      cameraId: replayState.cameraId,
      rtspUrl: replayState.active ? `rtsp://${getLocalIP()}:${config.mediamtxRtspPort}/${config.replayStreamName}` : null
    }
  }));

  ws.on('close', () => {
    wsClients.delete(ws);
    log('WebSocket client ayrıldı');
  });
});

// ─── Start Everything ────────────────────────────────────────────
async function start() {
  console.log('');
  console.log('╔══════════════════════════════════════════════╗');
  console.log('║   🎬 Camera Replay System v1.0              ║');
  console.log('╚══════════════════════════════════════════════╝');
  console.log('');

  // Ensure directories
  ensureDir(BUFFER_DIR);
  ensureDir(REPLAY_DIR);
  ensureDir(SAVED_REPLAYS_DIR);
  ensureDir(HLS_DIR);

  // Start MediaMTX
  await startMediaMTX();

  // Start camera buffers
  config.cameras.forEach(cam => {
    if (cam.enabled && cam.rtspUrl) {
      startCameraBuffer(cam);
    }
  });

  // Cleanup timer - every 30 seconds
  setInterval(cleanupOldSegments, 30000);

  // Start web server
  const PORT = config.serverPort || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    const localIP = getLocalIP();
    console.log(`📡 Web arayüzü: http://localhost:${PORT}`);
    console.log(`📡 Ağdan erişim: http://${localIP}:${PORT}`);
    console.log(`📺 Replay RTSP:  rtsp://${localIP}:${config.mediamtxRtspPort}/${config.replayStreamName}`);
    console.log('');
    console.log('─────────────────────────────────────────────');
    console.log('Tarayıcınızda http://localhost:3000 adresini açın');
    console.log('ve kamera bilgilerini girin.');
    console.log('─────────────────────────────────────────────');
    console.log('');
  });
}

// ─── Graceful Shutdown ───────────────────────────────────────────
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

function shutdown() {
  log('Sistem kapatılıyor...');
  stopAllCameras();
  stopReplay();
  stopMediaMTX();
  process.exit(0);
}

start().catch(err => {
  console.error('Başlatma hatası:', err);
  process.exit(1);
});
