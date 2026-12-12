"use strict";
// This document is written only by calculateRoute. One document per account
// bounds storage without requiring a TTL index or trusting a client quote.
function reusableRouteQuote(quote, origin, destination, now = Date.now()) {
  const same = (a, b) => a && b && ["latitude", "longitude"].every(key =>
    Number.isFinite(a[key]) && Number.isFinite(b[key]) &&
    a[key].toFixed(5) === b[key].toFixed(5));
  if (!quote || !Number.isFinite(quote.createdAtMs) ||
      now < quote.createdAtMs || now - quote.createdAtMs > 300000 ||
      !same(quote.origin, origin) || !same(quote.destination, destination) ||
      !Number.isFinite(quote.distanceMeters) || quote.distanceMeters <= 0 || quote.distanceMeters > 500000 ||
      !Number.isFinite(quote.durationSeconds) || quote.durationSeconds <= 0) return null;
  return { distanceMeters: quote.distanceMeters, durationSeconds: quote.durationSeconds };
}
module.exports = { reusableRouteQuote };
