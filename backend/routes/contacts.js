// routes/contacts.js — CRUD REST API for emergency contacts
const express = require('express');
const { body, param, validationResult } = require('express-validator');
const { contactsDb, logDb } = require('../database');

const router = express.Router();

// Helper: send validation errors
function handleValidation(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ ok: false, errors: errors.array() });
  }
  return null;
}

// GET /api/contacts — list all contacts
router.get('/', (req, res) => {
  try {
    const contacts = contactsDb.getAll();
    res.json({ ok: true, contacts });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/contacts — create new contact
router.post(
  '/',
  [
    body('name').trim().notEmpty().withMessage('Name is required').isLength({ max: 60 }),
    body('phone')
      .trim()
      .notEmpty()
      .withMessage('Phone number is required')
      .matches(/^\+?[\d\s\-().]{7,20}$/)
      .withMessage('Invalid phone number format'),
    body('relationship').optional().trim().isLength({ max: 30 }),
  ],
  (req, res) => {
    if (handleValidation(req, res)) return;
    try {
      const { name, phone, relationship = '' } = req.body;
      const contact = contactsDb.create({ name, phone, relationship });
      logDb.add('CONTACT_ADDED', `New contact added: ${name} (${phone})`);
      res.status(201).json({ ok: true, contact });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// PUT /api/contacts/:id — update contact
router.put(
  '/:id',
  [
    param('id').isUUID(),
    body('name').trim().notEmpty().withMessage('Name is required').isLength({ max: 60 }),
    body('phone')
      .trim()
      .notEmpty()
      .withMessage('Phone number is required')
      .matches(/^\+?[\d\s\-().]{7,20}$/)
      .withMessage('Invalid phone number format'),
    body('relationship').optional().trim().isLength({ max: 30 }),
  ],
  (req, res) => {
    if (handleValidation(req, res)) return;
    try {
      const existing = contactsDb.getById(req.params.id);
      if (!existing) return res.status(404).json({ ok: false, error: 'Contact not found' });
      const { name, phone, relationship = '' } = req.body;
      const contact = contactsDb.update(req.params.id, { name, phone, relationship });
      logDb.add('CONTACT_UPDATED', `Contact updated: ${name}`);
      res.json({ ok: true, contact });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// DELETE /api/contacts/:id — delete contact
router.delete('/:id', param('id').isUUID(), (req, res) => {
  if (handleValidation(req, res)) return;
  try {
    const existing = contactsDb.getById(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: 'Contact not found' });
    contactsDb.delete(req.params.id);
    logDb.add('CONTACT_DELETED', `Contact removed: ${existing.name}`);
    res.json({ ok: true, deleted: req.params.id });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
