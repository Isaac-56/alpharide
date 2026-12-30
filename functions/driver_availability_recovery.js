"use strict";

const TERMINAL = new Set(["completed", "cancelled", "expired"]);
function millis(value) { return typeof value?.toMillis === "function" ? value.toMillis() : 0; }

// Both map previews and dispatch consult the same authoritative Firestore ride.
// A delayed cleanup may only remove the exact terminal ride pointer it observed.
async function releaseTerminalDriverLock({ db, realtimeDb, driverId, presence, initialLock }) {
  const lockId = initialLock.get("rideId");
  const presenceId = presence?.activeRideId;
  const rideIds = [...new Set([lockId, presenceId].filter(Boolean))];
  if (!rideIds.length) return !initialLock.exists;
  if (rideIds.some(id => typeof id !== "string" || id.includes("/"))) return false;
  const lockRef = db.collection("active_driver_rides").doc(driverId);
  const released = await db.runTransaction(async tx => {
    const lock = await tx.get(lockRef);
    if (lock.exists && !rideIds.includes(lock.get("rideId"))) return false;
    const rides = await Promise.all(rideIds.map(id => tx.get(db.collection("rides").doc(id))));
    if (rides.some(ride => !ride.exists || ride.get("driverId") !== driverId ||
        !TERMINAL.has(ride.get("status")))) return false;
    if (lock.exists) tx.delete(lockRef);
    return true;
  });
  if (!released) return false;
  if (presenceId) {
    await realtimeDb.ref(`driver_locations/${driverId}`).transaction(current => {
      if (!current || current.activeRideId !== presenceId) return;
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
module.exports = { releaseTerminalDriverLock, reservationIsActive };
