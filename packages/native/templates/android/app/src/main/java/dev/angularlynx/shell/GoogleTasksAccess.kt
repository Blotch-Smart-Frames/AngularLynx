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

    // How many times the screen has closed, which says whether it did while
    // Google was being asked.
    @Volatile private var closed = 0

    /** Whether Google's screen is open. */
    val isAsking: Boolean get() = synchronized(this) { asking != null }

    /** The runtime's `RemindersPermission`. Never asks. */
    fun permission(): String = try {
        if (grant() is TasksGrant.Allowed) {
            allowed = true
        } else if (allowed != null) {
            // They refused, or took it back.
            allowed = false
        }
        lastAnswer()
    } catch (failure: RemindersFailure) {
        // Without a connection, say, the last answer still stands.
        if (failure.code == RemindersFailure.UNAVAILABLE) UNSUPPORTED else lastAnswer()
    }

    /** Asks the person if the app has no access, also after a refusal. */
    fun request(): String = try {
        when (val grant = grant()) {
            is TasksGrant.Allowed -> allowed = true
            is TasksGrant.NotAllowed -> ask(grant, again = true)
        }
        lastAnswer()
    } catch (failure: RemindersFailure) {
        if (failure.code != RemindersFailure.UNAVAILABLE) throw failure
        UNSUPPORTED
    }

    /** The token to read with. Asks the person the first time alone. */
    fun token(): String = when (val grant = grant()) {
        is TasksGrant.Allowed -> {
            allowed = true
            grant.token
        }
        is TasksGrant.NotAllowed -> ask(grant, again = false) ?: throw RemindersFailure.refused()
    }

    fun forget(token: String) = google.forget(token)

    /** The access turned out not to cover the tasks. */
    fun refused() {
        allowed = false
    }

    /**
     * What Google says now. It says it again when the person answered
     * meanwhile: what it said may be from before that, and would pass for them
     * taking back what they just allowed.
     */
    private fun grant(): TasksGrant {
        while (true) {
            val before = closed
            val grant = google.grant()
            if (grant is TasksGrant.Allowed || closed == before) return grant
        }
    }

    private fun ask(grant: TasksGrant.NotAllowed, again: Boolean): String? {
        val mine = FutureTask {
            grant.ask().also { allowed = it != null }
        }
        val open = synchronized(this) {
            asking ?: run {
                if (!again && allowed != null) {
                    allowed = false
                    return null
                }
                asking = mine
                mine
            }
        }
        if (open === mine) {
            try {
                mine.run()
            } finally {
                synchronized(this) {
                    asking = null
                    closed++
                }
            }
        }
        return try {
            open.get()
        } catch (failed: ExecutionException) {
            throw failed.cause ?: failed
        }
    }

    private fun lastAnswer(): String = when (allowed) {
        true -> "granted"
        false -> "denied"
        null -> "undetermined"
    }

    /** What the person last answered, or null when nobody has asked them. */
    private var allowed: Boolean?
        get() = try {
            when (file.readText()) {
                ALLOWED -> true
                REFUSED -> false
                else -> null
            }
        } catch (_: IOException) {
            null
        }
        set(value) {
            try {
                file.writeText(if (value == true) ALLOWED else REFUSED)
            } catch (_: IOException) {
                // A full phone: the person is asked again another time.
            }
        }

    private companion object {
        const val UNSUPPORTED = "unsupported"
        const val ALLOWED = "allowed"
        const val REFUSED = "refused"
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
