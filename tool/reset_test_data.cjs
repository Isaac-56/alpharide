'use strict';
// Run only on the project owner's computer. Preview is the default.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const PROJECT = 'alpha-ride-29708';
const USER_COLLECTIONS = new Set(['users', 'drivers', 'driver_wallets', 'driver_photo_checks',
  'driver_ride_offers', 'driver_ride_summaries', 'user_sessions', 'driver_sessions',
  'driver_push_tokens', 'passenger_push_tokens', 'active_driver_rides', 'active_passenger_rides',
  'passenger_route_quotes', 'passenger_places_limits', 'route_preview_limits',
  'driver_dispatch_reservations', 'driver_top_up_requests', 'driver_top_up_proof_keys']);
const ACTIVITY_COLLECTIONS = new Set(['rides', 'ride_receipts', 'call_center_bookings',
  'customer_service_audit', 'notification_deliveries', 'passenger_push_token_owners',
  'identity_registry', 'whatsapp_auth_challenges', 'security_request_limits', 'app_feedback']);
const KEEP_COLLECTIONS = new Set(['platform_config', 'account_deletions', 'account_roles']);
const terminal = new Set(['completed', 'cancelled', 'expired', 'no_driver_found']);
function isStaff(user) { return Boolean(user.customClaims?.admin || user.customClaims?.customerService); }
function protectedKeys(users) {
  return new Set(users.filter(isStaff).flatMap(user => [user.uid, user.phoneNumber].filter(Boolean)));
}
function shouldRemoveRoot(collection, id, data, protectedIds) {
  if (collection === 'admin_audit_log') return data?.action === 'wallet_top_up';
  if (!USER_COLLECTIONS.has(collection) && !ACTIVITY_COLLECTIONS.has(collection)) return false;
  if (protectedIds.has(id) || ['uid', 'userId', 'driverId', 'passengerId'].some(k => protectedIds.has(data?.[k]))) return false;
  return true;
}
function digest(plan) { return crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex'); }
function save(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 }); }
function validatePlan(plan) {
  if (plan.project !== PROJECT || plan.version !== 1 || !Array.isArray(plan.documents) || !Array.isArray(plan.accounts)) throw new Error('Invalid reset inventory.');
  const protectedIds = new Set(plan.protectedKeys);
  for (const doc of plan.documents) {
    const parts = doc.path.split('/');
    if (parts.length % 2 || !shouldRemoveRoot(parts[0], parts[1], doc.rootData, protectedIds)) throw new Error(`Protected or unknown path in inventory: ${doc.path}`);
  }
  for (const account of plan.accounts) if (protectedIds.has(account.uid)) throw new Error('Staff account in deletion inventory.');
  for (const file of plan.files) {
    const parts = file.name.split('/');
    if (!['users', 'drivers', 'user_photos'].includes(parts[0]) || protectedIds.has(parts[1]) || protectedIds.has(parts[1]?.replace(/\.jpg$/, ''))) throw new Error('Protected storage object in inventory.');
  }
}
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const planIndex = args.indexOf('--plan');
  const file = path.resolve(planIndex >= 0 ? (args[planIndex + 1] || '') : '');
  if (!args.includes('--plan') || !file.endsWith('.json')) throw new Error('Use --plan C:\\path\\reset-plan.json, optionally --apply --confirm alpha-ride-29708');
  if (apply && args[args.indexOf('--confirm') + 1] !== PROJECT) throw new Error(`Apply requires --confirm ${PROJECT}.`);
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIREBASE_DATABASE_EMULATOR_HOST) throw new Error('Unset emulator variables before inspecting the real test project.');
  const req = createRequire(path.join(__dirname, '../functions/package.json'));
  const { initializeApp, applicationDefault } = req('firebase-admin/app');
  const credential = applicationDefault();
  const token = await credential.getAccessToken();
  async function api(url) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token.access_token}`, 'x-goog-user-project': PROJECT }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Project discovery failed: HTTP ${response.status}. Check Google Cloud application-default login and project-owner permissions.`);
    return response.json();
  }
  const config = await api(`https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/adminSdkConfig`);
  if (config.projectId && config.projectId !== PROJECT) throw new Error('Project discovery mismatch.');
  const dbInfo = await api(`https://firebasedatabase.googleapis.com/v1beta/projects/486103357366/locations/-/instances`);
  const instances = (dbInfo.instances || []).filter(i => i.state === 'ACTIVE');
  if (instances.length !== 1) throw new Error('Expected one active Realtime Database. Review its instances before resetting.');
  if (!config.storageBucket) throw new Error('Default Storage bucket is missing.');
  const app = initializeApp({ credential, projectId: PROJECT, storageBucket: config.storageBucket, databaseURL: instances[0].databaseUrl });
  const db = req('firebase-admin/firestore').getFirestore(app);
  const auth = req('firebase-admin/auth').getAuth(app);
  const bucket = req('firebase-admin/storage').getStorage(app).bucket();
  const realtime = req('firebase-admin/database').getDatabase(app);
  async function listUsers() {
    const users = []; let next;
    do { const page = await auth.listUsers(1000, next); users.push(...page.users); next = page.pageToken; } while (next);
    return users;
  }
  const users = await listUsers();
  if (!users.some(u => u.customClaims?.admin === true && !u.disabled)) throw new Error('No enabled administrator account found. Refusing a reset that could leave no staff access.');
  if (!apply) {
    if (fs.existsSync(file)) throw new Error('This inventory already exists. Choose a new filename; do not overwrite a partially applied reset.');
    const protectedIds = protectedKeys(users);
    const plan = { version: 1, project: PROJECT, createdAt: new Date().toISOString(),
      protectedKeys: [...protectedIds], accounts: [], documents: [], files: [],
      bucket: bucket.name, databaseURL: instances[0].databaseUrl, unknownCollections: [], counts: {} };
    const roots = await db.listCollections();
    async function walk(ref, rootData) {
      const snap = await ref.get();
      if (snap.exists) plan.documents.push({ path: ref.path, updateTime: snap.updateTime.toDate().toISOString(), rootData });
      for (const child of await ref.listCollections()) for (const childRef of await child.listDocuments()) await walk(childRef, rootData);
    }
    for (const col of roots) {
      if (KEEP_COLLECTIONS.has(col.id)) continue;
      if (!USER_COLLECTIONS.has(col.id) && !ACTIVITY_COLLECTIONS.has(col.id) && col.id !== 'admin_audit_log') { plan.unknownCollections.push(col.id); continue; }
      console.log(`Inspecting ${col.id}...`);
      for (const ref of await col.listDocuments()) {
        const snap = await ref.get();
        // Keep only ownership identifiers in the review inventory; no OTPs or private document content.
        const rootData = Object.fromEntries(['uid', 'userId', 'driverId', 'passengerId', 'action'].filter(k => typeof snap.data()?.[k] === 'string').map(k => [k, snap.data()[k]]));
        if (shouldRemoveRoot(col.id, ref.id, rootData, protectedIds)) await walk(ref, rootData);
      }
    }
    const profileIds = new Set(plan.documents.filter(d => /^(users|drivers)\/[^/]+$/.test(d.path)).map(d => d.path.split('/')[1]));
    plan.accounts = users.filter(u => !isStaff(u) && (u.phoneNumber || profileIds.has(u.uid))).map(u => ({ uid: u.uid, createdAt: u.metadata.creationTime }));
    plan.targetUids = [...new Set([...plan.accounts.map(u => u.uid), ...profileIds].filter(id => !id.startsWith('+')))];
    for (const prefix of ['users/', 'drivers/', 'user_photos/']) {
      const [files] = await bucket.getFiles({ prefix });
      for (const object of files) {
        const key = object.name.split('/')[1];
        if (protectedIds.has(key) || protectedIds.has(key.replace(/\.jpg$/, ''))) continue;
        plan.files.push({ name: object.name, generation: object.metadata.generation });
      }
    }
    for (const doc of plan.documents) { const col = doc.path.split('/')[0]; plan.counts[col] = (plan.counts[col] || 0) + 1; }
    validatePlan(plan); save(file, { plan, sha256: digest(plan) });
    console.log(JSON.stringify({ project: PROJECT, staffAccountsKept: users.filter(isStaff).length, loginAccountsToDelete: plan.accounts.length,
      documentsToDelete: plan.documents.length, storageFilesToDelete: plan.files.length, collectionCounts: plan.counts,
      unknownCollectionsKept: plan.unknownCollections, inventory: file }, null, 2));
    console.log('PREVIEW ONLY. Nothing deleted. Close both apps on all test phones before applying. Keep this inventory private.');
    await app.delete();
    return;
  }
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8')); const plan = envelope.plan;
  validatePlan(plan);
  if (digest(plan) !== envelope.sha256) throw new Error('Inventory checksum changed. Generate a new preview.');
  if (plan.bucket !== bucket.name || plan.databaseURL !== instances[0].databaseUrl) throw new Error('Project Storage/Database changed since preview.');
  const currentProtected = protectedKeys(users);
  const currentUsers = new Map(users.map(user => [user.uid, user]));
  for (const account of plan.accounts) {
    const current = currentUsers.get(account.uid);
    if (current && account.createdAt !== current.metadata.creationTime) throw new Error('An account UID was recreated since preview. Generate a fresh preview.');
  }
  if (plan.targetUids.some(uid => currentProtected.has(uid)) || plan.accounts.some(u => currentProtected.has(u.uid))) throw new Error('A selected account became staff after preview. Generate a fresh preview.');
  for (const doc of plan.documents) if (!shouldRemoveRoot(doc.path.split('/')[0], doc.path.split('/')[1], doc.rootData, currentProtected)) throw new Error('Staff ownership changed since preview.');
  for (const object of plan.files) {
    const key = object.name.split('/')[1];
    if (currentProtected.has(key) || currentProtected.has(key.replace(/\.jpg$/, ''))) throw new Error('A selected storage owner became staff. Generate a fresh preview.');
  }
  const resetId = `test_reset_${envelope.sha256.slice(0, 24)}`;
  const audit = db.collection('admin_audit_log').doc(resetId);
  const previousReset = await audit.get();
  if (!previousReset.exists && Date.now() - Date.parse(plan.createdAt) > 86400000) throw new Error('Inventory is older than 24 hours. Generate a fresh preview.');
  if (previousReset.get('state') === 'completed') { console.log('This reset already completed. Newly registered accounts were not touched.'); await app.delete(); return; }
  // This gate is checked by the reset-aware callable/OTP code deployed by the wrapper.
  const gate = db.collection('platform_config').doc('test_reset');
  const leaseId = crypto.randomUUID();
  await db.runTransaction(async tx => {
    const old = await tx.get(gate);
    if (old.get('active') && old.get('resetId') !== resetId) throw new Error('Another reset is in progress. Resume its original inventory.');
    if (Number(old.get('leaseExpiresAtMillis') || 0) > Date.now()) throw new Error('This reset is already running. Wait for it to finish; after a terminated process wait three minutes before retrying.');
    tx.set(gate, { active: true, resetId, leaseId, leaseExpiresAtMillis: Date.now() + 180000, startedAt: new Date() });
    tx.set(audit, { action: 'test_data_reset', state: 'running', createdAt: new Date(), note: 'Owner-authorized pre-launch reset',
      administratorEmail: 'Google Cloud project operator', inventoryHash: envelope.sha256, counts: plan.counts,
      loginAccounts: plan.accounts.length, storageFiles: plan.files.length }, { merge: true });
  });
  try { await executeReset({ plan, db, auth, bucket, realtime, audit, gate, resetId, leaseId }); }
  finally { await app.delete(); }
}
async function executeReset({ plan, db, auth, bucket, realtime, audit, gate, resetId, leaseId,
  wait = () => new Promise(resolve => setTimeout(resolve, 6000)), log = console.log }) {
  let lastHeartbeat = 0;
  async function heartbeat() {
    if (!leaseId || Date.now() - lastHeartbeat < 30000) return;
    await db.runTransaction(async tx => {
      const current = await tx.get(gate);
      if (current.get('leaseId') !== leaseId) throw new Error('Reset lease changed. Stop this process.');
      tx.set(gate, { leaseExpiresAtMillis: Date.now() + 180000 }, { merge: true });
    });
    lastHeartbeat = Date.now();
  }
  try {
    // Let the five-second maintenance cache expire before modifying any test records.
    await wait();
    for (const uid of plan.targetUids) {
      await heartbeat();
      try { if (isStaff(await auth.getUser(uid))) throw new Error("A selected user became staff; reset stopped."); }
      catch (error) { if (error.code !== "auth/user-not-found") throw error; }
    }
    log('Disabling test logins and fencing old sessions...');
    // Disable/revoke first; tombstones block old ID tokens and remain after reset.
    for (const uid of plan.targetUids) {
      await heartbeat();
      await db.collection('account_roles').doc(uid).set({ deleted: true, deletionPending: true, deletedAt: new Date(), resetId });
      await realtime.ref(`account_deletions/${uid}`).set(true);
    }
    for (const account of plan.accounts) {
      await heartbeat();
      try { const current = await auth.getUser(account.uid); if (isStaff(current)) throw new Error('A selected user became staff; reset stopped.');
        await auth.updateUser(account.uid, { disabled: true }); await auth.revokeRefreshTokens(account.uid);
      } catch (error) { if (error.code !== 'auth/user-not-found') throw error; }
    }
    // End test rides before removing them; repeated task deliveries then see terminal/missing rides.
    for (const doc of plan.documents.filter(d => /^rides\/[^/]+$/.test(d.path))) {
      await heartbeat();
      await db.runTransaction(async tx => { const ref = db.doc(doc.path), snap = await tx.get(ref);
        if (snap.exists && !terminal.has(snap.get('status'))) tx.update(ref, { status: 'cancelled', cancellationReason: 'Admin test reset', cancelledAt: new Date() }); });
    }
    for (const uid of plan.targetUids) {
      await heartbeat();
      await realtime.ref(`driver_locations/${uid}`).remove();
      await realtime.ref(`driver_location_access/${uid}`).remove();
    }
    log('Removing selected uploads and test records...');
    for (const object of plan.files) { await heartbeat(); await bucket.file(object.name).delete({ ignoreNotFound: true, ifGenerationMatch: object.generation }); }
    // Delete only previewed paths; never use recursiveDelete on a whole database.
    for (const doc of [...plan.documents].sort((a, b) => b.path.split('/').length - a.path.split('/').length)) { await heartbeat(); await db.doc(doc.path).delete(); }
    for (const account of plan.accounts) { await heartbeat(); try { await auth.deleteUser(account.uid); } catch (error) { if (error.code !== 'auth/user-not-found') throw error; } }
    // Verify planned records are gone. Keep maintenance active on any failure for safe retry.
    for (const doc of plan.documents) { await heartbeat(); if ((await db.doc(doc.path).get()).exists) throw new Error('A test record was recreated during reset. Keep apps closed and rerun the same apply command.'); }
    await db.runTransaction(async tx => {
      const current = await tx.get(gate);
      if (current.get('resetId') !== resetId || (leaseId && current.get('leaseId') !== leaseId)) throw new Error('Reset ownership changed.');
      tx.set(audit, { state: 'completed', completedAt: new Date() }, { merge: true });
      tx.set(gate, { active: false, resetId, completedAt: new Date() });
    });
    log('RESET COMPLETE. Planned test accounts, activity and uploaded files removed. Staff, settings, audit records and old-token tombstones retained.');
    if (plan.unknownCollections.length) log('Unclassified collections retained for review: ' + plan.unknownCollections.join(', '));
  } catch (error) {
    await audit.set({ state: 'interrupted', updatedAt: new Date() }, { merge: true }).catch(() => {});
    if (leaseId) await db.runTransaction(async tx => {
      const current = await tx.get(gate);
      if (current.get('leaseId') === leaseId) tx.set(gate, { leaseExpiresAtMillis: 0 }, { merge: true });
    }).catch(() => {});
    throw new Error(`Reset interrupted; maintenance stays enabled. Resume with the SAME inventory. ${error.message}`);
  }
}
module.exports = { PROJECT, USER_COLLECTIONS, ACTIVITY_COLLECTIONS, protectedKeys, shouldRemoveRoot, validatePlan, digest, executeReset };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });

