package com.example.greeter

import android.app.Activity
import android.content.Context
import android.os.Build
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule

/**
 * `NativeModules.Greeter`, which the app's angular.json registers under that
 * name. The shell passes its activity as the param: a module that starts a
 * screen of its own starts it from there. Lynx calls a module's methods on
 * its own thread, off the main one.
 */
class GreeterModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val activity = param as? Activity

    /** Answers at once: a method's return value reaches JavaScript as the call's result. */
    @LynxMethod
    fun greet(name: String): String {
        val hosted = activity?.let { " in ${it.javaClass.simpleName}" } ?: ""
        return "Hello, $name, from Android ${Build.VERSION.RELEASE}$hosted"
    }
}
