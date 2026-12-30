const { test } = require('node:test');
const assert = require('node:assert/strict');
const receiptModule = import('../../admin/recharge-receipt.mjs');

const credit = {
  receiptNumber: 'ALP-SSD130AC-20261230-SAMPLE',
  createdAtMillis: Date.UTC(2026, 11, 30, 18, 34),
  driverName: 'Sample Driver', phoneNumber: '+211 900 000 000',
  plateNumber: 'SSD 130 AC', amount: 20000, balanceBefore: 47200, balanceAfter: 67200,
  administratorEmail: 'admin@example.com', note: 'Office wallet recharge',
};

test('completed credit retains amount, original reference, Juba time and wallet balances', async () => {
  const { rechargeReceiptModel } = await receiptModule;
  const model = rechargeReceiptModel(credit);
  assert.equal(model.number, credit.receiptNumber);
  assert.equal(model.total, '20,000 SSP');
  assert.equal(Object.fromEntries(model.fields)['Balance before'], '47,200 SSP');
  assert.equal(Object.fromEntries(model.fields)['Balance after'], '67,200 SSP');
  assert.match(Object.fromEntries(model.fields)['Date & time'], /20:34.*Juba/);
  assert.equal(Object.fromEntries(model.fields).Administrator, credit.administratorEmail);
});

test('pending, rejected or malformed records cannot receive a paid receipt', async () => {
  const { rechargeReceiptModel } = await receiptModule;
  for (const changes of [{ status: 'pending' }, { status: 'rejected' }, { amount: 0 },
    { amount: NaN }, { balanceAfter: undefined }, { receiptNumber: '' }]) {
    assert.throws(() => rechargeReceiptModel({ ...credit, ...changes }));
  }
});

test('older recorded recharges use stable references and missing details are explicit', async () => {
  const { rechargeReceiptModel } = await receiptModule;
  const model = rechargeReceiptModel({ ...credit, receiptNumber: '', rechargeId: 'audit-123', note: '', createdAtMillis: 0 });
  assert.equal(model.number, 'ALP-SSD-130-AC-audit-123');
  assert.equal(Object.fromEntries(model.fields)['Date & time'], 'Not recorded');
  assert.equal(Object.fromEntries(model.fields).Note, '—');
});
