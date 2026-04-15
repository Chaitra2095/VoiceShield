# 🛡️ VoiceShield — AI Personal Safety System
### Full-Stack · Node.js + Socket.io + Twilio + Web Speech API

> Real microphone audio · Real speech-to-text · Real SMS alerts · Real GPS location

---

## 📁 Project Structure

```
voiceshield/
├── backend/
│   ├── server.js           ← Main Express + Socket.io server
│   ├── database.js         ← SQLite DB (contacts, settings, logs, SOS events)
│   ├── audioAnalyzer.js    ← Real audio signal analysis (RMS, ZCR, spectral flux)
│   ├── smsService.js       ← Twilio SMS integration
│   ├── routes/
│   │   ├── contacts.js     ← CRUD REST API
│   │   ├── settings.js     ← App settings API
│   │   ├── sos.js          ← SOS trigger + dispatch API
│   │   └── log.js          ← Activity log API
│   ├── package.json
│   └── .env.example        ← Copy to .env and fill in
│
└── frontend/
    ├── index.html          ← Full mobile-first app (4 pages)
    ├── style.css           ← Complete design system
    ├── app.js              ← Main app state + Socket.io client
    ├── audio.js            ← Web Audio API + Web Speech API
    └── dashboard.js        ← Real-time waveform renderer
```

---

## ⚡ Quick Setup (5 Steps)

### Step 1 — Install Node.js
Download from https://nodejs.org (version 18 or higher)

Verify:
```bash
node --version   # should show v18+
npm --version
```

### Step 2 — Install dependencies
```bash
cd voiceshield/backend
npm install
```

### Step 3 — Set up Twilio (for real SMS)

1. Sign up free at https://www.twilio.com
2. Go to Console → get your Account SID and Auth Token
3. Get a free Twilio phone number (US number, free with trial)
4. Verify your personal phone number in Twilio (required for trial accounts)

```bash
# In voiceshield/backend/
cp .env.example .env
```

Edit `.env`:
```
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_real_auth_token
TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
PORT=3001
FRONTEND_URL=http://localhost:3001
```

> ⚠️ If you skip Twilio config, the app still works fully —
>    SMS will be logged to the console instead of actually sent.

### Step 4 — Start the server
```bash
# In voiceshield/backend/
npm start

# For development with auto-reload:
npm run dev
```

You should see:
```
╔══════════════════════════════════════════╗
║   🛡  VoiceShield Backend Running        ║
║   http://localhost:3001                  ║
║   WebSocket: ws://localhost:3001         ║
╚══════════════════════════════════════════╝
```

### Step 5 — Open in Browser
```
http://localhost:3001
```

> **⚠️ Use Google Chrome for best results** — Web Speech API
>   (live transcription) works best in Chrome/Edge.

---

## 🎮 How to Use

### Activate Protection
1. Open http://localhost:3001 in Chrome
2. Go to **Emergency** tab → Add at least one contact with their real phone number (include country code: `+91XXXXXXXXXX` for India)
3. Go to **Home** tab → Click **"Activate Protection"**
4. Allow microphone permission when prompted
5. Allow location permission when prompted

### Test Voice Detection
- Say your panic keyword (default: **"HELP"**) clearly 3 times
- OR go to **Dashboard** → click **"⚡ Simulate Danger Event"**
- Watch real waveform animate from your actual microphone
- See live transcript appear in Dashboard
- Detection scores update from real audio analysis

### Real SMS Alert Flow
1. Keyword "HELP" detected 3× in 10 seconds
2. Backend emits `danger:detected` via Socket.io
3. Backend calls `dispatchSOSAlerts()` → Twilio API
4. Your emergency contacts receive an SMS like:

```
🚨 VOICESHIELD EMERGENCY ALERT 🚨

Someone using VoiceShield needs IMMEDIATE HELP!

⚠️  Trigger: Panic keyword "HELP" detected
📍  Location: 13.08270° N, 80.27070° E
    https://maps.google.com/?q=13.08270,80.27070
🕐  Time: 26/03/2025, 2:30:00 PM

Please call them or contact emergency services immediately.
— VoiceShield Safety System
```

---

## 🔌 API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/contacts | List all contacts |
| POST | /api/contacts | Add contact |
| PUT | /api/contacts/:id | Update contact |
| DELETE | /api/contacts/:id | Delete contact |
| GET | /api/settings | Get all settings |
| PATCH | /api/settings | Update settings |
| POST | /api/sos/trigger | Trigger SOS + SMS |
| GET | /api/sos/history | SOS event history |
| GET | /api/log | Activity log |
| GET | /api/health | Server health check |

## 🔌 Socket.io Events

### Client → Server
| Event | Data | Description |
|-------|------|-------------|
| `protection:activate` | — | Start monitoring session |
| `protection:deactivate` | — | Stop monitoring |
| `audio:frame` | `{samples, transcript}` | Real audio PCM data |
| `speech:transcript` | `{transcript, isFinal}` | Web Speech API result |
| `sos:trigger` | `{lat, lng, ...}` | Dispatch SOS |
| `danger:dismiss` | — | Clear danger state |
| `settings:update` | `{key: value}` | Update settings |

### Server → Client
| Event | Data | Description |
|-------|------|-------------|
| `analysis:result` | `{scores, waveformBars, confidence}` | Real-time analysis |
| `danger:detected` | `{confidence, keyword, repCount}` | Danger alert |
| `danger:cleared` | — | Danger dismissed |
| `sos:result` | `{sent, failed, results}` | SMS dispatch result |
| `settings:sync` | `{...settings}` | Current settings |
| `log:new` | `{type, message}` | New log entry |

---

## 🛠️ Troubleshooting

**"Microphone permission denied"**
→ Click the lock icon in Chrome address bar → Allow microphone

**"Speech recognition not working"**
→ Use Google Chrome or Microsoft Edge (Firefox doesn't support Web Speech API)

**"SMS not sending"**
→ Check .env has real Twilio credentials
→ Trial accounts: must verify recipient phone number in Twilio console
→ Check `npm start` console for error messages

**"Cannot connect to server"**
→ Make sure `npm start` is running in the backend folder
→ Check PORT 3001 is not blocked by firewall

**Port already in use**
→ Change PORT in .env to 3002 or any free port

---

## 🔒 Security Notes

- Audio is **never stored** — only analyzed frame-by-frame
- No audio leaves your machine (analysis is server-side but local)
- SQLite DB is local to your machine
- `.env` file is never committed (add to `.gitignore`)
- For production: add authentication, HTTPS, and rate limiting
