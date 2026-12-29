"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../index"), "utf8");
const block = source.slice(source.indexOf("exports.createRide ="), source.indexOf("exports.", source.indexOf("exports.createRide =") + 10));
const pickup = { latitude: 4.85, longitude: 31.58, address: "Pickup" };
const destination = { latitude: 4.88, longitude: 31.60, address: "Destination" };
function setup(quote) {
  let routeCalls = 0, committed = false;
  const paths = [];
  const records = new Map();
  let tail = Promise.resolve();
  const snapshot = path => ({
    id: path.split("/").at(-1),
    exists: path.startsWith("account_roles/") || records.has(path),
    get: field => path.startsWith("account_roles/") ? (field === "role" ? "passenger" : false) : records.get(path)?.[field],
    data: () => path.startsWith("passenger_route_quotes/") ? quote : records.get(path) ?? {},
  });
  const db = {
    collection: name => ({ doc: (id = "new-ride") => ({ id, path: `${name}/${id}`, get: async () => { paths.push(`${name}/${id}`); return snapshot(`${name}/${id}`); } }) }),
    runTransaction(work) {
      const run = tail.then(async () => {
        const writes = [];
        const result = await work({ get: async ref => snapshot(ref.path),
          create: (ref,data) => writes.push(() => { if (records.has(ref.path)) throw new Error("duplicate"); records.set(ref.path,data); }),
          set: (ref,data) => writes.push(() => records.set(ref.path,data)),
          delete: ref => writes.push(() => records.delete(ref.path)) });
        writes.forEach(fn => fn()); committed = true; return result;
      });
      tail = run.catch(() => {});
      return run;
    }
  };
  const context = { exports: {}, onCall: (_, handler) => handler, REGION: "test", googleRoutesApiKey: {}, db,
    requireAuthenticatedUser: req => req.auth.uid, validateCreateRideInput: data => data,
    bookingDocumentId: require("../ride_logic").bookingDocumentId,
    sameBookingInput: require("../ride_logic").sameBookingInput, HttpsError: class extends Error { constructor(code,message) { super(message); this.code=code; } },
    computeTrustedRoute: async () => { routeCalls++; return { distanceMeters: 6000, durationSeconds: 600 }; },
    commissionBpsFromConfig: () => 1000, farePolicyFor: () => ({}), calculateFare: ({ distanceMeters }) => distanceMeters * 2,
    waitingPolicyFor: () => ({ graceSeconds: 60, ratePerMinute: 100 }), FieldValue: { serverTimestamp: () => 1234 }, Timestamp: { now: () => 1234 },
    CURRENCY_CODE: "SSP", DISPATCH_ALGORITHM_VERSION: "test", ACTIVE_RIDE_STATUSES: new Set(["requested", "offered", "accepted"]),
    dispatchRide: () => { throw new Error("Booking must not wait for dispatch"); }, callableError: e => e,
    require: name => name === "./route_quote" ? require("../route_quote") : { requestSecurity: () => ({ limit: async () => {} }) },
  };
  vm.runInNewContext(block, context);
  return { paths, records, invoke: (extra = {}) => context.exports.createRide({ auth: { uid: "passenger-a", token: {} }, data: { pickup, destination, rideOptionId: "standard", paymentMethod: "cash", ...extra } }),
    calls: () => routeCalls, committed: () => committed };
}
test("booking uses only its passenger's trusted fresh route and returns after durable commit", async () => {
  const h = setup({ origin: pickup, destination, createdAtMs: Date.now(), distanceMeters: 4000, durationSeconds: 500 });
  const result = await h.invoke();
  assert.equal(h.calls(), 0);
  assert.equal(h.committed(), true);
  assert.equal(result.status, "requested");
  assert.equal(result.estimatedFare, 8000);
  assert.ok(h.paths.includes("passenger_route_quotes/passenger-a"));
});
test("old clients or expired previews compute a fresh trusted route", async () => {
  for (const quote of [null, { origin: pickup, destination, createdAtMs: 0, distanceMeters: 1, durationSeconds: 1 }]) {
    const h = setup(quote); const result = await h.invoke();
    assert.equal(h.calls(), 1); assert.equal(result.estimatedFare, 12000);
  }
});


test("rapid duplicate booking submissions reuse the same committed ride, including after a lost response", async () => {
  const h = setup(null);
  const requestId = "0123456789abcdef0123456789abcdef";
  const results = await Promise.all([h.invoke({requestId}), h.invoke({requestId})]);
  assert.equal(results[0].rideId, results[1].rideId);
  assert.equal([...h.records.keys()].filter(key => key.startsWith("rides/")).length, 1);
  const calls = h.calls();
  assert.equal((await h.invoke({requestId})).rideId, results[0].rideId);
  assert.equal(h.calls(), calls);
  await assert.rejects(h.invoke({requestId, rideOptionId:"boda"}), /already ended or changed/);
});
