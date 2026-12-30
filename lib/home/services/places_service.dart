import 'dart:async';
import 'dart:math';

import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../../models/prediction_model.dart';

typedef PlacesInvoker = Future<Object?> Function(
  String functionName,
  Map<String, dynamic> data,
);

class PlacesService {
  PlacesService({FirebaseFunctions? functions, PlacesInvoker? invoke})
    : _functions = functions,
      _invokeOverride = invoke;

  static const MethodChannel _nativePlaces = MethodChannel('alpha/places');
  final FirebaseFunctions? _functions;
  final PlacesInvoker? _invokeOverride;
  String? _sessionToken;
  final Map<String, ({DateTime at, List<PredictionModel> results})> _searchCache = {};
  final Map<String, Future<List<PredictionModel>>> _pendingSearches = {};

  String _searchKey(String input, double latitude, double longitude) =>
      '${input.trim().toLowerCase()}:${latitude.toStringAsFixed(3)}:${longitude.toStringAsFixed(3)}';

  List<PredictionModel>? cachedSearch(String input, double latitude, double longitude) {
    final entry = _searchCache[_searchKey(input, latitude, longitude)];
    if (entry == null || DateTime.now().difference(entry.at) > const Duration(minutes: 2)) return null;
    return entry.results;
  }


  String _session() {
    final String? current = _sessionToken;
    if (current != null) return current;
    final Random random = Random.secure();
    return _sessionToken = List<int>.generate(
      16,
      (_) => random.nextInt(256),
    ).map((int value) => value.toRadixString(16).padLeft(2, '0')).join();
  }

  static String errorMessage(Object error) {
    if (error is FormatException && error.message == 'Choose a verified location in South Sudan.') return error.message;
    if (error is TimeoutException) {
      return 'Location search took too long. Retry or choose a point on the map.';
    }
    if (error is PlatformException) {
      if (error.code == 'outside-service-country') return 'Choose a verified location in South Sudan.';
      return 'Location search is unavailable. Retry or choose a point on the map. '
          'Support code: ${error.code}.';
    }
    if (error is FirebaseFunctionsException) {
      switch (error.code) {
        case 'unauthenticated':
          return 'Your session has expired. Sign in again to search.';
        case 'permission-denied':
          return 'Your passenger account could not be verified. Please contact Alpha support.';
        case 'invalid-argument':
          return 'Choose a verified location in South Sudan.';
        case 'not-found':
        case 'failed-precondition':
          return 'Location search needs an Alpha service update. You can still choose a point on the map.';
        case 'resource-exhausted':
          return 'Location search is busy. Wait a moment, or choose a point on the map.';
        case 'unavailable':
        case 'deadline-exceeded':
          return 'Could not reach location search. Check your connection and retry, or choose on the map.';
      }
    }
    return 'This location could not be loaded. Retry or choose a point on the map.';
  }

  Future<Object?> _invoke(String name, Map<String, dynamic> data) async {
    if (_invokeOverride != null) return _invokeOverride(name, data);
    // Native Places avoids a cold Cloud Function and Firestore authorization
    // transaction for each letter. Tests and non-Android clients keep the proxy.
    if (_functions == null && !kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      try {
        return await _nativePlaces.invokeMethod<Object?>(name, data);
      } on MissingPluginException {
        // Compatibility with older embedded engines, not network-error retries.
      }
    }
    final FirebaseFunctions functions =
        _functions ?? FirebaseFunctions.instanceFor(region: 'africa-south1');
    final HttpsCallableResult<dynamic> result = await functions
        .httpsCallable(
          name,
          options: HttpsCallableOptions(timeout: const Duration(seconds: 12)),
        )
        .call<dynamic>(data);
    return result.data;
  }

  Future<Object?> _call(String name, Map<String, dynamic> data) async {
    // Do not queue a second paid request after a slow autocomplete response.
    // The screen offers an explicit retry and ignores superseded results.
    return _invoke(name, data).timeout(const Duration(seconds: 12));
  }

  Future<List<PredictionModel>> searchPlaces(
    String input, double latitude, double longitude,
  ) async {
    if (input.trim().isEmpty) return <PredictionModel>[];
    final cached = cachedSearch(input, latitude, longitude);
    if (cached != null) return cached;
    final session = _session();
    final key = '$session:${_searchKey(input, latitude, longitude)}';
    final pending = _pendingSearches[key];
    if (pending != null) return pending;
    final request = _searchRemote(input, latitude, longitude);
    _pendingSearches[key] = request;
    try {
      final results = List<PredictionModel>.unmodifiable(await request);
      if (_sessionToken == session) {
        if (_searchCache.length >= 30) _searchCache.remove(_searchCache.keys.first);
        _searchCache[_searchKey(input, latitude, longitude)] = (at: DateTime.now(), results: results);
      }
      return results;
    } finally {
      _pendingSearches.remove(key);
    }
  }

  Future<List<PredictionModel>> _searchRemote(
    String input,
    double latitude,
    double longitude,
  ) async {
    final String query = input.trim();
    if (query.isEmpty) return <PredictionModel>[];
    final Object? response = await _call(
      'passengerSearchPlaces',
      <String, dynamic>{
        'query': query,
        'latitude': latitude,
        'longitude': longitude,
        'sessionToken': _session(),
      },
    );
    if (response is! Map || response['results'] is! List) {
      throw const FormatException(
        'Location search returned an invalid response.',
      );
    }
    return (response['results'] as List)
        .whereType<Map>()
        .map((Map place) {
          final String primaryText = place['primaryText']?.toString() ?? '';
          return PredictionModel(
            placeId: place['placeId']?.toString() ?? '',
            mainText: primaryText.isNotEmpty
                ? primaryText
                : place['description']?.toString() ?? '',
            secondaryText: place['secondaryText']?.toString() ?? '',
          );
        })
        .where((PredictionModel place) => place.placeId.isNotEmpty)
        .toList();
  }

  Future<Map<String, dynamic>> getPlaceDetails(String placeId) async {
    final String session = _session();
    final Object? response;
    try {
      response = await _call('passengerGetPlace', <String, dynamic>{
        'placeId': placeId,
        'sessionToken': session,
      });
    } finally {
      if (_sessionToken == session) {
        _sessionToken = null;
        _searchCache.clear();
      }
    }
    if (response is! Map) {
      throw const FormatException('The selected location could not be loaded.');
    }
    if (response['countryCode'] != 'SS') {
      throw const FormatException('Choose a verified location in South Sudan.');
    }
    final num? latitude = response['latitude'] is num
        ? response['latitude'] as num
        : null;
    final num? longitude = response['longitude'] is num
        ? response['longitude'] as num
        : null;
    if (latitude == null ||
        longitude == null ||
        !latitude.isFinite ||
        !longitude.isFinite ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180) {
      throw const FormatException(
        'The selected place has no valid map location.',
      );
    }
    return <String, dynamic>{
      'latitude': latitude.toDouble(),
      'longitude': longitude.toDouble(),
      'address': response['address']?.toString() ?? '',
      // DestinationSearch preserves the selected prediction's main text.
      'name': '',
      'placeId': placeId,
    };
  }
}



