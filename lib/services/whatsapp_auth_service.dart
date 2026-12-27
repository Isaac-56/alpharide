import 'dart:async';

import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

/// Credentials stay on the backend. Attestation is checked before any paid send.
class WhatsAppAuthService {
  WhatsAppAuthService({
    this.functions,
    this.invoke,
    this.getAppCheckToken,
    this.attestationTimeout = const Duration(seconds: 8),
    this.requestTimeout = const Duration(seconds: 25),
  });

  final FirebaseFunctions? functions;
  final Future<Map<String, dynamic>> Function(
    String name, Map<String, dynamic> data,
  )? invoke;
  final Future<String?> Function()? getAppCheckToken;
  final Duration attestationTimeout;
  final Duration requestTimeout;

  FirebaseAuthException _attestationError([String reference = 'AC-TOKEN']) => FirebaseAuthException(
    code: 'app-verification-required',
    message: kDebugMode && const bool.fromEnvironment('ALPHA_APP_CHECK_DEBUG')
        ? 'Test app setup is incomplete. Register this installation in Firebase App Check, then close and reopen the app. No WhatsApp code was requested.'
        : 'This installation could not be verified. Contact Alpha support with code $reference. No WhatsApp code was requested.',
  );

  static Future<String?>? _tokenInFlight;

  static Future<String?> _sharedToken() {
    final pending = _tokenInFlight;
    if (pending != null) return pending;
    final request = Future<String?>.sync(() => FirebaseAppCheck.instance.getToken())
        .timeout(const Duration(seconds: 8))
        .whenComplete(() => _tokenInFlight = null);
    _tokenInFlight = request;
    return request;
  }

  /// Start verification while the user types. Never sends or requests an OTP.
  static Future<void> warmAttestation() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android &&
        defaultTargetPlatform != TargetPlatform.iOS) return;
    try {
      await _sharedToken().timeout(const Duration(seconds: 8));
    } on Object { /* The real request retains its normal error handling. */ }
  }

  Future<void> _checkAttestation() async {
    try {
      final token = await (getAppCheckToken?.call() ??
          _sharedToken()).timeout(attestationTimeout);
      // Reject missing/placeholder tokens locally, before calling the backend.
      // Firebase still validates the token signature and app identity.
      if (token == null || token.split('.').length != 3) {
        throw _attestationError();
      }
    } on FirebaseAuthException {
      rethrow;
    } on TimeoutException {
      throw FirebaseAuthException(
        code: 'app-verification-timeout',
        message: 'App verification took too long. Check your connection and try again. No WhatsApp code was requested.',
      );
    } on FirebaseException catch (error) {
      // Classify locally, but never expose raw SDK messages, tokens or API keys.
      final reason = '${error.code} ${error.message ?? ''}'.toLowerCase();
      if (reason.contains('too many attempts') || reason.contains('throttl')) {
        throw FirebaseAuthException(
          code: 'app-verification-required',
          message: 'Verification is temporarily paused. Wait a few minutes before trying again. No WhatsApp code was requested. Support code AC-WAIT.',
        );
      }
      if (reason.contains('network') || reason.contains('unable to resolve host')) {
        throw FirebaseAuthException(
          code: 'app-verification-required',
          message: 'Could not connect to app verification. Check your internet connection and try again. No WhatsApp code was requested. Support code AC-NETWORK.',
        );
      }
      throw _attestationError(
        reason.contains('403') || reason.contains('attestation failed')
            ? 'AC-REJECTED' : 'AC-PROVIDER',
      );
    }
  }

  Future<Map<String, dynamic>> _call(
    String name,
    Map<String, dynamic> data,
  ) async {
    await _checkAttestation();
    try {
      if (invoke != null) {
        return await invoke!(name, data).timeout(requestTimeout);
      }
      final callableFunctions = functions ??
          FirebaseFunctions.instanceFor(region: 'africa-south1');
      final result = await callableFunctions
          .httpsCallable(name,
              options: HttpsCallableOptions(timeout: requestTimeout))
          .call<Map<String, dynamic>>(data);
      return result.data;
    } on TimeoutException {
      throw _requestTimeoutError();
    } on FirebaseFunctionsException catch (error) {
      if (error.code == 'unauthenticated' ||
          error.code == 'permission-denied') {
        throw _attestationError('AC-BACKEND');
      }
      if (error.code == 'deadline-exceeded') {
        throw _requestTimeoutError();
      }
      throw FirebaseAuthException(
        code: 'whatsapp-verification',
        message: error.code == 'unavailable'
            ? 'Cannot reach the verification service. Check your connection and try again shortly.'
            : (error.message ??
                'WhatsApp verification is unavailable. Please try again.'),
      );
    }
  }

  FirebaseAuthException _requestTimeoutError() => FirebaseAuthException(
    code: 'whatsapp-request-timeout',
    message: 'The verification service took too long to respond. If a WhatsApp code arrives, wait 60 seconds before requesting another. Do not keep tapping Continue.',
  );

  Future<String> requestCode(String phoneNumber, String role) async {
    final result = await _call('requestWhatsAppOtp', {
      'phoneNumber': phoneNumber,
      'role': role,
    });
    final id = result['verificationId'];
    if (id is! String || id.isEmpty) {
      throw FirebaseAuthException(
        code: 'whatsapp-verification',
        message: 'Unable to send the WhatsApp code. Please try again.',
      );
    }
    return id;
  }

  Future<String> verifyCode(String verificationId, String code) async {
    final result = await _call('verifyWhatsAppOtp', {
      'verificationId': verificationId,
      'code': code,
    });
    final token = result['customToken'];
    if (token is! String || token.isEmpty) {
      throw FirebaseAuthException(
        code: 'whatsapp-verification',
        message: 'Unable to complete sign-in. Request a new code.',
      );
    }
    return token;
  }
}


