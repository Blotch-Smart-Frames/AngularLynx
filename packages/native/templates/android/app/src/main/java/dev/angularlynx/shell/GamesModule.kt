package dev.angularlynx.shell

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.games.GamesClientStatusCodes
import com.google.android.gms.games.PlayGames
import com.google.android.gms.games.leaderboard.LeaderboardScore
import com.google.android.gms.games.leaderboard.LeaderboardVariant
import com.google.android.gms.tasks.Task
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxMethod
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import com.lynx.react.bridge.ReadableType
import com.lynx.tasm.behavior.LynxContext
import org.json.JSONObject

/**
 * The native module behind the runtime's `LynxGames`, which calls it as
 * `NativeModules.AngularLynxGames` (from the background thread, where
 * NativeModules lives). MainActivity registers it with itself as the param:
 * Google's screens open over it. iOS's shell has one of the same name, over
 * Game Center.
 *
 * - `state()` answers `{ status, session, player? }`: `starting`, `signed-in`,
 *   `signed-out` or, on a phone without Google Play services, `unavailable`; a
 *   number that changes with the player; and the player's `{ id, name }`.
 * - `signIn()` answers the same, once the person has signed in or chosen not
 *   to.
 * - `achieve({ session, name, steps? })` reports an achievement, whole
 *   without `steps`.
 * - `submit({ session, name, score })` sends a score, a time in milliseconds.
 * - `best({ session, name })` answers `{ value, rank? }`, or `{}` for a player
 *   without a score.
 * - `showAchievements({ session })` and `showLeaderboard({ session, name? })`
 *   open Google's screen, and answer as it opens.
 *
 * Each of the last five answers `{ error: "signed-out" }` unless the player
 * `session` stands for is the one signed in. A call that fails answers
 * `{ error, message }`, `error` being `unavailable`, `signed-out`,
 * `unknown-id`, `network` or `failed`. The module sends the `angularLynxGames`
 * global event when the state changes.
 *
 * Google's library signs the person in by itself as the app's first activity
 * starts. A refresh in the background has no activity, and no games module.
 *
 * The generator leaves this file, the lines in MainActivity that register it,
 * the IDs it reads and Google's library out of an app whose angular.json
 * doesn't set `games`.
 */
class GamesModule : LynxContextModule {
    // Lynx creates a module through whichever of its constructors it finds.
    constructor(context: LynxContext) : super(context)
    constructor(context: LynxContext, param: Any?) : super(context, param) {
        activity = param as? Activity
        main.post {
            if (isGone) return@post
            GameSession.pages += tell
            (activity as? LifecycleOwner)?.lifecycle?.addObserver(resumes)
        }
    }

    private var activity: Activity? = null

    // Every field below is read and written on the main thread, where Google's
    // tasks answer too. Lynx calls the methods from its JavaScript thread.
    private val main = Handler(Looper.getMainLooper())

    /** Whether the page that made the module has gone, as in a reload. */
    @Volatile
    private var isGone = false

    private val tell = { mLynxContext.sendGlobalEvent(EVENT, JavaOnlyArray()) }

    /**
     * The person changes player in the Play Games app, so whoever plays is
     * asked again each time this one comes back. An observer hears at once of
     * the resume the activity is already in, which is the first time.
     */
    private val resumes = object : DefaultLifecycleObserver {
        override fun onResume(owner: LifecycleOwner) {
            activity?.let { GameSession.check(it) }
        }
    }

    private val catalog by lazy { GameCatalog.read(mContext) }

    override fun destroy() {
        isGone = true
        main.post {
            GameSession.pages -= tell
            (activity as? LifecycleOwner)?.lifecycle?.removeObserver(resumes)
        }
        super.destroy()
    }

    @LynxMethod
    fun state(callback: Callback) = call(callback) { _, reply -> reply(state()) }

    @LynxMethod
    fun signIn(callback: Callback) = call(callback) { activity, reply ->
        if (!GameSession.isAvailable(activity)) {
            return@call GameSession.check(activity) { reply(state()) }
        }
        PlayGames.getGamesSignInClient(activity).signIn().addOnCompleteListener {
            GameSession.check(activity) { reply(state()) }
        }
    }

    @LynxMethod
    fun achieve(options: ReadableMap?, callback: Callback) = call(callback) { activity, reply ->
        val achievement = catalog.achievements[options.text("name")]
            ?: return@call reply(unknown("achievement"))
        val session = options.whole("session")
        val total = achievement.steps
        if (options?.hasKey("steps") == true && total == null) {
            return@call reply(error("failed", "This achievement has no `steps` in angular.json."))
        }
        val client = PlayGames.getAchievementsClient(activity)
        if (total == null) {
            return@call send(
                activity,
                session,
                reply,
                now = { client.unlockImmediate(achievement.id) },
                later = { client.unlock(achievement.id) },
            )
        }
        val steps = if (options?.hasKey("steps") == true) {
            options.whole("steps") ?: return@call reply(error("failed", "The steps have to be a whole number from 0."))
        } else {
            total.toLong()
        }
        // Google's library takes no less than one.
        if (steps == 0L) return@call whilePlaying(activity, session, reply) { reply(JavaOnlyMap()) }
        val reached = minOf(steps, total.toLong()).toInt()
        send(
            activity,
            session,
            reply,
            now = {
                client.setStepsImmediate(achievement.id, reached).addOnSuccessListener { isUnlocked ->
                    if (reached == total && !isUnlocked && isDebuggable(activity)) {
                        Log.w(
                            TAG,
                            "An achievement reached its $total steps from angular.json, but Google Play Games " +
                                "hasn't unlocked it: Play Console has another number of steps for ${achievement.id}.",
                        )
                    }
                }
            },
            later = { client.setSteps(achievement.id, reached) },
        )
    }

    @LynxMethod
    fun submit(options: ReadableMap?, callback: Callback) = call(callback) { activity, reply ->
        val leaderboard = catalog.leaderboards[options.text("name")]
            ?: return@call reply(unknown("leaderboard"))
        val score = options.whole("score")
            ?: return@call reply(error("failed", "A score has to be a whole number from 0."))
        // Game Center's finest time is a hundredth of a second, so this one is
        // as coarse, and the same lap ranks the same on both.
        val sent = if (leaderboard.isTime) score / 10 * 10 else score
        val client = PlayGames.getLeaderboardsClient(activity)
        send(
            activity,
            options.whole("session"),
            reply,
            now = { client.submitScoreImmediate(leaderboard.id, sent) },
            later = { client.submitScore(leaderboard.id, sent) },
        )
    }

    @LynxMethod
    fun best(options: ReadableMap?, callback: Callback) = call(callback) { activity, reply ->
        val leaderboard = catalog.leaderboards[options.text("name")]
            ?: return@call reply(unknown("leaderboard"))
        val session = options.whole("session")
        whilePlaying(activity, session, reply) {
            PlayGames.getLeaderboardsClient(activity)
                .loadCurrentPlayerLeaderboardScore(
                    leaderboard.id,
                    LeaderboardVariant.TIME_SPAN_ALL_TIME,
                    LeaderboardVariant.COLLECTION_PUBLIC,
                )
                .addOnCompleteListener { task ->
                    // Someone else may have signed in while Google answered.
                    whilePlaying(activity, session, reply) {
                        reply(if (task.isSuccessful) encode(task.result.get()) else failure(task.exception))
                    }
                }
        }
    }

    @LynxMethod
    fun showAchievements(options: ReadableMap?, callback: Callback) = call(callback) { activity, reply ->
        whilePlaying(activity, options.whole("session"), reply) {
            open(activity, PlayGames.getAchievementsClient(activity).achievementsIntent, reply)
        }
    }

    @LynxMethod
    fun showLeaderboard(options: ReadableMap?, callback: Callback) = call(callback) { activity, reply ->
        val name = options.text("name")
        val leaderboard = catalog.leaderboards[name]
        if (name != null && leaderboard == null) return@call reply(unknown("leaderboard"))
        whilePlaying(activity, options.whole("session"), reply) {
            val client = PlayGames.getLeaderboardsClient(activity)
            open(
                activity,
                if (leaderboard == null) client.allLeaderboardsIntent else client.getLeaderboardIntent(leaderboard.id),
                reply,
            )
        }
    }

    /**
     * Runs a method on the main thread, and answers only the page that asked:
     * a reload takes it away while Google is still answering.
     */
    private fun call(callback: Callback, method: (Activity, (JavaOnlyMap) -> Unit) -> Unit) {
        main.post {
            val reply = { answer: JavaOnlyMap -> if (!isGone) callback.invoke(answer) }
            val activity = activity
            if (activity == null || activity.isFinishing) {
                reply(error("failed", "The app has no screen to play on."))
            } else {
                method(activity, reply)
            }
        }
    }

    /**
     * Runs [then] if the player the runtime knows as [session] is still the
     * one Google has signed in, which it's asked just before: one player's
     * progress mustn't go to another.
     */
    private fun whilePlaying(
        activity: Activity,
        session: Long?,
        reply: (JavaOnlyMap) -> Unit,
        then: () -> Unit,
    ) {
        val players = GameSession.players
        if (players.status == GamePlayers.UNAVAILABLE) {
            return reply(error("unavailable", "Play Games Services needs Google Play services, which this phone doesn't have ready."))
        }
        if (!players.isCurrent(session)) return reply(signedOut())
        PlayGames.getPlayersClient(activity).currentPlayerId.addOnCompleteListener { task ->
            when {
                !task.isSuccessful -> reply(failure(task.exception))
                players.isCurrent(session, task.result) -> then()
                else -> GameSession.check(activity) { reply(signedOut()) }
            }
        }
    }

    /**
     * Sends progress with the call that says how it went and, when Google
     * can't be reached, with the one it keeps for its next sync, which says
     * nothing. Sending twice does no harm: steps only go up, and only the best
     * score counts.
     */
    private fun send(
        activity: Activity,
        session: Long?,
        reply: (JavaOnlyMap) -> Unit,
        now: () -> Task<*>,
        later: () -> Unit,
    ) = whilePlaying(activity, session, reply) {
        now().addOnCompleteListener { task ->
            val code = if (task.isSuccessful) null else gameErrorCode(statusCode(task.exception))
            when (code) {
                null -> reply(JavaOnlyMap())
                "network" -> whilePlaying(activity, session, reply) {
                    later()
                    reply(JavaOnlyMap())
                }
                else -> reply(failure(task.exception))
            }
        }
    }

    /**
     * Opens one of Google's screens. For a result, though it gives none:
     * that's how the library learns which app is asking.
     */
    private fun open(activity: Activity, screen: Task<Intent>, reply: (JavaOnlyMap) -> Unit) {
        screen.addOnCompleteListener { task ->
            if (!task.isSuccessful) return@addOnCompleteListener reply(failure(task.exception))
            if (activity.isFinishing) return@addOnCompleteListener
            try {
                activity.startActivityForResult(task.result, REQUEST)
                reply(JavaOnlyMap())
            } catch (error: ActivityNotFoundException) {
                reply(error("unavailable", "This phone has no Google Play Games to open."))
            }
        }
    }

    companion object {
        const val NAME = "AngularLynxGames"
        private const val EVENT = "angularLynxGames"
        internal const val TAG = "AngularLynxGames"

        /**
         * Below the ones the activity's own launchers use, and those of the
         * wallet's sheets (WalletPassesTest checks it).
         */
        internal const val REQUEST = 0x6a3e

        private val NUMBERS = setOf(ReadableType.Int, ReadableType.Long, ReadableType.Number)

        internal fun isDebuggable(context: Context) =
            context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

        private fun ReadableMap?.text(name: String): String? =
            if (this != null && hasKey(name) && getType(name) == ReadableType.String) getString(name) else null

        private fun ReadableMap?.whole(name: String): Long? =
            if (this != null && hasKey(name) && getType(name) in NUMBERS) wholeNumber(getDouble(name)) else null

        private fun state() = JavaOnlyMap().apply {
            val players = GameSession.players
            putString("status", players.status)
            putInt("session", players.session)
            players.player?.let { player ->
                putMap(
                    "player",
                    JavaOnlyMap().apply {
                        putString("id", player.id)
                        putString("name", player.name)
                    },
                )
            }
        }

        private fun encode(score: LeaderboardScore?) = JavaOnlyMap().apply {
            if (score == null) return@apply
            putDouble("value", score.rawScore.toDouble())
            // Google ranks only the people who share what they play.
            if (score.rank != LeaderboardScore.LEADERBOARD_RANK_UNKNOWN.toLong()) {
                putDouble("rank", score.rank.toDouble())
            }
        }

        private fun error(code: String, message: String) = JavaOnlyMap().apply {
            putString("error", code)
            putString("message", message)
        }

        private fun signedOut() =
            error("signed-out", "Nobody is signed in to Google Play Games, or the player changed meanwhile.")

        private fun unknown(kind: String) = error("unknown-id", "angular.json's games has no such $kind.")

        private fun statusCode(exception: Exception?): Int? = (exception as? ApiException)?.statusCode

        /** The answer for a failed task, with the name Google gives its status. */
        private fun failure(exception: Exception?): JavaOnlyMap {
            val status = statusCode(exception)
            val name = status?.let { GamesClientStatusCodes.getStatusCodeString(it) }
            return error(gameErrorCode(status) ?: "failed", "Google Play Games failed: ${name ?: exception?.javaClass?.simpleName}.")
        }
    }
}

/**
 * Who's playing, for as long as the process lives: a reload and an activity
 * Android recreates make a new module, which finds the player here. Main
 * thread only.
 */
internal object GameSession {
    /**
     * How long Google gets to say who's playing at the start. It answers once
     * its own sign-in screen has closed, and a game must not wait for that.
     */
    private const val PATIENCE_MS = 10_000L

    val players = GamePlayers()

    /** What tells each page that the player changed. */
    val pages = mutableSetOf<() -> Unit>()

    private val main = Handler(Looper.getMainLooper())
    private var isStarted = false

    fun isAvailable(activity: Activity) =
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) == ConnectionResult.SUCCESS

    /** Asks Google who's playing, and calls [done] once [players] knows. */
    fun check(activity: Activity, done: () -> Unit = {}) {
        if (!isStarted) {
            isStarted = true
            main.postDelayed({ if (players.giveUp()) tell() }, PATIENCE_MS)
        }
        val question = players.ask()
        val hear = { status: String, player: GamePlayers.Player? ->
            if (players.hear(question, status, player)) tell()
            done()
        }
        if (!isAvailable(activity)) return hear(GamePlayers.UNAVAILABLE, null)
        PlayGames.getGamesSignInClient(activity).isAuthenticated.addOnCompleteListener { task ->
            if (!task.isSuccessful || !task.result.isAuthenticated) {
                if (players.status == GamePlayers.STARTING && GamesModule.isDebuggable(activity)) {
                    Log.w(
                        GamesModule.TAG,
                        "Google Play Games signed nobody in. If you expected it to, check that Play Console has " +
                            "this app's ID and signing certificate, that angular.json has its project ID, and that " +
                            "the account is one of the game's testers.",
                    )
                }
                return@addOnCompleteListener hear(GamePlayers.SIGNED_OUT, null)
            }
            PlayGames.getPlayersClient(activity).currentPlayer.addOnCompleteListener { read ->
                val player = if (read.isSuccessful) read.result else null
                if (player == null) {
                    hear(GamePlayers.SIGNED_OUT, null)
                } else {
                    hear(GamePlayers.SIGNED_IN, GamePlayers.Player(player.playerId, player.displayName))
                }
            }
        }
    }

    private fun tell() {
        for (page in pages.toList()) page()
    }
}

/**
 * What the shell knows about the player. A plain class, which the JVM tests
 * can make, where Google's clients need a phone.
 */
internal class GamePlayers {
    data class Player(val id: String, val name: String)

    var status = STARTING
        private set
    var player: Player? = null
        private set

    /**
     * Counts the changes of player. The runtime sends the number it knows with
     * each call, so a score meant for one player can't be sent as another's.
     */
    var session = 0
        private set

    private var asked = 0
    private var answered = 0

    /** Numbers a question, so its answer can't replace a later one's. */
    fun ask(): Int = ++asked

    /** Takes the answer to [question], and says whether it changed anything. */
    fun hear(question: Int, status: String, player: Player?): Boolean {
        if (question < answered) return false
        answered = question
        return become(status, player)
    }

    /** Takes nobody for an answer if none has come yet. */
    fun giveUp(): Boolean = status == STARTING && become(SIGNED_OUT, null)

    /**
     * Whether [session] is the player signed in now and, given Google's word
     * for who that is, whether it's the same person.
     */
    fun isCurrent(session: Long?, id: String? = player?.id): Boolean =
        player != null && session == this.session.toLong() && player?.id == id

    private fun become(status: String, player: Player?): Boolean {
        if (status == this.status && player == this.player) return false
        if (player?.id != this.player?.id) session += 1
        this.status = status
        this.player = player
        return true
    }

    companion object {
        const val STARTING = "starting"
        const val SIGNED_IN = "signed-in"
        const val SIGNED_OUT = "signed-out"
        const val UNAVAILABLE = "unavailable"
    }
}

/**
 * The app's names for its achievements and leaderboards, with the IDs they
 * have in Play Console: angular.json's `games`, which the generator writes
 * into the app's resources.
 */
private class GameCatalog(
    val achievements: Map<String, Achievement>,
    val leaderboards: Map<String, Leaderboard>,
) {
    class Achievement(val id: String, val steps: Int?)
    class Leaderboard(val id: String, val isTime: Boolean)

    companion object {
        fun read(context: Context): GameCatalog {
            val games = JSONObject(
                context.resources.openRawResource(R.raw.angular_lynx_games).bufferedReader().use { it.readText() },
            )
            return GameCatalog(
                games.getJSONObject("achievements").entries { entry ->
                    Achievement(entry.getString("id"), if (entry.has("steps")) entry.getInt("steps") else null)
                },
                games.getJSONObject("leaderboards").entries { entry ->
                    Leaderboard(entry.getString("id"), entry.getString("score") == "time")
                },
            )
        }

        private fun <T> JSONObject.entries(read: (JSONObject) -> T): Map<String, T> =
            keys().asSequence().associateWith { read(getJSONObject(it)) }
    }
}

/** The largest whole number JavaScript holds exactly, its `MAX_SAFE_INTEGER`. */
private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0

/** A whole number from 0, which JavaScript sends as a Double, or null. */
internal fun wholeNumber(value: Double): Long? =
    value.takeIf { it in 0.0..MAX_SAFE_INTEGER && it % 1.0 == 0.0 }?.toLong()

/** The code the runtime knows one of Google's status codes by. */
internal fun gameErrorCode(status: Int?): String? = when (status) {
    // Earned before, which is what the app wants.
    GamesClientStatusCodes.ACHIEVEMENT_UNLOCKED -> null
    GamesClientStatusCodes.SIGN_IN_REQUIRED -> "signed-out"
    GamesClientStatusCodes.ACHIEVEMENT_UNKNOWN -> "unknown-id"
    GamesClientStatusCodes.NETWORK_ERROR,
    GamesClientStatusCodes.TIMEOUT,
    GamesClientStatusCodes.NETWORK_ERROR_NO_DATA,
    GamesClientStatusCodes.NETWORK_ERROR_OPERATION_FAILED,
    -> "network"
    else -> "failed"
}
