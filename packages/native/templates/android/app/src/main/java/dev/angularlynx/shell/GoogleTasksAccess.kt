package dev.angularlynx.shell

import android.app.PendingIntent
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import com.google.android.gms.common.api.UnsupportedApiCallException
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import java.io.File
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** What Google says about the app reading the person's tasks, before anyone asks them. */
internal sealed interface TasksGrant {
    /** They allow it. Not a data class, whose toString() would print the token. */
    class Allowed(val token: String) : TasksGrant

    /**
     * Google has to ask them. [ask] shows its screen, waits until it closes,
     * and returns the access token, or null when they didn't allow it.
     */
    class NotAllowed(val ask: () -> String?) : TasksGrant
}

/** Where the access comes from: Play services, or a unit test's stand-in. */
internal interface GoogleAuthorization {
    /** Never asks the person. Throws a [RemindersFailure] when it can't tell. */
    fun grant(): TasksGrant

    /** Has the next [grant] get a new token in place of [token], which Google refused. */
    fun forget(token: String)
}

/**
 * Whether the app may read the person's Google Tasks, and the token it reads
 * them with.
 *
 * The person is asked by themselves only once, as iOS asks: after that the
 * reads throw their refusal, and only [request], which an app calls from a
 * button, asks again. Google can't tell somebody who refused, or took the
 * access back in their Google Account, from somebody nobody has asked. So
 * [file] keeps whether they were asked, and what they answered. It never keeps
 * the token: Play services does that.
 *
 * Every call blocks, so it's for a thread of the module's, and several can
 * call at once.
 */
internal class TasksAccess(private val google: GoogleAuthorization, private val file: File) {
    // Google's screen, while it's open: a call that needs it meanwhile waits
    // for the same answer rather than opening another.
    private var asking: FutureTask<String?>? = null

    /** Whether Google's screen is open. */
    val isAsking: Boolean get() = synchronized(TasksAccess) { asking != null }

    /** The runtime's `RemindersPermission`. Never asks. */
    fun permission(): String = try {
        settled { grant ->
            if (grant is TasksGrant.Allowed) {
                allowed = true
            } else if (allowed != null) {
                // They refused, or took it back.
                allowed = false
            }
        }
        lastAnswer()
    } catch (failure: RemindersFailure) {
        // Without a connection, say, the last answer still stands.
        if (failure.code == RemindersFailure.UNAVAILABLE) UNSUPPORTED else lastAnswer()
    }

    /** Asks the person if the app has no access, also after a refusal. */
    fun request(): String = try {
        token(again = true)
        lastAnswer()
    } catch (failure: RemindersFailure) {
        if (failure.code != RemindersFailure.UNAVAILABLE) throw failure
        UNSUPPORTED
    }

    /** The token to read with. Asks the person the first time alone. */
    fun token(): String = token(again = false) ?: throw RemindersFailure.refused()

    fun forget(token: String) = google.forget(token)

    /** The access turned out not to cover the tasks. */
    fun refused() {
        allowed = false
    }

    /**
     * Has [act] note what Google says now, or act on it. Google is asked again
     * when the person answered meanwhile: what it said may be from before
     * that, and would pass for them taking back what they just allowed. No
     * answer comes during [act] either, which has the lock, so it mustn't
     * wait for one.
     */
    private inline fun <T> settled(act: (TasksGrant) -> T): T {
        while (true) {
            val before = synchronized(TasksAccess) { closed }
            val grant = google.grant()
            synchronized(TasksAccess) {
                if (grant is TasksGrant.Allowed || closed == before) return act(grant)
            }
        }
    }

    /** The token, or null when they refused. Asks somebody who has refused only [again]. */
    private fun token(again: Boolean): String? {
        var isMine = false
        val screen = settled { grant ->
            when (grant) {
                is TasksGrant.Allowed -> {
                    allowed = true
                    return grant.token
                }
                is TasksGrant.NotAllowed -> asking ?: run {
                    if (!again && allowed != null) {
                        allowed = false
                        return null
                    }
                    isMine = true
                    screenFor(grant).also { asking = it }
                }
            }
        }
        if (isMine) screen.run()
        return try {
            screen.get()
        } catch (failed: ExecutionException) {
            throw failed.cause ?: failed
        }
    }

    /** Google's screen. It closes, and their answer is noted, in one step for the other calls. */
    private fun screenFor(grant: TasksGrant.NotAllowed) = FutureTask {
        // Stays null when the screen didn't open, which is no answer.
        var answer: Boolean? = null
        try {
            grant.ask().also { answer = it != null }
        } finally {
            synchronized(TasksAccess) {
                answer?.let { allowed = it }
                asking = null
                closed++
            }
        }
    }

    private fun lastAnswer(): String = when (allowed) {
        true -> "granted"
        false -> "denied"
        null -> "undetermined"
    }

    /** What the person last answered, or null when nobody has asked them. */
    private var allowed: Boolean?
        get() = synchronized(TasksAccess) {
            unwritten[file] ?: try {
                when (file.readText()) {
                    ALLOWED -> true
                    REFUSED -> false
                    else -> null
                }
            } catch (_: IOException) {
                null
            }
        }
        set(value) = synchronized(TasksAccess) {
            try {
                file.writeText(if (value == true) ALLOWED else REFUSED)
                unwritten.remove(file)
            } catch (_: IOException) {
                unwritten[file] = value == true
            }
        }

    /**
     * The lock for what the calls note and act on. One for the whole app, as
     * the file is: a background refresh has a page of its own, with its own
     * instance, and goes on when the person opens the app meanwhile.
     */
    companion object {
        private const val UNSUPPORTED = "unsupported"
        private const val ALLOWED = "allowed"
        private const val REFUSED = "refused"

        // How many times Google's screen has closed, which says whether it did
        // while Google was being asked.
        private var closed = 0

        // The answers a full phone couldn't write, by the file they're for.
        // They last until the app ends, and the person is asked again another
        // time.
        private val unwritten = HashMap<File, Boolean>()
    }
}

/**
 * Play services' half of [TasksAccess]: Google's Authorization API, which lets
 * the person choose an account and allow the app to see their tasks. It has
 * nothing to do with signing in to the app (GoogleSignInModule), though Google
 * offers the account they signed in with first.
 *
 * Google finds the app by its package name and signing certificate, as the
 * Android OAuth client in its developer's Google Cloud project lists them, so
 * there's no client ID here.
 */
internal class PlayServicesAuthorization(
    private val context: Context,
    // None in a page without an activity (BackgroundRefresh), which can't ask.
    private val consent: GoogleConsent?,
) : GoogleAuthorization {
    private val client = Identity.getAuthorizationClient(context)
    private val main = Handler(Looper.getMainLooper())

    override fun grant(): TasksGrant {
        val playServices = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
        if (playServices != ConnectionResult.SUCCESS) {
            throw RemindersFailure(
                RemindersFailure.UNAVAILABLE,
                "Google Tasks needs Google Play services, which this phone doesn't have, or has turned off or out of date.",
            )
        }
        val request = AuthorizationRequest.builder()
            .setRequestedScopes(listOf(Scope(READ_TASKS)))
            // Google otherwise adds whatever else the person has allowed the
            // app, and this token has no use for more than their tasks.
            .setOptOutIncludingGrantedScopes(true)
            .build()
        val result = finish(client.authorize(request))
        val screen = result.pendingIntent
        return if (result.hasResolution() && screen != null) {
            TasksGrant.NotAllowed { ask(screen) }
        } else {
            TasksGrant.Allowed(token(result))
        }
    }

    override fun forget(token: String) {
        finish(client.clearToken(ClearTokenRequest.builder().setToken(token).build()))
    }

    private fun ask(screen: PendingIntent): String? {
        if (consent == null) {
            throw RemindersFailure(
                RemindersFailure.FAILED,
                "Google has to ask the person, and the app is in the background, where it can't.",
            )
        }
        val closed = CompletableFuture<ActivityResult>()
        main.post {
            try {
                consent.show(screen) { closed.complete(it) }
            } catch (error: IllegalStateException) {
                // The activity is going, and its launcher with it.
                closed.completeExceptionally(error)
            }
        }
        val answer = try {
            // However long the person takes. The module's destroy()
            // interrupts it.
            closed.get()
        } catch (_: ExecutionException) {
            throw RemindersFailure(RemindersFailure.FAILED, "The app closed before Google could ask the person.")
        }
        // They closed the screen.
        val data = answer.data ?: return null
        if (data.hasExtra(StartIntentSenderForResult.EXTRA_SEND_INTENT_EXCEPTION)) {
            throw RemindersFailure(RemindersFailure.FAILED, "Google's screen didn't open.")
        }
        return try {
            val result = client.getAuthorizationResultFromIntent(data)
            // The person can go on without what the app asked for.
            if (READ_TASKS in result.grantedScopes) token(result) else null
        } catch (error: ApiException) {
            if (error.statusCode == CommonStatusCodes.CANCELED) null else throw playServicesFailure(error, context.packageName)
        }
    }

    private fun token(result: AuthorizationResult): String =
        result.accessToken
            ?: throw RemindersFailure(RemindersFailure.FAILED, "Google gave the app no access to the tasks, and didn't say why.")

    private fun <T> finish(task: Task<T>): T = try {
        Tasks.await(task, TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (error: ExecutionException) {
        throw playServicesFailure(error.cause, context.packageName)
    } catch (_: TimeoutException) {
        throw RemindersFailure(RemindersFailure.NETWORK, "Google took too long to answer.")
    }

    private companion object {
        /** To see the person's tasks, and no more. */
        const val READ_TASKS = "https://www.googleapis.com/auth/tasks.readonly"
        const val TIMEOUT_SECONDS = 30L
    }
}

/** What [error] from Play services means for [app], a package name. */
internal fun playServicesFailure(error: Throwable?, app: String): RemindersFailure {
    // Not an ApiException: Play services is there, and older than the call.
    // Asking whether it's available doesn't tell, since that looks only for
    // the oldest version the library can talk to at all.
    if (error is UnsupportedApiCallException) {
        return RemindersFailure(
            RemindersFailure.UNAVAILABLE,
            "Google Tasks needs a newer version of Google Play services than this phone has.",
        )
    }
    if (error !is ApiException) {
        return RemindersFailure(RemindersFailure.FAILED, "Google Play services failed: ${error?.javaClass?.simpleName}")
    }
    val code = error.statusCode
    val name = "${CommonStatusCodes.getStatusCodeString(code)} ($code)"
    return when (code) {
        CommonStatusCodes.NETWORK_ERROR, CommonStatusCodes.TIMEOUT ->
            RemindersFailure(RemindersFailure.NETWORK, "Google couldn't be reached. Is the phone online?")
        CommonStatusCodes.API_NOT_CONNECTED ->
            RemindersFailure(RemindersFailure.UNAVAILABLE, "Google Play services on this phone can't give access to Google Tasks: $name")
        CommonStatusCodes.DEVELOPER_ERROR -> RemindersFailure(
            RemindersFailure.FAILED,
            "Google doesn't know this app: $name. Its Google Cloud project needs an Android OAuth client with this app's package name, $app, and the SHA-1 of the certificate this build is signed with.",
        )
        else -> RemindersFailure(RemindersFailure.FAILED, "Google Play services refused: $name")
    }
}

/**
 * Google's screen over [activity], which MainActivity makes as it's created:
 * an activity can't register for a result later. It belongs to the main
 * thread.
 */
internal class GoogleConsent(val activity: ComponentActivity) {
    private var closed: ((ActivityResult) -> Unit)? = null

    private val launcher = activity.registerForActivityResult(StartIntentSenderForResult()) { result ->
        // Nobody is waiting when Android made the activity again meanwhile:
        // the page that asked went with the old one.
        val done = closed
        closed = null
        done?.invoke(result)
    }

    /**
     * Opens [screen], and calls [done] once with how it closed. TasksAccess
     * has one open at a time. Throws an IllegalStateException once the
     * activity is going.
     */
    fun show(screen: PendingIntent, done: (ActivityResult) -> Unit) {
        launcher.launch(IntentSenderRequest.Builder(screen.intentSender).build())
        closed = done
    }
}
