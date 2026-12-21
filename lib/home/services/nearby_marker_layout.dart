import 'dart:math' as math;
import 'package:google_maps_flutter/google_maps_flutter.dart';

/// Nearby positions are deliberately coarse. Separate overlapping previews so
/// four eligible drivers do not look like one. Never apply to an assigned car.
Map<String, LatLng> separateNearbyMarkers(Map<String, LatLng> points) {
  final groups = <String, List<String>>{};
  for (final entry in points.entries) {
    final p = entry.value;
    final key = '${p.latitude.toStringAsFixed(3)}:${p.longitude.toStringAsFixed(3)}';
    (groups[key] ??= <String>[]).add(entry.key);
  }
  final result = Map<String, LatLng>.of(points);
  for (final ids in groups.values) {
    if (ids.length < 2) continue;
    ids.sort();
    final center = points[ids.first]!;
    for (int i = 0; i < ids.length; i++) {
      final angle = i * 2 * math.pi / ids.length;
      const radiusDegrees = 28 / 111320;
      result[ids[i]] = LatLng(
        center.latitude + math.sin(angle) * radiusDegrees,
        center.longitude + math.cos(angle) * radiusDegrees /
            math.cos(center.latitude * math.pi / 180).abs().clamp(0.1, 1.0),
      );
    }
  }
  return result;
}
