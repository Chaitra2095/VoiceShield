// server.js — VoiceShield Main Backend Server
// Express REST API + Socket.io real-time WebSocket engine

// dotenv MUST be the very first line before any other require
const path = require('path');
const dotenvResult = require('dotenv').config({ path: path.join(__dirname, '.env') });
if (dotenvResult.error) {
  console.error('[ENV] Failed to load .env file:', dotenvResult.error.message);
} else {
  console.log('[ENV] .env loaded ✓');
  console.log('[ENV] TWILIO_ACCOUNT_SID :', process.env.TWILIO_ACCOUNT_SID
    ? (process.env.TWILIO_ACCOUNT_SID === 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
        ? 'ACxxxxxx... ✗ (still placeholder)'
        : process.env.TWILIO_ACCOUNT_SID.substring(0, 6) + '... ✓')
    : 'MISSING ✗');
  console.log('[ENV] TWILIO_AUTH_TOKEN  :', process.env.TWILIO_AUTH_TOKEN
    ? (process.env.TWILIO_AUTH_TOKEN === 'your_auth_token_here'
        ? '"your_auth_token_here" ✗ (still placeholder)'
        : 'Loaded ✓')
    : 'MISSING ✗');
  console.log('[ENV] TWILIO_PHONE_NUMBER:', process.env.TWILIO_PHONE_NUMBER
    ? (process.env.TWILIO_PHONE_NUMBER === '+1XXXXXXXXXX'
        ? '+1XXXXXXXXXX ✗ (still placeholder)'
        : process.env.TWILIO_PHONE_NUMBER + ' ✓')
    : 'MISSING ✗');
}

const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const cors       = require('cors');
const morgan     = require('morgan');

const { settingsDb, logDb, contactsDb } = require('./database');
const { analyzeAudioFrame, computeWaveformBars } = require('./audioAnalyzer');
const { dispatchSOSAlerts } = require('./smsService');

const contactsRouter  = require('./routes/contacts');
const settingsRouter  = require('./routes/settings');
const sosRouter       = require('./routes/sos');
const logRouter       = require('./routes/log');
const authRouter      = require('./routes/auth');
const authMiddleware  = require('./middleware/authMiddleware');

// App Setup
const app    = express();
const server = http.createServer(app);

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
const PORT = parseInt(process.env.PORT || '3001');

const io = new Server(server, {
  cors: {
    origin: [FRONTEND_URL, 'http://127.0.0.1:3000', 'null'],
    methods: ['GET', 'POST'],
  },
  maxHttpBufferSize: 2e6,
});

// Middleware
app.use(cors({ origin: [FRONTEND_URL, 'http://127.0.0.1:3000', 'null'] }));
app.use(express.json());
app.use(morgan('dev'));

// CSRF origin check
app.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin || req.headers.referer || '';
    const allowed = [FRONTEND_URL, 'http://127.0.0.1:3000', 'http://localhost:3001', 'null'];
    if (origin && !allowed.some(o => origin.startsWith(o))) {
      return res.status(403).json({ ok: false, error: 'Forbidden: origin not allowed' });
    }
  }
  next();
});

// Serve frontend
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// REST Routes
app.use('/api/auth',     authRouter);                      // public — no auth needed
app.use('/api/contacts', contactsRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/sos',      authMiddleware, sosRouter);        // protected
app.use('/api/log',      logRouter);

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    status: 'VoiceShield backend running',
    timestamp: new Date().toISOString(),
    twilioConfigured: !!(
      process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_ACCOUNT_SID !== 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
    ),
  });
});

// Fallback: serve frontend index for any non-API route
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// Per-Socket Session State
const sessions = new Map();

function getSession(socketId) {
  if (!sessions.has(socketId)) {
    sessions.set(socketId, {
      isActive:       false,
      isDanger:       false,
      repCount:       0,
      repWindowStart: 0,
      lastTranscript: '',
      previousSamples:[],
      alertCount:     0,
      sessionStart:   null,
      currentSosId:   null,
      lastSosTime:    0,    // cooldown: prevents SOS spam within 10s
    });
  }
  return sessions.get(socketId);
}

// Socket.io Real-Time Engine
io.on('connection', (socket) => {
  console.log(`[WS] Client connected: ${socket.id}`);
  logDb.add('SYSTEM', `New client connected: ${socket.id.substring(0, 8)}`);

  socket.emit('settings:sync', settingsDb.getAll());

  // Activation
  socket.on('protection:activate', () => {
    const session = getSession(socket.id);
    session.isActive     = true;
    session.sessionStart = Date.now();
    session.alertCount   = 0;
    session.repCount     = 0;
    settingsDb.set('protection_active', 'true');
    logDb.add('SYSTEM', 'VoiceShield protection activated');
    socket.emit('protection:status', { active: true, message: 'Protection activated' });
    io.emit('log:new', logDb.getRecent(1)[0]);
    console.log(`[WS] ${socket.id.substring(0,8)}: Protection ACTIVATED`);
  });

  socket.on('protection:deactivate', () => {
    const session = getSession(socket.id);
    session.isActive  = false;
    session.isDanger  = false;
    session.repCount  = 0;
    settingsDb.set('protection_active', 'false');
    logDb.add('SYSTEM', 'VoiceShield protection deactivated');
    socket.emit('protection:status', { active: false, message: 'Protection deactivated' });
    socket.emit('analysis:reset');
    io.emit('log:new', logDb.getRecent(1)[0]);
    console.log(`[WS] ${socket.id.substring(0,8)}: Protection DEACTIVATED`);
  });

  // Audio Frame Processing
  socket.on('audio:frame', async (data) => {
    const session = getSession(socket.id);
    if (!session.isActive) return;

    try {
      const samples = Array.isArray(data.samples)
        ? data.samples
        : Array.from(new Float32Array(data.samples));
      const transcript   = (data.transcript || '').trim();
      const panicKeyword = settingsDb.get('panic_keyword') || 'HELP';
      const repEnabled   = settingsDb.get('rep_trigger_enabled') !== 'false';

      // Track keyword repetitions in 10-second window
      if (transcript.toUpperCase().includes(panicKeyword.toUpperCase())) {
        const now = Date.now();
        if (now - session.repWindowStart > 10000) {
          session.repCount       = 1;
          session.repWindowStart = now;
        } else {
          session.repCount++;
        }
        if (session.lastTranscript !== transcript) {
          logDb.add('SPEECH', `Keyword detected: "${transcript.substring(0,80)}"`);
          session.lastTranscript = transcript;
        }
      } else if (Date.now() - session.repWindowStart > 10000) {
        session.repCount = 0;
      }

      const analysis = analyzeAudioFrame({
        samples,
        previousSamples: session.previousSamples,
        panicKeyword,
        transcript,
        repCount: repEnabled ? session.repCount : 0,
      });

      const waveformBars = computeWaveformBars(samples, 40);
      session.previousSamples = samples.slice(-256);

      socket.emit('analysis:result', {
        scores:      analysis.scores,
        confidence:  analysis.confidence,
        rms:         analysis.rms,
        waveformBars,
        transcript:  transcript || null,
        repCount:    session.repCount,
        isDanger:    analysis.isDanger,
        timestamp:   Date.now(),
      });

      // Danger Detection
      if (analysis.isDanger && !session.isDanger) {
        session.isDanger = true;
        session.alertCount++;

        const triggerReason = (analysis.scores.toneAnomaly >= 90 && analysis.scores.stress >= 90)
          ? `toneAnomaly=${analysis.scores.toneAnomaly}% + stress=${analysis.scores.stress}% (instant trigger)`
          : `keyword "${panicKeyword}" x${session.repCount}, confidence ${analysis.confidence}%`;

        console.log(`[DANGER] ${socket.id.substring(0,8)}: ${triggerReason}`);

        socket.emit('danger:detected', {
          confidence: analysis.confidence,
          scores:     analysis.scores,
          repCount:   session.repCount,
          keyword:    panicKeyword,
          timestamp:  Date.now(),
        });

        logDb.add('DANGER', `Danger detected — ${triggerReason}`, { scores: analysis.scores });
        io.emit('log:new', logDb.getRecent(1)[0]);
      }
    } catch (err) {
      console.error('[WS] Audio frame error:', err.message);
    }
  });

  // Speech Transcript
  socket.on('speech:transcript', (data) => {
    const session = getSession(socket.id);
    if (!session.isActive) return;
    const { transcript, isFinal } = data;
    if (isFinal && transcript) {
      logDb.add('SPEECH', `Transcript: "${transcript.substring(0, 100)}"`);
      io.emit('log:new', logDb.getRecent(1)[0]);
    }
    socket.emit('speech:echo', { transcript, isFinal });
  });

  // SOS via WebSocket
  socket.on('sos:trigger', async (data) => {
    const session = getSession(socket.id);
    const now     = Date.now();

    // 10-second cooldown — prevents repeated SOS spam
    if (now - session.lastSosTime < 10000) {
      const remaining = Math.ceil((10000 - (now - session.lastSosTime)) / 1000);
      console.log(`[SOS] Cooldown active for ${socket.id.substring(0,8)} — ${remaining}s remaining`);
      socket.emit('sos:cooldown', { remainingMs: 10000 - (now - session.lastSosTime) });
      return;
    }
    session.lastSosTime = now;

    const {
      latitude     = 0,
      longitude    = 0,
      location_str = '',
      trigger_type = 'manual',
    } = data || {};

    const panicKeyword = settingsDb.get('panic_keyword') || 'HELP';
    const contacts     = contactsDb.getAll();

    console.log(`[SOS] Triggered by ${socket.id.substring(0,8)}, type: ${trigger_type}`);
    console.log(`[SOS] Contacts to notify: ${contacts.length}`);
    console.log(`[SOS] Location: lat=${latitude}, lng=${longitude}`);

    socket.emit('sos:dispatching', { contactsCount: contacts.length });

    const smsResult = await dispatchSOSAlerts({
      contacts,
      keyword:     panicKeyword,
      latitude,
      longitude,
      locationStr: location_str,
      triggerType: trigger_type,
    });

    console.log(`[SOS] Dispatch complete — sent: ${smsResult.sent}, failed: ${smsResult.failed}`);

    logDb.add('SOS', `SOS dispatched — ${smsResult.sent}/${contacts.length} sent`, { smsResult });
    io.emit('log:new', logDb.getRecent(1)[0]);

    socket.emit('sos:result', {
      ok:            true,
      sent:          smsResult.sent,
      failed:        smsResult.failed,
      contactsCount: contacts.length,
      results:       smsResult.results,
    });

    // Tell frontend SOS is done — show "Was this a false alarm?" UI
    socket.emit('sos:sent', {
      sent:        smsResult.sent,
      triggerType: trigger_type,
      timestamp:   now,
    });

    if (session) session.isDanger = false;
  });

  // Danger Dismissed (false alarm)
  socket.on('danger:dismiss', () => {
    const session = getSession(socket.id);
    if (session) {
      session.isDanger = false;
      session.repCount = 0;
    }
    logDb.add('SYSTEM', 'Danger alert dismissed by user (false alarm)');
    io.emit('log:new', logDb.getRecent(1)[0]);
    socket.emit('danger:cleared');
  });

  // Settings Update via WS
  socket.on('settings:update', (data) => {
    try {
      const allowed = ['panic_keyword','rep_trigger_enabled','location_share_enabled','vibration_enabled'];
      for (const key of allowed) {
        if (data[key] !== undefined) settingsDb.set(key, data[key]);
      }
      socket.emit('settings:sync', settingsDb.getAll());
    } catch (err) {
      console.error('[WS] Settings update error:', err.message);
    }
  });

  // Disconnect
  socket.on('disconnect', () => {
    sessions.delete(socket.id);
    console.log(`[WS] Client disconnected: ${socket.id}`);
  });
});

// Start Server
server.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════╗
║   🛡  VoiceShield Backend Running        ║
║   http://localhost:${PORT}                  ║
║   WebSocket: ws://localhost:${PORT}         ║
╚══════════════════════════════════════════╝
  `);
  logDb.add('SYSTEM', `Server started on port ${PORT}`);
});

module.exports = { app, io };
