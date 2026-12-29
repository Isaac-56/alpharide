import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:passengerapp/authentication/otp_screen.dart';

void main() {
  testWidgets('OTP page renders while delivery is pending and enables input only after delivery', (tester) async {
    final delivery = Completer<String>();
    int sends = 0;
    await tester.pumpWidget(MaterialApp(
      home: OTPScreen(phoneNumber: '+211912345678', verificationId: '', requestCode: (_) {
        sends++;
        return delivery.future;
      }),
    ));
    await tester.pump();
    expect(sends, 1);
    expect(find.text('Requesting your WhatsApp code…'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
    expect(tester.widget<ElevatedButton>(find.byType(ElevatedButton)).onPressed, isNull);
    delivery.complete('challenge');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isTrue);
    expect(sends, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('failed delivery is shown and can be retried without enabling verification', (tester) async {
    int sends = 0;
    final first = Completer<String>();
    final second = Completer<String>();
    await tester.pumpWidget(MaterialApp(
      home: OTPScreen(phoneNumber: '+211912345678', verificationId: '', requestCode: (_) => ++sends == 1 ? first.future : second.future),
    ));
    await tester.pump();
    first.completeError(StateError('network'));
    await tester.pump();
    expect(find.text('Unable to send the WhatsApp code. Try again.'), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
    await tester.ensureVisible(find.text('Retry sending code'));
    await tester.tap(find.text('Retry sending code'));
    await tester.pump();
    expect(sends, 2);
    second.complete('challenge');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isTrue);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
