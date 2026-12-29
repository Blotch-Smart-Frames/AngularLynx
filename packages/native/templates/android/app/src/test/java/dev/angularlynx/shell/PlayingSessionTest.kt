package dev.angularlynx.shell

import android.media.session.PlaybackState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What [PlayingSession] makes of the other apps' media sessions, which an
 * emulator without a music app has none of: which one the person would say is
 * on, and how far into it the phone is.
 */
class PlayingSessionTest {
    private fun session(
        state: Int,
        title: String = "Song",
        app: String = "com.example.music",
        artist: String? = "Singer",
        album: String? = null,
        mediaId: String? = null,
        duration: Long = 180_000,
        position: Long = 10_000,
        speed: Float = 1f,
        hasArtwork: Boolean = false,
    ) = PlayingSession(
        app = app,
        title = title,
        artist = artist,
        album = album,
        mediaId = mediaId,
        duration = duration,
        state = state,
        position = position,
        positionReadAt = 1_000,
        speed = speed,
        hasArtwork = hasArtwork,
    )

    private val playing = session(PlaybackState.STATE_PLAYING, title = "Playing")
    private val paused = session(PlaybackState.STATE_PAUSED, title = "Paused")
    private val stopped = session(PlaybackState.STATE_STOPPED, title = "Stopped")

    @Test
    fun choosesTheOneThatPlaysOverOneThatIsPaused() {
        assertEquals(playing, PlayingSession.choose(listOf(stopped, paused, playing)))
    }

    @Test
    fun choosesTheFirstOfSeveralAsAndroidListsThem() {
        val other = session(PlaybackState.STATE_PLAYING, title = "Other")
        assertEquals(other, PlayingSession.choose(listOf(other, playing)))
        val otherPaused = session(PlaybackState.STATE_PAUSED, title = "Other")
        assertEquals(otherPaused, PlayingSession.choose(listOf(otherPaused, paused)))
    }

    @Test
    fun choosesNoneThatHasStoppedOrFailed() {
        val failed = session(PlaybackState.STATE_ERROR)
        val nothing = session(PlaybackState.STATE_NONE)
        assertNull(PlayingSession.choose(listOf(stopped, failed, nothing)))
        assertNull(PlayingSession.choose(emptyList()))
    }

    @Test
    fun hasASongOnOnlyWhileItPlaysOrIsPaused() {
        val id = session(PlaybackState.STATE_PLAYING).id
        assertTrue(session(PlaybackState.STATE_PLAYING).hasOn(id))
        assertTrue(session(PlaybackState.STATE_PAUSED).hasOn(id))
        for (state in listOf(PlaybackState.STATE_STOPPED, PlaybackState.STATE_NONE, PlaybackState.STATE_ERROR)) {
            assertFalse(session(state).hasOn(id))
        }
        assertFalse(session(PlaybackState.STATE_PLAYING, title = "Next").hasOn(id))
        assertFalse(session(PlaybackState.STATE_PLAYING).hasOn(null))
    }

    @Test
    fun countsOneThatLoadsOrSkipsAsPlaying() {
        for (state in listOf(
            PlaybackState.STATE_BUFFERING,
            PlaybackState.STATE_CONNECTING,
            PlaybackState.STATE_SKIPPING_TO_NEXT,
        )) {
            val loading = session(state)
            assertTrue("$state", loading.isPlaying)
            assertEquals(loading, PlayingSession.choose(listOf(paused, loading)))
        }
        assertFalse(paused.isPlaying)
    }

    @Test
    fun addsTheTimeSinceTheAppSaidWhereItIs() {
        assertEquals(15_000L, playing.positionAt(6_000))
        assertEquals(20_000L, session(PlaybackState.STATE_PLAYING, speed = 2f).positionAt(6_000))
        // It stands still while it's paused, or waits for the network.
        assertEquals(10_000L, paused.positionAt(6_000))
        assertEquals(10_000L, session(PlaybackState.STATE_BUFFERING).positionAt(6_000))
    }

    @Test
    fun keepsThePositionWithinTheSong() {
        assertEquals(180_000L, playing.positionAt(1_000_000))
        assertEquals(0L, session(PlaybackState.STATE_REWINDING, speed = -8f).positionAt(1_000_000))
        // Live radio has no end to keep to.
        val live = session(PlaybackState.STATE_PLAYING, duration = 0)
        assertEquals(1_009_000L, live.positionAt(1_000_000))
    }

    @Test
    fun hasNoPositionWhenTheAppDoesNotSay() {
        val unknown = session(
            PlaybackState.STATE_PLAYING,
            position = PlaybackState.PLAYBACK_POSITION_UNKNOWN,
        )
        assertNull(unknown.positionAt(6_000))
    }

    @Test
    fun keepsItsIdAsMoreIsSaidAboutTheSameSong() {
        val later = playing.copy(
            album = "Album",
            duration = 200_000,
            state = PlaybackState.STATE_PAUSED,
            hasArtwork = true,
        )
        assertEquals(playing.id, later.id)
    }

    @Test
    fun hasAnIdOfItsOwnForEachSongAndApp() {
        // Some apps give everything they play the same media id.
        val one = session(PlaybackState.STATE_PLAYING, mediaId = "current")
        for (other in listOf(
            one.copy(title = "Next"),
            one.copy(artist = "Another singer"),
            one.copy(app = "com.example.radio"),
            one.copy(mediaId = "other"),
        )) {
            assertNotEquals(one.id, other.id)
        }
    }

    @Test
    fun tellsAChangeFromTheSongPlayingOn() {
        assertEquals(playing.summary, playing.copy(position = 90_000, positionReadAt = 81_000).summary)
        for (changed in listOf(
            playing.copy(title = "Next"),
            playing.copy(state = PlaybackState.STATE_PAUSED),
            playing.copy(album = "Album"),
            playing.copy(duration = 200_000),
            playing.copy(hasArtwork = true),
        )) {
            assertNotEquals(playing.summary, changed.summary)
        }
    }
}
