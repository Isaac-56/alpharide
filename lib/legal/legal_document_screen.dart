import 'package:flutter/material.dart';

import 'passenger_legal_content.dart';

/// A bundled, offline reader. Pushing this route leaves the registration form
/// and its acceptance checkbox untouched underneath it.
class LegalDocumentScreen extends StatelessWidget {
  const LegalDocumentScreen({required this.document, this.passengerReference = false, super.key});

  final PassengerLegalDocument document;
  final bool passengerReference;

  @override
  Widget build(BuildContext context) {
    final paragraphs = PassengerLegalContent.paragraphs(document);
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      backgroundColor: colors.surface,
      appBar: AppBar(
        backgroundColor: colors.surface,
        foregroundColor: colors.onSurface,
        surfaceTintColor: Colors.transparent,
        title: Text(PassengerLegalContent.title(document), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
      ),
      body: SafeArea(
        top: false,
        child: SelectionArea(
          child: Scrollbar(
            child: ListView.builder(
              key: PageStorageKey<String>('legal-${document.name}'),
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 48),
              itemCount: paragraphs.length + (passengerReference ? 1 : 0),
              itemBuilder: (context, index) {
                if (passengerReference && index == 0) {
                  return Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 720),
                      child: Padding(
                        padding: const EdgeInsets.only(bottom: 24),
                        child: Text('Passenger document — for reference. This does not replace the Alpha Plus driver agreement or driver privacy notice.', style: TextStyle(fontSize: 16, height: 1.6, color: colors.onSurfaceVariant, fontWeight: FontWeight.w600)),
                      ),
                    ),
                  );
                }
                final paragraphIndex = index - (passengerReference ? 1 : 0);
                final paragraph = paragraphs[paragraphIndex];
                final isTitle = paragraphIndex == 0;
                return Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 720),
                    child: SizedBox(
                      width: double.infinity,
                      child: Padding(
                        padding: EdgeInsets.only(top: paragraph.heading && !isTitle ? 16 : 0, bottom: isTitle ? 24 : 16),
                        child: Text(
                          paragraph.text,
                          style: TextStyle(
                            fontFamily: 'Roboto',
                            fontSize: isTitle ? 28 : paragraph.heading ? 21 : 17,
                            fontWeight: paragraph.heading ? FontWeight.w700 : FontWeight.w400,
                            height: paragraph.heading ? 1.35 : 1.65,
                            color: colors.onSurface,
                          ),
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

class LegalDocumentLinks extends StatelessWidget {
  const LegalDocumentLinks({this.passengerReference = false, super.key});
  final bool passengerReference;

  @override
  Widget build(BuildContext context) => Wrap(
    crossAxisAlignment: WrapCrossAlignment.center,
    spacing: 4,
    children: PassengerLegalDocument.values.map((document) => TextButton(
      key: ValueKey('read-passenger-${document.name}'),
      onPressed: () => Navigator.of(context).push<void>(MaterialPageRoute<void>(
        builder: (_) => LegalDocumentScreen(document: document, passengerReference: passengerReference),
      )),
      child: Text(PassengerLegalContent.title(document), style: const TextStyle(decoration: TextDecoration.underline, fontWeight: FontWeight.w600)),
    )).toList(growable: false),
  );
}
