package com.example.cook

import android.content.Context
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import org.json.JSONArray
import org.json.JSONObject

/** Asks the phone app, whose onRequest() answers. */
class Search(context: Context) {
    private val capabilities = Wearable.getCapabilityClient(context)
    private val messages = Wearable.getMessageClient(context)

    /**
     * Calls [found] with null when there's no answer, such as when the app
     * isn't open on the phone.
     */
    fun search(text: String, found: (JSONArray?) -> Unit) {
        val json = JSONObject().put("search", text).toString()
        capabilities.getCapability("angular_lynx_phone", CapabilityClient.FILTER_REACHABLE)
            .onSuccessTask { phones ->
                // Without a phone this throws, which fails the task.
                val phone = phones.nodes.first()
                messages.sendRequest(phone.id, "/angular-lynx/watch/request", json.toByteArray())
            }
            .addOnCompleteListener { answer ->
                // Without `json`, `error` says why: not-open, no-answer or
                // failed.
                found(if (answer.isSuccessful) JSONObject(String(answer.result)).optJSONArray("json") else null)
            }
    }
}
