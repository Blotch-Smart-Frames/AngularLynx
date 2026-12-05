// Written by @blotch/angular-lynx-native from the plugins angular.json's
// `nativePlugins` lists: a generated project gets a new copy on every
// build, so change the plugins rather than this file. In an ejected
// project it is yours, and `nativePlugins` no longer applies.
package dev.angularlynx.shell

import androidx.activity.ComponentActivity
import com.lynx.tasm.LynxViewBuilder

/** The app's native plugins' modules, elements and services. */
internal object AngularLynxPlugins {
    fun register(builder: LynxViewBuilder, activity: ComponentActivity) {}

    /** Called once, from ShellApplication, after the shell's own services. */
    fun registerServices() {}
}
