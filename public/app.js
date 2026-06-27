/* ═══════════════════════════════════════════════════
   Camera Replay System - Frontend Application
   ═══════════════════════════════════════════════════ */

// ─── State ───────────────────────────────────────────
let state = {
  cameras: [],
  replayDuration: 10,
  replayActive: false,
  replayCameraId: null,
  ws: null,
  mjpegStarted: {},
  serverIP: 'localhost'
};

// ─── Initialization ──────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initWebSocket();
  initEventListeners();
  fetchStatus();
  // Periodic status refresh
  setInterval(fetchStatus, 3000);
  // Clock
  setInterval(updateClock, 1000);
  updateClock();
});

// ─── Clock ───────────────────────────────────────────
function updateClock() {
  const now = new Date();
  const time = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  document.getElementById('server-time').textContent = time;
}

// ─── WebSocket ───────────────────────────────────────
function initWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws`;

  state.ws = new WebSocket(wsUrl);

  state.ws.onopen = () => {
    console.log('WebSocket bağlandı');
  };

  state.ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      handleWSMessage(data);
    } catch (e) {
      console.error('WS mesaj hatası:', e);
    }
  };

  state.ws.onclose = () => {
    console.log('WebSocket kapandı, 3s sonra yeniden bağlanılacak...');
    setTimeout(initWebSocket, 3000);
  };

  state.ws.onerror = (err) => {
    console.error('WebSocket hatası:', err);
  };
}

function handleWSMessage(data) {
  switch (data.type) {
    case 'connected':
      state.serverIP = data.localIP;
      break;

    case 'camera_status':
      updateCameraLED(data.cameraId, data.status);
      if (data.status === 'connected') {
        showToast(`${data.cameraId} bağlandı`, 'success');
        initMJPEGStream(data.cameraId);
      } else if (data.status === 'disconnected') {
        showToast(`${data.cameraId} bağlantı kesildi`, 'error');
      } else if (data.status === 'error') {
        showToast(`${data.cameraId} hata: ${data.message}`, 'error');
      }
      break;

    case 'replay_status':
      handleReplayStatus(data);
      break;
  }
}

// ─── API Calls ───────────────────────────────────────
async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();

    state.serverIP = data.localIP;
    state.cameras = data.cameras;

    // Update RTSP URL display
    document.getElementById('rtsp-url-display').textContent = data.config.replayRtspUrl;

    // Update MediaMTX status
    const mtxStatus = document.getElementById('mediamtx-status');
    if (data.mediamtxRunning) {
      mtxStatus.className = 'status-pill status-online';
      mtxStatus.querySelector('.status-text').textContent = 'MediaMTX Aktif';
    } else {
      mtxStatus.className = 'status-pill status-offline';
      mtxStatus.querySelector('.status-text').textContent = 'MediaMTX Kapalı';
    }

    // Update camera states
    data.cameras.forEach(cam => {
      // Update name
      const nameEl = document.getElementById(`name-${cam.id}`);
      if (nameEl) nameEl.textContent = cam.name || cam.id;

      // Update LED
      if (cam.bufferActive) {
        updateCameraLED(cam.id, 'connected');
        // Start MJPEG stream
        initMJPEGStream(cam.id);
      } else if (cam.enabled) {
        updateCameraLED(cam.id, 'buffering');
      } else {
        updateCameraLED(cam.id, 'disconnected');
      }

      // Update segment count
      const segEl = document.getElementById(`segments-${cam.id}`);
      if (segEl) segEl.textContent = `${cam.segmentCount} seg`;

      // Update replay button state
      const replayBtn = document.getElementById(`replay-btn-${cam.id}`);
      if (replayBtn) {
        replayBtn.disabled = !cam.bufferActive || cam.segmentCount < 2;
      }
    });

    // Update replay state
    handleReplayStatus(data.replay);

    // Update settings inputs
    document.getElementById('setting-buffer-duration').value = data.config.bufferDurationSeconds;
    document.getElementById('setting-segment-duration').value = data.config.segmentDurationSeconds;

  } catch (e) {
    console.error('Status fetch hatası:', e);
  }
}

async function saveCamerasConfig(cameras) {
  try {
    const res = await fetch('/api/cameras', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cameras })
    });
    const data = await res.json();
    if (data.success) {
      showToast('Kameralar kaydedildi ve başlatıldı', 'success');
    } else {
      showToast(`Hata: ${data.error}`, 'error');
    }
  } catch (e) {
    showToast(`Bağlantı hatası: ${e.message}`, 'error');
  }
}

async function saveSettings() {
  try {
    const bufferDuration = parseInt(document.getElementById('setting-buffer-duration').value);
    const segmentDuration = parseInt(document.getElementById('setting-segment-duration').value);

    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bufferDurationSeconds: bufferDuration,
        segmentDurationSeconds: segmentDuration
      })
    });
  } catch (e) {
    console.error('Settings save error:', e);
  }
}

async function triggerReplay(cameraId) {
  try {
    showToast(`${cameraId} replay hazırlanıyor...`, 'info');

    const replayStatusDisplay = document.getElementById('replay-status-display');
    replayStatusDisplay.className = 'replay-processing';
    replayStatusDisplay.querySelector('.replay-status-icon').textContent = '⏳';
    replayStatusDisplay.querySelector('.replay-status-text').textContent = 'İşleniyor...';

    const res = await fetch('/api/replay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cameraId: cameraId,
        duration: state.replayDuration
      })
    });

    const data = await res.json();
    if (data.success) {
      showToast(`Replay başlatıldı! RTSP: ${data.rtspUrl}`, 'success');
    } else {
      showToast(`Replay hatası: ${data.error}`, 'error');
      replayStatusDisplay.className = 'replay-idle';
      replayStatusDisplay.querySelector('.replay-status-icon').textContent = '⏸️';
      replayStatusDisplay.querySelector('.replay-status-text').textContent = 'Hazır';
    }
  } catch (e) {
    showToast(`Replay hatası: ${e.message}`, 'error');
  }
}

async function stopReplay() {
  try {
    await fetch('/api/replay/stop', { method: 'POST' });
    showToast('Replay durduruldu', 'info');
  } catch (e) {
    showToast(`Durdurma hatası: ${e.message}`, 'error');
  }
}

// ─── MJPEG Stream ────────────────────────────────────
function initMJPEGStream(cameraId) {
  if (state.mjpegStarted[cameraId]) return;

  const imgEl = document.getElementById(`video-${cameraId}`);
  const overlayEl = document.getElementById(`overlay-${cameraId}`);
  if (!imgEl) return;

  imgEl.src = `/api/stream/${cameraId}/mjpeg`;
  state.mjpegStarted[cameraId] = true;

  imgEl.onload = () => {
    if (overlayEl) overlayEl.classList.add('hidden');
  };

  imgEl.onerror = () => {
    state.mjpegStarted[cameraId] = false;
    // Retry after 3 seconds
    setTimeout(() => initMJPEGStream(cameraId), 3000);
  };
}

// ─── UI Updates ──────────────────────────────────────
function updateCameraLED(cameraId, status) {
  const led = document.getElementById(`led-${cameraId}`);
  if (!led) return;

  led.className = 'camera-led';
  if (status === 'connected') {
    led.classList.add('connected');
  } else if (status === 'buffering') {
    led.classList.add('buffering');
  }
  // 'disconnected' or 'error' stays with default red
}

function handleReplayStatus(data) {
  const replayStatusDisplay = document.getElementById('replay-status-display');
  const stopBtn = document.getElementById('btn-stop-replay');

  // Remove all replaying states
  document.querySelectorAll('.camera-card').forEach(card => card.classList.remove('replaying'));
  document.querySelectorAll('.replay-btn').forEach(btn => btn.classList.remove('active-replay'));

  if (data.active) {
    state.replayActive = true;
    state.replayCameraId = data.cameraId;

    replayStatusDisplay.className = 'replay-active';
    replayStatusDisplay.querySelector('.replay-status-icon').textContent = '🔴';
    replayStatusDisplay.querySelector('.replay-status-text').textContent = `${data.cameraId} - ${data.duration}s`;

    stopBtn.disabled = false;

    // Highlight the active camera
    const card = document.getElementById(`camera-card-${data.cameraId}`);
    if (card) card.classList.add('replaying');

    const btn = document.getElementById(`replay-btn-${data.cameraId}`);
    if (btn) btn.classList.add('active-replay');

    // Update RTSP URL with replay URL
    if (data.rtspUrl) {
      document.getElementById('rtsp-url-display').textContent = data.rtspUrl;
    }
  } else {
    state.replayActive = false;
    state.replayCameraId = null;

    replayStatusDisplay.className = 'replay-idle';
    replayStatusDisplay.querySelector('.replay-status-icon').textContent = '⏸️';
    replayStatusDisplay.querySelector('.replay-status-text').textContent = 'Hazır';

    stopBtn.disabled = true;

    if (data.finished) {
      showToast('Replay tamamlandı', 'info');
    }
  }
}

// ─── Event Listeners ─────────────────────────────────
function initEventListeners() {
  // Replay buttons
  document.querySelectorAll('.replay-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const camId = btn.dataset.cam;
      triggerReplay(camId);
    });
  });

  // Duration buttons
  document.querySelectorAll('.dur-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.dur-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.replayDuration = parseInt(btn.dataset.dur);
    });
  });

  // Stop replay
  document.getElementById('btn-stop-replay').addEventListener('click', stopReplay);

  // Copy RTSP URL
  document.getElementById('btn-copy-rtsp').addEventListener('click', () => {
    const url = document.getElementById('rtsp-url-display').textContent;
    navigator.clipboard.writeText(url).then(() => {
      showToast('RTSP adresi kopyalandı', 'success');
    }).catch(() => {
      // Fallback
      const textArea = document.createElement('textarea');
      textArea.value = url;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      showToast('RTSP adresi kopyalandı', 'success');
    });
  });

  // Settings modal
  document.getElementById('btn-settings').addEventListener('click', openSettings);
  document.getElementById('btn-close-settings').addEventListener('click', closeSettings);
  document.getElementById('btn-cancel-settings').addEventListener('click', closeSettings);
  document.querySelector('.modal-backdrop').addEventListener('click', closeSettings);
  document.getElementById('btn-save-settings').addEventListener('click', handleSaveSettings);

  // Keyboard shortcut: 1-4 for replay, Escape for stop
  document.addEventListener('keydown', (e) => {
    // Don't trigger if in input field
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    const camKeys = { '1': 'cam1', '2': 'cam2', '3': 'cam3', '4': 'cam4' };

    if (camKeys[e.key]) {
      const camId = camKeys[e.key];
      const btn = document.getElementById(`replay-btn-${camId}`);
      if (btn && !btn.disabled) {
        triggerReplay(camId);
      }
    } else if (e.key === 'Escape') {
      if (!document.getElementById('settings-modal').classList.contains('hidden')) {
        closeSettings();
      } else if (state.replayActive) {
        stopReplay();
      }
    }
  });
}

// ─── Settings Modal ──────────────────────────────────
function openSettings() {
  const modal = document.getElementById('settings-modal');
  const grid = document.getElementById('camera-settings-grid');

  // Populate camera config cards
  grid.innerHTML = '';
  const cams = state.cameras.length > 0 ? state.cameras : [
    { id: 'cam1', name: 'Kamera 1', rtspUrl: '', username: '', password: '', enabled: false },
    { id: 'cam2', name: 'Kamera 2', rtspUrl: '', username: '', password: '', enabled: false },
    { id: 'cam3', name: 'Kamera 3', rtspUrl: '', username: '', password: '', enabled: false },
    { id: 'cam4', name: 'Kamera 4', rtspUrl: '', username: '', password: '', enabled: false }
  ];

  cams.forEach(cam => {
    const card = document.createElement('div');
    card.className = 'camera-config-card';
    card.innerHTML = `
      <h4>
        📷 ${cam.name}
        <div class="config-toggle">
          <div class="toggle-switch ${cam.enabled ? 'active' : ''}" data-cam="${cam.id}" id="toggle-${cam.id}"></div>
        </div>
      </h4>
      <div class="config-field">
        <label>İsim</label>
        <input type="text" value="${cam.name}" placeholder="Kamera Adı" id="cfg-name-${cam.id}">
      </div>
      <div class="config-field">
        <label>RTSP URL</label>
        <input type="text" value="${cam.rtspUrl}" placeholder="rtsp://192.168.1.100:554/stream" id="cfg-url-${cam.id}">
      </div>
      <div class="config-field">
        <label>Kullanıcı Adı</label>
        <input type="text" value="${cam.username}" placeholder="admin" id="cfg-user-${cam.id}">
      </div>
      <div class="config-field">
        <label>Şifre</label>
        <input type="password" value="${cam.password === '***' ? '' : cam.password}" placeholder="••••••" id="cfg-pass-${cam.id}">
      </div>
    `;
    grid.appendChild(card);
  });

  // Toggle switches
  document.querySelectorAll('.toggle-switch').forEach(toggle => {
    toggle.addEventListener('click', () => {
      toggle.classList.toggle('active');
    });
  });

  modal.classList.remove('hidden');
}

function closeSettings() {
  document.getElementById('settings-modal').classList.add('hidden');
}

async function handleSaveSettings() {
  const cameras = ['cam1', 'cam2', 'cam3', 'cam4'].map(camId => ({
    id: camId,
    name: document.getElementById(`cfg-name-${camId}`)?.value || camId,
    rtspUrl: document.getElementById(`cfg-url-${camId}`)?.value || '',
    username: document.getElementById(`cfg-user-${camId}`)?.value || '',
    password: document.getElementById(`cfg-pass-${camId}`)?.value || '',
    enabled: document.getElementById(`toggle-${camId}`)?.classList.contains('active') || false
  }));

  // Save camera config
  await saveCamerasConfig(cameras);

  // Save general settings
  await saveSettings();

  // Close modal and refresh
  closeSettings();
  setTimeout(fetchStatus, 2000);
}

// ─── Toast Notifications ─────────────────────────────
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  const icons = {
    success: '✅',
    error: '❌',
    info: 'ℹ️',
    warning: '⚠️'
  };

  toast.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span>${message}</span>`;
  container.appendChild(toast);

  // Auto remove after 4 seconds
  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}
