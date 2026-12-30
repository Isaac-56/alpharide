"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const lifecycle = require("../lifecycle_logic");
const fares = require("../ride_logic");
const accounting = require("../accounting_logic");
const { applyWalletDebit } = require("../wallet_logic");
const { buildReceiptNumber } = require("../receipt_logic");
const { haversineDistanceMeters } = require("../dispatch_logic");
const source = fs.readFileSync(require.resolve("../lifecycle_functions"), "utf8");
const block = source.slice(source.indexOf("function progressFromSnapshot"), source.indexOf("exports.recordRideProgress")) +
  source.slice(source.indexOf("exports.updateRideStatus ="), source.indexOf("exports.setRideWaiting ="));
const start = 1700000000000;
class Timestamp {
  constructor(ms) { this.ms = ms; }
  toMillis() { return this.ms; }
  static now() { return new Timestamp(start + 1800000); }
}
const point = (longitude, latitude = 4.85) => ({ longitude, latitude, accuracy: 3 });
function setup() {
  const ride = { driverId: "d1", passengerId: "p1", status: "in_progress", rideOptionId: "standard",
    estimatedFare: 30000, finalFare: 99999, routeDistanceMeters: 4000, paymentMethod: "cash",
    pickup: {...point(31.60), address: "Pickup"}, destination: {...point(31.636), address: "Planned"},
    startedAt: new Timestamp(start), lastTrackedAt: new Timestamp(start), lastTrackedLocation: point(31.60),
    trackedDistanceMeters: 0, waitingCharge: 500, waitingSeconds: 60,
    farePolicy: fares.farePolicyFor({}, "standard"), platformCommissionBps: 1000 };
  const records = new Map([["rides/ride-test-123456", ride], ["driver_wallets/d1", {balance: 100000, currencyCode:"SSP"}],
    ["active_driver_rides/d1", {rideId:"ride-test-123456"}], ["active_passenger_rides/p1", {rideId:"ride-test-123456"}]]);
  const ref = path => ({path, collection: name => ({doc: id => ref(path+"/"+name+"/"+id)})});
  const db = {collection: name => ({doc: id => ref(name+"/"+id)}), runTransaction: async callback => {
    await callback({get: async r => ({exists:records.has(r.path), get:field=>records.get(r.path)?.[field], data:()=>records.get(r.path)}),
      update:(r, data)=>records.set(r.path,{...records.get(r.path),...data}),
      set:(r,data)=>records.set(r.path,{...records.get(r.path),...data}),
      delete:r=>records.delete(r.path)});
  }};
  class HttpsError extends Error { constructor(code,message){super(message);this.code=code;} }
  const ctx = {exports:{}, onCall:(_,fn)=>fn, REGION:"test", db, realtimeDb: {}, HttpsError,
    requireAuthenticatedDriver:()=>"d1", validateRideId:x=>x, Timestamp, FieldValue:{increment:x=>x},
    ...lifecycle, ...fares, ...accounting, applyWalletDebit, buildReceiptNumber, haversineDistanceMeters,
    restoreFinishedDriverAvailability:async()=>{}, logger:{error:console.error,warn:console.warn}};
  vm.runInNewContext(block,ctx);
  return {records, ride, complete:data=>ctx.exports.updateRideStatus({data:{rideId:"ride-test-123456", status:"completed",...data}})};
}
for(const [name, longitude, midpoints] of [
  ["early drop-off",31.609,[point(31.604)]],
  ["long detour",31.636,[point(31.625,4.87),point(31.65,4.87)]],
]) test(name+" settles measured distance consistently and only once", async ()=>{
  const h = setup(), completionPoint = point(longitude);
  const pendingPoints = midpoints.map((p,i)=>({...p,capturedAtMs:start+(i+1)*300000}));
  const result = await h.complete({completionPoint,pendingPoints});
  const ride = h.records.get("rides/ride-test-123456"), receipt = h.records.get("ride_receipts/ride-test-123456");
  const wallet = h.records.get("driver_wallets/d1"), debit = h.records.get("driver_wallets/d1/transactions/ride_fee_ride-test-123456");
  assert.equal(ride.status,"completed");
  assert.equal(result.finalFare, lifecycle.resolveCompletedRideFare({estimatedFare:30000,rideOptionId:"standard",
    actualDistanceMeters:ride.actualDistanceMeters, waitingCharge:500, farePolicy:h.ride.farePolicy}));
  assert.notEqual(result.finalFare,99999);
  assert.equal(receipt.finalFare,result.finalFare);
  assert.equal(receipt.actualDistanceMeters,ride.actualDistanceMeters);
  assert.equal(debit.amount,receipt.platformFee);
  assert.equal(wallet.balance,100000-receipt.platformFee);
  assert.equal(ride.actualDestination.longitude,longitude);
  assert.equal(ride.endedEarly,name==="early drop-off");
  assert.equal(ride.actualDistanceMeters<4000,name==="early drop-off");
  const again=await h.complete({completionPoint:point(31.7)});
  assert.equal(again.finalFare,result.finalFare);
  assert.equal(h.records.get("driver_wallets/d1").balance,wallet.balance);
});
