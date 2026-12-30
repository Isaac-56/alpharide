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

test('thermal sizes reserve printer margins, and PDF height grows with receipt content', async () => {
  const { rechargePaper, buildRechargeReceiptPdf } = await receiptModule;
  assert.deepEqual(rechargePaper(), { widthMm: 80, width: 640, margin: 32 });
  assert.deepEqual(rechargePaper(58), { widthMm: 58, width: 464, margin: 40 });
  assert.throws(() => rechargePaper(210));
  const oldDocument = global.document, oldImage = global.Image;
  class FakeImage {
    naturalWidth = 1280;
    naturalHeight = 640;
    set src(_) { queueMicrotask(() => this.onload()); }
  }
  const context = {
    measureText(text) { return { width: Array.from(text).length * 12 }; },
    fillText() {}, fillRect() {}, drawImage() {}, beginPath() {}, moveTo() {},
    lineTo() {}, arcTo() {}, closePath() {}, clip() {}, stroke() {}, save() {},
    restore() {}, setLineDash() {},
  };
  global.document = { createElement: () => ({ width: 0, height: 0, getContext: () => context, toDataURL: () => 'mock' }) };
  global.Image = FakeImage;
  class FakePdf {
    constructor(options) { this.options = options; }
    addImage(...args) { this.image = args; }
    setProperties() {}
  }
  try {
    for (const widthMm of [80, 58]) {
      const pdf = await buildRechargeReceiptPdf(credit, { Pdf: FakePdf, widthMm });
      const longer = await buildRechargeReceiptPdf({ ...credit, note: 'Long transaction note. '.repeat(20) }, { Pdf: FakePdf, widthMm });
      assert.equal(pdf.options.format[0], widthMm);
      assert.equal(pdf.image[4], widthMm);
      assert.equal(pdf.image[5], pdf.options.format[1]);
      assert.ok(longer.options.format[1] > pdf.options.format[1]);
      assert.equal(pdf.options.orientation, 'portrait');
      assert.equal(pdf.options.unit, 'mm');
    }
  } finally {
    global.document = oldDocument;
    global.Image = oldImage;
  }
});
