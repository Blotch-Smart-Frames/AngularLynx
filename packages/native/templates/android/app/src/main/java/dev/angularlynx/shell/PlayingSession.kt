package dev.angularlynx.shell

import android.media.session.PlaybackState
import java.util.UUID

/**
 * What one app's media session plays, as [NowPlayingModule] read it: apart
 * from Android's own classes, so the shell's unit tests can make one.
 */
internal data class PlayingSession(
    /** The app's package. */
    val app: String,
    val title: String,
    val artist: String? = null,
    val album: String? = null,
    /** The app's own id for it, which many leave out. */
    val mediaId: String? = null,
    /** In milliseconds, and zero or less for one that doesn't say, such as live radio. */
    val duration: Long = 0,
    /** One of [PlaybackState]'s `STATE_` constants. */
    val state: Int,
    /** In milliseconds, as it was at [positionReadAt], and below zero when unknown. */
    val position: Long = PlaybackState.PLAYBACK_POSITION_UNKNOWN,
    /** When [position] was so, on the clock that counts since the phone started. */
    val positionReadAt: Long = 0,
    val speed: Float = 1f,
    val hasArtwork: Boolean = false,
) {
    /**
     * Whether it's playing, or about to: one that loads or skips to the next
     * song goes on by itself. As [PlaybackState.isActive], which came with
     * Android 12.
     */
    val isPlaying: Boolean
        get() = when (state) {
            PlaybackState.STATE_PLAYING,
            PlaybackState.STATE_BUFFERING,
            PlaybackState.STATE_CONNECTING,
            PlaybackState.STATE_FAST_FORWARDING,
            PlaybackState.STATE_REWINDING,
            PlaybackState.STATE_SKIPPING_TO_NEXT,
            PlaybackState.STATE_SKIPPING_TO_PREVIOUS,
            PlaybackState.STATE_SKIPPING_TO_QUEUE_ITEM,
            -> true
            else -> false
        }

    private val isPaused: Boolean get() = state == PlaybackState.STATE_PAUSED

    /**
     * Whether it's [id] that's on here, playing or paused. An app that has
     * stopped can leave its session with the song still in it.
     */
    fun hasOn(id: String?): Boolean = this.id == id && (isPlaying || isPaused)

    /**
     * The runtime's id for what plays, the same for as long as it does. It
     * leaves out the album and the duration, which some apps say only a moment
     * after the title. A media id alone won't do: some apps give everything the
     * same one.
     */
    val id: String
        get() = UUID.nameUUIDFromBytes(
            listOf(app, mediaId.orEmpty(), title, artist.orEmpty()).joinToString("\u0000").toByteArray(),
        ).toString()

    /**
     * How far into it the phone is at [now], in milliseconds, or null when the
     * app doesn't say. An app says where it is as it starts or skips, and not as
     * it plays on, so the time since is added.
     */
    fun positionAt(now: Long): Long? {
        if (position < 0) return null
        val moves = state == PlaybackState.STATE_PLAYING ||
            state == PlaybackState.STATE_FAST_FORWARDING ||
            state == PlaybackState.STATE_REWINDING
        val moved = if (moves && positionReadAt > 0) ((now - positionReadAt) * speed).toLong() else 0
        val end = if (duration > 0) duration else Long.MAX_VALUE
        return (position + moved).coerceIn(0, end)
    }

    /**
     * What the runtime's `changes` tells the app about, as a value that differs
     * when it does. Where in the song the phone is isn't part of it: some apps
     * say so every second.
     */
    val summary: List<Any?> get() = listOf(id, isPlaying, album, duration, hasArtwork)

    companion object {
        /**
         * The one the person would say is on: one that plays before one that's
         * paused. Android lists the one that played last first, so the first of
         * each is it. One that has stopped isn't on.
         */
        fun choose(sessions: List<PlayingSession>): PlayingSession? =
            sessions.firstOrNull { it.isPlaying } ?: sessions.firstOrNull { it.isPaused }
    }
}
