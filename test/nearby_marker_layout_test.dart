import 'package:flutter_test/flutter_test.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import 'package:passengerapp/home/services/nearby_marker_layout.dart';

void main() {
  test('four co-located anonymous drivers remain four visible markers', () {
    final points = {for (final id in ['a', 'b', 'c', 'd']) id: const LatLng(4.852, 31.583)};
    final result = separateNearbyMarkers(points);
    expect(result.keys.toSet(), points.keys.toSet());
    expect(result.values.toSet(), hasLength(4));
    for (final point in result.values) {
      expect((point.latitude - 4.852).abs(), lessThan(0.0003));
      expect((point.longitude - 31.583).abs(), lessThan(0.0003));
    }
    expect(separateNearbyMarkers(Map.fromEntries(points.entries.toList().reversed)), result);
  });
  test('separate cars retain their received positions', () {
    final points = {'a': const LatLng(4.85, 31.58), 'b': const LatLng(4.86, 31.59)};
    expect(separateNearbyMarkers(points), points);
  });
}
