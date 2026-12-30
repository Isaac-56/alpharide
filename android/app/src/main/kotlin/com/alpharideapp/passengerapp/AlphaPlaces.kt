package com.alpharideapp.passengerapp

import android.content.Context
import android.content.pm.PackageManager
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.gms.maps.model.LatLng
import com.google.android.libraries.places.api.Places
import com.google.android.libraries.places.api.model.AutocompleteSessionToken
import com.google.android.libraries.places.api.model.Place
import com.google.android.libraries.places.api.model.RectangularBounds
import com.google.android.libraries.places.api.net.FetchPlaceRequest
import com.google.android.libraries.places.api.net.FindAutocompletePredictionsRequest
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel

/** Android-restricted SDK key only. Server Routes credentials stay on Firebase. */
class AlphaPlaces(private val context: Context, messenger: BinaryMessenger) {
    private val client by lazy { Places.createClient(context) }
    private var searchCancellation: CancellationTokenSource? = null
    private val sessions = linkedMapOf<String, AutocompleteSessionToken>()
    init {
        MethodChannel(messenger, "alpha/places").setMethodCallHandler { call, result ->
            if (call.method !in listOf("passengerSearchPlaces", "passengerGetPlace")) {
                result.notImplemented()
                return@setMethodCallHandler
            }
            try {
                if (!Places.isInitialized()) {
                    val metadata = context.packageManager.getApplicationInfo(context.packageName,
                        PackageManager.GET_META_DATA).metaData
                    val key = metadata.getString("com.alpharide.places.API_KEY")?.takeIf { it.isNotBlank() }
                        ?: throw IllegalStateException("Missing Android Places key")
                    Places.initializeWithNewPlacesApiEnabled(context, key)
                }
                val id = call.argument<String>("sessionToken") ?: throw IllegalArgumentException()
                val token = sessions.getOrPut(id) { AutocompleteSessionToken.newInstance() }
                if (sessions.size > 16) sessions.remove(sessions.keys.first())
                val failure: (Exception) -> Unit = { error ->
                    // Provider codes are useful; never send the key or raw request to logs.
                    result.error("places-unavailable", "Location service code ${(error as? ApiException)?.statusCode ?: -1}", null)
                }
                if (call.method == "passengerSearchPlaces") {
                    val lat = call.argument<Double>("latitude") ?: throw IllegalArgumentException()
                    val lng = call.argument<Double>("longitude") ?: throw IllegalArgumentException()
                    searchCancellation?.cancel()
                    val cancellation = CancellationTokenSource()
                    searchCancellation = cancellation
                    val request = FindAutocompletePredictionsRequest.builder()
                        .setCancellationToken(cancellation.token)
                        .setQuery(call.argument<String>("query") ?: "")
                        .setSessionToken(token)
                        .setCountries(listOf("SS"))
                        .setLocationBias(RectangularBounds.newInstance(
                            LatLng((lat - 0.45).coerceIn(-90.0, 90.0), (lng - 0.45).coerceIn(-180.0, 180.0)),
                            LatLng((lat + 0.45).coerceIn(-90.0, 90.0), (lng + 0.45).coerceIn(-180.0, 180.0))))
                        .build()
                    client.findAutocompletePredictions(request).addOnSuccessListener { response ->
                        result.success(mapOf("results" to response.autocompletePredictions.map { prediction ->
                            mapOf("placeId" to prediction.placeId,
                                "primaryText" to prediction.getPrimaryText(null).toString(),
                                "secondaryText" to prediction.getSecondaryText(null).toString())
                        }))
                    }.addOnFailureListener(failure).addOnCanceledListener {
                        result.error("places-cancelled", "Search replaced by newer input.", null)
                    }
                } else {
                    searchCancellation?.cancel()
                    val placeId = call.argument<String>("placeId") ?: throw IllegalArgumentException()
                    val request = FetchPlaceRequest.builder(placeId,
                        listOf(Place.Field.LOCATION, Place.Field.FORMATTED_ADDRESS, Place.Field.ADDRESS_COMPONENTS))
                        .setSessionToken(token).build()
                    client.fetchPlace(request).addOnSuccessListener { response ->
                        sessions.remove(id)
                        val point = response.place.location
                        val countries = response.place.addressComponents?.asList()
                            ?.filter { it.types.contains("country") }
                            ?.map { it.shortName?.uppercase() }.orEmpty()
                        if (countries.isEmpty() || countries.any { it != "SS" } ||
                            point == null || !point.latitude.isFinite() || !point.longitude.isFinite()) {
                            result.error("outside-service-country", "Choose a verified location in South Sudan.", null)
                        } else {
                            result.success(mapOf("latitude" to point.latitude, "longitude" to point.longitude,
                                "address" to response.place.formattedAddress, "countryCode" to "SS"))
                        }
                    }.addOnFailureListener(failure)
                }
            } catch (error: Exception) {
                result.error("places-configuration", "Android location search needs configuration.", null)
            }
        }
    }
}

