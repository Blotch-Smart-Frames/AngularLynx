plugins {
    id("com.android.application") version "9.5.3"
    // The version of the Kotlin that this Android Gradle plugin brings.
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
}

android {
    namespace = "com.example.cook"
    compileSdk = 37

    defaultConfig {
        // The phone app's own, as angular.json's native.appId has it: Wear OS
        // connects only apps with the same id and signing key.
        applicationId = "com.example.app"
        minSdk = 30
        targetSdk = 36
        // Google Play wants one the phone app has never used.
        versionCode = 1_000_001
        versionName = "1.0"
    }

    buildFeatures { compose = true }
}

dependencies {
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.wear.compose:compose-foundation:1.7.2")
    implementation("androidx.wear.compose:compose-material3:1.7.2")
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
}
