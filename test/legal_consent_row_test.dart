import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../lib/legal/legal_consent_row.dart';
import '../lib/legal/legal_document_screen.dart';
import '../lib/legal/passenger_legal_content.dart';

void main() {
  testWidgets('compact visible links navigate independently of consent', (tester) async {
    var agreed = false;
    await tester.pumpWidget(MaterialApp(
      theme: ThemeData.dark().copyWith(textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(foregroundColor: Colors.white, minimumSize: const Size(200, 64)),
      )),
      home: Scaffold(backgroundColor: Colors.white, body: Center(child: SizedBox(
        width: 320,
        child: StatefulBuilder(builder: (context, setState) => LegalConsentRow(
          value: agreed,
          onChanged: (value) => setState(() => agreed = value),
        )),
      ))),
    ));
    expect(tester.getSize(find.byType(LegalConsentRow)).height, lessThan(110));
    expect(find.byType(TextButton), findsNothing);
    await tester.tap(find.byKey(const Key('legal-consent-checkbox')));
    await tester.pump();
    expect(agreed, isTrue);
    expect(find.byType(LegalDocumentScreen), findsNothing);
    for (final document in PassengerLegalDocument.values) {
      final rich = find.descendant(of: find.byType(LegalConsentRow), matching: find.byType(RichText)).first;
      final paragraph = tester.renderObject<RenderParagraph>(rich);
      final text = paragraph.text.toPlainText();
      final label = PassengerLegalContent.title(document);
      final start = text.indexOf(label);
      final box = paragraph.getBoxesForSelection(TextSelection(baseOffset: start, extentOffset: start + label.length)).first;
      await tester.tapAt(paragraph.localToGlobal(box.toRect().center));
      await tester.pumpAndSettle();
      expect(find.byType(LegalDocumentScreen), findsOneWidget);
      expect(find.text(PassengerLegalContent.paragraphs(document).first.text), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(agreed, isTrue);
    }
  });

  testWidgets('consent wraps without overflow at large text sizes', (tester) async {
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: MediaQuery(
      data: const MediaQueryData(textScaler: TextScaler.linear(2)),
      child: SizedBox(width: 280, child: LegalConsentRow(value: false, onChanged: (_) {})),
    ))));
    expect(tester.takeException(), isNull);
  });
}
