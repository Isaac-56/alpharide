import 'dart:async';
import 'dart:math' as math;

import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:geocoding/geocoding.dart';
import 'package:geolocator/geolocator.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import 'package:permission_handler/permission_handler.dart';

import '../authentication/auth_flow_navigation.dart';
import '../models/location_selection.dart';
import '../models/ride_option.dart';
import '../services/firestore_service.dart';
import '../services/session_service.dart';
import '../widgets/custom_drawer.dart';
import '../widgets/location_permission_request.dart';
import 'destination_search.dart';
import 'map_view.dart';
import 'home_back_scope.dart';
import 'order_confirmation_screen.dart';
import 'order_panel.dart';
import 'services/directions_service.dart';
import 'services/pickup_location_policy.dart';

bool shouldExpandRideOptionsAfterLocationSelection({
  required bool hasDestination,
}) {
  return hasDestination;
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  static const Color primaryColor = Color(0xFF39FF14);

  final FirebaseAuth _auth = FirebaseAuth.instance;

  final FirestoreService _firestoreService = FirestoreService();

  final DirectionsService _directionsService = DirectionsService();

  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  final Completer<GoogleMapController> _mapController =
      Completer<GoogleMapController>();

  final DraggableScrollableController _sheetController =
      DraggableScrollableController();

  final Set<Marker> _markers = <Marker>{};
  final Set<Polyline> _polylines = <Polyline>{};

  List<LatLng> _routePoints = const <LatLng>[];
  int? _routeDistanceMeters;
  Duration? _routeDuration;
  Map<String, RideFareQuote> _fareEstimates = const <String, RideFareQuote>{};
  int _routeRequestId = 0;
  bool _isCalculatingFare = false;
  String? _fareCalculationError;

  StreamSubscription<Position>? _positionStream;
  Position? _lastProcessedPosition;
  StreamSubscription<DocumentSnapshot<Map<String, dynamic>>>? _activeRideSubscription;
  String? _activeRideId;
  LatLng? _addressLocation;
  DateTime? _addressRequestedAt;

  StreamSubscription<Map<String, dynamic>?>? _profileSubscription;
  Map<String, dynamic>? userData;
  bool _isLocating = false;
  bool _locationPermissionChecked = false;
  bool _locationPermissionGranted = false;
  bool _pickupManuallySelected = false;
  bool _isSheetCollapsed = true;

  LatLng? _currentLocation;
  LatLng? _pickupLocation;
  LatLng? _destinationLocation;
  LocationSelection? _pickupSelection;
  LocationSelection? _destinationSelection;
  bool _validatingPickup = false;
  LatLng? _verifiedCurrentCountryLocation;

  String pickupAddress = 'Detecting current location...';
  String _currentAddress = 'My location';

  String destinationAddress = '';

  static const CameraPosition _defaultCamera = CameraPosition(
    target: LatLng(4.8517, 31.5825),
    zoom: 15,
  );

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadUser();
    _checkPermission();
    final uid = _auth.currentUser?.uid;
    if (uid != null) {
      _activeRideSubscription = FirebaseFirestore.instance
          .collection('active_passenger_rides').doc(uid).snapshots(includeMetadataChanges: true).listen((snapshot) {
        if (!mounted || snapshot.metadata.isFromCache) return;
        final next = snapshot.data()?['rideId'] as String?;
        final finished = _activeRideId != null && next == null;
        _activeRideId = next;
        if (finished) _resetCompletedBooking();
      }, onError: (Object error) {
        debugPrint('Unable to refresh active ride: $error');
      });
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _auth.currentUser != null) unawaited(_directionsService.warmUp());
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _activeRideSubscription?.cancel();
    _positionStream?.cancel();
    _profileSubscription?.cancel();
    _sheetController.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _locationPermissionGranted && _activeRideId == null && _destinationLocation == null) {
      unawaited(_getCurrentLocation());
    }
  }

  void _resetCompletedBooking() {
    _routeRequestId++; // Ignore any response belonging to the old journey.
    setState(() {
      _pickupManuallySelected = false;
      _pickupSelection = null;
      _destinationSelection = null;
      if (!isRecentPickupPosition(_lastProcessedPosition)) {
        _currentLocation = null;
        _markers.clear();
      }
      _pickupLocation = _currentLocation;
      pickupAddress = _currentLocation == null ? 'Detecting current location...' : 'My location';
      _currentAddress = 'My location';
      _destinationLocation = null;
      destinationAddress = '';
      _routePoints = const <LatLng>[];
      _routeDistanceMeters = null;
      _routeDuration = null;
      _fareEstimates = const <String, RideFareQuote>{};
      _isCalculatingFare = false;
      _fareCalculationError = null;
      _polylines.clear();
      _markers.removeWhere((marker) => marker.markerId.value != 'me');
    });
    unawaited(_collapseOrderPanel());
    unawaited(_getCurrentLocation());
  }

  Future<void> _loadUser() async {
    final User? user = _auth.currentUser;

    if (user == null) {
      // AuthWrapper owns the signed-out transition. Replacing the app's root
      // route here would remove that authentication listener.
      return;
    }

    final String? phoneNumber = user.phoneNumber;

    if (phoneNumber == null) {
      if (!mounted) return;

      setState(() {});

      return;
    }

    await _profileSubscription?.cancel();
    if (!mounted) return;
    _profileSubscription = _firestoreService.watchUser(phoneNumber).listen(
      (Map<String, dynamic>? data) {
        if (mounted) setState(() => userData = data);
      },
      onError: (Object error) {
        debugPrint('Unable to refresh the profile: $error');
      },
    );
  }

  Future<void> _checkPermission() async {
    final PermissionStatus status = await Permission.location.status;

    if (!mounted) return;

    if (status.isGranted) {
      setState(() {
        _locationPermissionChecked = true;
        _locationPermissionGranted = true;
      });

      await _getCurrentLocation();
    } else {
      setState(() {
        _locationPermissionChecked = true;
        _locationPermissionGranted = false;
      });
    }
  }

  Future<void> _requestPermission() async {
    final PermissionStatus status = await Permission.location.request();

    if (!mounted) return;

    if (status.isGranted) {
      setState(() {
        _locationPermissionChecked = true;
        _locationPermissionGranted = true;
      });

      await _getCurrentLocation();
    } else if (status.isPermanentlyDenied) {
      await openAppSettings();
    }
  }

  Future<void> _getCurrentLocation() async {
    if (_isLocating) return;

    _isLocating = true;

    try {
      final bool serviceEnabled = await Geolocator.isLocationServiceEnabled();

      if (!serviceEnabled) {
        if (!mounted) return;

        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Please enable location services.',
            ),
          ),
        );

        return;
      }

      if (_currentLocation == null) {
        try {
          final cached = await Geolocator.getLastKnownPosition()
              .timeout(const Duration(seconds: 1));
          if (cached != null && isRecentPickupPosition(cached)) {
            await _updateLocation(cached, centerCamera: true, resolveAddress: false);
          }
        } catch (_) { /* Fresh GPS below remains authoritative. */ }
      }
      final Position position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 12),
        ),
      );

      await _updateLocation(
        position,
        centerCamera: true,
        resolveAddress: true,
      );

      await _positionStream?.cancel();

      _positionStream = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.best,
          distanceFilter: 15,
        ),
      ).listen(
        (Position newPosition) {
          final Position? previousPosition = _lastProcessedPosition;

          if (previousPosition != null) {
            final double distance = Geolocator.distanceBetween(
              previousPosition.latitude,
              previousPosition.longitude,
              newPosition.latitude,
              newPosition.longitude,
            );

            if (distance < 12) return;
          }

          _updateLocation(
            newPosition,
            centerCamera: false,
            resolveAddress: _addressLocation == null ||
                (DateTime.now().difference(_addressRequestedAt ?? DateTime(2000)).inSeconds >= 20 &&
                 Geolocator.distanceBetween(_addressLocation!.latitude, _addressLocation!.longitude,
                     newPosition.latitude, newPosition.longitude) >= 100),
          );
        },
        onError: (Object error) {
          debugPrint(
            'Location stream error: $error',
          );
        },
      );
    } catch (error) {
      debugPrint(
        'Unable to obtain location: $error',
      );
    } finally {
      _isLocating = false;
    }
  }

  Future<void> _updateLocation(
    Position position, {
    required bool centerCamera,
    required bool resolveAddress,
  }) async {
    final LatLng updatedLocation = LatLng(
      position.latitude,
      position.longitude,
    );

    _lastProcessedPosition = position;

    if (!mounted) return;

    setState(() {
      _currentLocation = updatedLocation;

      if (!_pickupManuallySelected && _destinationLocation == null) {
        _pickupLocation = updatedLocation;
      }

      _markers
        ..removeWhere(
          (Marker marker) => marker.markerId.value == 'me',
        )
        ..add(
          Marker(
            markerId: const MarkerId('me'),
            position: updatedLocation,
            infoWindow: const InfoWindow(
              title: 'You are here',
            ),
          ),
        );
    });

    if (centerCamera && _mapController.isCompleted) {
      final GoogleMapController controller = await _mapController.future;

      await controller.animateCamera(
        CameraUpdate.newLatLngZoom(
          updatedLocation,
          17,
        ),
      );
    }

    if (!resolveAddress) return;

    _addressLocation = updatedLocation;
    _addressRequestedAt = DateTime.now();
    // Coordinates and navigation are usable while the address label resolves.
    unawaited(_resolveCurrentAddress().then((_) {
      if (mounted) setState(() {});
    }));
  }

  Future<void> _centerOnCurrentLocation() async {
    final LatLng? currentLocation = _currentLocation;

    if (currentLocation == null) {
      await _getCurrentLocation();
      return;
    }

    if (!_mapController.isCompleted) return;

    final GoogleMapController controller = await _mapController.future;

    await controller.animateCamera(
      CameraUpdate.newLatLngZoom(
        currentLocation,
        17,
      ),
    );
  }

  Future<void> _resolveCurrentAddress() async {
    final LatLng? currentLocation = _currentLocation;

    if (currentLocation == null) return;

    _currentAddress = 'My location';
    if (!_pickupManuallySelected && _destinationLocation == null) pickupAddress = _currentAddress;

    try {
      final List<Placemark> places = await placemarkFromCoordinates(
        currentLocation.latitude,
        currentLocation.longitude,
      ).timeout(const Duration(seconds: 4));

      if (!mounted || _currentLocation != currentLocation) return;
      if (places.isEmpty) return;

      final Placemark place = places.first;
      _verifiedCurrentCountryLocation = place.isoCountryCode?.toUpperCase() == 'SS' ? currentLocation : null;

      final List<String> addressParts = <String?>[
        place.name,
        place.street,
        place.subLocality,
        place.locality,
        place.administrativeArea,
      ]
          .whereType<String>()
          .map(
            (String part) => part.trim(),
          )
          .where(
            (String part) => _isReadableAddressPart(part),
          )
          .fold<List<String>>(
            <String>[],
            (List<String> parts, String part) {
              final bool alreadyIncluded = parts.any(
                (String existing) =>
                    existing.toLowerCase() == part.toLowerCase(),
              );
              if (!alreadyIncluded) parts.add(part);
              return parts;
            },
          )
          .toList();

      _currentAddress = addressParts.isEmpty
          ? 'My location'
          : addressParts.take(3).join(', ');
      if (!_pickupManuallySelected && _destinationLocation == null) pickupAddress = _currentAddress;
    } catch (error) {
      if (!mounted || _currentLocation != currentLocation) return;
      debugPrint(
        'Unable to resolve address: $error',
      );

      _currentAddress = 'My location';
      if (!_pickupManuallySelected && _destinationLocation == null) pickupAddress = _currentAddress;
    }
  }

  static bool _isReadableAddressPart(String value) {
    final String trimmed = value.trim();
    if (trimmed.isEmpty) return false;
    if (RegExp(r'^[-+\d\s.,]+$').hasMatch(trimmed)) return false;
    if (RegExp(
      r'^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:\s.*)?$',
      caseSensitive: false,
    ).hasMatch(trimmed)) {
      return false;
    }
    return true;
  }

  Future<void> _signOut() async {
    await AuthFlowNavigation.signOutAndReturnToRoot(
      context,
      SessionService.instance.signOutCurrentDevice,
    );
  }

  Future<void> _openDestinationSearch({
    required bool isPickup,
    String? previousDestination,
  }) async {
    final LatLng? currentLocation = _currentLocation;

    if (currentLocation == null) {
      if (!mounted) return;

      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Waiting for your current location...',
          ),
        ),
      );

      return;
    }

    final LatLng initialSearchLocation = isPickup
        ? _pickupLocation ?? currentLocation
        : _destinationLocation ?? currentLocation;

    final LocationSelection? result = await Navigator.push<LocationSelection>(
      context,
      MaterialPageRoute<LocationSelection>(
        builder: (_) => DestinationSearch(
          latitude: initialSearchLocation.latitude,
          longitude: initialSearchLocation.longitude,
          pickupAddress: pickupAddress,
          initialAddress: isPickup ? pickupAddress : (previousDestination ?? destinationAddress),
          isPickup: isPickup,
          currentLatitude: currentLocation.latitude,
          currentLongitude: currentLocation.longitude,
          currentAddress: _currentAddress,
        ),
      ),
    );

    if (result == null || !mounted) return;

    final LatLng selectedLocation = LatLng(
      result.latitude,
      result.longitude,
    );

    setState(() {
      _routeRequestId++;
      _routePoints = const <LatLng>[];
      _routeDistanceMeters = null;
      _routeDuration = null;
      _isCalculatingFare = false;
      _fareCalculationError = null;
      _polylines.clear();

      if (isPickup) {
        _pickupManuallySelected = !result.isCurrentLocation;
        _pickupLocation = selectedLocation;
        _pickupSelection = result;
        pickupAddress = result.displayName;

        _markers.removeWhere(
          (Marker marker) => marker.markerId.value == 'pickup',
        );
        if (!result.isCurrentLocation) {
          _markers.add(
            Marker(
              markerId: const MarkerId('pickup'),
              position: selectedLocation,
              icon: BitmapDescriptor.defaultMarkerWithHue(
                BitmapDescriptor.hueGreen,
              ),
              infoWindow: InfoWindow(
                title: 'Pickup point',
                snippet: result.address,
              ),
            ),
          );
        }
      } else {
        _destinationLocation = selectedLocation;
        _destinationSelection = result;

        destinationAddress = result.displayName;

        _markers
          ..removeWhere(
            (Marker marker) => marker.markerId.value == 'destination',
          )
          ..add(
            Marker(
              markerId: const MarkerId(
                'destination',
              ),
              position: selectedLocation,
              icon: BitmapDescriptor.defaultMarkerWithHue(
                BitmapDescriptor.hueRed,
              ),
              infoWindow: InfoWindow(
                title: 'Destination',
                snippet: result.address,
              ),
            ),
          );
      }
    });

    final bool hasDestination = _destinationLocation != null;
    final Future<void> panelAnimation =
        shouldExpandRideOptionsAfterLocationSelection(
          hasDestination: hasDestination,
        )
        ? _expandOrderPanel()
        : _collapseOrderPanel();

    if (!mounted) return;

    if (hasDestination) {
      await Future.wait<void>(<Future<void>>[
        panelAnimation,
        _refreshRoadRoute(
          showFailureMessage: true,
        ),
      ]);
    } else {
      await panelAnimation;

      if (!mounted || !_mapController.isCompleted) return;

      final GoogleMapController controller = await _mapController.future;

      await controller.animateCamera(
        CameraUpdate.newLatLngZoom(
          selectedLocation,
          16.5,
        ),
      );
    }
  }

  Future<void> _refreshRoadRoute({
    bool showFailureMessage = false,
  }) async {
    final LatLng? pickupLocation = _pickupLocation ?? _currentLocation;
    final LatLng? destinationLocation = _destinationLocation;

    if (pickupLocation == null || destinationLocation == null) {
      if (!mounted) return;

      setState(() {
        _routePoints = const <LatLng>[];
        _routeDistanceMeters = null;
        _routeDuration = null;
        _fareEstimates = const <String, RideFareQuote>{};
        _isCalculatingFare = false;
        _fareCalculationError = null;
        _polylines.clear();
      });

      return;
    }

    final int requestId = ++_routeRequestId;

    setState(() {
      _isCalculatingFare = true;
      _fareCalculationError = null;
    });

    try {
      final DrivingRoute route =
          await _directionsService.getShortestDrivingRoute(
        origin: pickupLocation,
        destination: destinationLocation,
      ).timeout(
        const Duration(seconds: 18),
        onTimeout: () => throw const DirectionsException(
          'Fare calculation took too long. Please try again.',
        ),
      );

      if (!mounted || requestId != _routeRequestId) return;

      setState(() {
        _routePoints = route.points;
        _routeDistanceMeters = route.distanceMeters;
        _routeDuration = route.duration;
        _fareEstimates = route.fareEstimates;
        _isCalculatingFare = false;
        _fareCalculationError = null;
        _polylines
          ..clear()
          ..addAll(
            <Polyline>[
              Polyline(
                polylineId: const PolylineId('road-route'),
                color: primaryColor,
                width: 8,
                jointType: JointType.round,
                startCap: Cap.roundCap,
                endCap: Cap.roundCap,
                geodesic: false,
                zIndex: 3,
                points: route.points,
              ),
              Polyline(
                polylineId: const PolylineId('road-route-highlight'),
                color: Colors.white.withValues(alpha: 0.30),
                width: 2,
                jointType: JointType.round,
                startCap: Cap.roundCap,
                endCap: Cap.roundCap,
                geodesic: false,
                zIndex: 4,
                points: route.points,
              ),
            ],
          );
      });

      unawaited(_fitRoutePoints(route.points).catchError((Object error) {
        debugPrint("Unable to frame route: $error");
      }));
    } catch (error) {
      debugPrint('Unable to calculate road route: $error');

      if (!mounted || requestId != _routeRequestId) return;

      final String message = error is DirectionsException
          ? error.message
          : 'The road route could not be loaded. Please try again.';

      setState(() {
        _routePoints = const <LatLng>[];
        _routeDistanceMeters = null;
        _routeDuration = null;
        _isCalculatingFare = false;
        _fareCalculationError = message;
        _polylines.clear();
      });

      if (showFailureMessage) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(
            SnackBar(
              content: Text(
                message,
              ),
            ),
          );
      }
    }
  }

  bool _backBookingStep() {
    if (_scaffoldKey.currentState?.isDrawerOpen == true) {
      _scaffoldKey.currentState?.closeDrawer();
      return true;
    }
    if (_destinationLocation != null) {
      final previousDestination = destinationAddress;
      _routeRequestId++;
      setState(() {
        _destinationLocation = null;
        destinationAddress = '';
        if (!_pickupManuallySelected) {
          _pickupLocation = _currentLocation;
          pickupAddress = _currentAddress;
        }
        _routePoints = const <LatLng>[];
        _routeDistanceMeters = null;
        _routeDuration = null;
        _fareEstimates = const <String, RideFareQuote>{};
        _isCalculatingFare = false;
        _fareCalculationError = null;
        _polylines.clear();
        _markers.removeWhere((marker) => marker.markerId.value == 'destination');
      });
      unawaited(_collapseOrderPanel());
      unawaited(_openDestinationSearch(isPickup: false, previousDestination: previousDestination));
      return true;
    }
    if (!_isSheetCollapsed) {
      unawaited(_collapseOrderPanel());
      return true;
    }
    if (_pickupManuallySelected) {
      setState(() {
        _pickupManuallySelected = false;
        _pickupLocation = _currentLocation;
        pickupAddress = _currentAddress;
        _markers.removeWhere((marker) => marker.markerId.value == 'pickup');
      });
      return true;
    }
    return false;
  }

  void _cancelFareCalculation() {
    if (!_isCalculatingFare) return;

    _routeRequestId++;
    setState(() {
      _isCalculatingFare = false;
      _fareCalculationError = null;
      _routePoints = const <LatLng>[];
      _routeDistanceMeters = null;
      _routeDuration = null;
      _polylines.clear();
    });

    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        const SnackBar(content: Text('Fare calculation cancelled.')),
      );
  }

  void _retryFareCalculation() {
    if (_isCalculatingFare) return;
    _refreshRoadRoute(showFailureMessage: true);
  }

  Future<void> _fitRoutePoints(List<LatLng> points) async {
    if (points.isEmpty || !_mapController.isCompleted) return;

    final GoogleMapController controller = await _mapController.future;
    double south = points.first.latitude;
    double north = points.first.latitude;
    double west = points.first.longitude;
    double east = points.first.longitude;

    for (final LatLng point in points.skip(1)) {
      south = math.min(south, point.latitude);
      north = math.max(north, point.latitude);
      west = math.min(west, point.longitude);
      east = math.max(east, point.longitude);
    }

    if ((north - south).abs() < 0.0001 && (east - west).abs() < 0.0001) {
      await controller.animateCamera(
        CameraUpdate.newLatLngZoom(points.first, 17),
      );
      return;
    }

    await controller.animateCamera(
      CameraUpdate.newLatLngBounds(
        LatLngBounds(
          southwest: LatLng(south, west),
          northeast: LatLng(north, east),
        ),
        84,
      ),
    );
  }

  Future<void> _openBookingConfirmation(
    RideOption ride,
    PaymentMethod paymentMethod,
  ) async {
    final LatLng? pickupLocation = _pickupLocation ?? _currentLocation;

    if (pickupLocation == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Waiting for your current location...',
          ),
        ),
      );

      return;
    }

    final LatLng? destinationLocation = _destinationLocation;

    if (destinationLocation == null || destinationAddress.trim().isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Choose your destination first.',
          ),
        ),
      );

      await _openDestinationSearch(
        isPickup: false,
      );

      return;
    }

    if (_validatingPickup) return;
    if (_verifiedCurrentCountryLocation != pickupLocation &&
        (_pickupSelection?.latitude != pickupLocation.latitude ||
         _pickupSelection?.longitude != pickupLocation.longitude)) {
      _validatingPickup = true;
      try {
        final places = await placemarkFromCoordinates(pickupLocation.latitude, pickupLocation.longitude)
            .timeout(const Duration(seconds: 5));
        if (places.isEmpty || places.first.isoCountryCode?.toUpperCase() != 'SS') {
          throw const FormatException('Unverified pickup');
        }
      } catch (_) {
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Choose a verified pickup in South Sudan.')));
        return;
      } finally {
        _validatingPickup = false;
      }
    }
    if (!mounted) return;

    await Navigator.push<void>(
      context,
      MaterialPageRoute<void>(
        builder: (_) => OrderConfirmationScreen(
          pickupAddress: _pickupSelection?.address.isNotEmpty == true &&
                  _pickupSelection?.latitude == pickupLocation.latitude &&
                  _pickupSelection?.longitude == pickupLocation.longitude
              ? _pickupSelection!.address : pickupAddress,
          destinationAddress: _destinationSelection?.address.isNotEmpty == true &&
                  _destinationSelection?.latitude == destinationLocation.latitude &&
                  _destinationSelection?.longitude == destinationLocation.longitude
              ? _destinationSelection!.address : destinationAddress,
          pickupPlaceId: _pickupSelection?.latitude == pickupLocation.latitude &&
              _pickupSelection?.longitude == pickupLocation.longitude ? _pickupSelection?.placeId : null,
          destinationPlaceId: _destinationSelection?.latitude == destinationLocation.latitude &&
              _destinationSelection?.longitude == destinationLocation.longitude ? _destinationSelection?.placeId : null,
          pickupLocation: pickupLocation,
          destinationLocation: destinationLocation,
          initialRoutePoints: _routePoints,
          ride: ride,
          paymentMethod: paymentMethod,
        ),
      ),
    );
  }

  Future<void> _expandOrderPanel() async {
    if (!_sheetController.isAttached) return;

    await _sheetController.animateTo(
      0.78,
      duration: const Duration(milliseconds: 260),
      curve: Curves.easeOutCubic,
    );
  }

  Future<void> _collapseOrderPanel() async {
    if (!_sheetController.isAttached) return;

    await _sheetController.animateTo(
      0.27,
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_locationPermissionChecked && !_locationPermissionGranted) {
      return LocationPermissionRequest(
        onRequestPermission: _requestPermission,
      );
    }

    final bool isDarkMode = Theme.of(context).brightness == Brightness.dark;
    final Color mapControlColor =
        isDarkMode ? const Color(0xFF202320) : Colors.white;
    final Color mapControlIconColor =
        isDarkMode ? Colors.white : const Color(0xFF111311);

    return HomeBackScope(
      onBackStep: _backBookingStep,
      child: Scaffold(
      key: _scaffoldKey,
      drawer: CustomDrawer(
        userData: userData,
        auth: _auth,
        onSignOut: _signOut,
        onProfileUpdated: _loadUser,
        onRequestOpen: () => _scaffoldKey.currentState?.openDrawer(),
      ),
      body: Stack(
        children: <Widget>[
          MapView(
            initialCameraPosition: _currentLocation != null
                ? CameraPosition(
                    target: _currentLocation!,
                    zoom: 17,
                  )
                : _defaultCamera,
            markers: _markers,
            polylines: _polylines,
            myLocationEnabled:
                _locationPermissionChecked && _locationPermissionGranted,
            onMapCreated: (
              GoogleMapController controller,
            ) {
              if (!_mapController.isCompleted) {
                _mapController.complete(
                  controller,
                );
              }
            },
          ),
          Positioned(
            top: 50,
            left: 16,
            child: Material(
              color: mapControlColor,
              elevation: 5,
              shadowColor: Colors.black26,
              borderRadius: BorderRadius.circular(28),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => _scaffoldKey.currentState?.openDrawer(),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(8, 6, 16, 6),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: <Widget>[
                      Container(
                        width: 38,
                        height: 38,
                        decoration: const BoxDecoration(
                          color: primaryColor,
                          shape: BoxShape.circle,
                        ),
                        child: const Icon(
                          Icons.person_rounded,
                          color: Color(0xFF071007),
                          size: 22,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: <Widget>[
                          Text(
                            'AlphaRide',
                            style: TextStyle(
                              color: mapControlIconColor,
                              fontSize: 15,
                              fontWeight: FontWeight.w900,
                              letterSpacing: -0.2,
                            ),
                          ),
                          Text(
                            'Tap for your account',
                            style: TextStyle(
                              color: mapControlIconColor.withValues(alpha: 0.6),
                              fontSize: 10,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          Positioned(
            top: 50,
            right: 16,
            child: Material(
              color: mapControlColor,
              elevation: 5,
              shadowColor: Colors.black26,
              shape: const CircleBorder(),
              child: IconButton(
                icon: Icon(
                  Icons.my_location_rounded,
                  color: mapControlIconColor,
                ),
                onPressed: _centerOnCurrentLocation,
              ),
            ),
          ),
          DraggableScrollableSheet(
            controller: _sheetController,
            initialChildSize: 0.27,
            minChildSize: 0.27,
            maxChildSize: 0.78,
            snap: true,
            snapSizes: const <double>[
              0.27,
              0.78,
            ],
            builder: (
              BuildContext context,
              ScrollController scrollController,
            ) {
              return NotificationListener<DraggableScrollableNotification>(
                onNotification: (
                  DraggableScrollableNotification notification,
                ) {
                  final bool collapsed = notification.extent < 0.38;

                  if (collapsed != _isSheetCollapsed) {
                    setState(() {
                      _isSheetCollapsed = collapsed;
                    });
                  }

                  return false;
                },
                child: Container(
                  decoration: BoxDecoration(
                    color: Theme.of(context).brightness == Brightness.dark
                        ? const Color(
                            0xFF101210,
                          )
                        : Colors.white,
                    borderRadius: const BorderRadius.vertical(
                      top: Radius.circular(26),
                    ),
                    boxShadow: const <BoxShadow>[
                      BoxShadow(
                        color: Colors.black38,
                        blurRadius: 16,
                        offset: Offset(0, -4),
                      ),
                    ],
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: SingleChildScrollView(
                    controller: scrollController,
                    child: OrderPanel(
                      pickupAddress: pickupAddress,
                      destinationAddress: destinationAddress,
                      onPickupTap: () {
                        _openDestinationSearch(
                          isPickup: true,
                        );
                      },
                      onDestinationTap: () {
                        _openDestinationSearch(
                          isPickup: false,
                        );
                      },
                      onBack: _backBookingStep,
                      onConfirmRide: _openBookingConfirmation,
                      collapsed: _isSheetCollapsed,
                      onExpand: _expandOrderPanel,
                      routeDistanceMeters: _routeDistanceMeters,
                      routeDuration: _routeDuration,
                      fareEstimates: _fareEstimates,
                      isCalculatingFare: _isCalculatingFare,
                      fareCalculationError: _fareCalculationError,
                      onCancelFareCalculation: _cancelFareCalculation,
                      onRetryFareCalculation: _retryFareCalculation,
                    ),
                  ),
                ),
              );
            },
          ),
        ],
      ),
      ),
    );
  }
}




