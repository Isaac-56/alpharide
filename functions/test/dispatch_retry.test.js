"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createDispatchEngine, SEARCH_WINDOW_MS } = require("../dispatch_retry");
class Timestamp {
  constructor(ms) { this.ms = ms; }
  toMillis() { return this.ms; }
  static fromMillis(ms) { return new Timestamp(ms); }
}
function harness(count = 1) {
  let now = 100000;
  const docs = new Map([
    ["rides/ride", { status: "requested", passengerId: "passenger", pickup: { latitude: 4.85, longitude: 31.6 }, destination: { latitude: 4.86, longitude: 31.61 }, requiredVehicleType: "boda", rideOptionId: "boda", estimatedFare: 1000, platformCommissionBps: 1000, currencyCode: "SSP", paymentMethod: "cash", requestedAt: Timestamp.fromMillis(now) }],
    ["active_passenger_rides/passenger", { rideId: "ride" }],
  ]);
  const presence = {};
  const sent = [];
  let beforePresence;
  let coldTransactions = false;
  let tail = Promise.resolve();
  let wroteBeforeRead = false;
  let reads = 0;
  const ref = (path) => ({ path, id: path.split("/").at(-1), get: async () => snap(ref(path)), doc: (id) => ref(`${path}/${id}`), collection: (id) => ref(`${path}/${id}`) });
  const snap = (reference) => {
    reads++;
    const data = docs.get(reference.path);
    return { exists: !!data, get: (key) => data?.[key], data: () => data };
  };
  const db = {
    collection: ref,
    async getAll(...refs) { return refs.map(snap); },
    runTransaction(callback) {
      const run = tail.then(async () => {
        const writes = [];
        const result = await callback({
          async get(reference) { if (writes.length) wroteBeforeRead = true; return snap(reference); },
          update: (reference, value) => writes.push([reference.path, value, true]),
          set: (reference, value, options) => writes.push([reference.path, value, options?.merge]),
          delete: (reference) => writes.push([reference.path, null]),
        });
        for (const [path, value, merge] of writes) {
          if (value === null) docs.delete(path);
          else {
            const resolved = Object.fromEntries(Object.entries(value).map(([key, item]) =>
              [key, item?.arrayUnion ? [...new Set([...(docs.get(path)?.[key] ?? []), ...item.arrayUnion])] : item]));
            docs.set(path, merge ? { ...docs.get(path), ...resolved } : resolved);
          }
        }
        return result;
      });
      tail = run.catch(() => {});
      return run;
    },
  };
  const realtimeDb = { ref: (path) => ({
      orderByChild: () => ({ startAt: () => ({ endAt: () => { const query = { limitToFirst: () => query, get: async () => {
        if (beforePresence) await beforePresence();
        return { exists: () => true, val: () => presence };
      } }; return query; } }) }),
      transaction: async (callback) => {
      const id = path.split("/").at(-1);
      // Firebase invokes the first transaction callback with an empty cache;
      // an abort never contacts the server, but a null CAS retries on mismatch.
      if (coldTransactions && callback(null) === undefined) return { committed: false };
      const next = callback(presence[id]);
      if (next === undefined) return { committed: false };
      presence[id] = next;
      return { committed: true, snapshot: { val: () => next } };
    }, get: async () => {
      if (beforePresence) await beforePresence();
      const data = path === "driver_locations" ? presence : presence[path.split("/").at(-1)];
      return { exists: () => Boolean(data), val: () => data };
    } }) };
  const engine = createDispatchEngine({
    db, Timestamp, FieldValue: { serverTimestamp: () => Timestamp.fromMillis(now) }, realtimeDb,
    sendPush: async (data) => sent.push(data), logger: { warn() {} }, clock: () => now,
  });
  const addDriver = (id, offset = 0) => {
    presence[id] = { driverId: id, isOnline: true, presenceId: `session-${id}`, updatedAt: now, gpsUpdatedAt: now, vehicleType: "Boda", latitude: 4.85 + offset, longitude: 31.6 };
    docs.set(`drivers/${id}`, { reviewStatus: "approved", registration: { vehicleType: "Boda" } });
    docs.set(`driver_wallets/${id}`, { balance: 10000 });
  };
  for (let i = 0; i < count; i++) addDriver(`driver${i}`, i / 10000);
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../index.js"), "utf8");
  const handlerSource = source.slice(source.indexOf("function assertOfferRound("), source.indexOf("exports.expireRideOffers ="));
  const context = { exports: {}, REGION: "test", onCall: (_, handler) => handler,
    requireAuthenticatedUser: (request) => request.auth.uid, validateRideId: (id) => id,
    offerReference: (driverId, rideId) => ref(`driver_ride_offers/${driverId}/offers/${rideId}`),
    db, realtimeDb, Timestamp, Date: { now: () => now },
    ...require("../dispatch_logic"), ...require("../wallet_logic"),
    presenceAllowsAcceptance: input => require("../dispatch_logic").presenceAllowsAcceptance({ ...input, nowMs: now }),
    PLATFORM_COMMISSION_BPS: 1000, safeText: value => typeof value === "string" ? value : "",
    markDriverPresenceBusy: async () => {},
    FieldValue: { serverTimestamp: () => Timestamp.fromMillis(now), arrayUnion: (...values) => ({ arrayUnion: values }) },
    HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    callableError: (error) => error, dispatchRide: engine.dispatchRide, logger: { warn() {} },
  };
  vm.runInNewContext(handlerSource, context);
  return { docs, sent, presence, db, realtimeDb, addDriver, now: () => now,
    accept: (driverId, dispatchRound, rideId = "ride") => context.exports.acceptRideOffer({ auth: {uid: driverId}, data: {rideId, dispatchRound} }),
    reject: (driverId, dispatchRound) => context.exports.rejectRideOffer({ auth: { uid: driverId }, data: { rideId: "ride", dispatchRound } }),
    dispatch: (rideId = "ride") => engine.dispatchRide({ rideId }),
    releaseOffline: driverId => engine.releaseOfflineOffer(driverId),
    advance: (ms) => { now += ms; for (const value of Object.values(presence)) { value.updatedAt = now; value.gpsUpdatedAt = now; } },
    advanceWithoutGps: (ms) => { now += ms; },
    beforePresence: (fn) => { beforePresence = fn; },
    wroteBeforeRead: () => wroteBeforeRead,
    reads: () => reads,
    coldTransactions: () => { coldTransactions = true; },
  };
}

test("nearest Boda receives the only offer; timeout advances to the next driver", async () => {
  const h = harness(8);
  assert.equal(await h.dispatch(), "offered");
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver0"]);
  h.advance(30001);
  assert.equal(await h.dispatch(), "offered");
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver1"]);
  assert.equal(h.docs.get("driver_ride_offers/driver0/offers/ride").status, "expired");
  assert.equal(h.wroteBeforeRead(), false);
});

test("wallet filtering happens before selecting the single nearest driver", async () => {
  const h = harness(8);
  for (let i = 0; i < 5; i++) h.docs.set(`driver_wallets/driver${i}`, { balance: 0 });
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver5"]);
  assert.equal(h.docs.get("rides/ride").dispatchExclusionCounts.wallet, 5);
});

test("a waiting request picks up a driver who comes online later", async () => {
  const h = harness(0);
  assert.equal(await h.dispatch(), "requested");
  h.advance(10001);
  h.addDriver("new-driver");
  assert.equal(await h.dispatch(), "offered");
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["new-driver"]);
});

test("simultaneous workers publish a single wave and a single push", async () => {
  const h = harness(8);
  await Promise.all([h.dispatch(), h.dispatch(), h.dispatch()]);
  assert.equal(h.sent.length, 1);
  assert.equal(h.docs.get("rides/ride").dispatchRound, 1);
});

for (const status of ["cancelled", "accepted"]) {
  test(`a ${status} ride cannot be resurrected during candidate verification`, async () => {
    const h = harness(1);
    h.beforePresence(async () => { h.docs.set("rides/ride", { ...h.docs.get("rides/ride"), status }); });
    assert.equal(await h.dispatch(), status);
    assert.equal(h.docs.get("rides/ride").status, status);
    assert.equal(h.docs.has("driver_ride_offers/driver0/offers/ride"), false);
    assert.equal(h.sent.length, 0);
  });
}

test("search expires at its fixed deadline without deleting a newer passenger lock", async () => {
  const h = harness(0);
  await h.dispatch();
  h.docs.set("active_passenger_rides/passenger", { rideId: "newer" });
  h.advance(SEARCH_WINDOW_MS);
  assert.equal(await h.dispatch(), "expired");
  assert.equal(h.docs.get("active_passenger_rides/passenger").rideId, "newer");
});

test("legacy rejected drivers wait for cooldown instead of receiving an immediate repeat", async () => {
  const h = harness(3);
  h.docs.get("rides/ride").rejectedDriverIds = ["driver0"];
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver1"]);
});

test("unapproved, busy and wrong-vehicle drivers cannot receive Boda offers", async () => {
  const h = harness(4);
  h.docs.get("drivers/driver0").reviewStatus = "pending";
  h.docs.set("active_driver_rides/driver1", { rideId: "other" });
  h.docs.get("drivers/driver2").registration.vehicleType = "Car";
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver3"]);
});

test("a temporary presence failure releases the lease and allows a later retry", async () => {
  const h = harness(1);
  h.beforePresence(async () => { throw new Error("Temporary outage"); });
  await assert.rejects(h.dispatch(), /Temporary outage/);
  assert.equal(h.docs.get("rides/ride").dispatchLeaseUntil, null);
  h.beforePresence(null);
  h.advance(10001);
  assert.equal(await h.dispatch(), "offered");
});

test("one malformed wallet cannot block the rest of the nearby fleet", async () => {
  const h = harness(2);
  h.docs.set("driver_wallets/driver0", { balance: "bad-data" });
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver1"]);
});

test("an unanswered driver is never offered the same ride again", async () => {
  const h = harness(1);
  await h.dispatch();
  for (let i = 0; i < 4; i++) {
    h.advance(30001);
    assert.equal(await h.dispatch(), "requested");
  }
  assert.equal(h.sent.length, 1);
});

test("a driver becoming busy during verification is skipped at publication", async () => {
  const h = harness(1);
  const getAll = h.db.getAll;
  h.db.getAll = async (...refs) => {
    const snapshots = await getAll(...refs);
    h.docs.set("active_driver_rides/driver0", { rideId: "another-ride" });
    return snapshots;
  };
  assert.equal(await h.dispatch(), "requested");
  assert.equal(h.sent.length, 0);
});


test("completed ride presence is released during the very next dispatch", async () => {
  const h = harness();
  h.presence.driver0.activeRideId = "previous";
  h.docs.set("rides/previous", { driverId: "driver0", status: "completed" });
  h.docs.set("active_driver_rides/driver0", { rideId: "previous" });
  assert.equal(await h.dispatch(), "offered");
  assert.equal(h.presence.driver0.activeRideId, undefined);
  assert.equal(h.docs.has("active_driver_rides/driver0"), false);
  assert.equal(h.sent.length, 1);
});

test("cancelled ride presence without a lock is recovered without going offline", async () => {
  const h = harness();
  h.presence.driver0.activeRideId = "previous";
  h.docs.set("rides/previous", { driverId: "driver0", status: "cancelled" });
  assert.equal(await h.dispatch(), "offered");
  assert.equal(h.presence.driver0.isOnline, true);
});

test("active or unverified ride pointers remain busy", async () => {
  for (const previous of [null, { driverId: "driver0", status: "in_progress" },
    { driverId: "another", status: "completed" }]) {
    const h = harness();
    h.presence.driver0.activeRideId = "previous";
    if (previous) h.docs.set("rides/previous", previous);
    assert.equal(await h.dispatch(), "requested");
    assert.equal(h.presence.driver0.activeRideId, "previous");
    assert.equal(h.sent.length, 0);
  }
});

test("a newer driver lock is never released by old trip reconciliation", async () => {
  const h = harness();
  h.presence.driver0.activeRideId = "previous";
  h.docs.set("rides/previous", { driverId: "driver0", status: "completed" });
  h.docs.set("active_driver_rides/driver0", { rideId: "new-trip" });
  assert.equal(await h.dispatch(), "requested");
  assert.equal(h.docs.get("active_driver_rides/driver0").rideId, "new-trip");
  assert.equal(h.presence.driver0.activeRideId, "previous");
});

test("a completed Firestore lock without an RTDB busy pointer is immediately dispatchable", async () => {
  const h = harness(1);
  h.docs.set("rides/previous", { driverId: "driver0", status: "completed" });
  h.docs.set("active_driver_rides/driver0", { rideId: "previous" });
  assert.equal(await h.dispatch(), "offered");
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver0"]);
  assert.equal(h.docs.has("active_driver_rides/driver0"), false);
});



test("an idle online driver receives a later request without toggling presence", async () => {
  const h = harness(1);
  h.advance(300000);
  h.docs.get("rides/ride").requestedAt = Timestamp.fromMillis(400000);
  assert.equal(await h.dispatch(), "offered");
  assert.equal(h.sent.length, 1);
});

test("nearby fleet growth does not force a lock read for every driver", async () => {
  const h = harness(250);
  assert.equal(await h.dispatch(), "offered");
  assert.equal(h.sent[0].candidates.length, 1);
  assert.ok(h.reads() < 110, `Expected bounded nearest-driver reads, got ${h.reads()}`);
});

test("server queue finds a newly online driver without a passenger retry", async () => {
  const { createDispatchQueue } = require("../dispatch_queue");
  const h = harness(0);
  await h.dispatch();
  const tasks = [];
  const server = createDispatchQueue({
    db: h.db, queue: { enqueue: async (data) => tasks.push(data) },
    dispatchRide: () => h.dispatch(), clock: () => 100000,
  });
  await server.schedule("ride");
  h.advance(3001);
  h.addDriver("ready-driver");
  await server.processTask({ data: tasks[0] });
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["ready-driver"]);
  assert.equal(h.sent.length, 1);
});



test("unseen drivers are reached before recycling the nearest timed-out drivers", async () => {
  const h = harness(12);
  await h.dispatch();
  h.advance(30001);
  await h.dispatch();
  h.advance(30001);
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver2"]);
  assert.equal(h.sent[2].dispatchRound, h.docs.get("rides/ride").dispatchRound);
});

test("decline closes the offer, advances immediately and permanently excludes the rejected driver", async () => {
  const h = harness(2);
  await h.dispatch();
  await h.reject("driver0", 1);
  assert.equal(h.docs.get("driver_ride_offers/driver0/offers/ride").status, "rejected");
  assert.equal(h.docs.get("driver_ride_offers/driver1/offers/ride").status, "pending");
  assert.equal(h.docs.has("driver_dispatch_reservations/driver0"), false);
  h.advance(65001);
  assert.equal(await h.dispatch(), "requested");
  assert.equal(h.sent.length, 2);
  assert.equal(h.docs.get("driver_ride_offers/driver0/offers/ride").status, "rejected");
  assert.equal(h.wroteBeforeRead(), false);
});

test("last rejection immediately continues search to the next eligible driver", async () => {
  const h = harness(6);
  await h.dispatch();
  await h.reject("driver0", 1);
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver1"]);
  assert.equal(h.sent.length, 2);
});

test("delayed decline from an older offer cannot dismiss a later driver's offer", async () => {
  const h = harness(2);
  await h.dispatch();
  h.advance(30001);
  await h.dispatch();
  await h.reject("driver0", 1);
  assert.equal(h.docs.get("driver_ride_offers/driver1/offers/ride").status, "pending");
  assert.equal(h.docs.get("rides/ride").driverLastRejectedAtMs, undefined);
});

test("declining an expired offer does not turn a timeout into an explicit rejection", async () => {
  const h = harness(1);
  await h.dispatch();
  h.advance(30001);
  await h.reject("driver0", 1);
  assert.equal(h.docs.get("rides/ride").driverLastRejectedAtMs, undefined);
});

test("a rejected driver stays excluded despite long elapsed time", async () => {
  const h = harness(1);
  await h.dispatch();
  await h.reject("driver0", 1);
  h.advance(120000);
  assert.equal(await h.dispatch(), "requested");
  assert.equal(h.sent.length, 1);
});

test("dispatch expands from 2km to 5km and 8km, then waits without repeating exhausted drivers", async () => {
  const h = harness(0);
  h.addDriver("near", 0.005);
  h.addDriver("middle", 0.035);
  h.addDriver("far", 0.060);
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["near"]);
  assert.equal(h.docs.get("rides/ride").dispatchSearchRadiusMeters, 2000);
  await h.reject("near", 1);
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["middle"]);
  assert.equal(h.docs.get("rides/ride").dispatchSearchRadiusMeters, 5000);
  await h.reject("middle", 2);
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["far"]);
  assert.equal(h.docs.get("rides/ride").dispatchSearchRadiusMeters, 8000);
  await h.reject("far", 3);
  assert.equal(h.docs.get("rides/ride").status, "requested");
  h.advance(60001);
  await h.dispatch();
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, []);
  assert.equal(h.docs.get("rides/ride").driverOfferCounts.near, 1);
  h.docs.get("rides/ride").status = "accepted";
  h.advance(60001);
  await h.dispatch();
  assert.equal(h.sent.length, 3);
});

test("two simultaneous rides cannot reserve the same driver", async () => {
  const h = harness(2);
  h.docs.set("rides/second", { ...h.docs.get("rides/ride"), passengerId: "second-passenger" });
  await Promise.all([h.dispatch(), h.dispatch("second")]);
  assert.equal(h.sent.length, 2);
  assert.notEqual(h.sent[0].candidates[0].driverId, h.sent[1].candidates[0].driverId);
  assert.equal(h.docs.get("driver_dispatch_reservations/driver0").rideId, h.sent[0].rideId);
});

test("first driver accepts and reservation becomes a durable active assignment", async () => {
  const h = harness(2);
  await h.dispatch();
  await h.accept("driver0", 1);
  assert.equal(h.docs.get("rides/ride").status, "accepted");
  assert.equal(h.docs.get("active_driver_rides/driver0").rideId, "ride");
  assert.equal(h.docs.has("driver_dispatch_reservations/driver0"), false);
  h.advance(60000);
  assert.equal(await h.dispatch(), "accepted");
  assert.equal(h.sent.length, 1);
});
test("reject or timeout advances to the second driver; the first cannot accept late", async () => {
  for (const reject of [true, false]) {
    const h = harness(2);
    await h.dispatch();
    if (reject) await h.reject("driver0", 1);
    else { h.advance(30001); await h.dispatch(); }
    await assert.rejects(h.accept("driver0", 1));
    await h.accept("driver1", 2);
    assert.equal(h.docs.get("rides/ride").driverId, "driver1");
  }
});
test("offline and busy drivers cannot accept; reconnect does not duplicate an offer", async () => {
  const h = harness(2);
  await h.dispatch();
  h.presence.driver0.isOnline = false;
  await assert.rejects(h.accept("driver0", 1), /online connection/);
  h.presence.driver0.isOnline = true;
  h.docs.set("active_driver_rides/driver0", { rideId: "busy" });
  await assert.rejects(h.accept("driver0", 1), /Finish your active ride/);
  h.advance(30001);
  await h.dispatch();
  h.docs.delete("active_driver_rides/driver0");
  await assert.rejects(h.accept("driver0", 1));
  await h.accept("driver1", 2);
  assert.equal(h.sent.length, 2);
});
test("two drivers cannot accept a ride concurrently, even with a stale pending offer", async () => {
  const h = harness(2);
  await h.dispatch();
  const offer = h.docs.get("driver_ride_offers/driver0/offers/ride");
  h.docs.set("driver_ride_offers/driver1/offers/ride", {...offer, driverId:"driver1"});
  const results = await Promise.allSettled([h.accept("driver0", 1), h.accept("driver1", 1)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(h.docs.get("rides/ride").driverId, "driver0");
});
test("when every driver rejects, no repeated push occurs and the ride expires", async () => {
  const h = harness(2);
  await h.dispatch();
  await h.reject("driver0", 1);
  await h.reject("driver1", 2);
  h.advance(SEARCH_WINDOW_MS);
  assert.equal(await h.dispatch(), "expired");
  assert.equal(h.sent.length, 2);
  assert.equal(h.docs.has("active_passenger_rides/passenger"), false);
});

test("an offline event releases the reserved offer and immediately makes the next dispatch due", async () => {
  const h = harness(2);
  await h.dispatch();
  h.presence.driver0.isOnline = false;
  assert.equal(await h.releaseOffline("driver0"), true);
  assert.equal(h.docs.get("driver_ride_offers/driver0/offers/ride").expiryReason, "driver_offline");
  assert.equal(h.docs.has("driver_dispatch_reservations/driver0"), false);
  assert.equal(await h.dispatch(), "offered");
  assert.deepEqual(h.docs.get("rides/ride").offeredDriverIds, ["driver1"]);
  h.presence.driver1.isOnline = true;
  assert.equal(await h.releaseOffline("driver1"), false);
});

test("after a completed trip, the same driver can receive and accept the next passenger request", async () => {
  const h = harness(1);
  const nextRide = { ...h.docs.get("rides/ride"), passengerId: "p2" };
  await h.dispatch();
  await h.accept("driver0", 1);
  // Reproduce a successfully committed completion with delayed RTDB cleanup.
  h.docs.get("rides/ride").status = "completed";
  h.presence.driver0.activeRideId = "ride";
  h.docs.set("rides/second", nextRide);
  h.docs.set("active_passenger_rides/p2", { rideId: "second" });
  assert.equal(await h.dispatch("second"), "offered");
  assert.deepEqual(h.docs.get("rides/second").offeredDriverIds, ["driver0"]);
  await h.accept("driver0", 1, "second");
  assert.equal(h.docs.get("active_driver_rides/driver0").rideId, "second");
  assert.equal(h.docs.get("rides/second").status, "accepted");
});

test("three consecutive cash rides across two passengers restore stale GPS with cold RTDB transactions", async () => {
  const h = harness(1);
  h.coldTransactions();
  const first = "first_ride";
  const base = { ...h.docs.get("rides/ride") };
  h.docs.delete("rides/ride");
  h.docs.set("rides/" + first, base);
  h.docs.set("active_passenger_rides/passenger", { rideId: first });
  h.docs.set("account_roles/passenger", { role: "passenger" });
  h.docs.set("account_roles/passengerB", { role: "passenger" });
  const vm = require("node:vm");
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lifecycle_functions.js"), "utf8");
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  class LifecycleTimestamp extends Timestamp {
    static now() { return new LifecycleTimestamp(h.now()); }
  }
  const HttpsError = class extends Error { constructor(code, message) { super(message); this.code = code; } };
  const lifecycle = {
    exports: {}, REGION: "test", onCall: (_, handler) => handler,
    db: h.db, realtimeDb: h.realtimeDb, Timestamp: LifecycleTimestamp, HttpsError,
    FieldValue: { serverTimestamp: LifestyleNow, increment: value => value },
    Date: { now: h.now }, logger: { warn() {}, error(...args) { throw args[1]; } },
    ...require("../dispatch_logic"), ...require("../ride_logic"), ...require("../wallet_logic"),
    ...require("../lifecycle_logic"), ...require("../accounting_logic"), ...require("../receipt_logic"),
    restoreFinishedDriverAvailability: (args) => require("../driver_availability_recovery")
      .restoreFinishedDriverAvailability({ ...args, clock: h.now }),
  };
  function LifestyleNow() { return LifecycleTimestamp.now(); }
  vm.runInNewContext(section("async function syncDriverPresenceRide(", "function rideActivityAt(") +
    section("function requireAuthenticatedDriver(", "exports.recordRideProgress =") +
    section("exports.updateRideStatus =", "exports.setRideWaiting ="), lifecycle);
  const advance = (rideId, status, extra = {}) => lifecycle.exports.updateRideStatus({
    auth: { uid: "driver0" }, data: { rideId, status, ...extra },
  });
  const map = require("../passenger_locations_logic").createPassengerLocations({
    db: h.db, realtimeDb: h.realtimeDb, HttpsError, limit: async () => {}, clock: h.now,
  });
  const nearby = (uid, point) => map.nearby({ auth: { uid }, data: point });
  const sessionId = h.presence.driver0.presenceId;
  // Plenty of wallet credit: a zero balance is a legitimate exclusion.
  h.docs.set("driver_wallets/driver0", { balance: 1000000 });
  h.docs.set("driver_push_tokens/driver0", { token: "test-token-at-least-twenty-characters" });
  const pushes = [];
  const deliver = rideId => require("../driver_offer_push").deliverDriverOffer({
    db: h.db, messaging: { send: async message => pushes.push(message) }, driverId: "driver0", rideId, round: 1, clock: h.now,
  });
  for (const [i, passengerId] of ["passenger", "passengerB", "passengerB"].entries()) {
    const rideId = i === 0 ? first : `next_ride_${i}`;
    const pickup = i % 2 ? base.destination : base.pickup;
    const destination = i % 2 ? base.pickup : base.destination;
    h.docs.set(`rides/${rideId}`, { ...base, passengerId, pickup, destination,
      requestedAt: Timestamp.fromMillis(h.now()) });
    h.docs.set(`active_passenger_rides/${passengerId}`, { rideId });
    assert.equal((await nearby(passengerId, pickup)).drivers.length, 1);
    assert.equal(await h.dispatch(rideId), "offered");
    assert.equal(await deliver(rideId), true);
    assert.equal(await deliver(rideId), false);
    assert.equal(pushes.at(-1).android.notification.channelId, "alpha_driver_requests_v3");
    await h.accept("driver0", 1, rideId);
    assert.equal(await deliver(rideId), false);
    h.presence.driver0.activeRideId = rideId;
    assert.equal((await nearby(passengerId, pickup)).drivers.length, 0);
    await advance(rideId, "driver_arriving");
    await advance(rideId, "arrived");
    await advance(rideId, "in_progress", { startPoint: { ...pickup, accuracy: 5 } });
    // Simulate a stalled location listener: neither test clock nor heartbeat
    // may silently make the GPS position fresh before completion.
    h.advanceWithoutGps(240000);
    assert.ok(h.now() - h.presence.driver0.gpsUpdatedAt > 90000);
    const dropoff = { ...destination, accuracy: 5 };
    const result = await advance(rideId, "completed", { completionPoint: dropoff,
      completionGpsCapturedAtMs: h.now() - 1000, completionPresenceId: sessionId });
    assert.equal(result.status, "completed");
    assert.equal(result.settlementStatus, "wallet_deducted");
    assert.equal(h.docs.has("active_driver_rides/driver0"), false);
    assert.equal(h.docs.has(`active_passenger_rides/${passengerId}`), false);
    assert.equal(h.presence.driver0.activeRideId, undefined);
    assert.equal(h.presence.driver0.isOnline, true);
    assert.equal(h.presence.driver0.presenceId, sessionId);
    assert.equal(h.presence.driver0.gpsUpdatedAt, h.now() - 1000);
    assert.equal(h.presence.driver0.latitude, dropoff.latitude);
    assert.equal(h.presence.driver0.longitude, dropoff.longitude);
    assert.ok(h.docs.get(`ride_receipts/${rideId}`).finalFare > 0);
    assert.equal((await nearby("passengerB", destination)).drivers.length, 1);
  }
  assert.equal(h.sent.length, 3);
  assert.equal(pushes.length, 3);
});

test("terminal availability recovery respects offline, a newer session, a new ride and newer GPS", async () => {
  const { restoreFinishedDriverAvailability } = require("../driver_availability_recovery");
  const h = harness(1);
  const driverId = "driver0", rideId = "finished";
  h.docs.set(`rides/${rideId}`, { driverId, status: "completed" });
  const recover = (fix) => restoreFinishedDriverAvailability({ db: h.db, realtimeDb: h.realtimeDb,
    driverId, rideId, fix, clock: h.now });
  const original = { ...h.presence[driverId] };
  h.advanceWithoutGps(100000);
  const fix = { latitude: 4.86, longitude: 31.61, accuracy: 5, capturedAtMs: h.now() - 1000,
    presenceId: original.presenceId };
  h.presence[driverId] = { ...original, isOnline: false, activeRideId: rideId };
  assert.equal(await recover(fix), true);
  assert.equal(h.presence[driverId].isOnline, false);
  assert.equal(h.presence[driverId].gpsUpdatedAt, original.gpsUpdatedAt);
  assert.equal(h.presence[driverId].activeRideId, undefined);
  h.presence[driverId] = { ...original, presenceId: "new-session" };
  await recover(fix);
  assert.equal(h.presence[driverId].gpsUpdatedAt, original.gpsUpdatedAt);
  h.presence[driverId] = { ...original, activeRideId: "new-trip" };
  h.docs.set(`active_driver_rides/${driverId}`, { rideId: "new-trip" });
  assert.equal(await recover(fix), false);
  assert.equal(h.presence[driverId].activeRideId, "new-trip");
  h.docs.delete(`active_driver_rides/${driverId}`);
  h.presence[driverId] = { ...original, gpsUpdatedAt: h.now(), latitude: 4.87 };
  await recover(fix);
  assert.equal(h.presence[driverId].latitude, 4.87);
  h.presence[driverId] = { ...original };
  await recover({ ...fix, capturedAtMs: original.gpsUpdatedAt });
  assert.equal(h.presence[driverId].gpsUpdatedAt, original.gpsUpdatedAt);
  // A reconnect can publish a newer genuine location in the same RTDB record.
  await recover(fix);
  assert.equal(h.presence[driverId].gpsUpdatedAt, fix.capturedAtMs);
  assert.equal(h.presence[driverId].isOnline, true);
});


test("cold discovery clears a completed reservation but never a current pending offer", async () => {
  const h = harness(1);
  h.coldTransactions();
  h.docs.set("rides/finished", { status: "completed", driverId: "driver0" });
  h.docs.set("driver_dispatch_reservations/driver0", { rideId: "finished", expiresAt: Timestamp.fromMillis(h.now() + 5000) });
  h.presence.driver0.activeRideId = "finished";
  h.docs.set("account_roles/passenger", { role: "passenger" });
  const map = require("../passenger_locations_logic").createPassengerLocations({ db: h.db, realtimeDb: h.realtimeDb,
    HttpsError: Error, limit: async () => {}, clock: h.now });
  const request = { auth: { uid: "passenger" }, data: { latitude: 4.85, longitude: 31.6 } };
  assert.equal((await map.nearby(request)).drivers.length, 1);
  assert.equal(h.presence.driver0.activeRideId, undefined);
  assert.equal(h.docs.has("driver_dispatch_reservations/driver0"), false);
  assert.equal(await h.dispatch(), "offered");
  assert.equal((await map.nearby(request)).drivers.length, 0);
  assert.equal(h.docs.has("driver_dispatch_reservations/driver0"), true);
});

test("committed offer delivery retries a transient FCM failure, suppresses duplicates and ignores expiry", async () => {
  const h = harness(1);
  h.docs.set("driver_push_tokens/driver0", { token: "test-token-at-least-twenty-characters" });
  assert.equal(await h.dispatch(), "offered");
  let calls = 0;
  const messaging = { send: async () => { if (++calls === 1) throw Error("temporary FCM failure"); } };
  const deliver = () => require("../driver_offer_push").deliverDriverOffer({ db: h.db, messaging,
    driverId: "driver0", rideId: "ride", round: 1, clock: h.now });
  await assert.rejects(deliver(), /temporary FCM/);
  assert.equal(await deliver(), true);
  assert.equal(await deliver(), false);
  h.advanceWithoutGps(60000);
  assert.equal(await deliver(), false);
  assert.equal(calls, 2);
});
