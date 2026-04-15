// smsService.js — Twilio (primary) + Fast2SMS (India fallback)
// NOTE: dotenv is intentionally NOT called here.
// server.js (the entry point) loads .env before requiring this module.
const path  = require('path');
const https = require('https');

// Hoisted at module load time — avoids lazy-load blocking on first SMS
let twilioLib = null;
try { twilioLib = require('twilio'); } catch (_) {
  console.error('[SMS] twilio package not found — run: npm install twilio');
}

let twilioClient = null;

// ── Credential diagnostics (runs once at startup) ────────
function diagnoseTwilioEnv() {
  const sid   = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from  = process.env.TWILIO_PHONE_NUMBER;
  const f2s   = process.env.FAST2SMS_API_KEY;

  console.log('[SMS] ── Credential Check ─────────────────────');
  console.log('[SMS] Twilio SID   :', sid   ? (sid.startsWith('AC') && sid.length === 34 ? `${sid.substring(0,6)}…${sid.slice(-4)} ✓` : `"${sid}" ✗ (invalid)`) : 'MISSING ✗');
  console.log('[SMS] Twilio TOKEN :', token ? (token === 'your_auth_token_here' ? 'placeholder ✗' : 'Loaded ✓') : 'MISSING ✗');
  console.log('[SMS] Twilio FROM  :', from  ? (from.startsWith('+') ? `${from} ✓` : `"${from}" ✗`) : 'MISSING ✗');
  console.log('[SMS] Fast2SMS Key :', f2s   ? 'Loaded ✓' : 'Not set (India fallback disabled)');
  console.log('[SMS] ──────────────────────────────────────────');
}
diagnoseTwilioEnv();

function getTwilioClient() {
  if (twilioClient) return twilioClient;

  const sid   = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;

  // Detect placeholder / missing values
  const PLACEHOLDERS = ['ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', '', undefined, null];
  if (PLACEHOLDERS.includes(sid) || !sid?.startsWith('AC') || sid.length !== 34) {
    console.warn('[SMS] Invalid or missing TWILIO_ACCOUNT_SID — falling back to dev mode');
    return null;
  }
  if (!token || token === 'your_auth_token_here') {
    console.warn('[SMS] Invalid or missing TWILIO_AUTH_TOKEN — falling back to dev mode');
    return null;
  }
  if (!twilioLib) {
    console.warn('[SMS] twilio package not installed — falling back to dev mode');
    return null;
  }

  try {
    twilioClient = twilioLib(sid, token);
    console.log('[SMS] Twilio client initialized ✓');
  } catch (err) {
    console.error('[SMS] Failed to initialize Twilio client:', err.message);
    return null;
  }
  return twilioClient;
}

// ── Twilio WhatsApp — free sandbox, works for Indian numbers ──
// Setup (2 min): https://console.twilio.com → Messaging → Try WhatsApp
// Send "join <your-sandbox-word>" to +14155238886 from your WhatsApp
async function sendWhatsApp({ to, message }) {
  const client = getTwilioClient();
  if (!client) {
    console.warn('[WA] Twilio client not available for WhatsApp');
    return { success: false, error: 'Twilio client not initialized' };
  }

  const normalizedTo = normalizePhone(to);
  if (!normalizedTo) {
    return { success: false, error: `Invalid phone number: ${to}` };
  }

  const waFrom = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886'; // sandbox number
  const waTo   = `whatsapp:${normalizedTo}`;

  // WhatsApp has 1600 char limit — trim gracefully
  const waMessage = message.length > 1600 ? message.substring(0, 1597) + '...' : message;

  try {
    console.log(`[WA] Sending WhatsApp to ${normalizedTo}…`);
    const result = await client.messages.create({ body: waMessage, from: waFrom, to: waTo });
    console.log(`[WA] ✓ Sent to ${normalizedTo} — SID: ${result.sid} — Status: ${result.status}`);
    return { success: true, sid: result.sid, status: result.status, provider: 'whatsapp' };
  } catch (err) {
    console.error(`[WA] ✗ WhatsApp failed to ${normalizedTo}`);
    console.error(`[WA]   Code   : ${err.code ?? 'N/A'}`);
    console.error(`[WA]   Message: ${err.message}`);
    return { success: false, error: err.message, code: err.code ?? null };
  }
}


function buildSMSMessage({ recipientName, senderKeyword, latitude, longitude, locationStr, triggerType, timestamp }) {
  const time = new Date(timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const mapsLink = latitude && longitude
    ? `\nhttps://maps.google.com/?q=${latitude},${longitude}`
    : '';
  const loc = locationStr || (latitude ? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}` : 'Unknown');

  return `🚨 VOICESHIELD EMERGENCY ALERT 🚨

${recipientName ? `Hi ${recipientName},` : ''} 
Someone using VoiceShield needs IMMEDIATE HELP!

⚠️  Trigger: ${triggerType === 'keyword' ? `Panic keyword "${senderKeyword}" detected` : 'Manual SOS activated'}
📍  Location: ${loc}${mapsLink}
🕐  Time: ${time}

Please call them or contact emergency services immediately.

— VoiceShield Safety System`;
}

/**
 * Send a single SMS. Returns { success, sid, error }
 */
async function sendSMS({ to, message }) {
  const client     = getTwilioClient();
  const normalizedTo = normalizePhone(to);

  if (!normalizedTo) {
    console.error(`[WA] Invalid phone number "${to}" — must be E.164 format e.g. +919876543210`);
    return { success: false, error: `Invalid phone number format: ${to}` };
  }

  // ── Dev mode: no Twilio client configured ────────────────────
  if (!client) {
    console.log(`[WA DEV MODE] Would send WhatsApp to ${normalizedTo}`);
    console.log(`[WA DEV MODE] Message preview:\n${message}`);
    return { success: true, sid: 'dev_mode_no_sid', devMode: true };
  }

  // ── Send via WhatsApp (works for all numbers, no trial restrictions) ──
  const waFrom = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886';
  const waTo   = `whatsapp:${normalizedTo}`;
  const waBody = message.length > 1600 ? message.substring(0, 1597) + '...' : message;

  console.log(`[WA] Sending WhatsApp to ${normalizedTo}...`);

  try {
    const result = await client.messages.create({ body: waBody, from: waFrom, to: waTo });
    console.log(`[WA] ✓ Sent to ${normalizedTo} — SID: ${result.sid} — Status: ${result.status}`);
    return { success: true, sid: result.sid, status: result.status, provider: 'whatsapp' };
  } catch (err) {
    console.error(`[WA] ✗ Failed to send WhatsApp to ${normalizedTo}`);
    console.error(`[WA]   HTTP Status : ${err.status   ?? 'N/A'}`);
    console.error(`[WA]   Twilio Code : ${err.code     ?? 'N/A'}`);
    console.error(`[WA]   Message     : ${err.message  ?? 'N/A'}`);
    console.error(`[WA]   More Info   : ${err.moreInfo ?? 'https://www.twilio.com/docs/api/errors'}`);
    console.error(`[WA]   Full error  :`, err);
    return {
      success  : false,
      error    : err.message,
      code     : err.code     ?? null,
      status   : err.status   ?? null,
      moreInfo : err.moreInfo ?? null,
    };
  }
}

// Normalize to E.164 — strips spaces/dashes, ensures leading +
function normalizePhone(raw) {
  if (!raw) return null;
  const stripped = String(raw).replace(/[\s\-().]/g, '');
  if (!/^\+?\d{7,15}$/.test(stripped)) return null;
  return stripped.startsWith('+') ? stripped : `+${stripped}`;
}

/**
 * Dispatch SOS alerts to ALL emergency contacts
 */
async function dispatchSOSAlerts({ contacts, keyword, latitude, longitude, locationStr, triggerType }) {
  if (!contacts || contacts.length === 0) {
    console.warn('[SMS] No contacts to notify');
    return { sent: 0, failed: 0, results: [] };
  }

  const timestamp = Date.now();
  const results = await Promise.allSettled(
    contacts.map(async (contact) => {
      const message = buildSMSMessage({
        recipientName: contact.name,
        senderKeyword: keyword,
        latitude,
        longitude,
        locationStr,
        triggerType,
        timestamp,
      });
      const result = await sendSMS({ to: contact.phone, message });
      return { contact: contact.name, phone: contact.phone, ...result };
    })
  );

  const settled = results.map((r) => (r.status === 'fulfilled' ? r.value : { success: false, error: r.reason }));
  const sent = settled.filter((r) => r.success).length;
  const failed = settled.filter((r) => !r.success).length;

  console.log(`[SMS] Dispatch complete — ${sent} sent, ${failed} failed`);
  return { sent, failed, results: settled };
}

// sendWhatsAppMessage — simple named wrapper used by sos.js false-alarm route
async function sendWhatsAppMessage(to, message) {
  return sendSMS({ to, message });
}

module.exports = { sendSMS, sendWhatsAppMessage, dispatchSOSAlerts, buildSMSMessage };
