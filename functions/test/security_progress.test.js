"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveTrackedRideProgress } = require("../lifecycle_logic");
test("a rejected teleport cannot become the trusted baseline for the next point", () => {
  const previousPoint = { latitude: 4.85, longitude: 31.58, accuracy: 5 };
  const result = resolveTrackedRideProgress({ previousPoint, previousAtMillis: 1000, nowMillis: 1100,
    nextPoint: { ...previousPoint, latitude: 5.85 }, trackedDistanceMeters: 120 });
  assert.equal(result.trackedDistanceMeters, 120); assert.deepEqual(result.point, previousPoint);
});
test("same-timestamp movement cannot repeatedly exploit a minimum-distance allowance", () => {
  const previousPoint = { latitude: 4.85, longitude: 31.58, accuracy: 5 };
  const result = resolveTrackedRideProgress({ previousPoint, previousAtMillis: 1000, nowMillis: 1000,
    nextPoint: { ...previousPoint, latitude: 4.851 }, trackedDistanceMeters: 120 });
  assert.equal(result.trackedDistanceMeters, 120); assert.deepEqual(result.point, previousPoint);
});


test("rejected jump preserves trusted observation time", () => {
  const previousPoint = { latitude: 4.85, longitude: 31.58, accuracy: 5 };
  const result = resolveTrackedRideProgress({ previousPoint, previousAtMillis: 1000, nowMillis: 1100,
    nextPoint: { ...previousPoint, latitude: 5.85 }, trackedDistanceMeters: 120 });
  assert.equal(result.rejectedJump, true);
  assert.equal(result.pointAtMillis, 1000);
});
test("small GPS movement accumulates against the last accepted anchor", () => {
  const previousPoint = { latitude: 4.85, longitude: 31.58, accuracy: 5 };
  const small = resolveTrackedRideProgress({ previousPoint, previousAtMillis: 1000, nowMillis: 5000,
    nextPoint: { ...previousPoint, latitude: 4.85002 }, trackedDistanceMeters: 0 });
  assert.deepEqual(small.point, previousPoint);
  const larger = resolveTrackedRideProgress({ previousPoint: small.point, previousAtMillis: small.pointAtMillis,
    nowMillis: 10000, nextPoint: { ...previousPoint, latitude: 4.85008 }, trackedDistanceMeters: 0 });
  assert.ok(larger.trackedDistanceMeters >= 8);
});

test("ordered batch follows bends, ignores duplicate samples, and does not re-charge a retried batch", () => {
  const { resolveTrackedRideBatch } = require("../lifecycle_logic");
  const origin = { latitude: 4.85, longitude: 31.58, accuracy: 4 };
  const points = [
    { ...origin, latitude: 4.851, capturedAtMs: 11000 },
    { ...origin, latitude: 4.851, longitude: 31.581, capturedAtMs: 21000 },
    { ...origin, longitude: 31.581, capturedAtMs: 31000 },
  ];
  const first = resolveTrackedRideBatch({ previousPoint: origin, previousAtMillis: 1000,
    startedAtMillis: 1000, nowMillis: 32000, points });
  assert.ok(first.trackedDistanceMeters > 320);
  const retry = resolveTrackedRideBatch({ previousPoint: first.point, previousAtMillis: first.pointAtMillis,
    startedAtMillis: 1000, nowMillis: 33000, points, lastSampleAtMillis: first.lastSampleAtMillis,
    trackedDistanceMeters: first.trackedDistanceMeters });
  assert.equal(retry.trackedDistanceMeters, first.trackedDistanceMeters);
});
