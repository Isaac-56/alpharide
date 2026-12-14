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
  const snapshot = path => ({ exists: path.startsWith("account_roles/"), get: field => field === "role" ? "passenger" : false,
    data: () => path.startsWith("passenger_route_quotes/") ? quote : {} });
  const db = { collection: name => ({ doc: (id = "new-ride") => ({ id, path: `${name}/${id}`, get: async () => { paths.push(`${name}/${id}`); return snapshot(`${name}/${id}`); } }) }),
    runTransaction: async work => { await work({ get: async ref => snapshot(ref.path), create: () => {}, set: () => {}, delete: () => {} }); committed = true; } };
  const context = { exports: {}, onCall: (_, handler) => handler, REGION: "test", googleRoutesApiKey: {}, db,
    requireAuthenticatedUser: req => req.auth.uid, validateCreateRideInput: data => data,
    computeTrustedRoute: async () => { routeCalls++; return { distanceMeters: 6000, durationSeconds: 600 }; },
    commissionBpsFromConfig: () => 1000, farePolicyFor: () => ({}), calculateFare: ({ distanceMeters }) => distanceMeters * 2,
    waitingPolicyFor: () => ({ graceSeconds: 60, ratePerMinute: 100 }), FieldValue: { serverTimestamp: () => 1234 }, Timestamp: { now: () => 1234 },
    CURRENCY_CODE: "SSP", DISPATCH_ALGORITHM_VERSION: "test", ACTIVE_RIDE_STATUSES: new Set(),
    dispatchRide: () => { throw new Error("Booking must not wait for dispatch"); }, callableError: e => e,
    require: name => name === "./route_quote" ? require("../route_quote") : { requestSecurity: () => ({ limit: async () => {} }) },
  };
  vm.runInNewContext(block, context);
  return { paths, invoke: () => context.exports.createRide({ auth: { uid: "passenger-a", token: {} }, data: { pickup, destination, rideOptionId: "standard", paymentMethod: "cash" } }),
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
