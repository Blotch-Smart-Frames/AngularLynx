package dev.angularlynx.shell

import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * Why the phone couldn't read or keep the values. [code] is one of the
 * runtime's `SyncedStorageErrorCode`s, and the message is for the app's
 * developer.
 */
internal class SyncedValuesFailure(val code: String, override val message: String) : Exception(message) {
    companion object {
        const val FAILED = "failed"

        /** A newer version of the app wrote it. */
        const val UNREADABLE = "unreadable"
    }
}

/**
 * What's kept under one key: a JSON text that the runtime writes, as
 * `{ version, changed, value }`, with when it changed in milliseconds since
 * 1970. One without a `value` says that the app removed the key, so a phone
 * that still has the value knows to remove it too.
 *
 * The shell keeps the text as it came, and reads only what [newest] needs.
 */
internal object SyncedEntry {
    private const val VERSION = 1

    /** The largest whole number JavaScript counts exactly up to. */
    private const val LAST_MOMENT = 9_007_199_254_740_991

    private class Read(val changed: Long, val hasValue: Boolean)

    /**
     * Which of two texts under one key to keep: the one that changed last. A
     * text that can't be read is from a newer version of the app, or damaged,
     * and neither replaces another nor is replaced.
     *
     * Every phone must choose the same one, whichever it had first, or they
     * would never agree. So two that changed in the same millisecond have an
     * order too, in which a value comes before its removal.
     *
     * The runtime's `newest()` chooses for iOS, where iCloud holds the values.
     * Both are tested with the same cases.
     */
    fun newest(ours: String, theirs: String): String {
        val our = read(ours) ?: return ours
        val their = read(theirs) ?: return ours
        val isTheirs = when {
            our.changed != their.changed -> their.changed > our.changed
            our.hasValue != their.hasValue -> their.hasValue
            else -> theirs > ours
        }
        return if (isTheirs) theirs else ours
    }

    private fun read(text: String): Read? {
        val entry = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return null
        }
        val changed = when (val changed = entry.opt("changed")) {
            is Int -> changed.toLong()
            is Long -> changed
            else -> return null
        }
        if (entry.opt("version") != VERSION || changed !in 0..LAST_MOMENT) return null
        return Read(changed, entry.has("value"))
    }
}

/**
 * The entries of one file in the person's Google Drive, which holds all that
 * one installation of the app knows.
 */
internal object SyncedFile {
    private const val VERSION = 1

    /** A newer version of the app wrote the file. */
    class Newer : Exception()

    fun write(entries: Map<String, String>): String =
        JSONObject().put("version", VERSION).put("entries", JSONObject(entries)).toString()

    /** Null for a damaged file. Throws [Newer]. */
    fun read(text: String): Map<String, String>? {
        val file = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return null
        }
        val version = file.opt("version") as? Int ?: return null
        if (version > VERSION) throw Newer()
        return file.optJSONObject("entries")?.texts()
    }
}

/** The texts in an object, or null when something else is among them. */
private fun JSONObject.texts(): Map<String, String>? {
    val texts = LinkedHashMap<String, String>()
    for (key in keys()) texts[key] = opt(key) as? String ?: return null
    return texts
}

/**
 * The values of the person's that this phone keeps, in [file]. They're here
 * first, and Google Drive has a copy ([DriveSync]).
 *
 * There's one for the whole app, which [of] gives: a background refresh has a
 * page of its own, which goes on when the person opens the app meanwhile, and
 * each page writes the whole file. Each write replaces the file in one step,
 * so an app that ends in the middle keeps the one before.
 *
 * Each Google account has a copy of its own, so what two people keep never
 * mixes. What the app saves before it has an account joins the first.
 */
internal class SyncedValues(private val file: File) {
    /** What the phone keeps for one account, or for none. */
    private data class Copy(
        val entries: Map<String, String> = emptyMap(),
        /** Whether Google Drive doesn't have all of [entries] yet. */
        val isPending: Boolean = false,
        /** The checksum each file in Google Drive had when [entries] took it in, by its id. */
        val seen: Map<String, String> = emptyMap(),
    )

    private data class State(
        /** Names this installation's file in Google Drive. */
        val installation: String,
        val account: String? = null,
        val copies: Map<String?, Copy> = emptyMap(),
    ) {
        fun copyOf(account: String?): Copy = copies[account] ?: Copy()

        fun with(account: String?, copy: Copy): State = copy(copies = copies + (account to copy))
    }

    /** Some of the entries, with how much all of them take. */
    class Reading(val entries: Map<String, String>, val count: Int, val bytes: Int)

    /** What to keep under [key], or to drop for null, if [was] is still what's there. */
    class Change(val key: String, val was: String?, val entry: String?)

    private var loaded: State? = null

    /** The entries under [keys], or all of them for null. */
    @Synchronized
    fun read(keys: Collection<String>?): Reading {
        val entries = state().let { it.copyOf(it.account).entries }
        return Reading(
            entries = if (keys == null) entries else entries.filterKeys { it in keys },
            count = entries.size,
            bytes = entries.entries.sumOf { (key, entry) -> bytes(key) + bytes(entry) },
        )
    }

    /**
     * Makes all of [changes] and returns true, or makes none and returns false
     * when one of the entries isn't what the caller read any more: another
     * page, or another phone's change, came first.
     */
    @Synchronized
    fun write(changes: List<Change>): Boolean {
        val state = state()
        val copy = state.copyOf(state.account)
        if (changes.any { copy.entries[it.key] != it.was }) return false
        val entries = LinkedHashMap(copy.entries)
        for (change in changes) {
            if (change.entry == null) entries.remove(change.key) else entries[change.key] = change.entry
        }
        save(state.with(state.account, copy.copy(entries = entries, isPending = true)))
        return true
    }

    /** What this installation's file in Google Drive is called. */
    val fileName: String @Synchronized get() = "${state().installation}.json"

    /**
     * From now on the values are [account]'s. Returns the keys whose entries
     * that changes.
     */
    @Synchronized
    fun join(account: String): Set<String> {
        val state = state()
        if (state.account == account) return emptySet()
        val before = state.copyOf(state.account)
        // Whatever was here before any account is the first one's.
        val copy = if (state.account == null) before else state.copyOf(account)
        save(state.copy(account = account, copies = state.copies - null + (account to copy)))
        return (before.entries.keys + copy.entries.keys).filterTo(LinkedHashSet()) {
            before.entries[it] != copy.entries[it]
        }
    }

    /** Whether [account]'s copy has taken in the file [id] with this [checksum]. */
    @Synchronized
    fun hasSeen(account: String, id: String, checksum: String): Boolean =
        state().copyOf(account).seen[id] == checksum

    /**
     * Takes another phone's [entries], from the file [id], into [account]'s
     * copy. Returns the keys whose entries that changes.
     */
    @Synchronized
    fun merge(account: String, id: String, checksum: String, entries: Map<String, String>): Set<String> {
        val state = state()
        val before = state.copyOf(account)
        val after = before.taking(entries)
        save(state.with(account, after.copy(seen = after.seen + (id to checksum))))
        if (state.account != account) return emptySet()
        return entries.keys.filterTo(LinkedHashSet()) { before.entries[it] != after.entries[it] }
    }

    /** Everything for [account]'s file, and whether Google Drive lacks some of it. */
    @Synchronized
    fun toUpload(account: String): Pair<Map<String, String>, Boolean> =
        state().copyOf(account).let { it.entries to it.isPending }

    /**
     * This installation's file is [id], and has [entries]. The files in
     * [files] are all there are in Google Drive.
     */
    @Synchronized
    fun uploaded(account: String, id: String, checksum: String, entries: Map<String, String>, files: Set<String>) {
        val state = state()
        val copy = state.copyOf(account)
        save(
            state.with(
                account,
                copy.copy(
                    // The app may have saved more since.
                    isPending = copy.isPending && copy.entries != entries,
                    seen = copy.seen.filterKeys { it in files } + (id to checksum),
                ),
            ),
        )
    }

    private fun Copy.taking(theirs: Map<String, String>): Copy {
        val merged = LinkedHashMap(entries)
        for ((key, entry) in theirs) merged[key] = merged[key]?.let { SyncedEntry.newest(it, entry) } ?: entry
        return copy(entries = merged)
    }

    private fun state(): State = loaded ?: load().also { loaded = it }

    private fun load(): State {
        val text = try {
            file.readText()
        } catch (_: FileNotFoundException) {
            // Also what a file the app may not open yet throws.
            if (file.exists()) throw unread()
            return State(newInstallation())
        } catch (_: IOException) {
            throw unread()
        }
        val saved = try {
            JSONObject(text)
        } catch (_: JSONException) {
            null
        }
        val version = saved?.opt("version") as? Int
        if (version != null && version > VERSION) {
            throw SyncedValuesFailure(
                SyncedValuesFailure.UNREADABLE,
                "A newer version of the app saved the values on this phone.",
            )
        }
        val state = if (version == VERSION) parse(saved) else null
        // The file is only ever replaced whole, so the storage damaged it. It
        // stays, for whoever can make something of it.
        if (state == null && !file.renameTo(File(file.path + ".damaged"))) throw unread()
        return state ?: State(newInstallation())
    }

    /** Null for a damaged file. */
    private fun parse(saved: JSONObject): State? {
        val copies = HashMap<String?, Copy>()
        for (copy in saved.optJSONArray("copies").items()) {
            copies[copy.text("account")] = Copy(
                entries = copy.optJSONObject("entries")?.texts() ?: return null,
                isPending = copy.optBoolean("pending", true),
                seen = copy.optJSONObject("seen")?.texts().orEmpty(),
            )
        }
        return State(saved.text("installation") ?: return null, saved.text("account"), copies)
    }

    /** The phone has it, or this throws and nothing changed. */
    private fun save(state: State) {
        if (state == loaded) return
        val copies = JSONArray()
        for ((account, copy) in state.copies) {
            copies.put(
                JSONObject()
                    .putOpt("account", account)
                    .put("entries", JSONObject(copy.entries))
                    .put("pending", copy.isPending)
                    .put("seen", JSONObject(copy.seen)),
            )
        }
        val text = JSONObject()
            .put("version", VERSION)
            .put("installation", state.installation)
            .putOpt("account", state.account)
            .put("copies", copies)
            .toString()
        try {
            val next = File(file.path + ".next")
            FileOutputStream(next).use {
                it.write(text.toByteArray())
                // Otherwise a phone that loses power can have the new name
                // with nothing under it.
                it.fd.sync()
            }
            if (!next.renameTo(file)) throw IOException()
        } catch (_: IOException) {
            throw SyncedValuesFailure(
                SyncedValuesFailure.FAILED,
                "The phone couldn't save the value. Its storage may be full.",
            )
        }
        loaded = state
    }

    private fun unread() =
        SyncedValuesFailure(SyncedValuesFailure.FAILED, "The phone couldn't read the saved values.")

    private fun newInstallation() = UUID.randomUUID().toString()

    companion object {
        private const val VERSION = 1

        private val all = HashMap<File, SyncedValues>()

        /** The one for [file], which every page of the app shares. */
        fun of(file: File): SyncedValues = synchronized(all) { all.getOrPut(file) { SyncedValues(file) } }

        /** How long [text] is in UTF-8, which the runtime counts in too. */
        private fun bytes(text: String): Int {
            var bytes = text.length
            for (char in text) {
                // Each half of a pair counts 2, and both together are 4.
                if (char.code >= 0x80) bytes++
                if (char.code >= 0x800 && !char.isSurrogate()) bytes++
            }
            return bytes
        }
    }
}
