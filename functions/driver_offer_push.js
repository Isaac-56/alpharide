"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { buildRideOfferMessage } = require("./notification_logic");

// Both the dispatch worker and the durable Firestore event use this claim.
// A failed FCM attempt can be retried; a delivered round is never resent.
async function deliverDriverOffer({ db, messaging, driverId, rideId, round, clock = Date.now }) {
  const offerRef = db.collection("driver_ride_offers").doc(driverId).collection("offers").doc(rideId);
  const rideRef = db.collection("rides").doc(rideId);
  const tokenRef = db.collection("driver_push_tokens").doc(driverId);
  const deliveryRef = db.collection("notification_deliveries").doc(createHash("sha256")
    .update(`driver-offer:${driverId}:${rideId}:${round}`).digest("hex"));
  const lease = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const [offer, ride, token, delivery] = await Promise.all(
      [offerRef, rideRef, tokenRef, deliveryRef].map(ref => tx.get(ref)));
    const expiresAt = offer.get("expiresAt")?.toMillis?.();
    const now = clock();
    if (offer.get("status") !== "pending" || offer.get("dispatchRound") !== round ||
        ride.get("status") !== "offered" || ride.get("dispatchRound") !== round ||
        !ride.get("offeredDriverIds")?.includes(driverId) || !(expiresAt > now)) return null;
    if (delivery.get("deliveredAtMs") || delivery.get("invalidToken")) return null;
    if (delivery.get("leaseUntilMs") > now) throw new Error("Offer notification delivery in progress");
    const value = token.get("token");
    if (typeof value !== "string" || value.length < 20) return null;
    tx.set(deliveryRef, { lease, leaseUntilMs: now + 8000, eventId: `ride_offer:${rideId}:${round}` }, { merge: true });
    return { token: value, expiresAt, rideOptionId: offer.get("rideOptionId") };
  });
  if (!claim) return false;
  let invalidToken = false;
  try {
    const remainingMs = claim.expiresAt - clock();
    if (remainingMs <= 0) return false;
    await messaging.send(buildRideOfferMessage({ token: claim.token, rideId,
      rideOptionId: claim.rideOptionId, dispatchRound: round, remainingMs }));
  } catch (error) {
    invalidToken = ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(error.code);
    await db.runTransaction(async tx => {
      const [delivery, token] = await Promise.all([tx.get(deliveryRef), tx.get(tokenRef)]);
      if (delivery.get("lease") !== lease) return;
      if (invalidToken && token.get("token") === claim.token) tx.delete(tokenRef);
      tx.set(deliveryRef, { leaseUntilMs: 0, invalidToken }, { merge: true });
    });
    if (!invalidToken) throw error;
    return false;
  }
  await db.runTransaction(async tx => {
    const delivery = await tx.get(deliveryRef);
    if (delivery.get("lease") === lease) tx.set(deliveryRef,
      { deliveredAtMs: clock(), leaseUntilMs: 0 }, { merge: true });
  });
  return true;
}
module.exports = { deliverDriverOffer };
