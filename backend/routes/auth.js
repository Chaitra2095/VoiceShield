// routes/auth.js — Authentication routes
// POST /api/auth/login  → returns JWT token

const express = require('express');
const jwt     = require('jsonwebtoken');
const router  = express.Router();

const JWT_SECRET  = process.env.JWT_SECRET  || 'voiceshield_secret_key_2025';
const JWT_EXPIRES = process.env.JWT_EXPIRES || '1h';

// Hardcoded admin user (replace with DB lookup in production)
const ADMIN_USER = {
  email:    'admin@voiceshield.com',
  password: '123456',
  role:     'admin',
};

// POST /api/auth/login
router.post('/login', (req, res) => {
  const { email, password } = req.body;

  // Validate input presence
  if (!email || !password) {
    return res.status(400).json({ ok: false, error: 'Email and password are required' });
  }

  // Check credentials
  if (email !== ADMIN_USER.email || password !== ADMIN_USER.password) {
    return res.status(401).json({ ok: false, error: 'Invalid email or password' });
  }

  // Generate JWT
  const token = jwt.sign(
    { email: ADMIN_USER.email, role: ADMIN_USER.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );

  console.log(`[AUTH] Login successful: ${email}`);

  res.json({
    ok:    true,
    token,
    user:  { email: ADMIN_USER.email, role: ADMIN_USER.role },
    expiresIn: JWT_EXPIRES,
  });
});

// GET /api/auth/verify — check if token is still valid
router.get('/verify', require('../middleware/authMiddleware'), (req, res) => {
  res.json({ ok: true, user: req.user });
});

module.exports = router;
