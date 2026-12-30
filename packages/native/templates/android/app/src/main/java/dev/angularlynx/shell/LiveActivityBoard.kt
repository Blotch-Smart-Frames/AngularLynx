package dev.angularlynx.shell

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One live activity, with the JSON the runtime last gave it to show. */
internal data class LiveActivity(
    val id: String,
    val kind: String,
    val route: String?,
    val startedAt: Long,
    val content: String,
)

/** What one shows. */
internal data class LiveActivityContent(
    val title: String,
    val text: String?,
    val shortText: String?,
    /** From 0 to 1. */
    val progress: Double?,
    /** In milliseconds since 1970. */
    val endsAt: Long?,
) {
    companion object {
        /** Reads what the runtime made, whose `values` are for iOS alone. */
        fun read(json: String): LiveActivityContent {
            val fields = JSONObject(json)
            return LiveActivityContent(
                title = fields.getString("title"),
                text = if (fields.has("text")) fields.getString("text") else null,
                shortText = if (fields.has("shortText")) fields.getString("shortText") else null,
                progress = if (fields.has("progress")) fields.getDouble("progress") else null,
                endsAt = if (fields.has("endsAt")) fields.getLong("endsAt") else null,
            )
        }
    }
}

/** One that went without the app ending it. */
internal data class GoneActivity(val id: String, val kind: String, val route: String?, val reason: String)

/** The phone's notifications, as [LiveActivityBoard] needs them. */
internal interface ActivityShade {
    /** Shows [activity], or changes it, for [timeout] milliseconds at most. */
    fun show(activity: LiveActivity, timeout: Long)

    /** Shows what [activity] ended with, which the person can swipe away. */
    fun showEnded(activity: LiveActivity, timeout: Long)

    fun remove(id: String)

    /** The IDs of those the person can see. */
    fun shown(): Set<String>
}

/**
 * The app's live activities, as the module and the receiver of a dismissal
 * change them. Android has nothing like iOS's list of them: it knows only the
 * notifications that are there. So this keeps the activities the app started,
 * also for the next time it runs, and works out from the notifications which
 * went without it.
 *
 * Everything here is on one thread.
 *
 * @param now the time, which goes on while the phone is off.
 * @param uptime a clock nobody sets, for how long ago something was.
 * @param later calls back after so many milliseconds, if the app still runs.
 * @param changed tells the app that one went.
 */
internal class LiveActivityBoard(
    private val shade: ActivityShade,
    saved: String?,
    private val save: (String) -> Unit,
    private val now: () -> Long,
    private val uptime: () -> Long,
    private val later: (Long, () -> Unit) -> Unit,
    private val changed: () -> Unit,
) {
    /** The oldest first. */
    private val activities = LinkedHashMap<String, LiveActivity>()
    private val gone = ArrayDeque<GoneActivity>()

    /** When each was last posted, since the app was started. */
    private val posted = HashMap<String, Long>()

    /** Those with a change that waits for its turn. */
    private val waiting = HashSet<String>()

    /** Since when a notification has been found missing. */
    private val missing = HashMap<String, Long>()

    init {
        read(saved)
    }

    fun start(activity: LiveActivity) {
        activities[activity.id] = activity
        keep()
        post(activity)
    }

    /** Returns whether the activity is still there. */
    fun update(id: String, content: String): Boolean {
        val activity = running().find { it.id == id }?.copy(content = content) ?: return false
        activities[id] = activity
        keep()
        val wait = (posted[id] ?: return post(activity)) + PACE_MS - uptime()
        if (wait <= 0) return post(activity)
        // Android drops changes that come too fast, and could drop the last.
        // The one that waits shows whatever is newest by then.
        if (waiting.add(id)) {
            later(wait) {
                if (waiting.remove(id)) activities[id]?.takeIf { id !in missing }?.let(::post)
            }
        }
        return true
    }

    /** Ends one, and leaves [content] or what it shows for [stay] milliseconds. */
    fun end(id: String, content: String?, stay: Long) {
        val isShown = running().any { it.id == id }
        val activity = forget(id) ?: return
        keep()
        when {
            // The person dismissed it, so it doesn't come back.
            !isShown -> Unit
            stay <= 0 -> shade.remove(id)
            else -> shade.showEnded(activity.copy(content = content ?: activity.content), stay)
        }
    }

    /** Those the person can see, the oldest first. */
    fun running(): List<LiveActivity> {
        check()
        return activities.values.filter { it.id !in missing }
    }

    fun takeGone(): List<GoneActivity> {
        check()
        val taken = gone.toList()
        gone.clear()
        if (taken.isNotEmpty()) keep()
        return taken
    }

    /**
     * Android says that a notification went: the person swiped it away, or its
     * time was up, which Android tells the same way.
     */
    fun removed(id: String) {
        val activity = activities[id] ?: return
        // A change that was on its way may have brought it back.
        shade.remove(id)
        went(id, if (isOver(activity, SLACK_MS)) ENDED else DISMISSED)
    }

    /**
     * Finds the activities whose notifications aren't there. Android takes them
     * away without a word when the phone restarts, or when the person stops
     * the app in Settings.
     */
    private fun check() {
        val shown = shade.shown()
        for (activity in activities.values.toList()) {
            val id = activity.id
            if (isOver(activity)) {
                // Android 7 has no time limit for a notification.
                shade.remove(id)
                went(id, ENDED)
                continue
            }
            // Android may not list one yet that was only just posted.
            if (id in shown || uptime() - (posted[id] ?: Long.MIN_VALUE / 2) < SETTLE_MS) {
                missing.remove(id)
                continue
            }
            val since = missing[id]
            if (since == null) {
                // A dismissal may still be on its way to `removed`: Android
                // holds broadcasts back from an app that isn't in use.
                missing[id] = uptime()
                later(SETTLE_MS) { check() }
            } else if (uptime() - since >= SETTLE_MS) {
                went(id, ENDED)
            }
        }
    }

    private fun isOver(activity: LiveActivity, slack: Long = 0) = now() - activity.startedAt >= LONGEST_MS - slack

    private fun went(id: String, reason: String) {
        val activity = forget(id) ?: return
        gone.addLast(GoneActivity(id, activity.kind, activity.route, reason))
        // For an app that never asks.
        while (gone.size > MOST_GONE) gone.removeFirst()
        keep()
        changed()
    }

    private fun forget(id: String): LiveActivity? {
        posted.remove(id)
        waiting.remove(id)
        missing.remove(id)
        return activities.remove(id)
    }

    private fun post(activity: LiveActivity): Boolean {
        posted[activity.id] = uptime()
        shade.show(activity, (LONGEST_MS - (now() - activity.startedAt)).coerceIn(1, LONGEST_MS))
        // Android's countdown goes on below zero, until it's drawn without one.
        val left = LiveActivityContent.read(activity.content).endsAt?.minus(now()) ?: 0
        if (left > 0) later(left) { if (activity in running()) post(activity) }
        return true
    }

    private fun keep() {
        save(
            JSONObject()
                .put(
                    "activities",
                    JSONArray(
                        activities.values.map {
                            JSONObject()
                                .put("id", it.id)
                                .put("kind", it.kind)
                                .putOpt("route", it.route)
                                .put("startedAt", it.startedAt)
                                .put("content", it.content)
                        },
                    ),
                )
                .put(
                    "gone",
                    JSONArray(
                        gone.map {
                            JSONObject()
                                .put("id", it.id)
                                .put("kind", it.kind)
                                .putOpt("route", it.route)
                                .put("reason", it.reason)
                        },
                    ),
                )
                .toString(),
        )
    }

    /** What another version of the app saved may be something else. */
    private fun read(saved: String?) {
        if (saved == null) return
        try {
            val all = JSONObject(saved)
            for (item in all.getJSONArray("activities").objects()) {
                val id = item.getString("id")
                activities[id] = LiveActivity(
                    id,
                    item.getString("kind"),
                    item.route(),
                    item.getLong("startedAt"),
                    item.getString("content"),
                )
            }
            for (item in all.getJSONArray("gone").objects()) {
                gone.addLast(
                    GoneActivity(item.getString("id"), item.getString("kind"), item.route(), item.getString("reason")),
                )
            }
        } catch (_: JSONException) {
            activities.clear()
            gone.clear()
        }
    }

    private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)

    private fun JSONObject.route(): String? = if (has("route")) getString("route") else null

    companion object {
        /** As long as iOS shows one, so a forgotten one doesn't stay for days. */
        const val LONGEST_MS = 8 * 60 * 60_000L

        /** As long as iOS leaves one that has ended. */
        const val LONGEST_ENDED_MS = 4 * 60 * 60_000L

        /** How often one may change. */
        const val PACE_MS = 1_000L

        /** How long Android may take to say what happened to a notification. */
        const val SETTLE_MS = 3_000L

        /** How far Android's timer may be from this clock. */
        private const val SLACK_MS = 60_000L
        private const val MOST_GONE = 50
        private const val DISMISSED = "dismissed"
        private const val ENDED = "ended"
    }
}
