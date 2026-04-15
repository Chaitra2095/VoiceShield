// middleware/authMiddleware.js — JWT verification middleware
// Protects routes by verifying Bearer token in Authorization header

const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'voiceshield_secret_key_2025';

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ ok: false, error: 'Unauthorized: No token provided' });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // attach user payload to request
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ ok: false, error: 'Unauthorized: Token expired' });
    }
    return res.status(401).json({ ok: false, error: 'Unauthorized: Invalid token' });
  }
}

module.exports = authMiddleware;
