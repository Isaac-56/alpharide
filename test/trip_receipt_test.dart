import 'package:passengerapp/receipts/trip_receipt.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> record() => {
  'status': 'completed', 'finalFare': 38500, 'estimatedFare': 99000,
  'currencyCode': 'SSP', 'waitingCharge': 500, 'paymentMethod': 'cash',
  'receiptNumber': 'AR-20261220-ABC123',
  'completedAt': Timestamp.fromDate(DateTime.utc(2026, 12, 20, 22, 5)),
  'pickup': {'address': 'Atla-Bara B, Juba'},
  'destination': {'address': 'Quality Hotel Juba'},
  'platformFee': 3850, 'driverNetFare': 34650,
};

void main() {
  test('receipts require a completed ride and recorded final fare', () {
    expect(TripReceipt.fromRide('id', {...record(), 'status': 'cancelled'}), isNull);
    expect(TripReceipt.fromRide('id', {...record(), 'finalFare': null}), isNull);
    expect(TripReceipt.fromRide('id', {...record(), 'finalFare': double.nan}), isNull);
    final receipt = TripReceipt.fromRide('id', record())!;
    expect(receipt.total, 38500);
    expect(receipt.amount(receipt.total), '38,500 SSP');
    expect(receipt.details, contains(('Ride fare', '38,000 SSP')));
    expect(receipt.details, contains(('Completed (Juba, UTC+02)', '2026-12-21 00:05')));
    expect(receipt.details.toString(), isNot(contains('34650')));
    expect(receipt.details.toString(), isNot(contains('platformFee')));
  });
  test('invalid waiting charges never produce a negative fare', () {
    expect(TripReceipt.fromRide('id', {...record(), 'waitingCharge': 40000})!.waiting, isNull);
  });
  testWidgets('receipt stays readable on small screens at large text scale', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(MaterialApp(builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2)), child: child!),
      home: TripReceiptPage(rideId: 'id', loader: () async => TripReceipt.fromRide('id', record()))));
    await tester.pumpAndSettle();
    expect(find.text('TRIP RECEIPT'), findsOneWidget);
    expect(find.text('38,500 SSP'), findsOneWidget);
    expect(find.text('Share PDF'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
  testWidgets('load failure has retry and no share action', (tester) async {
    await tester.pumpWidget(MaterialApp(home: TripReceiptPage(rideId: 'id', loader: () async => throw StateError('offline'))));
    await tester.pumpAndSettle();
    expect(find.text('Retry'), findsOneWidget);
    expect(find.text('Share PDF'), findsNothing);
  });
  testWidgets('PDF is generated with the bundled logo and Unicode text', (tester) async {
    final receipt = TripReceipt.fromRide('id', {...record(), 'pickup': {'address': 'Juba • جوبا'}})!;
    final bytes = await tester.runAsync(() => buildReceiptPdf(receipt));
    expect(bytes, isNotNull);
    expect(String.fromCharCodes(bytes!.take(5)), '%PDF-');
    expect(bytes.length, greaterThan(1000));
    expect(RegExp(r'/Type\s*/Page\b').allMatches(String.fromCharCodes(bytes)).length, 1);
  });
}
