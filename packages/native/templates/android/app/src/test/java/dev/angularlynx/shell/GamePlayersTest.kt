package dev.angularlynx.shell

import com.google.android.gms.games.GamesClientStatusCodes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What GamesModule knows about the player. A regression sends one person's
 * score as another's after the player changes on a shared phone, leaves the
 * app waiting for a sign-in Google never answers, or lets a slow answer bring
 * back a player who has left.
 */
class GamePlayersTest {
    private val ada = GamePlayers.Player("a_1", "Ada")
    private val grace = GamePlayers.Player("g_1", "Grace")

    private fun GamePlayers.signIn(player: GamePlayers.Player) = hear(ask(), GamePlayers.SIGNED_IN, player)

    @Test
    fun aCallForOnePlayerIsRefusedOnceAnotherIsSignedIn() {
        val players = GamePlayers()
        players.signIn(ada)
        val session = players.session.toLong()
        assertTrue(players.isCurrent(session))

        players.signIn(grace)
        assertFalse(players.isCurrent(session))
        assertTrue(players.isCurrent(players.session.toLong()))
    }

    @Test
    fun aCallIsRefusedWhenGoogleHasAnotherPlayerThanTheShell() {
        val players = GamePlayers()
        players.signIn(ada)
        val session = players.session.toLong()

        assertTrue(players.isCurrent(session, "a_1"))
        assertFalse(players.isCurrent(session, "g_1"))
        assertFalse(players.isCurrent(session, null))
    }

    @Test
    fun aCallFromBeforeSigningOutIsRefusedAfterTheSamePlayerIsBack() {
        val players = GamePlayers()
        players.signIn(ada)
        val session = players.session.toLong()

        players.hear(players.ask(), GamePlayers.SIGNED_OUT, null)
        assertFalse(players.isCurrent(session))
        players.signIn(ada)
        assertFalse(players.isCurrent(session))
    }

    @Test
    fun nobodyIsNotAPlayer() {
        val players = GamePlayers()
        assertFalse(players.isCurrent(players.session.toLong()))
        assertFalse(players.isCurrent(null))
    }

    @Test
    fun aNewNameKeepsThePlayer() {
        val players = GamePlayers()
        players.signIn(ada)
        val session = players.session

        assertTrue(players.signIn(GamePlayers.Player("a_1", "Ada L")))
        assertEquals(session, players.session)
        assertEquals("Ada L", players.player?.name)
        // Nothing to tell the app about.
        assertFalse(players.signIn(GamePlayers.Player("a_1", "Ada L")))
    }

    @Test
    fun aSlowAnswerDoesNotReplaceALaterOne() {
        val players = GamePlayers()
        val slow = players.ask()
        players.signIn(grace)

        assertFalse(players.hear(slow, GamePlayers.SIGNED_IN, ada))
        assertEquals(grace, players.player)
    }

    @Test
    fun givingUpOnlyEndsTheStart() {
        val waiting = GamePlayers()
        val question = waiting.ask()
        assertTrue(waiting.giveUp())
        assertEquals(GamePlayers.SIGNED_OUT, waiting.status)
        // Google's answer still counts once it comes.
        assertTrue(waiting.hear(question, GamePlayers.SIGNED_IN, ada))
        assertEquals(GamePlayers.SIGNED_IN, waiting.status)

        assertFalse(waiting.giveUp())
        assertNotEquals(GamePlayers.SIGNED_OUT, waiting.status)
    }

    @Test
    fun onlyWholeNumbersJavaScriptHoldsExactlyAreSent() {
        assertEquals(0L, wholeNumber(0.0))
        assertEquals(9_007_199_254_740_991, wholeNumber(9_007_199_254_740_991.0))
        assertNull(wholeNumber(9_007_199_254_740_992.0))
        assertNull(wholeNumber(-1.0))
        assertNull(wholeNumber(1.5))
        assertNull(wholeNumber(Double.NaN))
        assertNull(wholeNumber(Double.POSITIVE_INFINITY))
    }

    @Test
    fun googlesCodesBecomeTheRuntimes() {
        assertNull(gameErrorCode(GamesClientStatusCodes.ACHIEVEMENT_UNLOCKED))
        assertEquals("signed-out", gameErrorCode(GamesClientStatusCodes.SIGN_IN_REQUIRED))
        assertEquals("unknown-id", gameErrorCode(GamesClientStatusCodes.ACHIEVEMENT_UNKNOWN))
        assertEquals("network", gameErrorCode(GamesClientStatusCodes.NETWORK_ERROR_OPERATION_FAILED))
        assertEquals("network", gameErrorCode(GamesClientStatusCodes.NETWORK_ERROR_NO_DATA))
        assertEquals("failed", gameErrorCode(GamesClientStatusCodes.ACHIEVEMENT_NOT_INCREMENTAL))
        assertEquals("failed", gameErrorCode(null))
    }
}
