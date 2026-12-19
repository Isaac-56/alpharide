'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { driverReviewPayload } = require('../driver_review_logic');

const source = readFileSync(require.resolve('../wallet_functions'), 'utf8');
const handlerSource = source.slice(source.indexOf('exports.adminSetDriverReviewStatus ='), source.indexOf('exports.adminListWalletTransactions ='));
function fixture({ incomplete = false, admin = true } = {}) {
  const writes = [];
  const profile = {
    firstName: 'Test', lastName: 'Driver', phoneNumber: '+211920000000',
    onboardingCompleted: true, reviewStatus: 'pending',
    registration: Object.fromEntries(['vehicleType', 'make', 'model', 'color', 'manufactureYear', 'plateNumber', 'licenceCountry', 'licenceFirstName', 'licenceLastName', 'licenceNumber', 'licenceExpiryDate'].map(key => [key, 'test'])),
    documents: { driverLicence: { status: 'uploaded', qualityChecked: true, frontStoragePath: 'drivers/driver/documents/driver_licence/front.jpg', backStoragePath: 'drivers/driver/documents/driver_licence/back.jpg' } },
  };
  profile.registration.serviceType = 'rides';
  const photo = { status: 'pending', storagePath: 'drivers/driver/documents/photo_checks/photo.jpg', automatedScreeningPassed: !incomplete };
  const context = {
    exports: {}, callable: fn => fn,
    requireAdmin: () => { if (!admin) throw new Error('permission-denied'); return { uid: 'admin', email: 'admin@example.test' }; },
    resolveDriverId: async () => 'driver', cleanText: value => value || '',
    authenticatedPhoneNumber: async () => profile.phoneNumber,
    driverReviewPayload, effectiveVehicleClassesForProfile: () => ['standard'],
    FieldValue: { serverTimestamp: () => 'server-time' }, HttpsError: Error,
    db: {
      collection: collection => ({ doc: (id = 'audit') => `${collection}/${id}` }),
      runTransaction: async fn => {
        const staged = [];
        await fn({ get: async ref => ({ exists: true, data: () => ref.startsWith('drivers/') ? profile : photo, get: key => profile[key] }),
          update: (ref, data) => staged.push({ ref, data }), create: (ref, data) => staged.push({ ref, data }) });
        writes.push(...staged);
      },
    },
  };
  vm.runInNewContext(handlerSource, context);
  return { writes, invoke: status => context.exports.adminSetDriverReviewStatus({ data: { reviewStatus: status, note: 'Documents reviewed' } }) };
}
test('approval atomically approves the identity photo and records the reviewer', async () => {
  const f = fixture(); await f.invoke('approved');
  assert.equal(f.writes.length, 3);
  const photo = f.writes.find(w => w.ref === 'driver_photo_checks/driver').data;
  assert.equal(photo.status, 'approved'); assert.equal(photo.reviewedBy, 'admin');
  assert.equal(photo.reviewerMessage, 'Documents reviewed');
  assert.equal(f.writes.find(w => w.ref === 'drivers/driver').data.reviewStatus, 'approved');
  assert.equal(f.writes.find(w => w.ref.startsWith('admin_audit_log/')).data.action, 'driver_review_status');
});
test('failed photo screening cannot approve either record', async () => {
  const f = fixture({ incomplete: true }); await assert.rejects(f.invoke('approved'));
  assert.equal(f.writes.length, 0);
});
test('non-admin cannot change account or photo approval', async () => {
  const f = fixture({ admin: false }); await assert.rejects(f.invoke('approved'), /permission-denied/);
  assert.equal(f.writes.length, 0);
});
test('account rejection does not falsely approve its photo', async () => {
  const f = fixture(); await f.invoke('rejected');
  assert.equal(f.writes.some(w => w.ref.startsWith('driver_photo_checks/')), false);
});
