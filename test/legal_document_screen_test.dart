import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../lib/legal/legal_document_screen.dart';
import '../lib/legal/passenger_legal_content.dart';

void main() {
  testWidgets('each document opens separately and back retains entered text', (tester) async {
    final controller = TextEditingController(text: '920123456');
    addTearDown(controller.dispose);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Column(children: [
      TextField(controller: controller),
      const LegalDocumentLinks(),
    ]))));
    for (final document in PassengerLegalDocument.values) {
      await tester.tap(find.byKey(ValueKey('read-passenger-${document.name}')));
      await tester.pumpAndSettle();
      expect(find.text(PassengerLegalContent.paragraphs(document).first.text), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(controller.text, '920123456');
      expect(find.byType(TextField), findsOneWidget);
    }
  });

  testWidgets('reader supports narrow screens and large text', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2)),
        child: child!,
      ),
      home: const LegalDocumentScreen(document: PassengerLegalDocument.privacy, passengerReference: true),
    ));
    await tester.pumpAndSettle();
    expect(find.textContaining('Passenger document — for reference.'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.drag(find.byType(ListView), const Offset(0, -500));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  test('both supplied documents include their final sections', () {
    expect(PassengerLegalContent.terms.any((p) => p.text == '27. Severability and contact'), isTrue);
    expect(PassengerLegalContent.privacy.any((p) => p.text == '19. Updates and governing principles'), isTrue);
  });
}
