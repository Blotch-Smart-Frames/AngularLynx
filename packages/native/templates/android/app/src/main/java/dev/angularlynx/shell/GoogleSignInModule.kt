package dev.angularlynx.shell

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.react.bridge.ReadableMap
import java.util.concurrent.Executor
import org.json.JSONException
import org.json.JSONObject

/**
 * The native module behind the runtime's `LynxGoogleSignIn`, which calls it as
 * `NativeModules.AngularLynxGoogleSignIn` (from the background thread, where
 * NativeModules lives). MainActivity registers it with itself as the param:
 * Credential Manager shows Google's account chooser over it.
 *
 * `signIn` asks Credential Manager for a Sign in with Google credential
 * (`GetSignInWithGoogleOption`), the flow Google gives a sign-in button: a
 * dialog of the phone's Google accounts, which also lets the person add one.
 * It asks for an ID token issued for the web client in
 * `R.string.google_sign_in_web_client_id`, which Google checks against the
 * Android OAuth client made for the app's package and signing certificate's
 * SHA-1 in the same Google Cloud project. It calls back once with the
 * account's ID (the token's `sub`), the ID token, the email and the name,
 * or `{ error, message }`, where `error` is `canceled` or `failed`.
 * `signOut` clears Credential Manager's state, so the next sign-in asks
 * again, and `available` says the module is there.
 *
 * The generator writes the web client's ID from angular.json's
 * `googleSignIn`, and leaves this file, the lines in MainActivity that
 * register it, the resource and Credential Manager's libraries out of an app
 * without it.
 */
class GoogleSignInModule(context: Context, param: Any?) : LynxModule(context, param) {
    private val activity = param as Activity
    private val main = Handler(Looper.getMainLooper())

    /** Runs Credential Manager's callbacks on the main thread, as the rest. */
    private val onMain = Executor { main.post(it) }

    /**
     * Whether a sign-in is open, read and written on the main thread only.
     * Credential Manager shows one chooser at a time, and a second request
     * would fail with an error the person never caused.
     */
    private var signingIn = false

    /** Calls back `{ available: true }`: an app with the module has the client. */
    @LynxMethod
    fun available(callback: Callback) {
        callback.invoke(JavaOnlyMap.from(mapOf("available" to true)))
    }

    /**
     * Shows Google's account chooser with `request`'s `nonce`, which Google
     * puts in the ID token, and calls back once with the account.
     */
    @LynxMethod
    fun signIn(request: ReadableMap, callback: Callback) {
        val nonce = request.getString("nonce", "").ifEmpty { null }
        // Lynx calls modules off the main thread, and the chooser is UI.
        main.post {
            if (signingIn) {
                callback.invoke(failed("A sign-in is already open."))
                return@post
            }
            if (activity.isFinishing) {
                callback.invoke(failed("The app has no screen to sign in over."))
                return@post
            }
            val option = GetSignInWithGoogleOption.Builder(
                activity.getString(R.string.google_sign_in_web_client_id),
            ).apply { if (nonce != null) setNonce(nonce) }.build()
            val credentialRequest = GetCredentialRequest.Builder().addCredentialOption(option).build()
            signingIn = true
            try {
                CredentialManager.create(activity).getCredentialAsync(
                    activity,
                    credentialRequest,
                    null,
                    onMain,
                    object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                        override fun onResult(result: GetCredentialResponse) {
                            signingIn = false
                            callback.invoke(answer(result))
                        }

                        override fun onError(e: GetCredentialException) {
                            signingIn = false
                            callback.invoke(error(e))
                        }
                    },
                )
            } catch (error: RuntimeException) {
                signingIn = false
                callback.invoke(failed("Google sign-in failed: ${error.message}"))
            }
        }
    }

    private fun answer(response: GetCredentialResponse): JavaOnlyMap {
        val credential = response.credential
        if (credential !is CustomCredential ||
            credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
        ) {
            return failed("Credential Manager gave no Google ID token.")
        }
        val google = try {
            GoogleIdTokenCredential.createFrom(credential.data)
        } catch (error: GoogleIdTokenParsingException) {
            return failed("Google's credential couldn't be read: ${error.message}")
        }
        // The account's ID is the token's sub, which iOS's SDK gives as the
        // user's ID. The credential's own id is the email.
        val answer = mutableMapOf<String, Any>(
            "idToken" to google.idToken,
            "email" to google.id,
        )
        subject(google.idToken)?.let { answer["user"] = it }
        google.displayName?.let { answer["name"] = it }
        google.givenName?.let { answer["givenName"] = it }
        google.familyName?.let { answer["familyName"] = it }
        google.profilePictureUri?.let { answer["photoUrl"] = it.toString() }
        return JavaOnlyMap.from(answer)
    }

    private fun error(e: GetCredentialException): JavaOnlyMap = when (e) {
        // The person closed the chooser.
        is GetCredentialCancellationException ->
            JavaOnlyMap.from(mapOf("error" to "canceled", "message" to "The sign-in was canceled."))
        // No Google account Credential Manager can offer, as on a phone
        // without Google Play services.
        is NoCredentialException -> failed("No Google account to sign in with: ${e.message}")
        // The type goes in the message, so the app's logs can tell a client
        // Google doesn't know (a web client ID from another project, or an
        // Android client without this signing certificate's SHA-1) from the
        // rest.
        else -> failed("Google sign-in failed: ${e.type}: ${e.message}")
    }

    /**
     * Forgets the signed-in account, so the next sign-in asks which account to
     * use, and calls back `{}`. It doesn't revoke the app's access, which the
     * person does in their Google Account.
     */
    @LynxMethod
    fun signOut(callback: Callback) {
        main.post {
            try {
                CredentialManager.create(activity).clearCredentialStateAsync(
                    ClearCredentialStateRequest(),
                    null,
                    onMain,
                    object : CredentialManagerCallback<Void?, ClearCredentialException> {
                        override fun onResult(result: Void?) {
                            callback.invoke(JavaOnlyMap())
                        }

                        override fun onError(e: ClearCredentialException) {
                            callback.invoke(failed("Google sign-out failed: ${e.message}"))
                        }
                    },
                )
            } catch (error: RuntimeException) {
                callback.invoke(failed("Google sign-out failed: ${error.message}"))
            }
        }
    }

    private fun failed(message: String?) =
        JavaOnlyMap.from(mapOf("error" to "failed", "message" to (message ?: "Google sign-in failed.")))

    companion object {
        const val NAME = "AngularLynxGoogleSignIn"

        /** The `sub` claim of [idToken], a JWT, or null if it has none. */
        private fun subject(idToken: String): String? = try {
            val payload = idToken.split('.').getOrNull(1) ?: return null
            val json = String(
                Base64.decode(payload, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP),
                Charsets.UTF_8,
            )
            JSONObject(json).optString("sub").ifEmpty { null }
        } catch (error: IllegalArgumentException) {
            null
        } catch (error: JSONException) {
            null
        }
    }
}
