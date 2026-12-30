import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:passengerapp/home/services/pickup_location_policy.dart';

void main() {
  final now = DateTime.utc(2026, 12, 12, 12);
  Position fix(Duration age, {double accuracy = 10}) => Position(
    latitude: 4.85, longitude: 31.58, timestamp: now.subtract(age),
    accuracy: accuracy, altitude: 0, altitudeAccuracy: 0, heading: 0,
    headingAccuracy: 0, speed: 0, speedAccuracy: 0,
  );
  test('a fresh accurate fix can seed the next pickup immediately', () {
    expect(isRecentPickupPosition(fix(const Duration(seconds: 15)), now: now), isTrue);
  });
  test('old, future, missing and inaccurate fixes cannot seed the next pickup', () {
    for (final position in [null, fix(const Duration(minutes: 2)),
      fix(const Duration(minutes: 30)), fix(const Duration(seconds: -1)),
      fix(Duration.zero, accuracy: 500), fix(Duration.zero, accuracy: double.nan)]) {
      expect(isRecentPickupPosition(position, now: now), isFalse);
    }
  });
}
