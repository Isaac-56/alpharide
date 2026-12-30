import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import 'legal_document_screen.dart';
import 'passenger_legal_content.dart';

/// Compact consent for the white phone-registration screen. Only the named
/// links navigate; opening a document never changes the checkbox.
class LegalConsentRow extends StatefulWidget {
  const LegalConsentRow({required this.value, required this.onChanged, super.key});

  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  State<LegalConsentRow> createState() => _LegalConsentRowState();
}

class _LegalConsentRowState extends State<LegalConsentRow> {
  late final TapGestureRecognizer _terms;
  late final TapGestureRecognizer _privacy;

  @override
  void initState() {
    super.initState();
    _terms = TapGestureRecognizer()
      ..onTap = () => _open(PassengerLegalDocument.terms);
    _privacy = TapGestureRecognizer()
      ..onTap = () => _open(PassengerLegalDocument.privacy);
  }

  void _open(PassengerLegalDocument document) {
    Navigator.of(context).push<void>(MaterialPageRoute<void>(
      builder: (_) => LegalDocumentScreen(document: document),
    ));
  }

  @override
  void dispose() {
    _terms.dispose();
    _privacy.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const linkStyle = TextStyle(
      color: Color(0xFF176B24),
      fontWeight: FontWeight.w600,
      decoration: TextDecoration.underline,
      decorationColor: Color(0xFF176B24),
    );
    return Row(
      key: const Key('legal-consent-row'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Checkbox(
          key: const Key('legal-consent-checkbox'),
          semanticLabel: 'Accept Terms & Conditions and acknowledge Privacy Policy',
          value: widget.value,
          activeColor: const Color(0xFF39FF14),
          checkColor: Colors.black,
          side: const BorderSide(color: Color(0xFF69736D)),
          onChanged: (value) => widget.onChanged(value ?? false),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(top: 10, bottom: 10),
            child: Text.rich(
              TextSpan(
                style: const TextStyle(color: Color(0xFF48524B), fontSize: 14, height: 1.5),
                children: [
                  const TextSpan(text: 'I agree to the '),
                  TextSpan(text: 'Terms & Conditions', style: linkStyle, recognizer: _terms),
                  const TextSpan(text: ' and acknowledge the '),
                  TextSpan(text: 'Privacy Policy', style: linkStyle, recognizer: _privacy),
                  const TextSpan(text: '.'),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}
