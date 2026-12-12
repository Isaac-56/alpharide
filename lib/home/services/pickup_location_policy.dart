import 'package:geolocator/geolocator.dart';

bool isRecentPickupPosition(Position? position, {DateTime? now}) {
  if (position == null || !position.accuracy.isFinite || position.accuracy < 0 || position.accuracy > 100) return false;
  final age = (now ?? DateTime.now()).difference(position.timestamp);
  return !age.isNegative && age < const Duration(minutes: 2);
}
