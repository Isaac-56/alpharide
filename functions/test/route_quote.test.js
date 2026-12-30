"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reusableRouteQuote } = require("../route_quote");
const origin = { latitude: 4.85, longitude: 31.6 };
const destination = { latitude: 4.9, longitude: 31.65 };
const quote = { origin, destination, createdAtMs: 1000, distanceMeters: 7000, durationSeconds: 900 };
test("fresh server preview avoids a second Routes request", () => {
  assert.deepEqual(reusableRouteQuote(quote, origin, destination, 2000), { distanceMeters: 7000, durationSeconds: 900 });
});
test("changed endpoints, expired, future and invalid quotes require a fresh route", () => {
  assert.equal(reusableRouteQuote(quote, destination, origin, 2000), null);
  assert.equal(reusableRouteQuote(quote, origin, destination, 301001), null);
  assert.equal(reusableRouteQuote(quote, origin, destination, 999), null);
  for (const value of [null, {}, { ...quote, distanceMeters: -1 }, { ...quote, durationSeconds: NaN }]) {
    assert.equal(reusableRouteQuote(value, origin, destination, 2000), null);
  }
});
