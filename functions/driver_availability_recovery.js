"use strict";

const TERMINAL = new Set(["completed", "cancelled", "expired"]);
function millis(value) { return typeof value?.toMillis === "function" ? value.toMillis() : 0; }

// Both map previews and dispatch consult the same authoritative Firestore ride.
// A delayed cleanup may only remove the exact terminal ride pointer it observed.
async function releaseTerminalDriverLock({ db, realtimeDb, driverId, presence, initialLock, initialReservation }) {
  const lockId = initialLock.get("rideId");
  const presenceId = presence?.activeRideId;
  const reservationRideId = initialReservation?.get("rideId");
  const rideIds = [...new Set([lockId, presenceId, reservationRideId].filter(Boolean))];
  if (!rideIds.length) return !initialLock.exists;
  if (rideIds.some(id => typeof id !== "string" || id.includes("/"))) return false;
  const lockRef = db.collection("active_driver_rides").doc(driverId);
  const reservationRef = db.collection("driver_dispatch_reservations").doc(driverId);
  const released = await db.runTransaction(async tx => {
    const [lock, reservation] = await Promise.all([tx.get(lockRef), tx.get(reservationRef)]);
    if (lock.exists && !rideIds.includes(lock.get("rideId"))) return false;
    const rides = await Promise.all(rideIds.map(id => tx.get(db.collection("rides").doc(id))));
    if (rides.some((ride, index) => !ride.exists || !TERMINAL.has(ride.get("status")) ||
        ((rideIds[index] === lockId || rideIds[index] === presenceId) && ride.get("driverId") !== driverId))) return false;
    if (lock.exists) tx.delete(lockRef);
    if (reservation.exists && rideIds.includes(reservation.get("rideId"))) tx.delete(reservationRef);
    return true;
  });
  if (!released) return false;
  if (presenceId) {
    await realtimeDb.ref(`driver_locations/${driverId}`).transaction(current => {
      // RTDB can call with null before loading the server record. Returning
      // null performs a compare-and-set and retries against the actual value.
      if (current == null) return null;
      if (current.activeRideId !== presenceId) return;
      const next = { ...current };
      delete next.activeRideId;
      return next;
    });
  }
  return true;
}

function reservationIsActive(snapshot, now) {
  return millis(snapshot.get("expiresAt")) > now;
}

// The same RTDB record is the discovery registration. Release the exact
// finished assignment and, when the completion supplied a real GPS sample,
// republish it without changing the driver's online preference or session.
async function restoreFinishedDriverAvailability({ db, realtimeDb, driverId, rideId, fix, clock = Date.now }) {
  const lockRef = db.collection("active_driver_rides").doc(driverId);
  const reservationRef = db.collection("driver_dispatch_reservations").doc(driverId);
  const released = await db.runTransaction(async tx => {
    const [ride, lock, reservation] = await Promise.all([
      tx.get(db.collection("rides").doc(rideId)), tx.get(lockRef), tx.get(reservationRef),
    ]);
    if (!ride.exists || ride.get("driverId") !== driverId || !TERMINAL.has(ride.get("status"))) return false;
    if (lock.exists && lock.get("rideId") !== rideId) return false;
    if (lock.exists) tx.delete(lockRef);
    if (reservation.exists && reservation.get("rideId") === rideId) tx.delete(reservationRef);
    return true;
  });
  if (!released) return false;
  await realtimeDb.ref(`driver_locations/${driverId}`).transaction(current => {
    if (current == null) return null;
    if (typeof current !== "object" || (current.driverId && current.driverId !== driverId) ||
        (current.activeRideId && current.activeRideId !== rideId)) return;
    const next = { ...current };
    const hadPointer = next.activeRideId === rideId;
    if (hadPointer) delete next.activeRideId;
    const now = clock();
    const age = now - fix?.capturedAtMs;
    const publish = current.driverId === driverId && current.isOnline === true && fix &&
      typeof fix.presenceId === "string" && fix.presenceId === current.presenceId &&
      Number.isFinite(fix.capturedAtMs) && age >= -5000 && age <= 90000 &&
      Number.isFinite(fix.latitude) && Math.abs(fix.latitude) <= 90 &&
      Number.isFinite(fix.longitude) && Math.abs(fix.longitude) <= 180 &&
      Number.isFinite(fix.accuracy) && fix.accuracy >= 0 && fix.accuracy <= 100 &&
      (!Number.isFinite(current.gpsUpdatedAt) || fix.capturedAtMs > current.gpsUpdatedAt);
    if (publish) Object.assign(next, { latitude: fix.latitude, longitude: fix.longitude,
      accuracy: fix.accuracy, gpsUpdatedAt: fix.capturedAtMs, updatedAt: now, lastUpdated: now });
    if (hadPointer || publish) return next;
  });
  return true;
}
module.exports = { releaseTerminalDriverLock, reservationIsActive, restoreFinishedDriverAvailability };
