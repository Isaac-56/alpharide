const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const modulePath = pathToFileURL(path.resolve(__dirname, '../../admin/trip-receipt.mjs')).href;
const sample = {
  status: 'completed', receiptNumber: 'AR-20261221-TEST123', finalFare: 38500,
  waitingCharge: 500, currencyCode: 'SSP', pickupAddress: 'Atla-Bara B, Juba',
  destinationAddress: 'Quality Hotel Juba', paymentMethod: 'cash',
  completedAtMillis: Date.UTC(2026, 11, 20, 22, 5), platformFee: 3850, driverNetFare: 34650,
  passengerPhone: '+211123456789',
};
test('customer receipt keeps actual totals, Juba date and private finance separate', async () => {
  const { receiptModel } = await import(modulePath);
  const model = receiptModel({...sample, actualDistanceMeters: 4200});
  assert.deepEqual(model.fields.find(([label]) => label === 'Distance travelled'), ['Distance travelled', '4.20 km']);
  assert.equal(model.total, '38,500 SSP');
  assert.deepEqual(model.fields.find(([label]) => label === 'Ride fare'), ['Ride fare', '38,000 SSP']);
  assert.deepEqual(model.fields[1], ['Completed (Juba, UTC+02)', '2026-12-21 00:05']);
  assert.doesNotMatch(JSON.stringify(model), /34650|3850|211123456789|platformFee/);
});
test('pending, cancelled and incomplete records cannot become receipts', async () => {
  const { receiptModel } = await import(modulePath);
  for (const changes of [{ status: 'cancelled' }, { finalFare: null }, { finalFare: NaN }, { receiptNumber: '' }]) {
    assert.throws(() => receiptModel({ ...sample, ...changes }), /final receipt/);
  }
  assert.equal(receiptModel({ ...sample, waitingCharge: 50000 }).fields.length, 5);
});
test('PDF layout paginates long text and uses only rendered customer content', async () => {
  const { buildTripReceiptPdf } = await import(modulePath);
  const text = [];
  const pdfPages = [];
  class Pdf {
    addPage() {} addImage(...args) { pdfPages.push(args); } setProperties() {}
  }
  const createCanvas = () => ({
    getContext: () => ({ fillRect() {}, drawImage() {}, fillText: value => text.push(value),
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, measureText: value => ({ width: value.length * 14 }) }),
    toDataURL: () => 'data:image/jpeg;base64,test',
  });
  await buildTripReceiptPdf({ ...sample, destinationAddress: 'Very long address '.repeat(250) },
    { createCanvas, loadLogo: async () => ({}), Pdf });
  assert.ok(pdfPages.length > 1);
  assert.ok(text.includes('38,500 SSP'));
  assert.ok(text.includes('TRIP RECEIPT · CONTINUED'));
  assert.doesNotMatch(text.join(' '), /Alpha fee|Driver net|211123456789/);
});
test('logo failure stops export with a useful error', async () => {
  const { buildTripReceiptPdf } = await import(modulePath);
  await assert.rejects(buildTripReceiptPdf(sample, { Pdf: class {}, loadLogo: async () => { throw new Error('logo unavailable'); } }), /logo unavailable/);
});
test('preview uses text nodes for addresses and supports closing the dialog', async () => {
  const { showTripReceipt } = await import(modulePath);
  const created = [];
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; created.push(this); }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute() {} addEventListener(event, fn) { this.listeners[event] = fn; }
    showModal() { this.open = true; } focus() {}
    close() { this.open = false; this.listeners.close?.(); }
    remove() { this.removed = true; }
  }
  const previous = global.document;
  global.document = { createElement: tag => new Element(tag), body: new Element('body') };
  try {
    showTripReceipt({ ...sample, pickupAddress: '<img src=x onerror=alert(1)>' });
    const dialog = created.find(node => node.tag === 'dialog');
    assert.equal(dialog.open, true);
    assert.ok(created.some(node => node.tag === 'dd' && node.textContent === '<img src=x onerror=alert(1)>'));
    assert.equal(created.filter(node => node.tag === 'img').length, 1);
    created.find(node => node.tag === 'button' && node.textContent === 'Close').listeners.click();
    assert.equal(dialog.removed, true);
  } finally { global.document = previous; }
});

