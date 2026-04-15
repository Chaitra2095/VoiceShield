// firebase.js — Firebase Admin SDK setup
// Exports a ready-to-use Firestore instance
// NOTE: Place your serviceAccountKey.json in the backend/ folder

const admin = require('firebase-admin');
const path  = require('path');

let db = null;

function getFirestore() {
  if (db) return db;

  try {
    // Only initialize once
    if (!admin.apps.length) {
      const serviceAccount = require(path.join(__dirname, 'serviceAccountKey.json'));
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
      console.log('[Firebase] Admin SDK initialized ✓');
    }
    db = admin.firestore();
    console.log('[Firebase] Firestore connected ✓');
  } catch (err) {
    console.error('[Firebase] Init failed:', err.message);
    console.warn('[Firebase] Running without Firestore — SOS events will not be stored in Firebase');
    db = null;
  }

  return db;
}

module.exports = { getFirestore };
