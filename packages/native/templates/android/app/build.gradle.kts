import java.util.Properties

plugins {
    id("com.android.application")
    // Compiles AddToWalletButtonUI's Compose. Only an app whose angular.json
    // sets walletPasses keeps it, and the Compose library below.
    // angular-lynx:wallet-passes
    id("org.jetbrains.kotlin.plugin.compose")
    // /angular-lynx:wallet-passes
}

// App identity comes from angular.json, which the generator writes into
// angular-lynx.properties. The committed file has defaults so the template
// also builds on its own.
val appConfig = Properties().apply {
    rootProject.file("angular-lynx.properties").inputStream().use { load(it) }
}

fun appConfig(key: String): String =
    appConfig.getProperty(key) ?: error("angular-lynx.properties has no $key")

// Release signing arrives as Gradle properties (the builder sets
// ORG_GRADLE_PROJECT_angularLynxStoreFile etc. in the environment, which
// keeps secrets out of command lines and logs) and is never written to disk,
// so the generated project never holds secrets. The names have no dots:
// gradlew is a /bin/sh script, and dash (Debian and Ubuntu's /bin/sh) drops
// environment variables whose names aren't shell identifiers before Gradle
// starts. Without them, release builds fall back to the debug key: still
// installable on an emulator, but Google Play rejects them.
val releaseSigning = listOf("StoreFile", "StorePassword", "KeyAlias", "KeyPassword")
    .associateWith { providers.gradleProperty("angularLynx$it").orNull }
val hasReleaseSigning = releaseSigning.values.all { !it.isNullOrEmpty() }

// One place for the Lynx version, so a Lynx upgrade is a one-line change.
val lynxVersion = "4.3.0"
val primjsVersion = "4.3.0"
// Lynx's image service is written against Fresco 2.3, and Lynx Explorer ships
// the same version, so stay on it until Lynx moves. Fresco 3 isn't binary
// compatible with the service (CloseableImage and CloseableBitmap became
// interfaces), and Fresco's native libraries before 3.4 don't load with 16 KB
// memory pages: ImagePipeline.kt says what the shell does about that.
val frescoVersion = "2.3.0"

android {
    // The namespace is the package of the shell's own Kotlin code and R class.
    // It's fixed; only the applicationId (the store identity) is configurable.
    namespace = "dev.angularlynx.shell"
    // The API level the app compiles against, which androidx.core 1.19
    // requires to be 37 or later. It only makes newer APIs available to the
    // code; targetSdk below is what opts the app in to new runtime behavior.
    compileSdk = 37

    defaultConfig {
        applicationId = appConfig("applicationId")
        // Lynx 4.3's AARs declare minSdk 16, but Lynx Explorer and Lynx's
        // integration guide use 24, the oldest version Lynx tests on.
        minSdk = 24
        // Google Play requires new apps and updates to target a recent API
        // level, raised every August. Bump this with each requirement.
        targetSdk = 36
        versionCode = appConfig("versionCode").toInt()
        versionName = appConfig("versionName")
        // resValue escapes what XML reads, and not what a string resource does:
        // quotes, a backslash, and a leading @ or ?, which refers to another
        // resource. An app called Cook's wouldn't build.
        resValue(
            "string",
            "app_name",
            appConfig("appName").replace(Regex("""[\\'"]|^[@?]""")) { "\\${it.value}" },
        )
        // portrait, sensorLandscape or unspecified (follows the device).
        manifestPlaceholders["screenOrientation"] =
            appConfig.getProperty("screenOrientation") ?: "portrait"
        // Whether MainActivity draws the page under the system bars (see
        // its insets listener). A properties file written before the option
        // existed has no line for it, and gets the default.
        resValue("bool", "edge_to_edge", appConfig.getProperty("edgeToEdge") ?: "true")
        // Whether MainActivity sets the LynxView's font scale from the
        // system's font size, and the largest it takes (0 for no cap). Read
        // with the same default for a properties file written before them.
        resValue("bool", "text_scaling", appConfig.getProperty("textScaling") ?: "true")
        resValue("string", "max_text_scale", appConfig.getProperty("maxTextScale") ?: "0")
        // Whether WebSocketModule's handshakes send and store the app's
        // cookies: angular.json's webSocketCookies, on unless it's false.
        resValue("bool", "websocket_cookies", appConfig.getProperty("webSocketCookies") ?: "true")
        // angular-lynx:map
        // The Google Maps key behind `<map-view>`, for the manifest: the
        // builder sets ORG_GRADLE_PROJECT_angularLynxMapApiKey, which reaches
        // an ejected project too, and angular-lynx.properties has the one
        // angular.json gives. Google's library stops an app without the
        // manifest entry, and draws no map with an empty one.
        manifestPlaceholders["mapApiKey"] =
            providers.gradleProperty("angularLynxMapApiKey").orNull
                ?: appConfig.getProperty("mapApiKey")
                ?: ""
        // /angular-lynx:map
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseSigning.getValue("StoreFile")!!)
                storePassword = releaseSigning.getValue("StorePassword")
                keyAlias = releaseSigning.getValue("KeyAlias")
                keyPassword = releaseSigning.getValue("KeyPassword")
            }
        }
    }

    buildTypes {
        release {
            // R8 shrinks, optimizes and renames the app's Java and Kotlin,
            // and the resource shrinker drops the resources nothing uses.
            // Most of the code is libraries the app uses a little of (media3
            // and Guava behind <video>, appcompat and material behind
            // XElement): R8 takes the dex from 19.5 MB to 3.3 MB, and what an
            // arm64 phone downloads from 13.6 MB to 7.5 MB. Lynx reaches much
            // of its Java through JNI and reflection, which R8 can't see:
            // Lynx's AAR ships keep rules for its own classes, and
            // proguard-rules.pro adds the ones they miss.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            // A build signed with the upload key is for Google Play, which
            // rejects an app whose 64-bit native libraries' LOAD segments
            // aren't aligned for 16 KB memory pages. Fresco's x86_64
            // libraries, at the version Lynx's image service is written
            // against, are aligned for 4 KB pages, so the Play build ships
            // the ARM ABIs alone. Fresco's arm64 libraries pass Play's check
            // but still don't load on a phone with 16 KB pages (see
            // ImagePipeline.kt). The filter leaves out only x86 devices
            // (emulators and a few Chromebooks); 32-bit x86 goes too, as no
            // phone needs it. Builds signed with the debug key keep every
            // ABI, so their APK still runs on an x86_64 emulator.
            if (hasReleaseSigning) {
                ndk {
                    abiFilters += listOf("arm64-v8a", "armeabi-v7a")
                }
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The app's native plugins' resources (angular.json's nativePlugins),
    // which the generator copies into src/main/plugin-res, a folder each.
    // Each is a resource folder of the module beside src/main/res, so a
    // plugin's values/colors.xml doesn't replace the shell's file of that
    // name, and its resources are in the app's R (dev.angularlynx.shell.R).
    // The generator has already refused a resource the shell or another
    // plugin defines.
    sourceSets.getByName("main").res.directories +=
        file("src/main/plugin-res").listFiles { file -> file.isDirectory }
            .orEmpty()
            .map { "src/main/plugin-res/${it.name}" }
            .sorted()

    buildFeatures {
        resValues = true
    }

    // The shell's unit tests print a failed test's assertion and stack
    // trace, which CI's log then shows (packages/native's test:android).
    // The generator leaves these lines out of every app's project, with the
    // tests.
    // angular-lynx:unit-tests
    // Android's own classes answer 0, null or false there, where they would
    // throw: Google's Maps library hands a marker's tag on in a Binder.
    testOptions.unitTests.isReturnDefaultValues = true
    testOptions.unitTests.all { test ->
        test.testLogging {
            events("failed")
            exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
        }
    }
    // /angular-lynx:unit-tests

    androidResources {
        // The bundle and lazy bundles are read with AssetManager.open(), which
        // works on compressed assets too, but leaving them uncompressed lets
        // the OS map them straight from the APK.
        noCompress += listOf("bundle")
    }

    // Google Play gives a phone only its own languages' resources, and Google
    // files some languages' pictures of its wallet button under another's code
    // (WalletButtonFrame asks for them by it). So an app with the button gives
    // every phone all of them, which adds under a megabyte to the download.
    // angular-lynx:wallet-passes
    bundle {
        language {
            enableSplit = false
        }
    }
    // /angular-lynx:wallet-passes

    packaging {
        jniLibs {
            // Store native libraries uncompressed and page-aligned in the APK,
            // which Android loads without extracting them first.
            useLegacyPackaging = false
            // Lynx's and Fresco's libraries ship already stripped. Without
            // this, AGP tries to strip them again, which needs the NDK (and
            // only warns when it's missing), so users would need the NDK for
            // nothing.
            keepDebugSymbols += "**/*.so"
        }
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.13.1")
    implementation("androidx.core:core-ktx:1.20.0")
    // The splash screen (MainActivity, themes.xml): Android 12's on every
    // version the app runs on, and kept up until the app's first screen is
    // ready.
    implementation("androidx.core:core-splashscreen:1.2.0")
    // Custom Tabs, which WebAuthModule opens sign-in pages in, and
    // LinkingModule the pages of openInApp().
    implementation("androidx.browser:browser:1.10.0")
    // EXIF orientation, which ImagePickerModule applies to a photo it
    // re-encodes, since BitmapFactory ignores it. The AndroidX one reads it
    // from every format the Photo Picker hands back, the same way on every
    // Android version.
    implementation("androidx.exifinterface:exifinterface:1.4.2")
    // BiometricPrompt, which BiometricsModule shows: the same prompt from
    // Android 7 up, with the fingerprint dialog on versions before Android 9's
    // own. Only an app with permissions.biometrics keeps it, with the module.
    // angular-lynx:biometrics
    implementation("androidx.biometric:biometric:1.4.0")
    // /angular-lynx:biometrics
    // Google's code scanner, which BarcodeScannerModule opens: it runs in
    // Google Play services, which shows the camera, so the app needs no
    // CAMERA permission and ships no ML Kit model. Only an app whose
    // angular.json sets permissions.camera keeps these lines and the module
    // (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:barcode-scanner
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // /angular-lynx:barcode-scanner
    // Google Play's In-App Review API, which StoreReviewModule asks for the
    // rating prompt. Only an app whose angular.json sets storeReview keeps
    // these lines (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:store-review
    implementation("com.google.android.play:review:2.0.2")
    // /angular-lynx:store-review
    // Credential Manager and Google's ID library, which GoogleSignInModule
    // shows the Sign in with Google account chooser with. The Play services
    // half carries the chooser to phones before Android 14. Only an app whose
    // angular.json sets googleSignIn keeps these lines
    // (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:google-sign-in
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    // 1.2.0, not 1.2.1: 1.2.1 is compiled with Kotlin 2.4, whose classes the
    // shell's Kotlin 2.2 compiler can't read.
    implementation("com.google.android.libraries.identity.googleid:googleid:1.2.0")
    // /angular-lynx:google-sign-in
    // Google's Authorization API, which GoogleAccess asks for access to the
    // person's Google Tasks and to the app's folder in their Google Drive
    // with. What's in them comes from Google's web APIs, through OkHttp. Only
    // an app whose angular.json sets permissions.reminders.googleTasks or
    // syncedStorage keeps these lines (@blotch/angular-lynx-native's
    // android/project.ts).
    // angular-lynx:google-access
    implementation("com.google.android.gms:play-services-auth:22.0.0")
    // /angular-lynx:google-access
    // Google Play's Billing Library, which PurchasesModule sells the app's
    // products and reads the person's purchases with. It declares the
    // BILLING permission. Only an app whose angular.json sets inAppPurchases
    // keeps these lines (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:in-app-purchases
    implementation("com.android.billingclient:billing:9.2.1")
    // /angular-lynx:in-app-purchases
    // Google Pay's library, which PayModule shows the payment sheet with and
    // PayButtonUI draws Google's button with. Only an app whose angular.json
    // sets pay keeps these lines (@blotch/angular-lynx-native's
    // android/project.ts).
    // angular-lynx:pay
    implementation("com.google.android.gms:play-services-wallet:20.0.0")
    // /angular-lynx:pay
    // Google Wallet, whose sheet WalletPassesModule opens to add a pass with,
    // and Google's button, which AddToWalletButtonUI shows unchanged. The
    // button is made with Compose, which nothing else in the shell uses. It
    // asks for Compose's Material library too, but uses only Foundation.
    // Only an app whose angular.json sets walletPasses keeps these lines
    // (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:wallet-passes
    implementation("com.google.android.gms:play-services-pay:16.5.0")
    implementation("com.google.wallet.button:compose-wallet-button:0.1.0-beta01") {
        exclude(group = "androidx.compose.material")
    }
    implementation("androidx.compose.foundation:foundation:1.12.1")
    // /angular-lynx:wallet-passes
    // Google's Play Games Services library, which GamesModule reports the
    // achievements and scores with. It signs the person in by itself as the
    // app's first activity starts, from the project ID in the manifest. Only
    // an app whose angular.json sets games keeps these lines
    // (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:games
    implementation("com.google.android.gms:play-services-games-v2:22.1.0")
    // /angular-lynx:games
    // Google Play's advertising ID library, which TrackingModule asks whether
    // the person has opted out of personalized ads or deleted their ID. It
    // also declares AD_ID, which the manifest does too. Only an app whose
    // angular.json sets permissions.tracking keeps these lines.
    // angular-lynx:tracking
    implementation("com.google.android.gms:play-services-ads-identifier:18.3.0")
    // /angular-lynx:tracking
    // Firebase Cloud Messaging, which PushModule registers with and
    // PushMessagingService hears pushes from. Firebase starts itself from
    // the google-services.json values the generator writes into
    // res/values/google_services.xml, rather than through Google's Gradle
    // plugin. Only an app whose angular.json sets pushNotifications keeps
    // these lines (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:push-notifications
    implementation("com.google.firebase:firebase-messaging:26.0.3")
    // /angular-lynx:push-notifications
    // Health Connect's client library, which HealthModule reads the data
    // behind LynxHealth with, StepHistory the steps behind
    // LynxMotion.stepsBetween(), and MainActivity asks for its permissions
    // with. Only an app whose angular.json sets permissions.health, with some
    // data Android has, or permissions.stepHistory keeps these lines. It
    // needs Android 8, which the manifest's uses-sdk lets the app ignore:
    // both answer `unavailable` before it (HealthConnect.kt).
    // angular-lynx:health-connect
    implementation("androidx.health.connect:connect-client:1.1.0")
    // /angular-lynx:health-connect
    // The Wear OS Data Layer, which WatchAppModule talks to the app's watch
    // app with. It asks for no permission. Only an app whose angular.json sets
    // watchApp keeps these lines.
    // angular-lynx:watch-app
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
    // /angular-lynx:watch-app
    // Google's Maps SDK, which MapUI shows `<map-view>` with. The map itself
    // is drawn by Google Play services on the phone. Only an app whose
    // angular.json sets map keeps these lines
    // (@blotch/angular-lynx-native's android/project.ts).
    // angular-lynx:map
    implementation("com.google.android.gms:play-services-maps:20.1.0")
    // /angular-lynx:map
    // The shell's own JVM unit tests (app/src/test), which packages/native's
    // test:android runs in a project made from this template. The
    // generator leaves the tests and these lines out of every app's project.
    // angular-lynx:unit-tests
    testImplementation("junit:junit:4.13.2")
    // The JSON classes PayRequests and GoogleTasks use: the android.jar the
    // unit tests run against only has stubs of them, which keep nothing.
    testImplementation("org.json:json:20261213")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
    // What WidgetContent reads with is part of Android, whose classes do
    // nothing in a JVM test.
    testImplementation("org.json:json:20261213")
    // /angular-lynx:unit-tests

    // The Lynx engine, its JavaScript runtime (PrimJS) and its JS SDK.
    implementation("org.lynxsdk.lynx:lynx:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-jssdk:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-trace:$lynxVersion")
    implementation("org.lynxsdk.lynx:primjs:$primjsVersion")

    // Lynx services: <image> (backed by Fresco) and console logging. The
    // image service's AAR only compiles against Fresco, so the app has to
    // provide it. fetch()/XMLHttpRequest is the shell's own service
    // (ShellHttpService.kt) on OkHttp, in place of lynx-service-http, whose
    // client keeps no cookies and can't be given a cookie jar.
    implementation("org.lynxsdk.lynx:lynx-service-image:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-service-log:$lynxVersion")
    implementation("com.facebook.fresco:fresco:$frescoVersion")
    implementation("com.facebook.fresco:animated-gif:$frescoVersion")
    implementation("com.facebook.fresco:animated-webp:$frescoVersion")
    implementation("com.facebook.fresco:webpsupport:$frescoVersion")
    implementation("com.facebook.fresco:animated-base:$frescoVersion")
    // Fresco 2.3 loads its native libraries with SoLoader 0.9, which can
    // crash on devices that run 64-bit code only, and Google Play holds back
    // an app that ships it. 0.10.5 fixes that and keeps the API Fresco 2.x
    // calls (React Native ships the two together), so Gradle's conflict
    // resolution moves Fresco onto it.
    implementation("com.facebook.soloader:soloader:0.13.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.1")

    // XElement: <input>, <textarea>, <overlay>, <svg>, <blur-view>,
    // <viewpager>, <refresh>, the <scroll-coordinator> family, <webview> and
    // <video>. They aren't in Lynx's core, and without them those tags render
    // nothing. MainActivity registers them with XElementBehaviors. The
    // umbrella artifact depends on one module per element; AnimaX and
    // Markdown are elements the runtime doesn't support, and AnimaX alone
    // adds about 5 MB of native code per ABI.
    implementation("org.lynxsdk.lynx:xelement:$lynxVersion") {
        exclude(group = "org.lynxsdk.lynx", module = "xelement-animax")
        exclude(group = "org.lynxsdk.lynx", module = "xelement-markdown")
    }
    // The umbrella declares its modules for runtime only. EdgeToEdgeOverlay
    // extends <overlay>'s classes, so that module is compiled against too,
    // as is <video>'s.
    implementation("org.lynxsdk.lynx:xelement-overlay:$lynxVersion")
    // InputUI and TextAreaUI extend <input>'s and <textarea>'s classes.
    implementation("org.lynxsdk.lynx:xelement-input:$lynxVersion")
    // VideoUI extends <video>'s classes and reads its media3 PlayerView, at
    // the media3 version xelement-video depends on.
    implementation("org.lynxsdk.lynx:xelement-video:$lynxVersion")
    implementation("androidx.media3:media3-ui:1.0.2")
    implementation("androidx.media3:media3-common:1.0.2")
    // LynxAudioPlayer (AudioPlayerModule.kt) plays with the same ExoPlayer,
    // and its MediaSession (and, with angular.json's backgroundAudio,
    // AudioPlaybackService) is Media3's session module, at the same version:
    // Media3's modules only work together at one version.
    implementation("androidx.media3:media3-exoplayer:1.0.2")
    implementation("androidx.media3:media3-session:1.0.2")
    // cspell:words servalsvg libserval
    // ServalSVG, the engine <svg> draws with. xelement-svg asks for 0.0.2,
    // whose AAR has libserval_svg.so for arm64-v8a, armeabi-v7a and x86 but
    // not x86_64, so on an x86_64 emulator every <svg> is blank and Lynx's
    // SVG thread throws UnsatisfiedLinkError. 0.2.4 ships all four ABIs,
    // 16 KB-aligned on 64-bit, and keeps the Java API xelement-svg calls;
    // Gradle's conflict resolution moves xelement-svg onto it. It's also the
    // version the iOS frameworks link (build-lynx-ios-frameworks.sh), so
    // both platforms draw with the same engine. Drop this once xelement-svg
    // depends on a release with x86_64.
    implementation("org.lynxsdk.lynx:servalsvg:0.2.4")
    // XElement's modules depend on appcompat and material 1.0.0, which bring
    // vectordrawable 1.0.0 and vectordrawable-animated 1.0.0. Those two share
    // the namespace androidx.vectordrawable, and AGP 9's manifest merger
    // fails the build on that; newer versions give them distinct namespaces.
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("com.google.android.material:material:1.14.0")
}

// The app's native plugins' Maven dependencies (angular.json's
// nativePlugins), which the generator writes into plugin-dependencies.txt,
// one coordinate to a line. The plugins' sources are compiled into this
// module, so they compile against these as the shell's code does against
// the dependencies above.
val pluginDependencies = file("plugin-dependencies.txt")
    .takeIf { it.isFile }
    ?.readLines()
    .orEmpty()
    .map { it.trim() }
    .filter { it.isNotEmpty() }

if (pluginDependencies.isNotEmpty()) {
    // Gradle builds with the highest version anything asks for, so a
    // plugin's library could move Lynx, Fresco (which lynx-service-image
    // needs at 2.3.0), OkHttp, SoLoader or Media3 without a word. The shell's
    // own are held at the versions above, and a library that needs a newer
    // one, directly or through its own dependencies, fails the build with
    // Gradle's "Component is the target of multiple version constraints with
    // conflicting requirements", naming it, rather than run on a version the
    // shell wasn't built against. A library that asks for an older one gets
    // the shell's, as Gradle gives any library.
    //
    // `require` and `reject` rather than `strictly`: a strict version
    // overrides what a library asks for through its dependencies, so a
    // library built for OkHttp 5 would get 4 without a word.
    val held = setOf(
        "org.lynxsdk.lynx",
        "com.facebook.fresco",
        "com.facebook.soloader",
        "com.squareup.okhttp3",
        "androidx.media3",
    )
    val shellLibraries = configurations.getByName("implementation").dependencies
        .filter { it.group in held && it.version != null }
    // A group the shell takes at one version is held whole, so a library
    // can't bring in another of its modules at a newer version either, such
    // as Fresco 3's imagepipeline-base beside the shell's Fresco 2 (whose
    // image classes fail lynx-service-image's with a VerifyError). Gradle
    // aligns each such group's modules on a platform of their own, and the
    // platform is held. Lynx's modules have versions of their own, so each
    // is held alone.
    val heldGroups = shellLibraries.groupBy { it.group!! }
        .mapValues { (_, libraries) -> libraries.map { it.version!! }.toSet() }
        .filterValues { it.size == 1 }
        .mapValues { (_, versions) -> versions.single() }
    dependencies {
        components.all {
            if (id.group in heldGroups) {
                belongsTo("${id.group}:angular-lynx-shell-hold:${id.version}", true)
            }
        }
        constraints {
            shellLibraries.forEach { library ->
                implementation("${library.group}:${library.name}") {
                    version {
                        require(library.version!!)
                        reject("(${library.version},)")
                    }
                }
            }
            heldGroups.forEach { (group, version) ->
                implementation("$group:angular-lynx-shell-hold") {
                    version {
                        require(version)
                        reject("($version,)")
                    }
                }
            }
        }
        pluginDependencies.forEach { implementation(it) }
    }
}
