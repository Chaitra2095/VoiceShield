// routes/sos.js — SOS triggering + Twilio WhatsApp + Firestore storage
const express = require('express');
const { contactsDb, logDb, sosDb, settingsDb } = require('../database');
const { dispatchSOSAlerts, sendWhatsAppMessage } = require('../smsService');
const { getFirestore } = require('../firebase');
const router = express.Router();

// Helper: save SOS alert to Firestore (non-blocking, fails gracefully)
async function saveToFirestore(data) {
  try {
    const db = getFirestore();
    if (!db) return null;
    const ref = await db.collection('sos_alerts').add(data);
    console.log(`[Firebase] SOS saved to Firestore: ${ref.id}`);
    return ref.id;
  } catch (err) {
    console.error('[Firebase] Failed to save SOS:', err.message);
    return null;
  }
}

// Helper: update Firestore SOS document status
async function updateFirestoreStatus(firestoreId, status) {
  try {
    const db = getFirestore();
    if (!db || !firestoreId) return;
    await db.collection('sos_alerts').doc(firestoreId).update({ status });
    console.log(`[Firebase] SOS ${firestoreId} updated to: ${status}`);
  } catch (err) {
    console.error('[Firebase] Failed to update SOS status:', err.message);
  }
}

// Track latest SOS Firestore ID per session (in-memory, resets on restart)
let latestFirestoreId = null;

// POST /api/sos/trigger — fire a real SOS alert
router.post('/trigger', async (req, res) => {
  try {
    const {
      trigger_type = 'manual',
      keyword      = '',
      latitude     = 0,
      longitude    = 0,
      location_str = '',
    } = req.body;

    const contacts = contactsDb.getAll();

    // Dispatch WhatsApp alerts via Twilio (existing logic — untouched)
    const smsResult = await dispatchSOSAlerts({
      contacts,
      keyword:     keyword || settingsDb.get('panic_keyword'),
      latitude,
      longitude,
      locationStr: location_str,
      triggerType: trigger_type,
    });

    // Persist to SQLite (existing)
    const sosId = sosDb.create({
      trigger_type,
      keyword,
      latitude,
      longitude,
      location_str,
      contacts_notified: smsResult.sent,
    });

    // Persist to Firestore (new — non-blocking)
    const firestorePayload = {
      triggerType:  trigger_type,
      keyword:      keyword || settingsDb.get('panic_keyword') || 'HELP',
      latitude,
      longitude,
      locationStr:  location_str,
      status:       'ACTIVE',
      contactsNotified: smsResult.sent,
      timestamp:    new Date(),
      sqliteId:     sosId,
    };
    latestFirestoreId = await saveToFirestore(firestorePayload);

    logDb.add(
      'SOS_TRIGGERED',
      `SOS dispatched via ${trigger_type}. ${smsResult.sent} sent, ${smsResult.failed} failed.`,
      { sosId, smsResult, latitude, longitude }
    );

    res.json({
      ok:            true,
      sosId,
      firestoreId:   latestFirestoreId,
      smsResult,
      contactsCount: contacts.length,
    });
  } catch (err) {
    console.error('[SOS] /trigger error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/sos/false-alarm — mark latest SOS as false alarm + send cancellation WhatsApp
router.post('/false-alarm', async (req, res) => {
  try {
    const contacts = contactsDb.getAll();
    const cancelMsg = '⚠️ The previous SOS alert was a FALSE ALARM. No emergency. You can ignore the previous message.\n\n— VoiceShield Safety System';

    // Send cancellation WhatsApp to all contacts
    const results = await Promise.allSettled(
      contacts.map(contact => sendWhatsAppMessage(contact.phone, cancelMsg))
    );

    const sent   = results.filter(r => r.status === 'fulfilled' && r.value?.success).length;
    const failed = results.length - sent;

    console.log(`[SOS] False alarm cancellation sent: ${sent}/${contacts.length}`);

    // Update Firestore status
    if (latestFirestoreId) {
      await updateFirestoreStatus(latestFirestoreId, 'FALSE_ALARM');
    } else {
      // No tracked ID — create a new FALSE_ALARM record in Firestore
      await saveToFirestore({
        triggerType: 'false_alarm',
        status:      'FALSE_ALARM',
        timestamp:   new Date(),
      });
    }

    // Log to SQLite
    logDb.add('FALSE_ALARM', `False alarm cancellation sent to ${sent}/${contacts.length} contacts`);

    // Reset tracked ID after false alarm
    latestFirestoreId = null;

    res.json({ ok: true, sent, failed, contactsCount: contacts.length });
  } catch (err) {
    console.error('[SOS] /false-alarm error:', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/sos/:id/confirm
router.post('/:id/confirm', (req, res) => {
  try {
    sosDb.confirm(req.params.id);
    logDb.add('SOS_CONFIRMED', `SOS event ${req.params.id} confirmed by user`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/sos/:id/dismiss
router.post('/:id/dismiss', (req, res) => {
  try {
    sosDb.dismiss(req.params.id);
    logDb.add('SOS_DISMISSED', `SOS event ${req.params.id} dismissed as false alarm`);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/sos/history
router.get('/history', (req, res) => {
  try {
    res.json({ ok: true, events: sosDb.getRecent(20) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
