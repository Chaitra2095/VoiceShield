// database.js — SQLite database initialization and helpers
const Database = require('better-sqlite3');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DB_PATH = path.join(__dirname, 'voiceshield.db');
let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initTables();
  }
  return db;
}

function initTables() {
  const d = getDb();

  // Emergency contacts
  d.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      phone       TEXT NOT NULL,
      relationship TEXT DEFAULT '',
      created_at  INTEGER DEFAULT (strftime('%s','now'))
    )
  `);

  // App settings (single-row config)
  d.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  // Alert / activity log
  d.exec(`
    CREATE TABLE IF NOT EXISTS activity_log (
      id          TEXT PRIMARY KEY,
      type        TEXT NOT NULL,
      message     TEXT NOT NULL,
      metadata    TEXT DEFAULT '{}',
      created_at  INTEGER DEFAULT (strftime('%s','now'))
    )
  `);

  // SOS events (full record of each emergency)
  d.exec(`
    CREATE TABLE IF NOT EXISTS sos_events (
      id           TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL,
      keyword      TEXT DEFAULT '',
      latitude     REAL DEFAULT 0,
      longitude    REAL DEFAULT 0,
      location_str TEXT DEFAULT '',
      contacts_notified INTEGER DEFAULT 0,
      confirmed    INTEGER DEFAULT 0,
      dismissed    INTEGER DEFAULT 0,
      created_at   INTEGER DEFAULT (strftime('%s','now'))
    )
  `);

  // Seed default settings if not present
  const defaults = {
    panic_keyword: 'HELP',
    rep_trigger_enabled: 'true',
    location_share_enabled: 'true',
    vibration_enabled: 'false',
    protection_active: 'false',
  };
  const insert = d.prepare(
    `INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`
  );
  for (const [k, v] of Object.entries(defaults)) {
    insert.run(k, v);
  }
}

// ── Contacts ──────────────────────────────────────────────
const contactsDb = {
  getAll() {
    return getDb()
      .prepare('SELECT * FROM contacts ORDER BY created_at DESC')
      .all();
  },
  getById(id) {
    return getDb().prepare('SELECT * FROM contacts WHERE id=?').get(id);
  },
  create({ name, phone, relationship = '' }) {
    const id = uuidv4();
    getDb()
      .prepare(
        'INSERT INTO contacts (id,name,phone,relationship) VALUES (?,?,?,?)'
      )
      .run(id, name, phone, relationship);
    return contactsDb.getById(id);
  },
  update(id, { name, phone, relationship = '' }) {
    getDb()
      .prepare(
        'UPDATE contacts SET name=?,phone=?,relationship=? WHERE id=?'
      )
      .run(name, phone, relationship, id);
    return contactsDb.getById(id);
  },
  delete(id) {
    return getDb().prepare('DELETE FROM contacts WHERE id=?').run(id);
  },
};

// ── Settings ──────────────────────────────────────────────
const settingsDb = {
  get(key) {
    const row = getDb()
      .prepare('SELECT value FROM settings WHERE key=?')
      .get(key);
    return row ? row.value : null;
  },
  set(key, value) {
    getDb()
      .prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)')
      .run(key, String(value));
  },
  getAll() {
    const rows = getDb().prepare('SELECT key,value FROM settings').all();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },
};

// ── Activity Log ──────────────────────────────────────────
const logDb = {
  add(type, message, metadata = {}) {
    const id = uuidv4();
    getDb()
      .prepare(
        'INSERT INTO activity_log (id,type,message,metadata) VALUES (?,?,?,?)'
      )
      .run(id, type, message, JSON.stringify(metadata));
    return { id, type, message, metadata, created_at: Math.floor(Date.now() / 1000) };
  },
  getRecent(limit = 50) {
    return getDb()
      .prepare(
        'SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ?'
      )
      .all(limit)
      .map((r) => ({ ...r, metadata: JSON.parse(r.metadata || '{}') }));
  },
  clear() {
    getDb().prepare('DELETE FROM activity_log').run();
  },
};

// ── SOS Events ────────────────────────────────────────────
const sosDb = {
  create({ trigger_type, keyword = '', latitude = 0, longitude = 0, location_str = '', contacts_notified = 0 }) {
    const id = uuidv4();
    getDb()
      .prepare(
        `INSERT INTO sos_events
         (id,trigger_type,keyword,latitude,longitude,location_str,contacts_notified)
         VALUES (?,?,?,?,?,?,?)`
      )
      .run(id, trigger_type, keyword, latitude, longitude, location_str, contacts_notified);
    return id;
  },
  confirm(id) {
    getDb().prepare('UPDATE sos_events SET confirmed=1 WHERE id=?').run(id);
  },
  dismiss(id) {
    getDb().prepare('UPDATE sos_events SET dismissed=1 WHERE id=?').run(id);
  },
  getRecent(limit = 20) {
    return getDb()
      .prepare('SELECT * FROM sos_events ORDER BY created_at DESC LIMIT ?')
      .all(limit);
  },
};

module.exports = { getDb, contactsDb, settingsDb, logDb, sosDb };
