package dev.angularlynx.shell

// angular-lynx:map-location
import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.annotation.SuppressLint
// /angular-lynx:map-location
import android.content.ComponentCallbacks
import android.content.Context
// angular-lynx:map-location
import android.content.pm.PackageManager.PERMISSION_GRANTED
// /angular-lynx:map-location
import android.content.res.Configuration
import android.view.MotionEvent
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.GoogleMapOptions
import com.google.android.gms.maps.MapView
import com.google.android.gms.maps.MapsInitializer
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.JointType
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.MapColorScheme
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.Polyline
import com.google.android.gms.maps.model.PolylineOptions
import com.google.android.gms.maps.model.RoundCap
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.Dynamic
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.LynxProp
import com.lynx.tasm.behavior.LynxUIMethod
import com.lynx.tasm.behavior.LynxUIMethodConstants
import com.lynx.tasm.behavior.ui.LynxUI
import com.lynx.tasm.event.LynxDetailEvent
import com.lynx.tasm.utils.ColorUtils
import kotlin.math.roundToLong

/**
 * `<map-view>`: Google's map (the Maps SDK for Android), which Android has in
 * place of the MapKit one MapView.swift shows on iOS. Both take the same
 * attributes and methods, and send the same events, so what the two companies'
 * maps do on their own that the other doesn't is off here: turning, tilting,
 * and Google's buttons.
 *
 * - `camera`: `{ latitude, longitude, zoom }`, where the map is.
 * - `markers`: `{ id, latitude, longitude, title }` each, and `lines`:
 *   `{ coordinates, color, width }` each.
 * - `show-location`: the blue dot, if the person has allowed it. This never
 *   asks: LynxGeolocation does.
 * - `color-scheme`: `light` or `dark`. The app's own without it.
 * - `enable-gestures`: whether a finger moves the map.
 *
 * It sends `markertap`, `maptap`, `cameraidle` and `error`, and answers
 * `moveCamera` and `fitCoordinates`. The runtime's element-events.ts has
 * their details.
 *
 * Google draws the map from Google Play services, in a view that needs the
 * activity's lifecycle, and that hands over its [GoogleMap] later, so
 * everything the app asks for before then waits ([whenReady]). On a phone
 * without Play services it never comes: Google's view says so on the screen,
 * and `error` tells the app.
 *
 * No `mapId` is ever set: a map with one is billed as Google's Dynamic Maps,
 * where one without is free.
 */
class MapUI(
    context: LynxContext,
    private val activity: FragmentActivity,
) : LynxUI<MapFrame>(context) {
    private var mapView: MapView? = null
    private var map: GoogleMap? = null

    /** Whether Google Play services can't draw the map, for now at least. */
    private var unavailable = false

    /** How far [mapView] has followed the activity's lifecycle. */
    private var stage = Lifecycle.State.INITIALIZED

    /** What to do to the map once it's there and has a size. */
    private val waiting = ArrayDeque<(GoogleMap) -> Unit>()

    private var camera: MapCamera? = null

    /** The last `cameraidle`, and the camera in it. */
    private var idleDetail: Map<String, Any>? = null
    private var idleCamera: MapCamera? = null

    private var markers = emptyMap<String, MapMarker>()
    private val shownMarkers = HashMap<String, Pair<MapMarker, Marker>>()
    private var lines = emptyList<MapLine>()
    private var shownLines = emptyList<MapLine>()
    private var polylines = emptyList<Polyline>()
    private var colorScheme: String? = null
    private var gestures = true
    private var label: String? = null

    // Called from LynxUI's constructor, before this class's fields are set.
    override fun createView(context: Context): MapFrame = MapFrame(context)

    @LynxProp(name = "camera")
    fun setCamera(value: Dynamic?) {
        val next = mapCamera(value.fields())
        // The same place again, as a component that makes its camera anew on
        // each check gives, leaves the map where the person has moved it.
        if (next == null || next == camera) return
        camera = next
        // Nor does an app that keeps what `cameraidle` told it: the map is
        // there, or its next one would be on its way when this arrives.
        if (next == idleCamera) return
        whenReady { it.moveCamera(CameraUpdateFactory.newCameraPosition(next.position())) }
    }

    @LynxProp(name = "markers")
    fun setMarkers(value: Dynamic?) {
        markers = mapMarkers(value.list())
    }

    @LynxProp(name = "lines")
    fun setLines(value: Dynamic?) {
        lines = mapLines(value.list())
    }

    @LynxProp(name = "color-scheme")
    fun setColorScheme(value: String?) {
        colorScheme = value
    }

    @LynxProp(name = "enable-gestures", defaultBoolean = true)
    fun setEnableGestures(value: Boolean) {
        gestures = value
    }

    /**
     * `accessibility-label` names Google's map, which TalkBack reads as
     * "Google Map" otherwise. Lynx would name the frame around it, a second
     * thing to stop on.
     */
    override fun setAccessibilityLabel(value: Dynamic?) {
        label = value?.takeIf { it.type == ReadableType.String }?.asString()
        map?.setContentDescription(label)
    }

    // angular-lynx:map-location
    private var showLocation = false

    @LynxProp(name = "show-location", defaultBoolean = false)
    fun setShowLocation(value: Boolean) {
        showLocation = value
    }

    /**
     * Also as the activity resumes, which it does once Android's permission
     * prompt closes, and after a trip to Settings.
     */
    @SuppressLint("MissingPermission")
    private fun updateLocation() {
        val allowed = listOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION)
            .any { activity.checkSelfPermission(it) == PERMISSION_GRANTED }
        map?.isMyLocationEnabled = showLocation && allowed
    }
    // /angular-lynx:map-location

    override fun onPropsUpdated() {
        super.onPropsUpdated()
        if (mapView == null) start()
        update()
    }

    private fun start() {
        unavailable = MapsInitializer.initialize(activity.applicationContext) != ConnectionResult.SUCCESS
        val options = GoogleMapOptions()
            .camera((camera ?: WORLD).position())
            .mapColorScheme(mapColors())
            .rotateGesturesEnabled(false)
            .tiltGesturesEnabled(false)
            .compassEnabled(false)
            .mapToolbarEnabled(false)
            .zoomControlsEnabled(false)
        val mapView = MapView(activity, options)
        this.mapView = mapView
        view.addView(mapView, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> runWaiting() }
        started += this
        activity.registerComponentCallbacks(lowMemory)
        // Which brings the map to where the activity is now, before it returns.
        activity.lifecycle.addObserver(lifecycle)
        mapView.getMapAsync(::ready)
        // Once the event handlers of this update are in place.
        if (unavailable) {
            view.post { send("error", mapOf("code" to "unavailable", "message" to NO_PLAY_SERVICES)) }
        }
    }

    private fun ready(map: GoogleMap) {
        if (stage == Lifecycle.State.DESTROYED) return
        this.map = map
        map.uiSettings.isMyLocationButtonEnabled = false
        map.uiSettings.isIndoorLevelPickerEnabled = false
        label?.let(map::setContentDescription)
        map.setOnMarkerClickListener { marker ->
            marker.showInfoWindow()
            (marker.tag as? String)?.let { send("markertap", mapOf("id" to it)) }
            // Google's map would move the marker to its middle otherwise,
            // which MapKit's doesn't.
            true
        }
        map.setOnMapClickListener(::sendMapTap)
        // A tap on a shop or a station Google's map names is a tap on the map,
        // as it is on MapKit's.
        map.setOnPoiClickListener { sendMapTap(it.latLng) }
        map.setOnCameraIdleListener { sendCamera(map) }
        update()
        runWaiting()
    }

    /** Draws what the attributes ask for and the map doesn't show yet. */
    private fun update() {
        view.takesDrags = gestures
        val map = map ?: return
        map.uiSettings.isScrollGesturesEnabled = gestures
        map.uiSettings.isZoomGesturesEnabled = gestures
        if (map.mapColorScheme != mapColors()) map.mapColorScheme = mapColors()
        // angular-lynx:map-location
        updateLocation()
        // /angular-lynx:map-location
        updateMarkers(map)
        updateLines(map)
    }

    private fun updateMarkers(map: GoogleMap) {
        // One whose title changed goes too: Google's marker keeps the words
        // TalkBack reads for good.
        for ((id, shown) in shownMarkers.toMap()) {
            val wanted = markers[id]
            if (wanted?.title == shown.first.title && wanted != null) continue
            shown.second.remove()
            shownMarkers -= id
        }
        for ((id, wanted) in markers) {
            val shown = shownMarkers[id]
            if (shown?.first == wanted) continue
            val marker = shown?.second?.also { it.position = wanted.at.latLng() }
                ?: map.addMarker(
                    MarkerOptions()
                        .position(wanted.at.latLng())
                        .title(wanted.title)
                        .contentDescription(wanted.title),
                )?.also { it.tag = id }
                ?: continue
            shownMarkers[id] = wanted to marker
        }
    }

    private fun updateLines(map: GoogleMap) {
        if (lines == shownLines) return
        shownLines = lines
        polylines.forEach { it.remove() }
        val density = view.resources.displayMetrics.density
        polylines = lines.map { line ->
            val color = line.color?.takeIf(ColorUtils::isValid) ?: LINE_COLOR
            map.addPolyline(
                PolylineOptions()
                    .addAll(line.points.map { it.latLng() })
                    .color(ColorUtils.parse(color))
                    .startCap(RoundCap())
                    .endCap(RoundCap())
                    .jointType(JointType.ROUND)
                    .width((line.width * density).toFloat()),
            )
        }
    }

    private fun mapColors(): Int = when (colorScheme) {
        "light" -> MapColorScheme.LIGHT
        "dark" -> MapColorScheme.DARK
        else -> if (darkPage) MapColorScheme.DARK else MapColorScheme.LIGHT
    }

    /** Puts `{ latitude, longitude, zoom }` in the middle, at the zoom it has without one. */
    @LynxUIMethod
    fun moveCamera(params: ReadableMap?, callback: Callback?) {
        val fields = params?.asHashMap()
        if (mapPoint(fields) == null) {
            callback?.invoke(LynxUIMethodConstants.PARAM_INVALID, "moveCamera needs a latitude and a longitude.")
            return
        }
        answering(callback) { map ->
            mapCamera(fields, map.cameraPosition.zoom.toDouble())?.let { map.go(it, fields) }
        }
    }

    /** Shows all of `coordinates`, `padding` from the map's edges. */
    @LynxUIMethod
    fun fitCoordinates(params: ReadableMap?, callback: Callback?) {
        val fields = params?.asHashMap()
        val points = mapPoints(fields?.get("coordinates"))
        if (points.isEmpty()) {
            callback?.invoke(LynxUIMethodConstants.PARAM_INVALID, "fitCoordinates needs coordinates to show.")
            return
        }
        answering(callback) { map ->
            val density = view.resources.displayMetrics.density.toDouble()
            val padding = (fields?.get("padding") as? Number)?.toDouble()?.takeIf { it > 0 } ?: 0.0
            cameraFitting(points, view.width / density, view.height / density, padding)
                ?.let { map.go(it, fields) }
        }
    }

    private fun GoogleMap.go(camera: MapCamera, fields: Map<String, Any?>?) {
        val update = CameraUpdateFactory.newCameraPosition(camera.position())
        if (fields?.get("smooth") == true) animateCamera(update) else moveCamera(update)
    }

    /** Answers a method's [callback] now: what comes of it is `cameraidle`'s to say. */
    private fun answering(callback: Callback?, action: (GoogleMap) -> Unit) {
        if (unavailable && map == null) {
            callback?.invoke(LynxUIMethodConstants.INVALID_STATE_ERROR, NO_PLAY_SERVICES)
            return
        }
        whenReady(action)
        callback?.invoke(LynxUIMethodConstants.SUCCESS)
    }

    private fun whenReady(action: (GoogleMap) -> Unit) {
        waiting += action
        runWaiting()
    }

    private fun runWaiting() {
        val map = map ?: return
        if (view.width == 0 || view.height == 0) return
        while (waiting.isNotEmpty()) waiting.removeFirst()(map)
        // The first one, if the map is there already and has nothing to say.
        if (idleDetail == null) view.post { this.map?.let(::sendCamera) }
    }

    private fun sendMapTap(at: LatLng) =
        send("maptap", mapOf("latitude" to at.latitude, "longitude" to at.longitude))

    private fun sendCamera(map: GoogleMap) {
        val position = map.cameraPosition
        // Google's zoom is a float, whose digits past these are noise.
        val zoom = (position.zoom * 10_000.0).roundToLong() / 10_000.0
        val bounds = map.projection.visibleRegion.latLngBounds
        val detail = mapOf(
            "latitude" to position.target.latitude,
            "longitude" to position.target.longitude,
            "zoom" to zoom,
            "bounds" to JavaOnlyMap.from(
                mapOf(
                    "north" to bounds.northeast.latitude,
                    "east" to bounds.northeast.longitude,
                    "south" to bounds.southwest.latitude,
                    "west" to bounds.southwest.longitude,
                ),
            ),
        )
        if (detail == idleDetail) return
        idleDetail = detail
        idleCamera = MapCamera(MapPoint(position.target.latitude, position.target.longitude), zoom)
        send("cameraidle", detail)
    }

    private fun send(name: String, detail: Map<String, Any>) {
        lynxContext.eventEmitter.sendCustomEvent(LynxDetailEvent(sign, name, JavaOnlyMap.from(detail)))
    }

    private val lifecycle = object : DefaultLifecycleObserver {
        override fun onCreate(owner: LifecycleOwner) {
            mapView?.onCreate(null)
            stage = Lifecycle.State.CREATED
        }

        override fun onStart(owner: LifecycleOwner) {
            mapView?.onStart()
            stage = Lifecycle.State.STARTED
        }

        override fun onResume(owner: LifecycleOwner) {
            mapView?.onResume()
            stage = Lifecycle.State.RESUMED
            // angular-lynx:map-location
            updateLocation()
            // /angular-lynx:map-location
        }

        override fun onPause(owner: LifecycleOwner) {
            mapView?.onPause()
            stage = Lifecycle.State.STARTED
        }

        override fun onStop(owner: LifecycleOwner) {
            mapView?.onStop()
            stage = Lifecycle.State.CREATED
        }

        override fun onDestroy(owner: LifecycleOwner) = finish()
    }

    private val lowMemory = object : ComponentCallbacks {
        override fun onConfigurationChanged(newConfig: Configuration) = Unit

        @Deprecated("Android's own, which every ComponentCallbacks has")
        override fun onLowMemory() {
            mapView?.onLowMemory()
        }
    }

    /** The element goes while the activity stays, or with it. */
    override fun destroy() {
        finish()
        super.destroy()
    }

    private fun finish() {
        val mapView = mapView
        if (mapView == null || stage == Lifecycle.State.DESTROYED) return
        activity.lifecycle.removeObserver(lifecycle)
        activity.unregisterComponentCallbacks(lowMemory)
        started -= this
        waiting.clear()
        if (stage.isAtLeast(Lifecycle.State.RESUMED)) mapView.onPause()
        if (stage.isAtLeast(Lifecycle.State.STARTED)) mapView.onStop()
        if (stage.isAtLeast(Lifecycle.State.CREATED)) mapView.onDestroy()
        stage = Lifecycle.State.DESTROYED
        map = null
    }

    companion object {
        /** A line's color without one of its own, on both platforms. */
        private const val LINE_COLOR = "#007aff"

        private const val NO_PLAY_SERVICES =
            "Google Play services, which draws the map, is missing or out of date on this phone."

        /** The maps the app has, for [setDarkPage]. Only the UI thread's. */
        private val started = mutableSetOf<MapUI>()
        private var darkPage = false

        /**
         * The page's own light or dark, which MainActivity tells as it changes:
         * the app's choice (`LynxTheme.setColorScheme()`), or the phone's.
         * Google's map only knows the phone's.
         */
        fun setDarkPage(dark: Boolean) {
            darkPage = dark
            started.forEach { it.update() }
        }

        /** Registers the element under `map-view`, which Lynx's core doesn't have. */
        fun behavior(activity: FragmentActivity): Behavior = object : Behavior("map-view") {
            override fun createUI(context: LynxContext): LynxUI<*> = MapUI(context, activity)
        }

        /** An attribute's object or list, or null for one of another type. */
        private fun Dynamic?.fields(): Map<String, Any?>? =
            this?.takeIf { it.type == ReadableType.Map }?.asMap()?.asHashMap()

        private fun Dynamic?.list(): List<Any?>? =
            this?.takeIf { it.type == ReadableType.Array }?.asArray()?.asArrayList()
    }
}

/**
 * Holds Google's map, and keeps a drag on it from the page: Lynx's
 * `<scroll-view>` would otherwise take one that goes its way as soon as it
 * starts to move, and the map could hardly be dragged up or down in one.
 */
class MapFrame(context: Context) : FrameLayout(context) {
    var takesDrags = true

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (takesDrags && event.actionMasked == MotionEvent.ACTION_DOWN) {
            parent?.requestDisallowInterceptTouchEvent(true)
        }
        return super.dispatchTouchEvent(event)
    }
}

private fun MapPoint.latLng() = LatLng(latitude, longitude)

private fun MapCamera.position() =
    CameraPosition(center.latLng(), zoom.toFloat(), 0f, 0f)
