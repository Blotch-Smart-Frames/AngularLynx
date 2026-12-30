// AGP 9 compiles Kotlin itself (built-in Kotlin), so there is no separate
// org.jetbrains.kotlin.android plugin to apply.
plugins {
    id("com.android.application") version "9.5.3" apply false
    // The Compose compiler, for Google's wallet button and the Wear OS app:
    // both modules take its version from here. Only an app whose angular.json
    // sets walletPasses, or whose watchApp folder has a Wear OS app, keeps it.
    // It brings the Kotlin of its own version, which compiles that app's whole
    // project in place of the older one the plugin above brings.
    // angular-lynx:compose
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0" apply false
    // /angular-lynx:compose
}
