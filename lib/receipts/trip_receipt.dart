import 'dart:ui' as ui;

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:share_plus/share_plus.dart';

/// Only completed, server-recorded final fares can become receipts.
class TripReceipt {
  TripReceipt({required this.rideId, required this.total, required this.currency,
    required this.pickup, required this.destination, required this.payment,
    this.number = '', this.completedAt, this.waiting, this.actualDistanceMeters});
  final String rideId, currency, pickup, destination, payment, number;
  final num total;
  final num? waiting;
  final num? actualDistanceMeters;
  final DateTime? completedAt;

  static TripReceipt? fromRide(String id, Map<String, dynamic> data) {
    final fare = data['finalFare'];
    if (data['status'] != 'completed' || fare is! num || !fare.isFinite || fare < 0) return null;
    String address(String key) {
      final value = data[key];
      return value is Map ? value['address']?.toString() ?? 'Not recorded' : 'Not recorded';
    }
    final wait = data['waitingCharge'];
    final date = data['completedAt'];
    return TripReceipt(rideId: id, total: fare,
      currency: data['currencyCode']?.toString() ?? 'SSP',
      pickup: address('pickup'), destination: address('destination'),
      payment: data['paymentMethod']?.toString() ?? 'Not recorded',
      number: data['receiptNumber']?.toString() ?? '',
      completedAt: date is Timestamp ? date.toDate() : null,
      actualDistanceMeters: data['actualDistanceMeters'] is num && (data['actualDistanceMeters'] as num).isFinite && (data['actualDistanceMeters'] as num) >= 0 ? data['actualDistanceMeters'] as num : null,
      waiting: wait is num && wait.isFinite && wait >= 0 && wait <= fare ? wait : null);
  }

  String amount(num value) {
    final parts = value.toStringAsFixed(value == value.roundToDouble() ? 0 : 2).split('.');
    final whole = parts.first.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
    return '$whole${parts.length > 1 ? '.${parts.last}' : ''} $currency';
  }
  List<(String, String)> get details {
    final date = completedAt?.toUtc().add(const Duration(hours: 2));
    String two(int v) => v.toString().padLeft(2, '0');
    return [
      (number.isEmpty ? 'Trip reference' : 'Receipt number', number.isEmpty ? rideId : number),
      if (date != null) ('Completed (Juba, UTC+02)', '${date.year}-${two(date.month)}-${two(date.day)} ${two(date.hour)}:${two(date.minute)}'),
      ('Pickup', pickup), ('Destination', destination),
      if (actualDistanceMeters != null) ('Distance travelled', '${(actualDistanceMeters! / 1000).toStringAsFixed(2)} km'),
      ('Payment method', payment == 'cash' ? 'Cash' : payment),
      if (waiting != null && waiting! > 0) ...[
        ('Ride fare', amount(total - waiting!)), ('Waiting charge', amount(waiting!)),
      ],
    ];
  }
}

Future<void> openTripReceipt(BuildContext context, String rideId) =>
  Navigator.of(context).push<void>(MaterialPageRoute<void>(
    builder: (_) => TripReceiptPage(rideId: rideId)));

class TripReceiptPage extends StatefulWidget {
  const TripReceiptPage({super.key, required this.rideId, this.loader});
  final String rideId;
  final Future<TripReceipt?> Function()? loader;
  @override
  State<TripReceiptPage> createState() => _TripReceiptPageState();
}

class _TripReceiptPageState extends State<TripReceiptPage> {
  late Future<TripReceipt?> _receipt;
  bool _sharing = false;
  @override
  void initState() { super.initState(); _receipt = _load(); }
  Future<TripReceipt?> _load() async {
    if (widget.loader != null) return widget.loader!();
    final snap = await FirebaseFirestore.instance.collection('rides')
      .doc(widget.rideId).get(const GetOptions(source: Source.server))
      .timeout(const Duration(seconds: 12));
    return snap.data() == null ? null : TripReceipt.fromRide(widget.rideId, snap.data()!);
  }
  Future<void> _share(TripReceipt receipt, BuildContext buttonContext) async {
    if (_sharing) { return; }
    final box = buttonContext.findRenderObject() as RenderBox?;
    final origin = box == null ? null : box.localToGlobal(Offset.zero) & box.size;
    setState(() => _sharing = true);
    try {
      final bytes = await buildReceiptPdf(receipt);
      if (!mounted) return;
      final name = (receipt.number.isEmpty ? receipt.rideId : receipt.number)
        .replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
      await SharePlus.instance.share(ShareParams(
        files: [XFile.fromData(bytes, mimeType: 'application/pdf')],
        fileNameOverrides: ['Alpha-receipt-$name.pdf'],
        subject: 'Your Alpha trip receipt', sharePositionOrigin: origin));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not share the receipt. Please try again.')));
    } finally { if (mounted) setState(() => _sharing = false); }
  }
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Trip receipt')),
    body: FutureBuilder<TripReceipt?>(future: _receipt, builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError || snapshot.data == null) {
        return Center(child: Padding(padding: const EdgeInsets.all(24), child: Column(
          mainAxisSize: MainAxisSize.min, children: [
            Text(snapshot.hasError ? 'Could not load your receipt. Check your connection and retry.'
              : 'A final receipt is not available for this trip yet.', textAlign: TextAlign.center),
            TextButton(onPressed: () => setState(() => _receipt = _load()), child: const Text('Retry')),
          ])));
      }
      final receipt = snapshot.data!;
      return SafeArea(child: Column(children: [
        Expanded(child: SingleChildScrollView(padding: const EdgeInsets.all(20),
          child: Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 480),
            child: ReceiptPaper(receipt: receipt))))),
        Padding(padding: const EdgeInsets.fromLTRB(20, 8, 20, 16), child: Builder(
          builder: (buttonContext) => SizedBox(width: double.infinity,
            child: FilledButton.icon(onPressed: _sharing ? null : () => _share(receipt, buttonContext),
              icon: Icon(_sharing ? Icons.hourglass_top : Icons.ios_share),
              label: Text(_sharing ? 'Preparing PDF…' : 'Share PDF'))))),
      ]));
    }));
}

const _logo = 'assets/images/logo.png';
const _brand = 'ALPHA RIDE';
const _ink = Color(0xFF17251B);
const _green = Color(0xFF237332);

class ReceiptPaper extends StatelessWidget {
  const ReceiptPaper({super.key, required this.receipt});
  final TripReceipt receipt;
  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: const EdgeInsets.all(24),
    decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18),
      border: Border.all(color: const Color(0xFFDCE5DC)),
      boxShadow: const [BoxShadow(color: Color(0x0F000000), blurRadius: 18, offset: Offset(0, 5))]),
    child: DefaultTextStyle(style: const TextStyle(color: _ink, fontSize: 14, height: 1.5),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Image.asset(_logo, height: 88, fit: BoxFit.contain,
          errorBuilder: (_, error, stack) => const Text(_brand, textAlign: TextAlign.center)),
        const Text(_brand, textAlign: TextAlign.center,
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, letterSpacing: 1.2)),
        const SizedBox(height: 14),
        const Text('TRIP RECEIPT', textAlign: TextAlign.center,
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, letterSpacing: 2)),
        const SizedBox(height: 6),
        const Text('Thank you for riding with Alpha.', textAlign: TextAlign.center),
        const Divider(height: 36, color: Color(0xFFDCE5DC)),
        for (final row in receipt.details) Padding(padding: const EdgeInsets.only(bottom: 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.center, children: [
            Text(row.$1.toUpperCase(), textAlign: TextAlign.center, style: const TextStyle(color: _green, fontSize: 11,
              fontWeight: FontWeight.w700, letterSpacing: 0.7)),
            const SizedBox(height: 3), Text(row.$2, textAlign: TextAlign.center),
          ])),
        Container(padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
          decoration: BoxDecoration(color: const Color(0xFFEDFAE9), borderRadius: BorderRadius.circular(12)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.center, children: [
            const Text('FINAL FARE', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
            const SizedBox(height: 5),
            Text(receipt.amount(receipt.total), textAlign: TextAlign.center, style: const TextStyle(fontSize: 29, fontWeight: FontWeight.w800)),
          ])),
        const SizedBox(height: 20),
        const Text('Completed trip • Keep this receipt for your records.', textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: Color(0xFF56645A))),
      ])));
}

/// Rasterize each text block with Flutter's fonts so Unicode addresses remain
/// readable offline without downloading fonts. PDF layout still paginates.
Future<pw.Widget> _pdfText(String text, {double size = 12, bool bold = false}) async {
  final painter = TextPainter(text: TextSpan(text: text, style: TextStyle(
    color: _ink, fontSize: size, fontWeight: bold ? FontWeight.w700 : FontWeight.w400)),
    textAlign: TextAlign.center, textDirection: TextDirection.ltr)..layout(maxWidth: 460);
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder)..scale(3);
  painter.paint(canvas, Offset.zero);
  final picture = recorder.endRecording();
  final image = await picture.toImage((painter.width * 3).ceil().clamp(1, 10000),
    (painter.height * 3).ceil().clamp(1, 10000));
  final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
  final result = pw.Image(pw.MemoryImage(bytes!.buffer.asUint8List()),
    width: painter.width, height: painter.height);
  image.dispose(); picture.dispose(); painter.dispose();
  return result;
}

Future<Uint8List> buildReceiptPdf(TripReceipt receipt) async {
  final logo = await rootBundle.load(_logo);
  final blocks = <pw.Widget>[
    pw.Center(heightFactor: 1, child: pw.Image(pw.MemoryImage(logo.buffer.asUint8List()), height: 80)),
    pw.Center(heightFactor: 1, child: await _pdfText(_brand, size: 14, bold: true)),
    pw.SizedBox(height: 16),
    pw.Center(heightFactor: 1, child: await _pdfText('TRIP RECEIPT', size: 22, bold: true)),
    pw.SizedBox(height: 8),
    pw.Center(heightFactor: 1, child: await _pdfText('Thank you for riding with Alpha.')),
    pw.Divider(height: 30, color: PdfColors.lightGreen),
  ];
  for (final row in receipt.details) {
    blocks.add(pw.Center(heightFactor: 1, child: pw.Column(mainAxisSize: pw.MainAxisSize.min, crossAxisAlignment: pw.CrossAxisAlignment.center, children: [
      await _pdfText(row.$1.toUpperCase(), size: 10, bold: true),
      pw.SizedBox(height: 4), await _pdfText(row.$2), pw.SizedBox(height: 16),
    ])));
  }
  blocks.add(pw.Container(width: double.infinity, padding: const pw.EdgeInsets.symmetric(horizontal: 18, vertical: 12),
    color: PdfColor.fromHex('#EDFAE9'), child: pw.Column(mainAxisSize: pw.MainAxisSize.min, 
      crossAxisAlignment: pw.CrossAxisAlignment.center, children: [
        await _pdfText('FINAL FARE', size: 11, bold: true), pw.SizedBox(height: 6),
        await _pdfText(receipt.amount(receipt.total), size: 26, bold: true),
      ])));
  blocks.add(pw.SizedBox(height: 20));
  blocks.add(pw.Center(heightFactor: 1, child: await _pdfText('Completed trip. Keep this receipt for your records.', size: 10)));
  final document = pw.Document(title: 'Alpha trip receipt', author: _brand);
  document.addPage(pw.MultiPage(pageFormat: PdfPageFormat.a4, margin: const pw.EdgeInsets.all(42),
    build: (_) => blocks));
  return document.save();
}

