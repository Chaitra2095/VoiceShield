// app.js — VoiceShield Main Application
// Socket.io client + state management + all page controllers

// AUTH GUARD — redirect to login if no token
(function authGuard() {
  const token = localStorage.getItem('vs_token');
  if (!token) {
    window.location.href = '/login.html';
    return;
  }
  // Verify token is still valid
  fetch('/api/auth/verify', {
    headers: { Authorization: 'Bearer ' + token },
  }).then(r => r.json()).then(data => {
    if (!data.ok) {
      localStorage.removeItem('vs_token');
      localStorage.removeItem('vs_user');
      window.location.href = '/login.html';
    }
  }).catch(() => {
    // Server unreachable — allow app to load, socket will show disconnected
  });
})();

// Helper: get auth token for API calls
function getAuthToken() {
  return localStorage.getItem('vs_token') || '';
}

// Helper: authenticated fetch wrapper
async function authFetch(url, options = {}) {
  const token = getAuthToken();
  return fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization:  'Bearer ' + token,
      ...(options.headers || {}),
    },
  });
}

const BACKEND = window.location.origin; // same server serves frontend

// ── Global State ──────────────────────────────────────────
const APP = {
  socket:       null,
  audio:        null,
  dashboard:    null,
  isActive:     false,
  isDanger:     false,
  sessionStart: null,
  alertCount:   0,
  currentSosId: null,
  settings:     {},
  contacts:     [],
  activityLog:  [],
  location:     { lat: 0, lng: 0, str: '' },
  sessionTimer: null,
  idleWaveRAF:  null,
};

// ── DOM helpers ───────────────────────────────────────────
const $  = (sel, ctx = document) => ctx.querySelector(sel);
const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];
function esc(s) {
  return String(s).replace(/[&<>"']/g, m =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;' }[m])
  );
}

// ── Clock ─────────────────────────────────────────────────
function startClock() {
  const el = $('#clock');
  function tick() {
    const n = new Date();
    if (el) el.textContent =
      n.getHours().toString().padStart(2,'0') + ':' +
      n.getMinutes().toString().padStart(2,'0');
  }
  tick();
  setInterval(tick, 1000);
}

// ── Toast ─────────────────────────────────────────────────
function toast(msg, type = '') {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 3000);
}

// ── Navigation ────────────────────────────────────────────
function navTo(page) {
  $$('.page').forEach(p => p.classList.remove('active'));
  $$('.nav-btn').forEach(b => b.classList.remove('active'));
  const pg = $(`#page-${page}`);
  const nb = $(`[data-page="${page}"]`);
  if (pg) pg.classList.add('active');
  if (nb) nb.classList.add('active');
  if (page === 'emergency') renderContacts();
  if (page === 'dashboard') APP.dashboard?.setSystemState(
    APP.isDanger ? 'danger' : APP.isActive ? 'listening' : 'idle'
  );
}

// ── Socket.io Setup ───────────────────────────────────────
function initSocket() {
  APP.socket = io(BACKEND, { transports: ['websocket', 'polling'] });

  const connDot  = $('#connDot');
  const connText = $('#connText');

  APP.socket.on('connect', () => {
    console.log('[WS] Connected:', APP.socket.id);
    if (connDot)  { connDot.className = 'conn-dot connected'; }
    if (connText) connText.textContent = 'Connected';
    // Mirror to About page connection indicators
    const connDot2  = $('#connDot2');
    const connText2 = $('#connText2');
    if (connDot2)  { connDot2.className = 'conn-dot connected'; }
    if (connText2) connText2.textContent = 'Connected to backend';
    logLocal('SYSTEM', 'Connected to VoiceShield server');
    loadContacts();
    loadSettings();
    loadLog();
  });

  APP.socket.on('disconnect', () => {
    if (connDot)  { connDot.className = 'conn-dot error'; }
    if (connText) connText.textContent = 'Disconnected';
    const connDot2  = $('#connDot2');
    const connText2 = $('#connText2');
    if (connDot2)  { connDot2.className = 'conn-dot error'; }
    if (connText2) connText2.textContent = 'Disconnected';
    logLocal('SYSTEM', 'Lost connection to server');
    // If active, deactivate cleanly
    if (APP.isActive) deactivateProtection();
  });

  APP.socket.on('connect_error', () => {
    if (connDot)  { connDot.className = 'conn-dot error'; }
    if (connText) connText.textContent = 'Connection failed';
    const connDot2  = $('#connDot2');
    const connText2 = $('#connText2');
    if (connDot2)  { connDot2.className = 'conn-dot error'; }
    if (connText2) connText2.textContent = 'Connection failed';
  });

  // ── Settings sync ────────────────────────────────────
  APP.socket.on('settings:sync', (settings) => {
    APP.settings = settings;
    applySettingsToUI(settings);
  });

  // ── Analysis results (real audio data from backend) ──
  APP.socket.on('analysis:result', (data) => {
    if (!APP.isActive) return;
    // Update detection scores (dashboard + home page mirror)
    APP.dashboard?.updateScores(data.scores || {});
    // Update waveform from server-computed bars
    if (data.waveformBars) APP.dashboard?.updateFromServer(data.waveformBars);
    // Update confidence metric
    const confEl = $('#dashConfidence');
    if (confEl) {
      confEl.textContent = data.confidence + '%';
      confEl.className = 'metric-val' + (data.confidence > 70 ? ' red' : data.confidence > 40 ? ' amber' : '');
    }
    // Update rep count
    const repEl = $('#dashRep');
    if (repEl) repEl.textContent = data.repCount || 0;
    // Live transcript update
    if (data.transcript) updateTranscriptDisplay(data.transcript, false);
    // Vibrate on high confidence if enabled
    if (data.confidence > 70 && APP.settings.vibration_enabled === 'true' && navigator.vibrate) {
      navigator.vibrate(100);
    }
    // TRIGGER 1: AI Distress — independent score-based check
    checkAIDistressTrigger(data.scores || {});
  });

  // ── Real danger detected by backend ──────────────────
  APP.socket.on('danger:detected', (data) => {
    triggerDangerUI(data);
  });

  APP.socket.on('danger:cleared', () => {
    clearDangerUI();
  });

  APP.socket.on('analysis:reset', () => {
    APP.dashboard?.resetScores();
    APP.dashboard?.setSystemState('idle');
    $('#dashConfidence') && ($('#dashConfidence').textContent = '—');
  });

  // ── SOS feedback ─────────────────────────────────────
  APP.socket.on('sos:dispatching', (data) => {
    toast(`📡 Dispatching SOS to ${data.contactsCount} contact(s)…`);
  });

  APP.socket.on('sos:result', (data) => {
    const sosFl = $('#sosOverlay');
    if (sosFl) { sosFl.classList.add('flash'); setTimeout(() => sosFl.classList.remove('flash'), 600); }
    if (data.sent > 0) {
      toast(`✅ SOS sent! ${data.sent}/${data.contactsCount} SMS delivered`, 'ok');
    } else if (data.contactsCount === 0) {
      toast('⚠️ No contacts added — SOS logged only');
    } else {
      toast(`⚠️ SOS sent but SMS failed (check Twilio config)`, 'err');
    }
    APP.alertCount++;
    updateAlertCountUI();
  });

  // SOS confirmed sent — show false alarm option immediately
  APP.socket.on('sos:sent', (data) => {
    showFalseAlarmBanner(data.sent);
  });

  // SOS cooldown — blocked by 10s debounce on server
  APP.socket.on('sos:cooldown', (data) => {
    const secs = Math.ceil(data.remainingMs / 1000);
    toast(`⏳ SOS cooldown — wait ${secs}s before next alert`);
  });

  // Speech echo / transcript
  APP.socket.on('speech:echo', (data) => {
    updateTranscriptDisplay(data.transcript, data.isFinal);
    // TRIGGER 2: Keyword detection — text-only, independent of audio scores
    if (data.isFinal) checkKeywordTrigger(data.transcript);
  });

  // ── Live log updates ──────────────────────────────────
  APP.socket.on('log:new', (entry) => {
    if (entry) prependLogEntry(entry);
  });

  // ── Protection status confirmation ───────────────────
  APP.socket.on('protection:status', (data) => {
    console.log('[WS] Protection status:', data);
  });
}

// ── Audio Engine Setup ────────────────────────────────────
function initAudio() {
  APP.audio = new AudioEngine(APP.socket);

  APP.audio.onWaveformData = (uint8) => {
    APP.dashboard?.updateFromTimeDomain(uint8);
  };

  APP.audio.onTranscript = (text, isFinal) => {
    updateTranscriptDisplay(text, isFinal);
  };

  APP.audio.onPermissionDenied = () => {
    toast('🎙️ Microphone permission denied — check browser settings', 'err');
    deactivateProtection();
  };

  APP.audio.onError = (msg) => {
    toast('⚠️ Audio error: ' + msg, 'err');
  };
}

// ── Activation ────────────────────────────────────────────
async function activateProtection() {
  if (APP.isActive) return;

  // Request GPS
  getLocation();

  try {
    await APP.audio.start();
  } catch (e) {
    return; // error handled in audio.js callbacks
  }

  APP.isActive = true;
  APP.isDanger = false;
  APP.sessionStart = Date.now();
  APP.alertCount = 0;

  APP.socket.emit('protection:activate');
  APP.dashboard?.setSystemState('listening');
  APP.dashboard?.stopIdleAnimation();

  // Update Home UI
  const btn = $('#activateBtn');
  if (btn) { btn.textContent = '⛔ Deactivate Protection'; btn.classList.add('on'); }
  const orb = $('#homeOrb');
  if (orb) { orb.classList.add('active'); orb.textContent = '🟢'; }
  $$('.pulse-ring').forEach(r => r.classList.add('go'));
  const banner = $('#bgBanner');
  if (banner) banner.classList.add('show');

  updateShieldBadge('active', 'ACTIVE');
  updateHomeStateVal('ACTIVE', 'green');

  startSessionTimer();
  speak("I'm monitoring your safety");
  toast('🛡 Protection Activated', 'ok');
  logLocal('SYSTEM', 'Protection activated — microphone listening');
}

function deactivateProtection() {
  APP.isActive = false;
  APP.isDanger = false;
  APP.sessionStart = null;
  clearInterval(APP.sessionTimer);

  if (APP.audio) APP.audio.stop();
  APP.socket.emit('protection:deactivate');
  APP.dashboard?.setSystemState('idle');
  APP.dashboard?.resetScores();
  APP.dashboard?.startIdleAnimation();

  const btn = $('#activateBtn');
  if (btn) { btn.textContent = '🛡 Activate Protection'; btn.classList.remove('on'); }
  const orb = $('#homeOrb');
  if (orb) { orb.classList.remove('active'); orb.textContent = '🎙️'; }
  $$('.pulse-ring').forEach(r => r.classList.remove('go'));
  const banner = $('#bgBanner');
  if (banner) banner.classList.remove('show');

  clearDangerUI();
  updateShieldBadge('idle', 'IDLE');
  updateHomeStateVal('IDLE', '');
  clearTranscriptDisplay();

  $('#dashConfidence') && ($('#dashConfidence').textContent = '—');
  $('#dashLocation')   && ($('#dashLocation').textContent = 'OFF');
  $('#sessionTime')    && ($('#sessionTime').textContent = '00:00');
  $('#dashTimer')      && ($('#dashTimer').textContent = '00:00');

  toast('🔴 Protection Deactivated');
  logLocal('SYSTEM', 'Protection deactivated');
}

function toggleProtection() {
  if (APP.isActive) deactivateProtection();
  else activateProtection();
}

// ── Session Timer ─────────────────────────────────────────
function startSessionTimer() {
  clearInterval(APP.sessionTimer);
  APP.sessionTimer = setInterval(() => {
    if (!APP.sessionStart) return;
    const s = Math.floor((Date.now() - APP.sessionStart) / 1000);
    const fmt = `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
    if ($('#sessionTime'))  $('#sessionTime').textContent  = fmt;
    if ($('#dashTimer'))    $('#dashTimer').textContent    = fmt;
    if ($('#contactsCount')) $('#contactsCount').textContent = APP.contacts.length;
  }, 1000);
}

// ── Danger UI ─────────────────────────────────────────────
// FIX 1: triggerDangerUI is UI-ONLY. No handleSOSTrigger call.
// SOS is dispatched by the trigger system before danger:detected fires.
// Calling handleSOSTrigger here caused a double-SOS race condition.
function triggerDangerUI(data) {
  if (APP.isDanger) return; // FIX 1: guard against duplicate UI trigger
  APP.isDanger = true;
  APP.alertCount++;
  updateAlertCountUI();

  // Update UI state -- NO page navigation, user stays on current page
  APP.dashboard?.setSystemState('danger');
  updateShieldBadge('danger', 'DANGER');
  updateHomeStateVal('DANGER', 'red');

  const banner = $('#dangerBanner');
  const msg    = $('#dangerMsg');
  if (banner) banner.classList.add('show');
  if (msg) msg.textContent =
    'Voice pattern matched threat. Keyword "' + (data.keyword || APP.settings.panic_keyword) + '" ' +
    'detected x' + (data.repCount || 1) + '. Confidence: ' + (data.confidence || 0) + '%. ' +
    'Dispatching SOS to ' + APP.contacts.length + ' contact(s)...';

  // Flash nav emergency tab dot (visual only -- no page switch)
  const navAlert = $('#navAlert');
  if (navAlert) navAlert.classList.add('show');

  // Vibrate on danger if enabled
  if (APP.settings.vibration_enabled === 'true' && navigator.vibrate) {
    navigator.vibrate([300, 100, 300, 100, 300]);
  }

  speak('Emergency detected. Sending alerts.');
  toast('DANGER DETECTED -- SOS Dispatching!', 'err');
  logLocal('DANGER', 'Danger detected -- confidence ' + data.confidence + '%');
}

// FIX 6: clearDangerUI resets sosActive so system re-arms immediately.
// Pass fromDismiss=false from deactivateProtection to skip danger:dismiss
// socket emit (session is already being torn down).
function clearDangerUI(fromDismiss) {
  APP.isDanger     = false;
  window.sosActive = false; // FIX 6: re-arm trigger system on clear
  APP.dashboard?.setSystemState(APP.isActive ? 'listening' : 'idle');
  updateShieldBadge(APP.isActive ? 'active' : 'idle', APP.isActive ? 'ACTIVE' : 'IDLE');
  updateHomeStateVal(APP.isActive ? 'ACTIVE' : 'IDLE', APP.isActive ? 'green' : '');
  $('#dangerBanner')?.classList.remove('show');
  $('#navAlert')?.classList.remove('show');
  if (fromDismiss !== false) APP.socket.emit('danger:dismiss');
  APP.dashboard?.resetScores();
}

// ── SOS ───────────────────────────────────────────────────
function triggerSOS(triggerType = 'manual') {
  APP.socket.emit('sos:trigger', {
    trigger_type: triggerType,
    latitude:     APP.location.lat,
    longitude:    APP.location.lng,
    location_str: APP.location.str,
  });
  logLocal('SOS', `SOS triggered via ${triggerType} — ${APP.contacts.length} contact(s)`);
}

// =====================================================
// CENTRAL SOS HANDLER
// All 3 triggers funnel here. Prevents duplicate alerts.
// =====================================================
window.sosActive = false;

function handleSOSTrigger(triggerType) {
  if (window.sosActive) {
    console.log('[SOS] Blocked duplicate: ' + triggerType + ' (cooldown active)');
    return;
  }
  window.sosActive = true;
  console.log('[SOS] Triggered by: ' + triggerType);
  const triggerEl = $('#lastTriggerType');
  if (triggerEl) triggerEl.textContent = triggerType;
  getLocationAndSendAlert(triggerType);
  // FIX 2: reset both sosActive AND APP.isDanger after 30s so system fully re-arms
  setTimeout(function() {
    window.sosActive = false;
    APP.isDanger     = false;
    console.log('[SOS] Cooldown reset -- system re-armed');
  }, 30000);
}

function getLocationAndSendAlert(triggerType) {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        APP.location = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          str: `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`,
        };
        console.log(`[SOS] Location acquired: ${APP.location.str}`);
        dispatchSOS(triggerType);
      },
      () => {
        console.warn('[SOS] GPS unavailable — sending without location');
        dispatchSOS(triggerType);
      },
      { enableHighAccuracy: true, timeout: 4000 }
    );
  } else {
    dispatchSOS(triggerType);
  }
}

function dispatchSOS(triggerType) {
  const mapsLink = APP.location.lat
    ? `https://maps.google.com/?q=${APP.location.lat},${APP.location.lng}`
    : 'Location unavailable';

  console.log(`[SOS] ALERT! Trigger: ${triggerType} | Location: ${mapsLink}`);

  // Emit to backend via Socket.io
  APP.socket.emit('sos:trigger', {
    trigger_type: triggerType,
    latitude:     APP.location.lat,
    longitude:    APP.location.lng,
    location_str: APP.location.str,
  });

  logLocal('SOS', `SOS via ${triggerType} — ${mapsLink}`);
}

// =====================================================
// TRIGGER 1: AI DISTRESS DETECTION
// Fires when toneAnomaly >= 80 AND voiceStress >= 60
// Completely independent — uses only audio scores
// =====================================================
function checkAIDistressTrigger(scores) {
  // FIX: skip if not active OR already in danger state (prevents re-trigger spam)
  if (!APP.isActive || APP.isDanger) return;
  if (scores.toneAnomaly >= 80 && scores.stress >= 60) {
    console.log(`[AI_DISTRESS] Threshold met — tone:${scores.toneAnomaly}% stress:${scores.stress}%`);
    handleSOSTrigger('AI_DISTRESS');
  }
}

// =====================================================
// TRIGGER 2: PANIC KEYWORD DETECTION
// Text-only — completely independent of audio scores
// Detects: 'help', 'save me', 'bachao'
// Fires after 3 detections within 10 seconds
// =====================================================
const KEYWORD_TRIGGER = {
  keywords:   ['help', 'save me', 'bachao'],
  counts:     {},   // { keyword: count }
  timestamps: {},   // { keyword: [timestamps] }
  WINDOW_MS:  10000,
  THRESHOLD:  3,
};

function checkKeywordTrigger(transcript) {
  // FIX 4: skip if danger already active or SOS in cooldown
  if (!APP.isActive || !transcript || APP.isDanger || window.sosActive) return;eturn;
  const text = transcript.toLowerCase();
  const now  = Date.now();

  for (const kw of KEYWORD_TRIGGER.keywords) {
    if (!text.includes(kw)) continue;

    // Init tracking arrays
    if (!KEYWORD_TRIGGER.timestamps[kw]) KEYWORD_TRIGGER.timestamps[kw] = [];

    // Add timestamp and prune outside window
    KEYWORD_TRIGGER.timestamps[kw].push(now);
    KEYWORD_TRIGGER.timestamps[kw] = KEYWORD_TRIGGER.timestamps[kw]
      .filter(t => now - t <= KEYWORD_TRIGGER.WINDOW_MS);

    const count = KEYWORD_TRIGGER.timestamps[kw].length;
    console.log(`[KEYWORD] "${kw}" detected ${count}/${KEYWORD_TRIGGER.THRESHOLD} times`);

    if (count >= KEYWORD_TRIGGER.THRESHOLD) {
      // Reset this keyword's window to prevent re-trigger
      KEYWORD_TRIGGER.timestamps[kw] = [];
      handleSOSTrigger('KEYWORD');
    }
  }
}

// =====================================================
// TRIGGER 3: MANUAL SOS BUTTON
// Direct user action — no conditions, fires immediately
// =====================================================
function manualSOSTrigger() {
  console.log('[MANUAL] SOS button pressed');
  handleSOSTrigger('MANUAL');
}

// ── GPS Location ──────────────────────────────────────────
function getLocation() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      APP.location = {
        lat: latitude,
        lng: longitude,
        str: `${latitude.toFixed(5)}° N, ${longitude.toFixed(5)}° E`,
      };
      const coordEl = $('#coordsDisplay');
      if (coordEl) coordEl.textContent = APP.location.str;
      const locEl = $('#dashLocation');
      if (locEl) { locEl.textContent = 'LIVE'; locEl.className = 'metric-val sm green'; }
      logLocal('GPS', `Location acquired: ${APP.location.str}`);
    },
    (err) => {
      APP.location.str = 'Location unavailable';
      console.warn('[GPS] Error:', err.message);
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
}

// ── Transcript Display ────────────────────────────────────
function updateTranscriptDisplay(text, isFinal) {
  const el = $('#transcriptBox');
  if (!el) return;
  const kw = APP.settings.panic_keyword || 'HELP';
  const re = new RegExp(kw, 'gi');
  const highlighted = esc(text).replace(re, `<span class="kw">${kw}</span>`);
  el.innerHTML = highlighted || '<span style="color:var(--txt3)">Listening…</span>';
  if (text.toUpperCase().includes(kw.toUpperCase())) {
    el.classList.add('keyword-hit');
  } else {
    el.classList.remove('keyword-hit');
  }
}

function clearTranscriptDisplay() {
  const el = $('#transcriptBox');
  if (el) { el.innerHTML = '<span style="color:var(--txt3)">Not listening…</span>'; el.classList.remove('keyword-hit'); }
}

// ── Shield Badge ──────────────────────────────────────────
function updateShieldBadge(cls, text) {
  const badge = $('#shieldBadge');
  if (!badge) return;
  badge.className = 'shield-badge ' + cls;
  const txtEl = badge.querySelector('span');
  if (txtEl) txtEl.textContent = text;
}

function updateHomeStateVal(text, colorClass) {
  const el = $('#homeState');
  if (!el) return;
  el.textContent = text;
  el.className = 'metric-val sm' + (colorClass ? ' ' + colorClass : '');
}

function updateAlertCountUI() {
  if ($('#alertCount'))    $('#alertCount').textContent    = APP.alertCount;
  if ($('#dashAlertCount')) $('#dashAlertCount').textContent = APP.alertCount;
}

// ── Contacts API ──────────────────────────────────────────
async function loadContacts() {
  try {
    const res  = await authFetch('/api/contacts');
    const data = await res.json();
    if (data.ok) {
      APP.contacts = data.contacts;
      if ($('#contactsCount')) $('#contactsCount').textContent = APP.contacts.length;
      renderContacts();
    }
  } catch (e) { console.error('[API] loadContacts:', e); }
}

function renderContacts() {
  const list = $('#contactList');
  if (!list) return;
  if (!APP.contacts.length) {
    list.innerHTML = '<div style="text-align:center;padding:14px;color:var(--txt3);font-size:13px">No contacts added yet. Add contacts to receive SOS alerts.</div>';
    return;
  }
  list.innerHTML = APP.contacts.map(c => `
    <div class="contact-card">
      <div class="contact-av">${esc(c.name[0].toUpperCase())}</div>
      <div class="contact-info">
        <div class="contact-name">${esc(c.name)}</div>
        <div class="contact-phone">${esc(c.phone)}${c.relationship ? ' · <span class="contact-rel">' + esc(c.relationship) + '</span>' : ''}</div>
      </div>
      <div class="contact-acts">
        <div class="icn-btn edit" onclick="openEditContact('${c.id}')">✏️</div>
        <div class="icn-btn del"  onclick="deleteContact('${c.id}')">🗑️</div>
      </div>
    </div>
  `).join('');
}

async function saveContact() {
  const id   = $('#modalContactId')?.value;
  const name = $('#modalName')?.value.trim();
  const phone= $('#modalPhone')?.value.trim();
  const rel  = $('#modalRel')?.value.trim();

  // Validate
  let ok = true;
  if (!name) { showInputErr('nameErr','Name is required'); ok=false; }
  else        clearInputErr('nameErr');
  if (!phone || !/^\+?[\d\s\-(). ]{7,20}$/.test(phone)) {
    showInputErr('phoneErr','Enter a valid phone number (include country code, e.g. +91...)');
    ok = false;
  } else clearInputErr('phoneErr');
  if (!ok) return;

  const method = id ? 'PUT' : 'POST';
  const url    = id ? `/api/contacts/${id}` : '/api/contacts';
  try {
    const res  = await fetch(url, {
      method,
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ name, phone, relationship: rel }),
    });
    const data = await res.json();
    if (data.ok) {
      await loadContacts();
      closeModal();
      toast(id ? '✅ Contact updated' : '✅ Contact added', 'ok');
    } else {
      toast('⚠️ ' + (data.errors?.[0]?.msg || 'Save failed'), 'err');
    }
  } catch(e) { toast('⚠️ Network error', 'err'); }
}

async function deleteContact(id) {
  const card = document.querySelector(`[onclick="deleteContact('${id}')"]`)?.closest('.contact-card');
  const name = card?.querySelector('.contact-name')?.textContent || 'this contact';
  const confirmed = await showConfirmDialog(`Remove ${name}?`);
  if (!confirmed) return;
  try {
    const res  = await fetch(`/api/contacts/${id}`, { method:'DELETE' });
    const data = await res.json();
    if (data.ok) {
      await loadContacts();
      toast('🗑️ Contact removed');
    }
  } catch(e) { toast('⚠️ Network error', 'err'); }
}

function openAddContact() {
  if ($('#modalContactId')) $('#modalContactId').value = '';
  if ($('#modalName'))      $('#modalName').value = '';
  if ($('#modalPhone'))     $('#modalPhone').value = '';
  if ($('#modalRel'))       $('#modalRel').value = '';
  if ($('#modalTitle'))     $('#modalTitle').textContent = 'Add Emergency Contact';
  clearInputErr('nameErr'); clearInputErr('phoneErr');
  openModal();
}

function openEditContact(id) {
  const c = APP.contacts.find(c => c.id === id);
  if (!c) return;
  if ($('#modalContactId')) $('#modalContactId').value = id;
  if ($('#modalName'))      $('#modalName').value = c.name;
  if ($('#modalPhone'))     $('#modalPhone').value = c.phone;
  if ($('#modalRel'))       $('#modalRel').value = c.relationship || '';
  if ($('#modalTitle'))     $('#modalTitle').textContent = 'Edit Contact';
  clearInputErr('nameErr'); clearInputErr('phoneErr');
  openModal();
}

function showInputErr(id, msg) {
  const el = $(`#${id}`);
  if (el) el.textContent = msg;
  const inp = el?.previousElementSibling;
  if (inp?.classList) inp.classList.add('err');
}
function clearInputErr(id) {
  const el = $(`#${id}`);
  if (el) el.textContent = '';
  const inp = el?.previousElementSibling;
  if (inp?.classList) inp.classList.remove('err');
}

// ── Settings API ──────────────────────────────────────────
async function loadSettings() {
  try {
    const res = await authFetch('/api/settings');
    const data= await res.json();
    if (data.ok) { APP.settings = data.settings; applySettingsToUI(data.settings); }
  } catch(e) {}
}

function applySettingsToUI(s) {
  if ($('#kwDisplay'))   $('#kwDisplay').textContent = s.panic_keyword || 'HELP';
  if ($('#repToggle'))   $('#repToggle').checked = s.rep_trigger_enabled !== 'false';
  if ($('#locToggle'))   $('#locToggle').checked = s.location_share_enabled !== 'false';
  if ($('#vibToggle'))   $('#vibToggle').checked = s.vibration_enabled === 'true';
}

async function saveKeyword() {
  const kw = $('#kwInput')?.value.trim().toUpperCase();
  const fb = $('#kwFeedback');
  if (!kw || kw.length < 3) {
    if (fb) { fb.className = 'feedback err'; fb.textContent = '✕ Keyword must be at least 3 characters'; }
    return;
  }
  try {
    const res  = await fetch('/api/settings', {
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ panic_keyword: kw }),
    });
    const data = await res.json();
    if (data.ok) {
      APP.settings = data.settings;
      if ($('#kwDisplay')) $('#kwDisplay').textContent = kw;
      if ($('#kwInput'))   $('#kwInput').value = '';
      if (fb) { fb.className = 'feedback ok'; fb.textContent = `✓ Keyword updated to "${kw}"`; setTimeout(()=>{ if(fb) fb.className='feedback'; }, 3000); }
      APP.socket.emit('settings:update', { panic_keyword: kw });
      toast('✅ Keyword saved', 'ok');
    }
  } catch(e) { toast('⚠️ Failed to save keyword', 'err'); }
}

function toggleSetting(key) {
  const el  = $(`#${key}Toggle`);
  if (!el) return;
  const val = el.checked;
  const k   = key === 'rep'  ? 'rep_trigger_enabled'
             : key === 'loc' ? 'location_share_enabled'
             : key === 'vib' ? 'vibration_enabled' : null;
  if (!k) return;
  fetch('/api/settings', {
    method:'PATCH',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ [k]: String(val) }),
  }).then(r=>r.json()).then(d=>{
    if(d.ok) { APP.settings = d.settings; APP.socket.emit('settings:update', { [k]: String(val) }); }
  });
}

// ── Activity Log ──────────────────────────────────────────
async function loadLog() {
  try {
    const res = await authFetch('/api/log?limit=30');
    const data= await res.json();
    if (data.ok) {
      APP.activityLog = data.log;
      renderLog();
    }
  } catch(e) {}
}

function logLocal(type, msg) {
  const now = new Date();
  const t = `${now.getHours().toString().padStart(2,'0')}:${now.getMinutes().toString().padStart(2,'0')}`;
  APP.activityLog.unshift({ type, message: msg, _t: t });
  if (APP.activityLog.length > 30) APP.activityLog.pop();
  renderLog();
}

function prependLogEntry(entry) {
  const now = new Date(entry.created_at * 1000);
  entry._t = `${now.getHours().toString().padStart(2,'0')}:${now.getMinutes().toString().padStart(2,'0')}`;
  APP.activityLog.unshift(entry);
  if (APP.activityLog.length > 30) APP.activityLog.pop();
  renderLog();
}

function renderLog() {
  const el = $('#activityLog');
  if (!el) return;
  if (!APP.activityLog.length) {
    el.innerHTML = '<div class="log-item"><div class="log-t">--:--</div><div class="log-m">No activity yet</div></div>';
    return;
  }
  el.innerHTML = APP.activityLog.slice(0,20).map(l => {
    const t   = l._t || '--:--';
    const cls = ['SOS','DANGER','MANUAL SOS'].includes(l.type) ? ' alert' : l.type === 'SOS' ? ' sos' : '';
    return `<div class="log-item${cls}"><div class="log-t">${esc(t)}</div><div class="log-m"><strong>${esc(l.type)}</strong> — ${esc(l.message)}</div></div>`;
  }).join('');
}

// ── Confirm Dialog (replaces browser confirm()) ──────────
function showConfirmDialog(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal open';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:300px;text-align:center">
        <p style="margin:0 0 18px;font-size:15px">${esc(message)}</p>
        <div style="display:flex;gap:10px;justify-content:center">
          <button class="btn" id="_cfmNo">Cancel</button>
          <button class="btn danger" id="_cfmYes">Remove</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#_cfmYes').onclick = () => { overlay.remove(); resolve(true); };
    overlay.querySelector('#_cfmNo').onclick  = () => { overlay.remove(); resolve(false); };
  });
}

// ── Modal ─────────────────────────────────────────────────
function openModal() { $('#contactModal')?.classList.add('open'); }
function closeModal() { $('#contactModal')?.classList.remove('open'); }

// ── False Alarm Banner ─────────────────────────────────────
function showFalseAlarmBanner(sentCount) {
  // Remove any existing banner first
  const existing = document.getElementById('_falseAlarmBanner');
  if (existing) existing.remove();

  const banner = document.createElement('div');
  banner.id = '_falseAlarmBanner';
  banner.style.cssText = [
    'position:fixed', 'bottom:80px', 'left:50%', 'transform:translateX(-50%)',
    'background:#1a1a2e', 'border:1px solid var(--danger)', 'border-radius:12px',
    'padding:14px 18px', 'z-index:9999', 'text-align:center',
    'font-family:var(--f-mono)', 'font-size:13px', 'color:#fff',
    'box-shadow:0 0 20px rgba(255,23,68,.4)', 'min-width:260px',
  ].join(';');

  banner.innerHTML = `
    <div style="font-size:15px;margin-bottom:10px">
      🚨 SOS Sent to ${sentCount} contact(s)
    </div>
    <div style="color:var(--txt2);font-size:11px;margin-bottom:12px">
      Was this a false alarm?
    </div>
    <div style="display:flex;gap:10px;justify-content:center">
      <button onclick="reportFalseAlarm()" style="
        background:transparent;border:1px solid var(--amber);color:var(--amber);
        padding:6px 14px;border-radius:8px;cursor:pointer;font-size:12px
      ">✓ False Alarm</button>
      <button onclick="confirmEmergency()" style="
        background:var(--danger);border:none;color:#fff;
        padding:6px 14px;border-radius:8px;cursor:pointer;font-size:12px
      ">🚨 Real Emergency</button>
    </div>`;

  document.body.appendChild(banner);

  // Auto-dismiss after 30 seconds
  setTimeout(() => { if (banner.parentNode) banner.remove(); }, 30000);
}

function reportFalseAlarm() {
  document.getElementById('_falseAlarmBanner')?.remove();
  APP.socket.emit('danger:dismiss');
  speak('False alarm confirmed. Alert cancelled.');
  toast('✓ Marked as false alarm', 'ok');
  logLocal('FALSE ALARM', 'User confirmed false alarm after SOS');
}

function confirmEmergency() {
  document.getElementById('_falseAlarmBanner')?.remove();
  speak('Emergency confirmed. Stay safe.');
  toast('🚨 Emergency confirmed — help is on the way', 'err');
  logLocal('CONFIRMED', 'User confirmed real emergency');
}

// ── Text-to-Speech ───────────────────────────────────────
function speak(message) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();          // stop any current speech
  const utter = new SpeechSynthesisUtterance(message);
  utter.lang   = 'en-US';
  utter.rate   = 1.0;
  utter.volume = 1.0;
  window.speechSynthesis.speak(utter);
}

// ── Shake Detection ───────────────────────────────────────
function initShakeDetection() {
  if (!window.DeviceMotionEvent) {
    console.warn('[Shake] DeviceMotion API not supported on this device');
    return;
  }

  const THRESHOLD   = 30;       // acceleration units (m/s²)
  const COOLDOWN_MS = 10000;    // 10 seconds between triggers
  let lastShakeTime = 0;

  window.addEventListener('devicemotion', (e) => {
    if (!APP.isActive) return;  // only detect when protection is on

    const a = e.accelerationIncludingGravity;
    if (!a) return;

    const total = Math.abs(a.x || 0) + Math.abs(a.y || 0) + Math.abs(a.z || 0);
    if (total < THRESHOLD) return;

    const now = Date.now();
    if (now - lastShakeTime < COOLDOWN_MS) return;  // debounce
    lastShakeTime = now;

    console.log(`[Shake] Detected — total acceleration: ${total.toFixed(1)}`);
    toast('📳 Shake detected — triggering SOS!', 'err');
    speak('Shake detected. Sending emergency alert.');
    logLocal('SHAKE', `Shake SOS triggered — acceleration ${total.toFixed(1)}`);
    handleSOSTrigger('shake'); // FIX 5: route through central handler for dedup
  });

  console.log('[Shake] Detection active — threshold:', THRESHOLD);
}

// TRIGGER 3: Manual SOS button (existing UI wiring)
function manualSOS() {
  logLocal('MANUAL SOS', `Manual SOS triggered — ${APP.contacts.length} contact(s) notified`);
  handleSOSTrigger('MANUAL');
}

// ── Dashboard simulate ────────────────────────────────────
function simulateDanger() {
  if (!APP.isActive) { toast('⚠️ Activate protection first!'); return; }
  toast('⚡ Simulating danger event…');
  // Fake keyword detection into the transcript display
  const kw = APP.settings.panic_keyword || 'HELP';
  updateTranscriptDisplay(`${kw} ${kw} ${kw} someone help me please`, true);
  // Send fake speech transcript to backend so it processes it
  APP.socket.emit('speech:transcript', {
    transcript: `${kw} ${kw} ${kw} please help me`,
    isFinal: true,
  });
  // Force audio frame with stressed data
  const fakeSamples = Array.from({ length: 2048 }, () => (Math.random() - 0.5) * 0.8);
  APP.socket.emit('audio:frame', {
    samples: fakeSamples,
    transcript: `${kw} ${kw} ${kw} please help me`,
  });
}

// ── Init ──────────────────────────────────────────────────
function init() {
  startClock();
  initSocket();
  initAudio();
  APP.dashboard = new Dashboard();
  APP.dashboard.startIdleAnimation();
  getLocation();

  // Wire nav buttons
  $$('.nav-btn').forEach(b => {
    b.addEventListener('click', () => navTo(b.dataset.page));
  });

  // Close modal on overlay click
  $('#contactModal')?.addEventListener('click', e => {
    if (e.target === e.currentTarget) closeModal();
  });

  // Start shake detection (mobile devices)
  initShakeDetection();

  // Default page
  navTo('home');

  // Check audio support
  if (!AudioEngine.isSupported()) {
    toast('⚠️ Microphone not supported in this browser', 'err');
  }
  if (!AudioEngine.hasSpeechAPI()) {
    const el = $('#speechSupport');
    if (el) el.textContent = '⚠️ Speech API: Use Chrome for best results';
  }
}

document.addEventListener('DOMContentLoaded', init);

// reportFalseAlarm — overridden to add Firestore + WhatsApp cancellation via REST API
function reportFalseAlarm() {
  document.getElementById('_falseAlarmBanner')?.remove();
  APP.socket.emit('danger:dismiss');
  speak('False alarm confirmed. Alert cancelled.');
  toast('Marked as false alarm', 'ok');
  logLocal('FALSE ALARM', 'User confirmed false alarm after SOS');
  // Update Firestore status + send WhatsApp cancellation message to all contacts
  authFetch('/api/sos/false-alarm', { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      if (data.ok && data.sent > 0) {
        console.log('[FALSE ALARM] Cancellation sent:', data.sent, '/', data.contactsCount);
        toast('Cancellation sent to ' + data.sent + ' contact(s)', 'ok');
      }
    })
    .catch(err => console.error('[FALSE ALARM] API error:', err.message));
}

// =====================================================
// FALSE ALARM SYSTEM
// Sends WhatsApp cancellation, updates Firebase,
// hides danger UI, shows STATUS: SAFE
// =====================================================
async function falseAlarmClick() {
  const btn = document.getElementById('falseAlarmBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }

  try {
    // 1. Call backend — sends WhatsApp cancellation + updates Firestore
    const token = localStorage.getItem('vs_token') || '';
    const res   = await fetch('/api/sos/false-alarm', {
      method:  'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
      },
    });

    const data = await res.json();
    console.log('[FALSE ALARM] Response:', data);

    // 2. Dismiss danger state via Socket.io (resets backend session)
    if (APP.socket) APP.socket.emit('danger:dismiss');

    // 3. Hide danger banner
    const dangerBanner = document.getElementById('dangerBanner');
    if (dangerBanner) dangerBanner.classList.remove('show');

    // 4. Show STATUS: SAFE banner
    const safeBanner = document.getElementById('safeBanner');
    if (safeBanner) {
      safeBanner.style.display = 'block';
      // Auto-hide after 10 seconds
      setTimeout(() => { safeBanner.style.display = 'none'; }, 10000);
    }

    // 5. Update shield badge and home state
    updateShieldBadge(APP.isActive ? 'active' : 'idle', APP.isActive ? 'ACTIVE' : 'IDLE');
    updateHomeStateVal('SAFE', 'green');

    // 6. Update dashboard system state
    APP.isDanger = false;
    APP.dashboard?.setSystemState(APP.isActive ? 'listening' : 'idle');
    APP.dashboard?.resetScores();

    // 7. Hide nav alert dot
    const navAlert = document.getElementById('navAlert');
    if (navAlert) navAlert.classList.remove('show');

    // 8. Speak confirmation
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance('False alarm confirmed. You are safe.');
      u.lang = 'en-US';
      window.speechSynthesis.speak(u);
    }

    // 9. Log locally
    logLocal('FALSE ALARM', 'False alarm confirmed. Contacts notified via WhatsApp.');

    // 10. Show toast with result
    if (data.ok) {
      const msg = data.sent > 0
        ? 'False alarm sent to ' + data.sent + ' contact(s) via WhatsApp'
        : 'False alarm logged (no contacts to notify)';
      toast(msg, 'ok');
    } else {
      toast('False alarm logged (WhatsApp unavailable)', 'ok');
    }

  } catch (err) {
    console.error('[FALSE ALARM] Error:', err.message);
    // Even if API fails, still clear the UI locally
    clearDangerUI();
    toast('False alarm noted (offline mode)', 'ok');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '\u2713 False Alarm'; }
  }
}
