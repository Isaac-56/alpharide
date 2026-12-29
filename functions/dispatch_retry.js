"use strict";

const { randomUUID } = require("node:crypto");
const {
  DISPATCH_ALGORITHM_VERSION, DISPATCH_RADIUS_METERS, MAX_DRIVER_OFFERS, OFFER_WINDOW_MS, SEARCH_WINDOW_MS, DISPATCH_RADIUS_STEPS,
  selectPresenceCandidates, profileAllowsDispatch, presenceAllowsAcceptance, presenceIsWithinPickupRadius,
} = require("./dispatch_logic");
const { walletRideEligibility, estimatedPlatformFee } = require("./wallet_logic");
const { PLATFORM_COMMISSION_BPS } = require("./accounting_logic");

const NO_CANDIDATE_RETRY_MS = 3000;
const LEASE_MS = 45000;
const searching = (status) => status === "requested" || status === "offered";
const ids = (value) => Array.isArray(value)
  ? [...new Set(value.filter((id) => typeof id === "string" && id && !id.includes("/")))] : [];
const millis = (value) => typeof value?.toMillis === "function" ? value.toMillis() : null;

function createDispatchEngine({ db, realtimeDb, Timestamp, FieldValue, sendPush, logger, clock = Date.now }) {
  const reservationRef = (driverId) => db.collection("driver_dispatch_reservations").doc(driverId);
  const offerRef = (driverId, rideId) => db.collection("driver_ride_offers").doc(driverId).collection("offers").doc(rideId);

  async function dispatchRide({ rideId }) {
    const rideRef = db.collection("rides").doc(rideId);
    const token = randomUUID();
    const nowMs = clock();
    const claim = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(rideRef);
      if (!snapshot.exists) return { status: "missing" };
      const ride = snapshot.data();
      if (!searching(ride.status)) return { status: ride.status };
      const deadline = millis(ride.dispatchDeadlineAt) ??
        ((millis(ride.requestedAt) ?? nowMs) + SEARCH_WINDOW_MS);
      if (nowMs >= deadline) {
        const lockRef = db.collection("active_passenger_rides").doc(ride.passengerId);
        const lock = await tx.get(lockRef);
        for (const driverId of ids(ride.offeredDriverIds)) {
          tx.set(offerRef(driverId, rideId), { status: "expired", respondedAt: FieldValue.serverTimestamp() }, { merge: true });
        }
        tx.update(rideRef, { status: "expired", offerExpiresAt: null, dispatchLeaseUntil: null,
          dispatchState: "search_timeout", expiredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
        if (lock.exists && lock.get("rideId") === rideId) tx.delete(lockRef);
        return { status: "expired" };
      }
      const due = millis(ride.offerExpiresAt);
      if ((due !== null && due > nowMs) || (millis(ride.dispatchLeaseUntil) ?? 0) > nowMs) {
        return { status: ride.status };
      }
      tx.update(rideRef, { dispatchLeaseToken: token,
        dispatchLeaseUntil: Timestamp.fromMillis(nowMs + LEASE_MS),
        dispatchDeadlineAt: Timestamp.fromMillis(deadline),
        // A crashed attempt remains visible to the scheduled recovery worker.
        offerExpiresAt: Timestamp.fromMillis(nowMs),
      });
      return { ride, deadline };
    });
    if (!claim.ride) return claim.status;
    const ride = claim.ride;
    const commissionBps = ride.platformCommissionBps ?? PLATFORM_COMMISSION_BPS;
    const attempted = ids(ride.attemptedDriverIds);
    const previousIds = ids(ride.offeredDriverIds);
    const lastOffers = ride.driverLastOfferAtMs ?? {};
    const offerCounts = ride.driverOfferCounts ?? {};
    const rejected = new Set(ids(ride.rejectedDriverIds));
    // An offer is single-use for this ride, including explicit rejection and timeout.
    const excluded = new Set([...attempted, ...previousIds, ...rejected]);
    try {
      const latitudeRadius = DISPATCH_RADIUS_METERS / 6371000 * 180 / Math.PI;
      const presence = await realtimeDb.ref("driver_locations").orderByChild("latitude")
        .startAt(Math.max(-90, ride.pickup.latitude - latitudeRadius))
        .endAt(Math.min(90, ride.pickup.latitude + latitudeRadius)).get();
      const presenceMap = presence.exists() ? presence.val() : null;
      // Only examine fresh nearby drivers. A leftover terminal ride pointer
      // must not hide a driver before the authoritative lock check.
      const availableView = Object.fromEntries(Object.entries(presenceMap ?? {}).map(([id, value]) =>
        [id, value && typeof value === "object" ? { ...value, activeRideId: null } : value]));
      const nearby = selectPresenceCandidates({ presenceMap: availableView,
        pickup: ride.pickup, requiredVehicleType: ride.requiredVehicleType,
        nowMs: clock(), limit: Number.MAX_SAFE_INTEGER, excludedDriverIds: [...excluded] });
      async function releaseTerminalLock(driverId, initialLock) {
        const currentPresence = presenceMap[driverId];
        const previousRideId = currentPresence?.activeRideId || initialLock.get("rideId");
        if (!previousRideId) return !initialLock.exists;
        if (typeof previousRideId !== "string" || previousRideId.includes("/")) return false;
        const previousRideRef = db.collection("rides").doc(previousRideId);
        const lockRef = db.collection("active_driver_rides").doc(driverId);
        const released = await db.runTransaction(async (tx) => {
          const previousRide = await tx.get(previousRideRef);
          const lock = await tx.get(lockRef);
          if (!previousRide.exists || previousRide.get("driverId") !== driverId ||
              !["completed", "cancelled", "expired"].includes(previousRide.get("status")) ||
              (lock.exists && lock.get("rideId") !== previousRideId)) return false;
          if (lock.exists) tx.delete(lockRef);
          return true;
        });
        if (!released) return false;
        const result = await realtimeDb.ref(`driver_locations/${driverId}`).transaction((current) => {
          if (!current || current.activeRideId !== previousRideId) return;
          const next = { ...current };
          delete next.activeRideId;
          return next;
        });
        // Use the committed value: a newer trip/session may have replaced it.
        if (result.committed) presenceMap[driverId] = result.snapshot.val();
        return true;
      }
      // Rank the compatible fleet by distance, with a deterministic tie-break.
      const candidates = nearby.sort((a, b) =>
        a.distanceToPickupMeters - b.distanceToPickupMeters ||
        b.updatedAt - a.updatedAt || a.driverId.localeCompare(b.driverId));
      const verified = [];
      const exclusionCounts = { busy: 0, unapprovedOrWrongVehicle: 0, wallet: 0 };
      let scanned = 0;
      // Work outward in bounded reads; don't truncate before wallet eligibility.
      for (let offset = 0; offset < candidates.length && verified.length < MAX_DRIVER_OFFERS; offset += 20) {
        const chunk = candidates.slice(offset, offset + 20);
        const refs = chunk.flatMap((candidate) => [
          db.collection("drivers").doc(candidate.driverId),
          db.collection("active_driver_rides").doc(candidate.driverId),
          db.collection("driver_wallets").doc(candidate.driverId),
          reservationRef(candidate.driverId),
        ]);
        const snapshots = await db.getAll(...refs);
        const available = await Promise.all(chunk.map((candidate, index) =>
          releaseTerminalLock(candidate.driverId, snapshots[index * 4 + 1])));
        for (const [index, candidate] of chunk.entries()) {
          scanned++;
          const [profile, , wallet, reservation] = snapshots.slice(index * 4, index * 4 + 4);
          if ((millis(reservation.get("expiresAt")) ?? 0) > clock()) {
            exclusionCounts.busy++;
            continue;
          }
          if (!available[index]) { exclusionCounts.busy++; continue; }
          if (!profileAllowsDispatch(profile.data(), ride.requiredVehicleType)) {
            exclusionCounts.unapprovedOrWrongVehicle++; continue;
          }
          try {
            if (!walletRideEligibility({ wallet: wallet.data() ?? {}, estimatedFare: ride.estimatedFare, commissionBps }).allowed) {
              exclusionCounts.wallet++; continue;
            }
          } catch (error) {
            exclusionCounts.wallet++;
            logger.warn("Skipping malformed driver wallet", { driverId: candidate.driverId, error });
            continue;
          }
          verified.push(candidate);
          if (verified.length >= 3) break;
        }
      }
      // Recheck the leading candidates after the profile/wallet lookup; an
      // offline transition must not be hidden by a stale fleet snapshot.
      const fresh = await Promise.all(verified.map(async candidate => {
        const snapshot = await realtimeDb.ref(`driver_locations/${candidate.driverId}`).get();
        const presence = snapshot.exists() ? snapshot.val() : null;
        return presenceAllowsAcceptance({ presence, driverId: candidate.driverId, nowMs: clock() }) &&
          presenceIsWithinPickupRadius({ presence, pickup: ride.pickup, radiusMeters: DISPATCH_RADIUS_METERS });
      }));
      const ready = verified.filter((_, index) => fresh[index]);
      let offered = [];
      let publishedRound = 0;
      const result = await db.runTransaction(async (tx) => {
        offered = [];
        const current = await tx.get(rideRef);
        if (!current.exists || !searching(current.get("status")) || current.get("dispatchLeaseToken") !== token) {
          return current.exists ? current.get("status") : "missing";
        }
        const currentLocks = await Promise.all(ready.map(async (candidate) => {
          const driverId = candidate.driverId;
          return Promise.all([
            tx.get(db.collection("active_driver_rides").doc(driverId)),
            tx.get(reservationRef(driverId)),
            tx.get(db.collection("drivers").doc(driverId)),
            tx.get(db.collection("driver_wallets").doc(driverId)),
          ]);
        }));
        const commitMs = clock();
        offered = ready.filter((_, index) => {
          const [lock, reservation, profile, wallet] = currentLocks[index];
          try {
            return !lock.exists &&
              (millis(reservation.get("expiresAt")) ?? 0) <= commitMs &&
              profileAllowsDispatch(profile.data(), ride.requiredVehicleType) &&
              walletRideEligibility({ wallet: wallet.data() ?? {}, estimatedFare: ride.estimatedFare, commissionBps }).allowed;
          } catch (_) {
            return false;
          }
        }).slice(0, MAX_DRIVER_OFFERS);
        if (commitMs >= claim.deadline) {
          // Leave recovery due; the next attempt atomically expires the search.
          tx.update(rideRef, { dispatchLeaseUntil: null, offerExpiresAt: Timestamp.fromMillis(commitMs) });
          offered = [];
          return current.get("status");
        }
        const expiry = Timestamp.fromMillis(Math.min(claim.deadline, commitMs + (offered.length ? OFFER_WINDOW_MS : NO_CANDIDATE_RETRY_MS)));
        for (const driverId of previousIds) {
          if (rejected.has(driverId)) continue;
          tx.set(offerRef(driverId, rideId), { status: "expired", respondedAt: FieldValue.serverTimestamp() }, { merge: true });
        }
        const round = (Number(current.get("dispatchRound")) || 0) + 1;
        publishedRound = round;
        for (const [index, candidate] of offered.entries()) {
          tx.set(reservationRef(candidate.driverId), { rideId, dispatchRound: round, expiresAt: expiry });
          tx.set(offerRef(candidate.driverId, rideId), {
            schemaVersion: 1, rideId, driverId: candidate.driverId,
            passengerId: ride.passengerId, status: "pending",
            pickup: ride.pickup, destination: ride.destination,
            rideOptionId: ride.rideOptionId, requiredVehicleType: ride.requiredVehicleType,
            paymentMethod: ride.paymentMethod, estimatedFare: ride.estimatedFare,
            requiredWalletCredit: estimatedPlatformFee({ estimatedFare: ride.estimatedFare, commissionBps }),
            currencyCode: ride.currencyCode, bookingSource: ride.bookingSource ?? "app",
            distanceToPickupMeters: candidate.distanceToPickupMeters,
            dispatchRank: index + 1, dispatchRound: round,
            dispatchAlgorithmVersion: DISPATCH_ALGORITHM_VERSION,
            createdAt: FieldValue.serverTimestamp(), expiresAt: expiry, respondedAt: null,
          });
        }
        const driverIds = offered.map((candidate) => candidate.driverId);
        const nextLastOffers = { ...lastOffers };
        const nextOfferCounts = { ...offerCounts };
        for (const driverId of driverIds) {
          nextLastOffers[driverId] = commitMs;
          nextOfferCounts[driverId] = (Number(offerCounts[driverId]) || (attempted.includes(driverId) ? 1 : 0)) + 1;
        }
        const nextStatus = driverIds.length ? "offered" : "requested";
        tx.update(rideRef, {
          status: nextStatus, offeredDriverIds: driverIds,
          attemptedDriverIds: [...new Set([...attempted, ...previousIds, ...driverIds])],
          offerExpiresAt: expiry, dispatchLeaseUntil: null, dispatchRound: round,
          driverLastOfferAtMs: nextLastOffers, driverOfferCounts: nextOfferCounts,
          dispatchState: driverIds.length ? "offers_created" : "waiting_for_drivers",
          dispatchCandidateCount: driverIds.length, dispatchScannedCandidateCount: scanned,
          dispatchSearchRadiusMeters: offered.length
            ? DISPATCH_RADIUS_STEPS.find(radius => radius >= offered[0].distanceToPickupMeters) ?? DISPATCH_RADIUS_METERS
            : DISPATCH_RADIUS_METERS,
          dispatchExclusionCounts: exclusionCounts,
          dispatchAlgorithmVersion: DISPATCH_ALGORITHM_VERSION,
          dispatchAttemptedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        return nextStatus;
      });
      logger.info?.("Ride dispatch round finished", {
        rideId, status: result, nearbyCount: nearby.length, scanned,
        offeredCount: offered.length, exclusionCounts,
        durationMs: clock() - nowMs,
      });
      if (offered.length) {
        await sendPush({ candidates: offered, rideId, dispatchRound: publishedRound, rideOptionId: ride.rideOptionId,
          pickup: ride.pickup, estimatedFare: ride.estimatedFare }).catch((error) => {
          logger.warn("Ride offers committed but push failed", { rideId, error });
        });
      }
      return result;
    } catch (error) {
      // Release only our lease. Never resurrect a cancelled or accepted ride.
      await db.runTransaction(async (tx) => {
        const current = await tx.get(rideRef);
        if (current.exists && searching(current.get("status")) && current.get("dispatchLeaseToken") === token) {
          tx.update(rideRef, { dispatchLeaseUntil: null,
            offerExpiresAt: Timestamp.fromMillis(clock() + NO_CANDIDATE_RETRY_MS), dispatchState: "retry_after_error" });
        }
      }).catch(() => {});
      throw error;
    }
  }
  async function releaseOfflineOffer(driverId) {
    const presenceSnapshot = await realtimeDb.ref(`driver_locations/${driverId}`).get();
    const presence = presenceSnapshot.exists() ? presenceSnapshot.val() : null;
    if (presence?.isOnline === true || presence?.online === true) return false;
    const reservation = reservationRef(driverId);
    return db.runTransaction(async tx => {
      const lock = await tx.get(reservation);
      const rideId = lock.get("rideId");
      if (!lock.exists || typeof rideId !== "string" || !rideId || rideId.includes("/")) return false;
      const rideRef = db.collection("rides").doc(rideId);
      const offer = offerRef(driverId, rideId);
      const [ride, pending] = await Promise.all([tx.get(rideRef), tx.get(offer)]);
      if (ride.get("status") !== "offered" || pending.get("status") !== "pending" ||
          ride.get("dispatchRound") !== lock.get("dispatchRound") ||
          pending.get("dispatchRound") !== lock.get("dispatchRound")) return false;
      const now = FieldValue.serverTimestamp();
      tx.update(offer, { status: "expired", respondedAt: now, expiryReason: "driver_offline" });
      tx.delete(reservation);
      tx.update(rideRef, { status: "requested", offeredDriverIds: [],
        dispatchLeaseUntil: null, offerExpiresAt: Timestamp.fromMillis(clock()), updatedAt: now });
      return true;
    });
  }
  return { dispatchRide, releaseOfflineOffer };
}
module.exports = { createDispatchEngine, SEARCH_WINDOW_MS, NO_CANDIDATE_RETRY_MS };



