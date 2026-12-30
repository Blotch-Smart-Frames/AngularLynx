import com.android.build.api.dsl.ApplicationExtension
import java.util.Properties

// The app's Wear OS app, from the folder angular.json's watchApp names. It's a
// module of its own because Google Play takes it as an app of its own. Only an
// app with one keeps this folder, and the lines that include it.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Wear OS connects two apps only when their ID and signing key are the same, so
// both come from the phone app's module, which has to be set up first.
evaluationDependsOn(":app")
val phone = project(":app").extensions.getByType<ApplicationExtension>()

// What the generator found in the watch app's folder and in angular.json.
val watchApp = Properties().apply {
    file("watch-app.properties").inputStream().use { load(it) }
}

fun watchApp(key: String): String =
    watchApp.getProperty(key) ?: error("watch-app.properties has no $key")

android {
    // The package the watch app's Kotlin shares: a manifest's `.CookActivity`
    // is in it, and so is R.
    namespace = watchApp("namespace")
    compileSdk = phone.compileSdk
    // compileSdk is only the 37 of 37.1.
    compileSdkMinor = phone.compileSdkMinor

    defaultConfig {
        applicationId = phone.defaultConfig.applicationId
        versionName = phone.defaultConfig.versionName
        // Google Play takes a code once, whichever of the two apps has it.
        versionCode = watchApp("versionCode").toInt()
        // Wear OS 3.
        minSdk = 30
        targetSdk = phone.defaultConfig.targetSdk
    }

    // What the generator adds to the app's own files: the icon, the name and
    // the capability the phone app finds this one by, each unless the app has
    // one, and that it's for watches.
    sourceSets.getByName("main").res.directories += "src/angular-lynx/res"
    listOf("debug", "release").forEach { buildType ->
        sourceSets.getByName(buildType).manifest
            .srcFile("src/angular-lynx/AndroidManifest.xml")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // The app's own rules, when it has some.
            file("src/main/proguard-rules.pro").takeIf { it.isFile }
                ?.let { proguardFiles(it) }
            signingConfig = phone.buildTypes.getByName("release").signingConfig
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    // Compose for Wear OS. R8 takes out what the app doesn't use.
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.wear.compose:compose-foundation:1.7.2")
    implementation("androidx.wear.compose:compose-material3:1.7.2")
    // The Wear OS Data Layer, which the phone app's LynxWatchApp talks
    // through.
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
    // angular.json's watchApp.android.dependencies.
    watchApp("dependencies").split(' ').filter { it.isNotEmpty() }
        .forEach { implementation(it) }
}
