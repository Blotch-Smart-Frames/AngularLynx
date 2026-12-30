package com.example.cook

import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import java.util.UUID
import org.json.JSONException
import org.json.JSONObject

/** Talks to the phone app, which uses LynxWatchApp. */
class CookActivity : ComponentActivity(), DataClient.OnDataChangedListener {
    private val data by lazy { Wearable.getDataClient(this) }
    private var recipe by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val name = recipe
                    if (name == null) {
                        Text("Open a recipe on your phone")
                    } else {
                        Button(onClick = { done(name) }) { Text("$name is done") }
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        data.addListener(this)
        // What the phone set while this app was closed.
        data.getDataItems(STATE).addOnSuccessListener { items ->
            items.forEach(::show)
            items.release()
        }
    }

    override fun onPause() {
        data.removeListener(this)
        super.onPause()
    }

    override fun onDataChanged(events: DataEventBuffer) {
        events.filter { it.type == DataEvent.TYPE_CHANGED }.forEach { show(it.dataItem) }
    }

    /**
     * Shows what the phone gave setState(), and ignores what isn't a recipe: a
     * newer version of the phone app may send something else.
     */
    private fun show(item: DataItem) {
        if (item.uri.path != STATE.path) return
        recipe = try {
            JSONObject(String(item.data ?: return)).getString("name")
        } catch (_: JSONException) {
            return
        }
    }

    /** Reaches the app's onMessage(), also when the phone is out of reach now. */
    private fun done(name: String) {
        // It starts with the time in milliseconds, which puts messages in order.
        val id = "${System.currentTimeMillis()}-${UUID.randomUUID()}"
        val json = JSONObject().put("name", name).toString()
        data.putDataItem(
            PutDataRequest.create("/angular-lynx/watch/queue/$id")
                .setData(json.toByteArray())
                // Or Android may hold it for up to half an hour.
                .setUrgent(),
        )
    }

    private companion object {
        val STATE: Uri = Uri.parse("wear://*/angular-lynx/phone/state")
    }
}
