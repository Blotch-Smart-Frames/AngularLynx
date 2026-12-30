package com.example.cook

import android.content.Context
import android.net.Uri
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.Wearable

/** Gets what the phone app gave send(). Each message waits until it's deleted. */
class Timers(context: Context) {
    private val data = Wearable.getDataClient(context)
    private val nodes = Wearable.getNodeClient(context)
    private val saved = context.getSharedPreferences("timers", Context.MODE_PRIVATE)

    /** Call it in onResume() and in onDataChanged(). */
    fun read() {
        nodes.localNode.addOnSuccessListener { watch ->
            // Another watch's messages are here too, under its own id.
            val queue = Uri.parse("wear://*/angular-lynx/phone/queue/${watch.id}/")
            data.getDataItems(queue, DataClient.FILTER_PREFIX).addOnSuccessListener { items ->
                for (item in items) {
                    // Under its id, so a message that comes twice is still one
                    // timer.
                    val isSaved = saved.edit()
                        .putString(item.uri.lastPathSegment, String(item.data ?: ByteArray(0)))
                        .commit()
                    // Nothing else deletes it, and it would come again.
                    if (isSaved) data.deleteDataItems(item.uri)
                }
                items.release()
            }
        }
    }
}
