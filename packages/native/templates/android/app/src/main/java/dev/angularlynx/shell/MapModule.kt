package dev.angularlynx.shell

import android.content.Context
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.JavaOnlyMap

/**
 * Tells the runtime that this app has `<map-view>` ([MapUI]), which it asks
 * from the main thread, where Angular makes elements. On Android an element
 * nothing is registered for stops the elements after it rendering, so without
 * this answer the runtime makes an empty view instead.
 *
 * Only an app whose angular.json sets `map` has this file, [MapUI], Google's
 * library and the API key: the generator leaves them out of every other app
 * (`// angular-lynx:map`).
 */
class MapModule(context: Context, param: Any?) : LynxModule(context, param) {
    @LynxMethod
    fun element(): JavaOnlyMap = JavaOnlyMap.from(mapOf("available" to true))

    companion object {
        const val NAME = "AngularLynxMap"
    }
}
