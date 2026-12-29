package dev.angularlynx.shell

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What GeolocationModule and NotificationsModule keep across launches about
 * the person's answer to their prompt ([SavedAnswer]). A regression keeps
 * someone who never answered as refused, whom the app then never asks, also
 * after an update that no longer makes the mistake: a phone that has made it
 * can't be set up on the emulator without the version that did.
 */
class SavedAnswerTest {
    private val preferences = StandInPreferences()

    // Whether Android would show its prompt again after a refusal, which is
    // false for a person it never asked, too.
    private var canAskAgain = false

    private val location = SavedAnswer(preferences, KEY, EARLIER_KEY) { canAskAgain }

    @Test
    fun keepsAnAnswerForTheNextLaunch() {
        assertFalse(location.get())

        location.set(true)
        assertTrue(nextLaunch().get())

        location.set(false)
        assertFalse(nextLaunch().get())
    }

    @Test
    fun aPromptNobodyAnsweredIsNotKept() {
        ask(host = null)
        assertFalse(nextLaunch().get())

        ask(host = StandInHost(emptyMap()))
        assertFalse(nextLaunch().get())

        ask(host = StandInHost(mapOf(LOCATION to false)))
        assertTrue(nextLaunch().get())

        // And it doesn't undo one they did answer.
        ask(host = StandInHost(emptyMap()))
        assertTrue(nextLaunch().get())
    }

    @Test
    fun anEarlierVersionsMistakeDoesNotCountAsAnAnswer() {
        preferences.values[EARLIER_KEY] = true

        // Android wouldn't ask again: nobody has refused yet, or they have
        // for good. The module asks, and either way finds out which.
        assertFalse(location.get())

        ask(host = StandInHost(mapOf(LOCATION to false)))
        assertTrue(nextLaunch().get())
    }

    @Test
    fun aRefusalAnEarlierVersionKeptStillCounts() {
        preferences.values[EARLIER_KEY] = true
        // Android says so only once the person has refused, or turned the
        // permission off in Settings.
        canAskAgain = true

        assertTrue(location.get())
    }

    @Test
    fun aNewAnswerReplacesTheEarlierVersions() {
        preferences.values[EARLIER_KEY] = true
        canAskAgain = true

        location.set(false)

        assertFalse(nextLaunch().get())
        assertEquals(mapOf(KEY to false), preferences.values)
    }

    private fun nextLaunch() = SavedAnswer(preferences, KEY, EARLIER_KEY) { canAskAgain }

    /** Asks for the location through [host] as GeolocationModule does, all on one thread. */
    private fun ask(host: PermissionHost?) {
        PermissionPrompt(
            names = arrayOf(LOCATION),
            host = { host },
            post = { it() },
            postMain = { it() },
            answered = { location.set(true) },
        ).ask {}
    }

    /** Stands in for an activity whose prompt closes at once, with [results]. */
    private class StandInHost(private val results: Map<String, Boolean>) : PermissionHost {
        override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit): Boolean {
            done(results)
            return true
        }
    }

    /** Android's own needs a phone. Only what [SavedAnswer] uses of it works. */
    private class StandInPreferences : SharedPreferences {
        val values = mutableMapOf<String, Boolean>()

        override fun getBoolean(key: String, defValue: Boolean) = values[key] ?: defValue

        override fun edit() = object : SharedPreferences.Editor {
            private val changes = mutableListOf<() -> Unit>()

            override fun putBoolean(key: String, value: Boolean) = apply { changes += { values[key] = value } }

            override fun remove(key: String) = apply { changes += { values -= key } }

            override fun apply() = changes.forEach { it() }

            override fun commit() = unused()
            override fun clear() = unused()
            override fun putString(key: String, value: String?) = unused()
            override fun putStringSet(key: String, values: Set<String>?) = unused()
            override fun putInt(key: String, value: Int) = unused()
            override fun putLong(key: String, value: Long) = unused()
            override fun putFloat(key: String, value: Float) = unused()
        }

        override fun getAll() = unused()
        override fun getString(key: String, defValue: String?) = unused()
        override fun getStringSet(key: String, defValues: Set<String>?) = unused()
        override fun getInt(key: String, defValue: Int) = unused()
        override fun getLong(key: String, defValue: Long) = unused()
        override fun getFloat(key: String, defValue: Float) = unused()
        override fun contains(key: String) = unused()
        override fun registerOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener,
        ) = unused()
        override fun unregisterOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener,
        ) = unused()

        private companion object {
            fun unused(): Nothing = throw UnsupportedOperationException()
        }
    }

    private companion object {
        const val LOCATION = "android.permission.ACCESS_FINE_LOCATION"
        const val KEY = "personRefused"
        const val EARLIER_KEY = "refused"
    }
}
