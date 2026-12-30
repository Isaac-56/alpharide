'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestResetGate } = require('../test_reset_gate');
test('maintenance blocks operations and expires its cache; concurrent callers share one read', async () => {
  let now = 0, active = false, reads = 0;
  const gate = createTestResetGate({ clock: () => now,
    HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    db: { collection: () => ({ doc: () => ({ get: async () => { reads++; return { get: () => active }; } }) }) } });
  await Promise.all([gate(), gate(), gate()]); assert.equal(reads, 1);
  active = true; await gate(); assert.equal(reads, 1);
  now = 5001; await assert.rejects(gate(), { code: 'unavailable' }); assert.equal(reads, 2);
  active = false; now = 10002; await gate(); assert.equal(reads, 3);
});
