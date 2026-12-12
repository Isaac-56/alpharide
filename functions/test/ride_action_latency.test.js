"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { validateDriverRideTransition, normalizeDriverRideStatus } = require('../lifecycle_logic');
const source = fs.readFileSync(require.resolve('../lifecycle_functions'), 'utf8');
const block = source.slice(source.indexOf('exports.updateRideStatus ='), source.indexOf('exports.setRideWaiting ='));
function setup(driverId = 'd1') {
  const writes = [];
  let committed = false, presenceCalls = 0;
  const ref = path => ({ path, collection: name => ({ doc: id => ref(`${path}/${name}/${id}`) }) });
  const db = { collection: name => ({ doc: id => ref(`${name}/${id}`) }),
    runTransaction: async work => {
      await work({
        get: async reference => ({ exists: true, get: field =>
          reference.path === 'rides/r1' ? ({ driverId: 'd1', passengerId: 'p1', status: 'driver_arriving' })[field] : field === 'rideId' ? 'r1' : null }),
        update: (reference, data) => writes.push([reference.path, data]), set: () => {},
      });
      committed = true;
    } };
  class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const ctx = { exports: {}, onCall: (_, f) => f, REGION: 'test', db, HttpsError,
    requireAuthenticatedDriver: () => driverId, validateRideId: x => x,
    normalizeDriverRideStatus, validateDriverRideTransition,
    Timestamp: { now: () => 123 }, logger: { error: () => {} },
    syncDriverPresenceRide: async () => { presenceCalls++; throw Error('must not wait for unchanged presence'); },
  };
  vm.runInNewContext(block, ctx);
  return { invoke: data => ctx.exports.updateRideStatus({ data }), writes,
    committed: () => committed, presenceCalls: () => presenceCalls };
}
test('arrival returns after durable transaction without another presence write', async () => {
  const h = setup(); const result = await h.invoke({ rideId: 'r1', status: 'arrived' });
  assert.equal(result.status, 'arrived'); assert.equal(h.committed(), true);
  assert.equal(h.writes[0][1].status, 'arrived'); assert.equal(h.presenceCalls(), 0);
});
test('another driver cannot advance the ride', async () => {
  const h = setup('other');
  await assert.rejects(h.invoke({ rideId: 'r1', status: 'arrived' }), { code: 'permission-denied' });
  assert.equal(h.writes.length, 0);
});
test('warmup never writes ride state', async () => {
  const h = setup(); assert.equal((await h.invoke({ warmup: true })).ready, true);
  assert.equal(h.committed(), false); assert.equal(h.writes.length, 0);
});
