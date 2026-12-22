'use strict';

// A small clean module: parameterised query, textContent, env-based config.
async function findUser(db, name) {
  const rows = await db.query('SELECT id, name FROM users WHERE name = $1', [name]);
  return rows[0] || null;
}

function showBanner(documentRef, message) {
  const el = documentRef.querySelector('#banner');
  if (el) el.textContent = message;
}

module.exports = { findUser, showBanner };
