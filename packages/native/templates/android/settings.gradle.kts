// The Android shell that AngularLynx generates into Angular's build cache
// (.angular/cache/<Angular version>/<project>/lynx-native/android).
// See README.md for what the generator changes; everything else is static.
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

// The app's native plugins' Maven repositories (angular.json's
// nativePlugins), which the generator writes into plugin-repositories.txt,
// one URL to a line. Here rather than in a plugin's own build file, as
// FAIL_ON_PROJECT_REPOS refuses a repository a module declares.
val pluginRepositories = rootDir.resolve("plugin-repositories.txt")
    .takeIf { it.isFile }
    ?.readLines()
    .orEmpty()
    .map { it.trim() }
    .filter { it.isNotEmpty() }

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Lynx publishes its Android AARs (org.lynxsdk.lynx) to Maven Central.
        mavenCentral()
        // After Google's and Maven Central, so a library they have comes from
        // them.
        pluginRepositories.forEach { repository -> maven { url = uri(repository) } }
    }
}

rootProject.name = "AngularLynxShell"
include(":app")
// angular-lynx:wear-os
// The Wear OS app, which only an app whose watchApp folder has one keeps.
include(":watch")
// /angular-lynx:wear-os
