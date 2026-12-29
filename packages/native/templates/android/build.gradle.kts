// AGP 9 compiles Kotlin itself (built-in Kotlin), so there is no separate
// org.jetbrains.kotlin.android plugin to apply.
plugins {
    id("com.android.application") version "9.5.3" apply false
    // The Compose compiler, for Google's wallet button. It has to be the
    // version of the Kotlin that the Android plugin above brings. Only an app
    // whose angular.json sets walletPasses keeps it.
    // angular-lynx:wallet-passes
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10" apply false
    // /angular-lynx:wallet-passes
}
