import 'package:flutter/material.dart';

import 'trip_receipt.dart';

/// Displays only a server-confirmed settlement, with a compact, scrollable
/// amount and details area and persistent actions on small screens.
class TripCompletionSheet extends StatelessWidget {
  const TripCompletionSheet({
    super.key,
    required this.rideId,
    required this.total,
    required this.currency,
    required this.onDone,
    required this.subtitle,
    required this.details,
  });

  final String rideId;
  final int total;
  final String currency;
  final VoidCallback onDone;
  final String subtitle;
  final List<(String, String)> details;

  static const Color green = Color(0xFF39FF14);

  static String amount(num value, String currency) =>
      '${value.round().toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',')} $currency';

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final reducedMotion = MediaQuery.of(context).disableAnimations;
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .88),
        child: Material(
          color: colors.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
          clipBehavior: Clip.antiAlias,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(child: Container(width: 40, height: 4,
                  decoration: BoxDecoration(color: colors.outlineVariant,
                    borderRadius: BorderRadius.circular(4)))),
                const SizedBox(height: 12),
                Flexible(
                  child: SingleChildScrollView(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Center(child: TweenAnimationBuilder<double>(
                          tween: Tween(begin: reducedMotion ? 1 : .65, end: 1),
                          duration: reducedMotion ? Duration.zero : const Duration(milliseconds: 480),
                          curve: Curves.easeOutBack,
                          builder: (_, scale, child) => Transform.scale(scale: scale, child: child),
                          child: Container(
                            width: 76, height: 76,
                            decoration: BoxDecoration(shape: BoxShape.circle,
                              color: green.withValues(alpha: .18),
                              border: Border.all(color: green, width: 2)),
                            child: const Center(child: CircleAvatar(radius: 26,
                              backgroundColor: green, child: Icon(Icons.check_rounded, size: 32, color: Colors.black))),
                          ),
                        )),
                        const SizedBox(height: 12),
                        Text('Trip completed', textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w900)),
                        const SizedBox(height: 4),
                        Text(subtitle, textAlign: TextAlign.center,
                          style: TextStyle(color: colors.onSurfaceVariant)),
                        const SizedBox(height: 16),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
                          decoration: BoxDecoration(color: const Color(0xFF14251A),
                            borderRadius: BorderRadius.circular(18), border: Border.all(color: green.withValues(alpha: .5))),
                          child: Column(children: [
                            const Text('Final fare', style: TextStyle(color: Color(0xFFCFDFCE), fontWeight: FontWeight.w600)),
                            const SizedBox(height: 4),
                            Text(amount(total, currency), textAlign: TextAlign.center,
                              style: const TextStyle(color: green, fontSize: 32, fontWeight: FontWeight.w900, height: 1.2)),
                          ]),
                        ),
                        const SizedBox(height: 12),
                        for (final detail in details)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Expanded(child: Text(detail.$1, style: TextStyle(color: colors.onSurfaceVariant))),
                              const SizedBox(width: 12),
                              Expanded(child: Text(detail.$2, textAlign: TextAlign.end,
                                style: const TextStyle(fontWeight: FontWeight.w700))),
                            ]),
                          ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: () => openTripReceipt(context, rideId),
                  icon: const Icon(Icons.receipt_long_rounded),
                  label: const Text('View receipt / Share PDF', textAlign: TextAlign.center),
                ),
                const SizedBox(height: 6),
                FilledButton(
                  onPressed: onDone,
                  style: FilledButton.styleFrom(backgroundColor: green,
                    foregroundColor: Colors.black, minimumSize: const Size.fromHeight(48)),
                  child: const Text('Done', style: TextStyle(fontWeight: FontWeight.w800)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
