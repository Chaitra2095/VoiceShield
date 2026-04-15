const express = require('express');
const { logDb } = require('../database');
const router = express.Router();

// GET /api/log
router.get('/', (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    res.json({ ok: true, logs: logDb.getRecent(limit) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
