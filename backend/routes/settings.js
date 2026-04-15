const express = require('express');
const { settingsDb, logDb } = require('../database');
const router = express.Router();

// GET /api/settings
router.get('/', (req, res) => {
  try {
    res.json({ ok: true, settings: settingsDb.getAll() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// PATCH /api/settings
router.patch('/', (req, res) => {
  try {
    const allowed = ['panic_keyword', 'rep_trigger_enabled', 'location_share_enabled', 'vibration_enabled'];
    for (const key of allowed) {
      if (req.body[key] !== undefined) settingsDb.set(key, req.body[key]);
    }
    logDb.add('SETTINGS', 'Settings updated');
    res.json({ ok: true, settings: settingsDb.getAll() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
