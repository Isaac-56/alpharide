'use strict';
// Short cache avoids adding a Firestore round trip to every ride action.
function createTestResetGate({ db, HttpsError, clock = Date.now }) {
  let checkedAt = -Infinity, active = false, pending;
  return async function assertAvailable() {
    if (clock() - checkedAt >= 5000) {
      pending ||= db.collection('platform_config').doc('test_reset').get().then(snap => {
        active = snap.get('active') === true; checkedAt = clock();
      }).finally(() => { pending = null; });
      await pending;
    }
    if (active) throw new HttpsError('unavailable', 'Test data is being reset. Please try again after maintenance finishes.');
  };
}
module.exports = { createTestResetGate };
