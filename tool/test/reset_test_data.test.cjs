'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { protectedKeys, shouldRemoveRoot, validatePlan, digest, PROJECT } = require('../reset_test_data.cjs');
test('reset preserves both staff roles, phone-keyed staff documents, configuration and unknown data', () => {
  const keys = protectedKeys([{ uid: 'admin', phoneNumber: '+211900000001', customClaims: { admin: true } },
    { uid: 'office', customClaims: { customerService: true } }, { uid: 'driver' }]);
  for (const [col, id, data] of [['users', 'admin', {}], ['users', '+211900000001', {}], ['drivers', 'office', {}],
    ['identity_registry', 'hash', { uid: 'admin' }], ['platform_config', 'accounting', {}], ['admin_audit_log', 'audit', {}], ['unknown', 'x', {}]]) {
    assert.equal(shouldRemoveRoot(col, id, data, keys), false);
  }
  assert.equal(shouldRemoveRoot('drivers', 'driver', {}, keys), true);
  assert.equal(shouldRemoveRoot('rides', 'r1', { driverId: 'driver' }, keys), true);
});
test('inventory rejects wrong projects, staff paths, unknown collections and staff storage', () => {
  const base = { version: 1, project: PROJECT, createdAt: new Date().toISOString(), protectedKeys: ['admin'], accounts: [], files: [], documents: [] };
  validatePlan(base);
  for (const change of [{ project: 'other-project' }, { documents: [{ path: 'platform_config/accounting' }] },
    { documents: [{ path: 'users/admin/private/p1' }] }, { accounts: [{ uid: 'admin' }] }, { files: [{ name: 'drivers/admin/photo.jpg' }] }]) {
    assert.throws(() => validatePlan({ ...base, ...change }));
  }
  assert.notEqual(digest(base), digest({ ...base, accounts: [{ uid: 'driver' }] }));
});

const { executeReset } = require('../reset_test_data.cjs');
function resetHarness({ failFile = false, staff = false } = {}) {
  const records = new Map([['users/test', {}], ['rides/r1', { status: 'in_progress' }], ['platform_config/test_reset', { active: true, resetId: 'job' }]]);
  const effects = [];
  const ref = name => ({ get: async () => ({ exists: records.has(name), get: k => records.get(name)?.[k] }),
    set: async (value, options) => { records.set(name, options?.merge ? { ...records.get(name), ...value } : value); },
    delete: async () => { effects.push('delete:' + name); records.delete(name); }, name });
  const db = { doc: ref, collection: name => ({ doc: id => ref(name + '/' + id) }), runTransaction: async fn => fn({
    get: r => r.get(), update: (r, data) => r.set(data, { merge: true }), set: (r, data, opts) => r.set(data, opts) }) };
  const auth = { getUser: async () => ({ customClaims: staff ? { admin: true } : {} }), updateUser: async () => effects.push('disable'),
    revokeRefreshTokens: async () => effects.push('revoke'), deleteUser: async () => effects.push('delete-auth') };
  const bucket = { file: () => ({ delete: async () => { if (failFile) throw new Error('storage unavailable'); effects.push('delete-file'); } }) };
  const realtime = { ref: name => ({ set: async () => effects.push('block:' + name), remove: async () => effects.push('remove:' + name) }) };
  return { records, effects, run: () => executeReset({ db, auth, bucket, realtime, audit: ref('admin_audit_log/job'), gate: ref('platform_config/test_reset'), resetId: 'job', wait: async () => {}, log: () => {},
    plan: { targetUids: ['test'], accounts: [{ uid: 'test' }], documents: [{ path: 'users/test' }, { path: 'rides/r1' }], files: [{ name: 'users/test/p.jpg', generation: '1' }], unknownCollections: [] } }) };
}
test('reset disables accounts before deleting data, retains tombstones, and reopens only after verification', async () => {
  const h = resetHarness(); await h.run();
  assert.ok(h.effects.indexOf('disable') < h.effects.indexOf('delete:users/test'));
  assert.ok(h.effects.indexOf('delete:users/test') < h.effects.indexOf('delete-auth'));
  assert.equal(h.records.get('account_roles/test').deleted, true);
  assert.equal(h.records.get('platform_config/test_reset').active, false);
  assert.equal(h.records.get('admin_audit_log/job').state, 'completed');
});
test('interrupted reset keeps maintenance and avoids declaring completion', async () => {
  const h = resetHarness({ failFile: true }); await assert.rejects(h.run(), /maintenance stays enabled/);
  assert.equal(h.records.get('platform_config/test_reset').active, true);
  assert.equal(h.records.get('admin_audit_log/job').state, 'interrupted');
  assert.equal(h.effects.includes('delete-auth'), false);
});
test('staff promotion after preview is caught before fencing or disabling accounts', async () => {
  const h = resetHarness({ staff: true }); await assert.rejects(h.run(), /became staff/);
  assert.equal(h.effects.length, 0);
  assert.equal(h.records.has('account_roles/test'), false);
});
