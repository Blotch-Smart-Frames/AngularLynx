package dev.angularlynx.shell

import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * The values this phone keeps for `LynxSyncedStorage`. A regression loses
 * something the person saved: a page overwrites what another wrote, an older
 * version of the app overwrites a newer one's file, or one person's values end
 * up in another's Google account.
 */
class SyncedValuesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val file by lazy { folder.root.resolve("values.json") }

    /** The values as an app that starts now reads them. */
    private fun restarted() = SyncedValues(file)

    private fun entry(value: String, changed: Long) = """{"version":1,"changed":$changed,"value":"$value"}"""

    private fun SyncedValues.set(key: String, entry: String?, was: String? = read(listOf(key)).entries[key]) =
        write(listOf(SyncedValues.Change(key, was, entry)))

    private fun SyncedValues.all() = read(null).entries

    private fun failure(work: () -> Unit) = assertThrows(SyncedValuesFailure::class.java) { work() }.code

    @Test
    fun keepsTheNewestOfTwoAsTheRuntimeDoes() {
        val cases = JSONArray(javaClass.getResource("/newest-cases.json")!!.readText())
        assertTrue(cases.length() > 20)
        for (case in cases.items()) {
            val ours = case.getString("ours")
            val theirs = case.getString("theirs")
            val kept = if (case.getString("kept") == "ours") ours else theirs
            assertEquals(case.getString("keeps"), kept, SyncedEntry.newest(ours, theirs))
        }
    }

    @Test
    fun aValueIsThereAfterTheAppStartsAgain() {
        restarted().set("units", entry("metric", 1))
        restarted().set("theme", entry("dark", 2))
        restarted().set("units", null)

        assertEquals(mapOf("theme" to entry("dark", 2)), restarted().all())
        assertEquals(listOf("values.json"), folder.root.list()!!.toList())
    }

    @Test
    fun readsTheKeysItIsAskedForAndSaysHowMuchThereIsInAll() {
        val values = restarted()
        values.set("a", "12345")
        values.set("é", "€😀")
        val reading = values.read(listOf("a", "missing"))

        assertEquals(mapOf("a" to "12345"), reading.entries)
        assertEquals(2, reading.count)
        assertEquals("a12345é€😀".toByteArray().size, reading.bytes)
    }

    @Test
    fun changesNothingWhenOneOfTheEntriesIsNotWhatWasRead() {
        val values = restarted()
        values.set("a", "1")
        values.set("b", "1")
        val changes = listOf(
            SyncedValues.Change("a", was = "1", entry = "2"),
            SyncedValues.Change("b", was = "0", entry = "2"),
        )

        assertFalse(values.write(changes))
        assertFalse(values.set("c", "2", was = "1"))
        assertEquals(mapOf("a" to "1", "b" to "1"), values.all())
        assertEquals(mapOf("a" to "1", "b" to "1"), restarted().all())
    }

    /**
     * A background refresh's page goes on when the person opens the app, and
     * both write the whole file.
     */
    @Test
    fun twoPagesKeepWhatTheOtherWrites() {
        val start = CountDownLatch(1)
        val pages = listOf("refresh", "app").map { page ->
            val values = SyncedValues.of(file)
            thread {
                start.await()
                repeat(100) { assertTrue(values.set("$page-$it", entry(page, 1), was = null)) }
            }
        }
        start.countDown()
        pages.forEach { it.join() }

        assertEquals(200, SyncedValues.of(file).all().size)
        assertEquals(200, restarted().all().size)
    }

    @Test
    fun onlyOneOfTwoPagesThatReadTheSameWrites() {
        val refresh = SyncedValues.of(file)
        val app = SyncedValues.of(file)
        val read = app.read(listOf("count")).entries["count"]
        assertTrue(refresh.set("count", entry("1", 1), was = read))

        assertFalse(app.set("count", entry("1", 1), was = read))
        assertTrue(app.set("count", entry("2", 2)))
        assertEquals(entry("2", 2), refresh.all()["count"])
    }

    @Test
    fun leavesTheFileOfANewerVersionOfTheAppAlone() {
        val newer = """{"version":2,"entries":["something else"]}"""
        file.writeText(newer)
        val values = restarted()

        assertEquals("unreadable", failure { values.read(null) })
        assertEquals("unreadable", failure { values.set("a", "1", was = null) })
        assertEquals("unreadable", failure { values.join("anna") })
        assertEquals("unreadable", failure { values.fileName })
        assertEquals(newer, file.readText())
        assertEquals(listOf("values.json"), folder.root.list()!!.toList())
    }

    @Test
    fun aDamagedFileStaysBesideTheNewOne() {
        for (damaged in listOf("""{"version":1,"inst""", "", "[]", """{"version":1,"installation":"i","copies":[{}]}""", "{}")) {
            file.writeText(damaged)
            val values = restarted()

            assertEquals(emptyMap<String, String>(), values.all())
            values.set("a", "1")
            assertEquals(mapOf("a" to "1"), restarted().all())
            assertEquals(damaged, folder.root.resolve("values.json.damaged").readText())
        }
    }

    @Test
    fun aFileThePhoneCannotReadNowIsNotOverwritten() {
        // Opening it fails, though it's there, as before the phone's first
        // unlock.
        file.mkdir()

        assertEquals("failed", failure { restarted().read(null) })
        assertEquals("failed", failure { restarted().set("a", "1", was = null) })
        assertTrue(file.isDirectory)
    }

    @Test
    fun aValueAFullPhoneCannotKeepIsNotSaidToBeKept() {
        val values = restarted()
        values.set("a", "1")
        // Writing the next file fails, as on a full phone.
        val next = folder.root.resolve("values.json.next").apply { mkdir() }

        assertEquals("failed", failure { values.set("a", "2") })
        assertEquals(mapOf("a" to "1"), values.all())
        next.delete()
        assertTrue(values.set("a", "3"))
        assertEquals(mapOf("a" to "3"), restarted().all())
    }

    @Test
    fun whatWasThereBeforeAnyAccountJoinsTheFirst() {
        restarted().set("units", entry("metric", 1))

        assertEquals(emptySet<String>(), restarted().join("anna"))
        assertEquals(setOf("units"), restarted().all().keys)
        assertEquals(mapOf("units" to entry("metric", 1)) to true, restarted().toUpload("anna"))
    }

    @Test
    fun twoPeoplesValuesNeverMix() {
        val values = restarted()
        values.join("anna")
        values.set("units", entry("metric", 1))
        values.set("theme", entry("dark", 1))

        assertEquals(setOf("units", "theme"), values.join("ben"))
        assertEquals(emptyMap<String, String>(), values.all())
        values.set("theme", entry("light", 2))
        // Anna's other phone, whose file arrives late.
        assertEquals(emptySet<String>(), values.merge("anna", "file", "1", mapOf("size" to entry("large", 3))))
        assertEquals(setOf("theme"), values.all().keys)

        assertEquals(setOf("units", "theme", "size"), restarted().join("anna"))
        val annas = SyncedValues(file).all()
        assertEquals(setOf("units", "theme", "size"), annas.keys)
        assertEquals(entry("dark", 1), annas["theme"])
    }

    @Test
    fun takesInOnlyWhatChangedLater() {
        val values = restarted()
        values.join("anna")
        values.set("ours", entry("new", 5))
        values.set("both", entry("old", 1))
        val changed = values.merge(
            "anna",
            "file",
            "1",
            mapOf("ours" to entry("old", 4), "both" to entry("new", 2), "theirs" to entry("new", 1)),
        )

        assertEquals(setOf("both", "theirs"), changed)
        assertEquals(
            mapOf("ours" to entry("new", 5), "both" to entry("new", 2), "theirs" to entry("new", 1)),
            restarted().all(),
        )
        assertTrue(restarted().hasSeen("anna", "file", "1"))
        assertFalse(values.hasSeen("anna", "file", "2"))
        assertFalse(values.hasSeen("ben", "file", "1"))
    }

    @Test
    fun aValueSavedDuringAnUploadIsStillToUpload() {
        val values = restarted()
        values.join("anna")
        assertFalse(values.toUpload("anna").second)
        values.set("a", entry("1", 1))
        val (entries, isPending) = values.toUpload("anna")
        assertTrue(isPending)
        values.set("a", entry("2", 2))
        values.uploaded("anna", "mine", "1", entries, setOf("other"))
        assertTrue(restarted().toUpload("anna").second)

        values.uploaded("anna", "mine", "2", values.toUpload("anna").first, setOf("other", "mine"))
        assertFalse(restarted().toUpload("anna").second)
    }

    @Test
    fun eachInstallationKeepsItsName() {
        val values = restarted()
        val name = values.fileName
        values.set("a", "1")

        assertEquals(name, restarted().fileName)
        assertTrue(name != SyncedValues(folder.root.resolve("other.json")).fileName)
    }

    @Test
    fun theFileInGoogleDriveSaysItsVersion() {
        val entries = mapOf("a" to entry("1", 1), "b" to entry("é😀", 2))
        val text = SyncedFile.write(entries)

        assertEquals(1, JSONObject(text).get("version"))
        assertEquals(entries, SyncedFile.read(text))
        val newer = JSONObject(text).put("version", 2).toString()
        assertThrows(SyncedFile.Newer::class.java) { SyncedFile.read(newer) }
        for (damaged in listOf("", "[]", "{}", """{"version":1}""", """{"version":1,"entries":{"a":1}}""", text.dropLast(9))) {
            assertNull(SyncedFile.read(damaged))
        }
    }
}
