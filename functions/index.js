'use strict';
/* Cloud Functions (2nd gen) entry point. Wiring only: all logic lives in lib/ and is covered by test/. */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
const crypto = require('crypto');
const { HttpsErr } = require('./lib/util');
const { createCore } = require('./lib/core');
const { createDaily } = require('./lib/daily');
const { createAdmin } = require('./lib/admin');

admin.initializeApp();
const REGION = 'europe-west1';                       // must match REGION in index.html
const bucket = () => admin.storage().bucket();
const storage = {
  async read(p) {
    const f = bucket().file(p); const [ok] = await f.exists(); if (!ok) return null;
    const [meta] = await f.getMetadata(); const size = +meta.size || 0;
    if (size > 200000) return { size, bytes: Buffer.alloc(0) };                    // never download oversized files
    const [bytes] = await f.download(); return { size, bytes, contentType: meta.contentType };
  },
  async savePublic(p, bytes, token) {
    await bucket().file(p).save(bytes, { contentType: 'image/jpeg', metadata: { cacheControl: 'public,max-age=3600', metadata: { firebaseStorageDownloadTokens: token } } });
    return 'https://firebasestorage.googleapis.com/v0/b/' + bucket().name + '/o/' + encodeURIComponent(p) + '?alt=media&token=' + token;
  },
  remove: p => bucket().file(p).delete({ ignoreNotFound: true })
};
const deps = { db: admin.firestore(), FieldValue: admin.firestore.FieldValue, now: () => Date.now(), storage, authAdmin: { setCustomUserClaims: (u, c) => admin.auth().setCustomUserClaims(u, c), getUser: u => admin.auth().getUser(u) }, token: () => crypto.randomUUID() };
const core = createCore(deps), daily = createDaily(core, deps), adminApi = createAdmin(core, deps);

const wrap = fn => onCall({ region: REGION, maxInstances: 10 }, async req => {
  try { return await fn({ uid: req.auth && req.auth.uid, token: req.auth && req.auth.token }, req.data); }
  catch (e) {
    if (e instanceof HttpsErr) throw new HttpsError(e.code, e.message, e.details);
    console.error('[blockbon]', e && e.stack || e); throw new HttpsError('internal', 'Server error');
  }
});

exports.bootstrap = wrap(core.bootstrap);
exports.updateProfile = wrap(core.updateProfile);
exports.commitAvatar = wrap(core.commitAvatar);
exports.removeAvatar = wrap(core.removeAvatar);
exports.submitProgress = wrap(core.submitProgress);
exports.getDailyInfo = wrap(core.getDailyInfo);
exports.submitAppeal = wrap(core.submitAppeal);
exports.claimAdmin = wrap(core.claimAdmin);
exports.admin = wrap(adminApi.admin);

/* 00:05 UTC every day: freeze yesterday's ranking and pay the rewards (idempotent; catches up if a run was missed). */
exports.dailyReset = onSchedule({ schedule: '5 0 * * *', timeZone: 'Etc/UTC', region: REGION }, async () => { await daily.processDaily(); });
/* hourly: close expired temporary bans */
exports.banSweep = onSchedule({ schedule: 'every 60 minutes', region: REGION }, async () => { await daily.sweepBans(); });

