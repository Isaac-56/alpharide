import 'dart:async';

import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:passengerapp/home/services/places_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('Android autocomplete and details use native SDK with one session', () async {
    const channel = MethodChannel('alpha/places');
    final calls = <MethodCall>[];
    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(channel, (call) async {
        calls.add(call);
        return call.method == 'passengerSearchPlaces'
          ? {'results': [{'placeId': 'id', 'primaryText': 'Airport'}]}
          : {'latitude': 4.86, 'longitude': 31.6, 'address': 'Juba Airport', 'countryCode': 'SS'};
      });
    try {
      final service = PlacesService();
      expect((await service.searchPlaces('a', 4.85, 31.6)).single.mainText, 'Airport');
      await service.getPlaceDetails('id');
      expect(calls.map((c) => c.method), ['passengerSearchPlaces', 'passengerGetPlace']);
      expect((calls[0].arguments as Map)['sessionToken'], (calls[1].arguments as Map)['sessionToken']);
    } finally {
      debugDefaultTargetPlatformOverride = null;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
    }
  });
  test('duplicate searches share a request and repeated text uses cached results', () async {
    var calls = 0;
    final response = Completer<Object?>();
    final service = PlacesService(invoke: (_, data) {
      calls++;
      return response.future;
    });
    final first = service.searchPlaces('quality', 4.85, 31.57);
    final second = service.searchPlaces('quality', 4.85, 31.57);
    response.complete({'results': [{'placeId': 'quality', 'primaryText': 'Quality Hotel'}]});
    expect((await first).single.mainText, 'Quality Hotel');
    expect((await second).single.mainText, 'Quality Hotel');
    expect((await service.searchPlaces('quality', 4.85, 31.57)).single.placeId, 'quality');
    expect(calls, 1);
    expect(service.cachedSearch('quality', 5.0, 31.57), isNull);
  });

  test('search and details use authenticated callables and the same billing session', () async {
    final List<(String, Map<String, dynamic>)> calls =
        <(String, Map<String, dynamic>)>[];
    final PlacesService service = PlacesService(
      invoke: (String name, Map<String, dynamic> data) async {
        calls.add((name, data));
        if (name == 'passengerSearchPlaces') {
          return <String, Object>{
            'results': <Object>[
              <String, String>{
                'placeId': 'ChIJtestplace',
                'primaryText': 'Juba Market',
                'secondaryText': 'South Sudan',
              },
            ],
          };
        }
        return <String, Object>{
          'latitude': 4.86,
          'longitude': 31.57,
          'address': 'Juba, South Sudan',
          'countryCode': 'SS',
        };
      },
    );
    final results = await service.searchPlaces(' Juba ', 4.85, 31.57);
    expect(results.single.mainText, 'Juba Market');
    final place = await service.getPlaceDetails(results.single.placeId);
    expect(place['latitude'], 4.86);
    expect(place['address'], 'Juba, South Sudan');
    expect(calls.map((call) => call.$1), <String>[
      'passengerSearchPlaces',
      'passengerGetPlace',
    ]);
    expect(calls[0].$2['sessionToken'], calls[1].$2['sessionToken']);
    expect(calls[0].$2['query'], 'Juba');
    expect(calls[0].$2.containsKey('apiKey'), isFalse);
    await service.searchPlaces('Airport', 4.85, 31.57);
    expect(calls[2].$2['sessionToken'], isNot(calls[0].$2['sessionToken']));
  });

  test('empty input never invokes a function and failed details start a new session for retry', () async {
    int requests = 0;
    final List<String> sessions = <String>[];
    final PlacesService service = PlacesService(
      invoke: (String name, Map<String, dynamic> data) async {
        requests++;
        sessions.add(data['sessionToken'] as String);
        if (requests == 1) throw StateError('temporary network failure');
        return <String, Object>{
          'latitude': 4.86,
          'longitude': 31.57,
          'address': 'Juba',
          'countryCode': 'SS',
        };
      },
    );
    expect(await service.searchPlaces(' ', 4.85, 31.57), isEmpty);
    expect(requests, 0);
    await expectLater(
      service.getPlaceDetails('ChIJtestplace'),
      throwsStateError,
    );
    await service.getPlaceDetails('ChIJtestplace');
    expect(sessions[0], isNot(sessions[1]));
  });

  test(
    'malformed backend coordinates cannot become a selected destination',
    () async {
      final PlacesService service = PlacesService(
        invoke: (String name, Map<String, dynamic> data) async =>
            <String, Object>{
              'latitude': 999,
              'longitude': 31,
              'address': 'invalid',
              'countryCode': 'SS',
            },
      );
      await expectLater(
        service.getPlaceDetails('ChIJtestplace'),
        throwsFormatException,
      );
    },
  );
  test('transient failure does not silently queue another request', () async {
    int attempts = 0;
    final error = FirebaseFunctionsException(code: 'unavailable', message: 'Temporary failure');
    final service = PlacesService(invoke: (name, data) async {
      attempts++;
      throw error;
    });
    await expectLater(service.searchPlaces('b', 4.85, 31.57),
        throwsA(same(error)));
    expect(attempts, 1);
  });

  test('foreign or missing country details cannot become a selected point', () async {
    for (final code in ['ET', 'KE', 'UG', null]) {
      final service = PlacesService(invoke: (_, __) async => {
        'latitude': 4.86, 'longitude': 31.57, 'address': 'Place', 'countryCode': code,
      });
      await expectLater(service.getPlaceDetails('id'), throwsFormatException);
    }
  });

  test('first letter requests suggestions', () async {
    final queries = <String>[];
    final service = PlacesService(invoke: (name, data) async {
      queries.add(data['query'] as String);
      return <String, Object>{'results': <Object>[]};
    });
    await service.searchPlaces(' b ', 4.85, 31.57);
    expect(queries, <String>['b']);
  });

  test(
    'configuration and account failures are actionable and never retried',
    () async {
      for (final String code in <String>[
        'failed-precondition',
        'permission-denied',
        'unauthenticated',
        'resource-exhausted',
        'not-found',
      ]) {
        int attempts = 0;
        final FirebaseFunctionsException error = FirebaseFunctionsException(
          code: code,
          message: 'sensitive upstream details',
        );
        final PlacesService service = PlacesService(
          invoke: (String name, Map<String, dynamic> data) async {
            attempts++;
            throw error;
          },
        );
        await expectLater(
          service.searchPlaces('Juba', 4.85, 31.57),
          throwsA(same(error)),
        );
        expect(attempts, 1);
        expect(PlacesService.errorMessage(error), isNot(contains('sensitive')));
      }
    },
  );
}



