package dev.angularlynx.shell

import com.lynx.react.bridge.JavaOnlyMap
import java.io.File
import java.time.Duration
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * What `LynxHealth` answers on Android. These tests hold what the emulator
 * can't show: a day whose clocks change, a permission refused for good, a
 * request made while another is open, and Health Connect refusing a read in
 * the background. They stand in for Health Connect and MainActivity.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HealthReaderTest {
    @get:Rule val folder = TemporaryFolder()

    private val store = FakeStore()
    private val host = FakeHost()
    private val told = mutableListOf<Int>()
    private var zone = ZoneId.of("Europe/London")
    private var inFront = true

    // As the reader first sees a permission. By default, the 30 days before
    // it reach back to 1970, so nothing's too old.
    private var now = Instant.EPOCH + HealthReader.READABLE_BEFORE
    private lateinit var file: File
    private lateinit var allowedFile: File
    private lateinit var reader: HealthReader

    @Before
    fun makeFile() {
        file = File(folder.root, "asked")
        allowedFile = File(folder.root, "allowed")
    }

    // Permissions.

    @Test
    fun theFirstReadAsksAndWhatWasRefusedReadsAsNothing() = test {
        val first = steps()
        runCurrent()
        assertEquals(listOf(setOf(STEPS)), host.requests)
        assertTrue(first.isEmpty())

        host.answer()
        runCurrent()
        assertEquals(0, first.single().getArray("readings").size())
        assertEquals("asked", permission("steps"))

        // It isn't asked again, also after the app starts anew.
        reader.close()
        start()
        assertEquals(0, answer { steps() }.getArray("readings").size())
        assertEquals("asked", permission("steps"))
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aReadWaitsForAnotherPermissionsPrompt() = test {
        host.isBusy = true
        val read = steps()
        advanceTimeBy(5 * HealthReader.PROMPT_WAIT_MS)
        assertEquals(0, host.requests.size)

        host.isBusy = false
        advanceTimeBy(2 * HealthReader.PROMPT_WAIT_MS)
        host.answer(STEPS)
        runCurrent()
        assertFalse(read.single().hasKey("error"))
    }

    @Test
    fun readsMadeTogetherAskOnce() = test {
        val reads = listOf(steps(), steps())
        runCurrent()
        host.answer()
        runCurrent()
        assertEquals(1, host.requests.size)
        reads.forEach { assertEquals(0, it.single().getArray("readings").size()) }
    }

    @Test
    fun askingAgainShowsWhatWasRefusedButNotForASecondTap() = test {
        // Two taps on the same button: Health Connect never asks again after
        // two refusals, so the second takes the first one's answer.
        request("steps")
        request("steps")
        runCurrent()
        host.answer()
        runCurrent()
        assertEquals(1, host.requests.size)

        request("steps")
        runCurrent()
        assertEquals(listOf(setOf(STEPS), setOf(STEPS)), host.requests)
    }

    @Test
    fun whatWasRefusedForGoodDoesNotStopAskingForTheRest() = test {
        store.asked(STEPS, SLEEP)
        host.shownAgain += SLEEP
        // Health Connect shows nothing for a request with the steps in it.
        request("steps", "sleep", "weight")
        runCurrent()
        assertEquals(listOf(setOf(SLEEP, WEIGHT)), host.requests)
    }

    @Test
    fun aRefusalAndroidRemembersIsOneToTheAppToo() = test {
        host.shownAgain += STEPS
        assertEquals("asked", permission("steps"))
        assertEquals(listOf("steps"), refused("steps", "sleep"))
    }

    @Test
    fun refusedNamesOnlyWhatThePersonDidNotAllow() = test {
        store.asked(STEPS, SLEEP, EXERCISE)
        store.granted += SLEEP
        assertEquals(
            listOf("steps", "exerciseTime"),
            refused("steps", "sleep", "exerciseTime", "weight", "activityRings"),
        )
        assertEquals(emptyList<String>(), refused("sleep"))
        // It isn't the person who keeps the app from what isn't there.
        store.unavailable = "None"
        assertFalse(answer { reader.refused(listOf("steps"), it) }.hasKey("refused"))
    }

    @Test
    fun dataTheAppDoesNotDeclareOrAndroidLacksIsUnsupported() = test {
        store.declared -= WEIGHT
        assertEquals("unsupported", permission("weight"))
        assertEquals("unsupported", permission("activityRings", "standTime"))
        assertEquals("undetermined", permission("steps", "weight", "activityRings"))

        val undeclared = answer { read("weight") }
        assertEquals("unavailable", undeclared.getString("error"))
        assertTrue(undeclared.getString("message").contains("\"weight\""))
        assertEquals("unavailable", answer { read("standTime") }.getString("error"))
        assertEquals("unavailable", answer { done -> reader.activityRings(done) }.getString("error"))
        assertEquals(0, host.requests.size)
    }

    @Test
    fun withoutHealthConnectItIsUnsupported() = test {
        store.unavailable = "No Health Connect"
        assertEquals("unsupported", permission("steps"))
        request("steps")
        runCurrent()
        val read = answer { steps() }
        assertEquals("unavailable", read.getString("error"))
        assertEquals("No Health Connect", read.getString("message"))
        assertEquals(0, host.requests.size)
    }

    @Test
    fun historyIsAskedForWithTheData() = test {
        store.declared += HealthReader.HISTORY
        store.declared += HealthReader.BACKGROUND
        // An older Health Connect, which can't read in the background.
        store.known = setOf(HealthReader.HISTORY)
        request("steps")
        runCurrent()
        assertEquals(listOf(setOf(STEPS, HealthReader.HISTORY)), host.requests)
        // Someone who allowed no data was never asked about its history.
        host.answer()
        runCurrent()
        request("steps")
        runCurrent()
        assertEquals(setOf(STEPS, HealthReader.HISTORY), host.requests.last())
        host.answer(STEPS)
        runCurrent()
        assertEquals("asked", permission("steps"))
        assertEquals(2, host.requests.size)
    }

    @Test
    fun anAppThatStartsToReadHistoryAsksOnlyWhenItRequestsIt() = test {
        store.granted += STEPS
        store.asked(STEPS)
        store.declared += HealthReader.HISTORY
        store.known = setOf(HealthReader.HISTORY)
        answer { steps() }
        assertEquals(0, host.requests.size)
        assertEquals("undetermined", permission("steps"))

        request("steps")
        runCurrent()
        assertEquals(listOf(setOf(HealthReader.HISTORY)), host.requests)
        host.answer()
        runCurrent()
        assertEquals("asked", permission("steps"))
    }

    @Test
    fun nothingAsksInTheBackground() = test {
        inFront = false
        assertEquals("permission-denied", answer { steps() }.getString("error"))
        assertEquals(0, host.requests.size)
        assertEquals("undetermined", permission("steps"))
        // Nor does a refresh, which has no activity.
        reader.close()
        inFront = true
        start(host = null)
        assertEquals("permission-denied", answer { steps() }.getString("error"))
    }

    @Test
    fun aReadRefusedInTheBackgroundIsNotOneThePersonRefused() = test {
        store.granted += STEPS
        store.isInBackground = true
        val read = answer { steps() }
        assertEquals("failed", read.getString("error"))
        assertTrue(read.getString("message").contains("background"))
    }

    @Test
    fun aPermissionTakenBackDuringTheReadReadsAsNothing() = test {
        store.granted += STEPS
        store.isRevoked = true
        assertEquals(0, answer { steps() }.getArray("readings").size())
    }

    @Test
    fun aFailedReadSaysWhy() = test {
        store.granted += STEPS
        store.failure = IllegalStateException("Read too often.")
        val read = answer { steps() }
        assertEquals("failed", read.getString("error"))
        assertEquals("Read too often.", read.getString("message"))
    }

    // How far back it reads.

    @Test
    fun aReadFromBeforeTheAppMayReadSaysFromWhenItMay() = test {
        store.granted += setOf(STEPS, SLEEP, EXERCISE)
        store.amounts = { _, _ -> Amount(1.0) }
        now = at("2026-06-30T12:00")
        val (early, end) = millis("2026-05-01T00:00") to millis("2026-07-01T00:00")
        val reads = listOf(
            answer { reader.readings("steps", early, end, false, it) },
            answer { reader.sleep(early, end, it) },
            answer { reader.workouts(early, end, it) },
        )
        for (read in reads) {
            assertEquals("unavailable", read.getString("error"))
            assertEquals(at("2026-05-31T12:00"), from(read))
            assertTrue(read.getString("message").contains("\"history\": true"))
        }
        // Rather than what's left of the range, which would look like all.
        assertEquals(0, store.reads)

        // It can read from there on, also once the app starts anew: what it
        // may read doesn't move on with the days.
        now = at("2026-07-20T12:00")
        reader.close()
        start()
        assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-05-01T00:00")))
        assertFalse(readSteps("2026-05-31T12:00").hasKey("error"))
        // Other errors have no time to read from.
        store.failure = IllegalStateException("Read too often.")
        assertFalse(readSteps("2026-05-31T12:00").hasKey("readableFrom"))
    }

    @Test
    fun theLast30DaysCanBeReadHoweverLongThePersonTakesToAllowIt() = test {
        now = at("2026-06-30T12:00")
        val read = mutableListOf<JavaOnlyMap>()
        reader.readings("steps", millis("2026-05-31T12:00"), millis("2026-06-30T12:00"), false) { read += it }
        runCurrent()
        now = at("2026-06-30T12:05")
        host.answer(STEPS)
        runCurrent()
        assertFalse(read.single().hasKey("error"))
        // The day before is another matter, half of which would be missing.
        assertEquals("unavailable", readSteps("2026-05-31T00:00").getString("error"))
    }

    @Test
    fun aReadFromFurtherBackAsksForTheHistory() = test {
        store.granted += STEPS
        store.asked(STEPS)
        store.declared += HealthReader.HISTORY
        store.known = setOf(HealthReader.HISTORY)
        now = at("2026-06-30T12:00")
        val read = mutableListOf<JavaOnlyMap>()
        reader.readings("steps", millis("2026-01-01T00:00"), millis("2026-06-30T12:00"), false) { read += it }
        runCurrent()
        assertEquals(listOf(setOf(HealthReader.HISTORY)), host.requests)
        host.answer(HealthReader.HISTORY)
        runCurrent()
        assertFalse(read.single().hasKey("error"))
        assertFalse(readSteps("2020-01-01T00:00").hasKey("error"))
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aHistoryThePersonRefusedIsNotAskedForByTheNextRead() = test {
        store.granted += STEPS
        store.asked(STEPS, HealthReader.HISTORY)
        // Though Android would show it once more, for an app that requests it.
        host.shownAgain += HealthReader.HISTORY
        store.declared += HealthReader.HISTORY
        store.known = setOf(HealthReader.HISTORY)
        now = at("2026-06-30T12:00")
        val refused = readSteps("2026-01-01T00:00")
        assertEquals(at("2026-05-31T12:00"), from(refused))
        assertTrue(refused.getString("message").contains("didn't allow"))

        // An older Health Connect has no such permission to ask for.
        store.known = emptySet()
        assertTrue(readSteps("2026-01-01T00:00").getString("message").contains("This phone"))
        assertEquals(0, host.requests.size)
    }

    @Test
    fun aHistoryRefusedByItselfIsNotAskedForAgain() = test {
        store.granted += STEPS
        store.asked(STEPS)
        store.declared += HealthReader.HISTORY
        store.known = setOf(HealthReader.HISTORY)
        now = at("2026-06-30T12:00")
        val read = mutableListOf<JavaOnlyMap>()
        reader.readings("steps", millis("2026-01-01T00:00"), millis("2026-06-30T12:00"), false) { read += it }
        runCurrent()
        host.answer()
        runCurrent()
        assertEquals(at("2026-05-31T12:00"), from(read.single()))

        // Android doesn't say that it would ask again: it was the second time.
        assertEquals("asked", permission("steps"))
        assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-01-01T00:00")))
        assertEquals(1, host.requests.size)
    }

    @Test
    fun whatIsNotThereToReadIsNotTooOld() = test {
        now = at("2026-06-30T12:00")
        // What the person refused reads as nothing, however old it is.
        store.asked(STEPS)
        store.granted += SLEEP
        assertEquals(0, readSteps("2026-01-01T00:00").getArray("readings").size())
        store.granted += STEPS
        assertEquals(0, readSteps("2026-01-01T00:00", "2026-01-01T00:00").getArray("readings").size())
    }

    @Test
    fun the30DaysStartOverOnceTheAppHasNoPermissionLeft() = test {
        store.granted += setOf(STEPS, SLEEP)
        store.asked(STEPS, SLEEP)
        now = at("2026-03-01T12:00")
        assertFalse(readSteps("2026-02-01T00:00").hasKey("error"))

        // One that's left keeps the time.
        store.granted -= STEPS
        permission("steps")
        now = at("2026-06-30T12:00")
        store.granted += STEPS
        assertFalse(readSteps("2026-02-01T00:00").hasKey("error"))

        store.granted.clear()
        permission("steps")
        store.granted += STEPS
        assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-02-01T00:00")))
    }

    // What it keeps in files.

    @Test
    fun aPhoneThatCannotWriteStillReads() = test {
        // As with its storage full: no file can be made in a missing folder.
        file = File(folder.root, "missing/asked")
        allowedFile = File(folder.root, "missing/allowed")
        restart()
        now = at("2026-06-30T12:00")
        val read = mutableListOf<JavaOnlyMap>()
        reader.readings("steps", millis("2026-06-01T00:00"), millis("2026-06-30T12:00"), false) { read += it }
        runCurrent()
        host.answer(STEPS)
        runCurrent()
        assertFalse(read.single().hasKey("error"))

        // It knows both for as long as the app runs, also after a reload.
        now = at("2026-07-20T12:00")
        restart()
        assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-05-01T00:00")))
        store.granted += SLEEP
        store.granted -= STEPS
        assertEquals(0, readSteps("2026-06-01T00:00").getArray("readings").size())
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aTimeThatWasCutShortOrIsNoTimeIsNotedAgain() = test {
        store.granted += STEPS
        now = at("2026-06-30T12:00")
        // The start of a time is a time too, soon after 1970, from which on
        // everything could be read.
        for (kept in listOf("", "1767", "not a time\n", "\u0000\u0000\n")) {
            allowedFile.writeText(kept)
            restart()
            assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-05-01T00:00")))
        }
    }

    @Test
    fun aPermissionThatWasCutShortWasNotAskedFor() = test {
        // The start of the variability's is the heart rate's.
        store.asked(STEPS, VARIABILITY)
        file.writeText(file.readText().substringBefore("_VARIABILITY"))
        restart()
        assertEquals("asked", permission("steps"))
        assertEquals("undetermined", permission("heartRate"))
        assertEquals("undetermined", permission("heartRateVariability"))
    }

    @Test
    fun filesThatCannotBeReadAreLikeNone() = test {
        for (unreadable in listOf(file, allowedFile)) unreadable.mkdir()
        now = at("2026-06-30T12:00")
        val read = steps()
        runCurrent()
        host.answer()
        runCurrent()
        assertEquals(0, read.single().getArray("readings").size())
        assertEquals("asked", permission("steps"))
        store.granted += STEPS
        assertEquals(at("2026-05-31T12:00"), from(readSteps("2026-05-01T00:00")))
    }

    @Test
    fun aRefreshInTheBackgroundKeepsWhatTheAppAskedMeanwhile() = test {
        // Its page has none of the permissions, and has looked, as the person
        // opens the app, whose page is another.
        val refresh = page(host = null)
        answer { refresh.permission(listOf("steps"), it) }
        request("steps", "sleep")
        runCurrent()
        host.answer(STEPS)
        runCurrent()

        // It finds the steps allowed, which it has yet to note.
        answer { refresh.permission(listOf("steps"), it) }
        refresh.close()
        restart()
        assertEquals("asked", permission("sleep"))
        answer { reader.sleep(0, 86_400_000, it) }
        assertEquals(1, host.requests.size)
    }

    @Test
    fun aRefreshInTheBackgroundKnowsWhatThePersonRefusedMeanwhile() = test {
        val refresh = page(host = null)
        assertEquals("undetermined", answer { refresh.permission(listOf("sleep"), it) }.getString("permission"))
        request("sleep")
        runCurrent()
        host.answer()
        runCurrent()
        // What they refused reads as nothing, rather than as not asked for.
        val read = answer { refresh.sleep(0, 86_400_000, it) }
        refresh.close()
        assertFalse(read.hasKey("error"))
        assertEquals(0, read.getArray("stages").size())
    }

    @Test
    fun pagesThatNoteAtTheSameTimeKeepEachOthers() {
        val pages = List(4) { AskedPermissions(file) }
        atOnce(pages.size) { page -> repeat(50) { pages[page].add(setOf("$page-$it")) } }
        val asked = AskedPermissions(file)
        assertEquals(emptyList<String>(), pages.indices.flatMap { page -> List(50) { "$page-$it" } }.filter { it !in asked })
    }

    @Test
    fun pagesThatFirstLookAtTheSameTimeNoteOneTime() {
        val clock = AtomicLong(1_000)
        repeat(50) { round ->
            val noted = LongArray(4)
            val pages = List(noted.size) {
                AllowedSince(File(folder.root, "allowed-$round")) { clock.incrementAndGet() }
            }
            atOnce(pages.size) { page -> noted[page] = checkNotNull(pages[page].note(setOf(STEPS))) }
            assertEquals(1, noted.toSet().size)
        }
    }

    // Hours and days.

    @Test
    fun aDayHas23Or25HoursWhenTheClocksChange() = test {
        store.granted += STEPS
        store.amounts = { _, _ -> Amount(1.0) }
        // The clocks go forward on March 29, 2026, and back on October 25.
        assertEquals(listOf(24, 23, 24), lengths("2026-03-28T00:00", "2026-03-31T00:00"))
        assertEquals(listOf(24, 25, 24), lengths("2026-10-24T00:00", "2026-10-27T00:00"))
        // Every hour of them counts, once.
        assertEquals(23, lengths("2026-03-29T00:00", "2026-03-30T00:00", hourly = true).size)
        assertEquals(25, lengths("2026-10-25T00:00", "2026-10-26T00:00", hourly = true).size)
    }

    @Test
    fun aDayWithoutA0OClockStartsAt1() = test {
        store.granted += STEPS
        store.amounts = { _, _ -> Amount(1.0) }
        zone = ZoneId.of("America/Havana")
        assertEquals(listOf(24, 23, 24), lengths("2026-03-07T00:00", "2026-03-10T00:00"))
    }

    @Test
    fun hoursStartOnTheHourAgainAfterAHalfHourChange() = test {
        store.granted += STEPS
        store.amounts = { _, _ -> Amount(1.0) }
        zone = ZoneId.of("Australia/Lord_Howe")
        for ((day, next, minutes) in listOf(
            Triple("2026-04-05T00:00", "2026-04-06T00:00", 24 * 60 + 30L),
            Triple("2026-10-04T00:00", "2026-10-05T00:00", 24 * 60 - 30L),
        )) {
            val readings = readings(day, next, hourly = true)
            assertEquals(minutes, readings.sumOf { (start, end) -> Duration.between(start, end).toMinutes() })
            assertEquals(0, readings.last().first.atZone(zone).minute)
            readings.zipWithNext { a, b -> assertEquals(a.second, b.first) }
        }
    }

    @Test
    fun aRangeCanStartInTheHalfHourThatComesTwice() = test {
        store.granted += STEPS
        zone = ZoneId.of("Australia/Lord_Howe")
        val read = mutableListOf<Pair<Instant, Instant>>()
        store.amounts = { start, end ->
            read += start to end
            Amount(1.0)
        }
        // At 1:45, the second time, to 3:00. The clocks went back to 1:30 at
        // 2:00.
        val (start, end) = Instant.parse("2026-04-04T15:15:00Z") to Instant.parse("2026-04-04T16:30:00Z")
        val answer = answer { reader.readings("steps", start.toEpochMilli(), end.toEpochMilli(), true, it) }
        val two = Instant.parse("2026-04-04T15:30:00Z")
        assertEquals(listOf(start to two, two to end), read)
        assertEquals(2, answer.getArray("readings").size())
    }

    @Test
    fun theFirstAndLastDayCountOnlyTheRangeButAreWhole() = test {
        store.granted += STEPS
        val read = mutableListOf<Pair<Instant, Instant>>()
        store.amounts = { start, end ->
            read += start to end
            Amount(1.0)
        }
        val readings = readings("2026-06-01T12:00", "2026-06-03T06:00")
        assertEquals(
            listOf("2026-06-01T00:00", "2026-06-02T00:00", "2026-06-03T00:00").map(::at),
            readings.map { it.first },
        )
        assertEquals(at("2026-06-04T00:00"), readings.last().second)
        assertEquals(
            listOf(
                at("2026-06-01T12:00") to at("2026-06-02T00:00"),
                at("2026-06-02T00:00") to at("2026-06-03T00:00"),
                at("2026-06-03T00:00") to at("2026-06-03T06:00"),
            ),
            read,
        )
    }

    @Test
    fun aLongRangeTakesFewReads() = test {
        store.granted += STEPS
        store.amounts = { _, _ -> Amount(1.0) }
        assertEquals(365, readings("2026-01-01T00:00", "2027-01-01T00:00").size)
        // The days between the changes of the clocks, and those two days.
        assertEquals(5, store.reads)

        store.reads = 0
        assertEquals(8760, readings("2026-01-01T00:00", "2027-01-01T00:00", hourly = true).size)
        assertEquals(9, store.reads)
    }

    @Test
    fun anEmptyRangeReadsNothing() = test {
        store.granted += setOf(STEPS, VARIABILITY, SLEEP, EXERCISE)
        assertEquals(0, readings("2026-06-01T12:00", "2026-06-01T12:00").size)
        assertEquals(0, readings("2026-06-01T00:00", "2026-06-01T00:00", metric = "heartRateVariability").size)
        val noon = at("2026-06-01T12:00").toEpochMilli()
        assertEquals(0, answer { reader.sleep(noon, noon, it) }.getArray("stages").size())
        assertEquals(0, answer { reader.workouts(noon, noon, it) }.getArray("workouts").size())
        assertEquals(0, store.reads)
    }

    @Test
    fun aDayWithoutDataIsLeftOut() = test {
        store.granted += HEART_RATE
        store.amounts = { start, _ -> if (start == at("2026-06-02T00:00")) null else Amount(60.0, 48.0, 132.0) }
        val answer = answer { done ->
            reader.readings("heartRate", millis("2026-06-01T00:00"), millis("2026-06-04T00:00"), false, done)
        }
        val readings = answer.getArray("readings")
        assertEquals(2, readings.size())
        val first = readings.getMap(0)
        assertEquals(listOf(60.0, 48.0, 132.0), listOf("value", "min", "max").map(first::getDouble))
        assertFalse(first.hasKey("measure"))
    }

    @Test
    fun theVariabilityIsAveragedFromItsRecordsAndSaysWhichMeasureItIs() = test {
        store.granted += VARIABILITY
        store.variability = listOf(
            at("2026-06-02T03:00") to 30.0,
            at("2026-06-01T23:59") to 80.0,
            at("2026-06-02T04:00") to 50.0,
        )
        val answer = answer { done ->
            reader.readings(
                "heartRateVariability",
                millis("2026-06-01T00:00"),
                millis("2026-06-04T00:00"),
                false,
                done,
            )
        }
        val readings = answer.getArray("readings")
        assertEquals(2, readings.size())
        assertEquals(80.0, readings.getMap(0).getDouble("value"), 0.0)
        val second = readings.getMap(1)
        assertEquals(listOf(40.0, 30.0, 50.0), listOf("value", "min", "max").map(second::getDouble))
        assertEquals("rmssd", second.getString("measure"))
    }

    // Nights.

    @Test
    fun aNightsStagesGoByLynxHealthsNames() = test {
        assertEquals(
            listOf(
                "asleep 22-23",
                "awake 23-0",
                "asleep 0-1",
                "awake 1-2",
                "core 2-3",
                "deep 3-4",
                "rem 4-5",
                "awake 5-6",
                // A stage a later Health Connect adds.
                "asleep 6-7",
            ),
            stages(night(0, 1, 2, 3, 4, 5, 6, 7, 99)),
        )
    }

    @Test
    fun whatNoStageCoversIsAsleep() = test {
        assertEquals(listOf("asleep 22-7"), stages(Night(at("2026-06-01T22:00"), at("2026-06-02T07:00"))))
        val awake = Night.Stage(at("2026-06-02T02:00"), at("2026-06-02T03:00"), 1)
        assertEquals(
            listOf("asleep 22-2", "awake 2-3", "asleep 3-7"),
            stages(Night(at("2026-06-01T22:00"), at("2026-06-02T07:00"), listOf(awake))),
        )
        // But not the moment an app leaves between two stages.
        val deep = Night.Stage(at("2026-06-02T03:00").plusSeconds(1), at("2026-06-02T07:00"), 5)
        assertEquals(
            listOf("awake 2-3", "deep 3-7"),
            stages(Night(at("2026-06-02T02:00"), at("2026-06-02T07:00"), listOf(deep, awake))),
        )
    }

    @Test
    fun aNightThatBeganBeforeTheRangeIsInIt() = test {
        assertEquals(
            listOf("deep 0-1"),
            stages(
                Night(
                    at("2026-06-01T22:00"),
                    at("2026-06-02T01:00"),
                    listOf(
                        Night.Stage(at("2026-06-01T22:00"), at("2026-06-02T00:00"), 4),
                        Night.Stage(at("2026-06-02T00:00"), at("2026-06-02T01:00"), 5),
                    ),
                ),
                from = "2026-06-02T00:00",
            ),
        )
    }

    // Workouts.

    @Test
    fun aWorkoutHasItsNameAndItsLengthWithoutPauses() = test {
        store.granted += EXERCISE
        val (start, end) = at("2026-06-01T08:00") to at("2026-06-01T09:00")
        store.sessions = listOf(
            Session(start, end, 68, Duration.ofMinutes(10), "Tracker", energy = 320.5, distance = 5012.0),
            Session(start.minusSeconds(60), end, 61),
            Session(start.minusSeconds(120), end, 1234),
            // It ended just as the range starts, so it isn't in it.
            Session(at("2026-05-31T23:00"), at("2026-06-01T00:00"), 56),
        )
        val workouts = answer { done ->
            reader.workouts(millis("2026-06-01T00:00"), millis("2026-06-02T00:00"), done)
        }.getArray("workouts")
        assertEquals(
            listOf("other", "skiing", "stairs"),
            (0 until workouts.size()).map { workouts.getMap(it).getString("activity") },
        )
        val stairs = workouts.getMap(2)
        assertEquals(3000.0, stairs.getDouble("duration"), 0.0)
        assertEquals(320.5, stairs.getDouble("energy"), 0.0)
        assertEquals(5012.0, stairs.getDouble("distance"), 0.0)
        assertEquals("Tracker", stairs.getString("source"))
        assertFalse(workouts.getMap(0).hasKey("energy"))
    }

    // Changes.

    @Test
    fun aWatchTellsOfAChangeOnceAndNotOfTheStart() = test {
        store.granted += STEPS
        store.asked(STEPS)
        reader.watch(7, listOf("steps"))
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(emptyList<Int>(), told)

        store.changes++
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(listOf(7), told)

        reader.unwatch(7)
        store.changes++
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(listOf(7), told)
    }

    @Test
    fun aWatchWaitsForThePersonAndNeverAsks() = test {
        reader.watch(7, listOf("steps"))
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(0, host.requests.size)
        assertNull(store.marked)

        request("steps")
        runCurrent()
        host.answer(STEPS)
        runCurrent()
        assertEquals(setOf("steps"), store.marked)
        assertEquals(emptyList<Int>(), told)
    }

    @Test
    fun whatWasAllowedElsewhereAndTakenBackWasAnswered() = test {
        // By LynxMotion.stepsBetween(), or in Health Connect's settings.
        // Android doesn't say that it would ask again: before 14 it never does.
        store.granted += STEPS
        reader.watch(7, listOf("steps"))
        advanceTimeBy(HealthReader.CHECK_EVERY_MS)
        assertEquals("asked", permission("steps"))

        store.granted -= STEPS
        advanceTimeBy(2 * HealthReader.CHECK_EVERY_MS)
        assertEquals(listOf(7), told)
        assertEquals("asked", permission("steps"))
        assertEquals(listOf("steps"), refused("steps"))
        assertEquals(0, readSteps("2026-06-01T00:00").getArray("readings").size())
        assertEquals(0, host.requests.size)
    }

    @Test
    fun aWatchHearsOfWhatThePersonAllowsLater() = test {
        store.asked(STEPS)
        reader.watch(7, listOf("steps"))
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(emptyList<Int>(), told)
        store.granted += STEPS
        advanceTimeBy(3 * HealthReader.CHECK_EVERY_MS)
        assertEquals(listOf(7), told)
    }

    @Test
    fun aWatchRestsInTheBackgroundAndCatchesUpInFront() = test {
        store.granted += STEPS
        store.asked(STEPS)
        reader.watch(7, listOf("steps"))
        runCurrent()
        reader.resumed(false)
        store.changes++
        advanceTimeBy(5 * HealthReader.CHECK_EVERY_MS)
        assertEquals(emptyList<Int>(), told)

        reader.resumed(true)
        runCurrent()
        assertEquals(listOf(7), told)
    }

    @Test
    fun aWatchGoesOnAfterHealthConnectRefusesACheck() = test {
        store.granted += STEPS
        store.asked(STEPS)
        reader.watch(7, listOf("steps"))
        runCurrent()
        store.failure = IllegalStateException("Read too often.")
        store.changes++
        advanceTimeBy(2 * HealthReader.CHECK_EVERY_MS)
        assertEquals(emptyList<Int>(), told)
        store.failure = null
        advanceTimeBy(2 * HealthReader.CHECK_EVERY_MS)
        assertEquals(listOf(7), told)
    }

    private fun test(body: suspend TestScope.() -> Unit) = runTest {
        start()
        try {
            body()
        } finally {
            // The reader's coroutines are on the test's own clock, which runs
            // until nothing's left on it: a watch left on, also by a test
            // that failed, would never end.
            reader.close()
        }
    }

    private fun TestScope.start(host: PermissionHost? = this@HealthReaderTest.host) {
        reader = page(host)
    }

    /** The reader of one of the app's pages, which all have the same files. */
    private fun TestScope.page(host: PermissionHost?) = HealthReader(
        store = store,
        asked = AskedPermissions(file),
        since = AllowedSince(allowedFile) { now.toEpochMilli() },
        host = host,
        main = Executor { it.run() },
        dispatcher = StandardTestDispatcher(testScheduler),
        inFront = { inFront },
        zone = { zone },
    ) { told += it }

    /** Runs [work] on so many threads, which start it together. */
    private fun atOnce(threads: Int, work: (Int) -> Unit) {
        val start = CyclicBarrier(threads)
        List(threads) {
            thread {
                start.await()
                work(it)
            }
        }.forEach(Thread::join)
    }

    /** The app loads its page again, or starts anew. */
    private fun TestScope.restart() {
        reader.close()
        start()
    }

    /** The one answer to a call, which needs nobody to answer a request. */
    private fun TestScope.answer(call: ((JavaOnlyMap) -> Unit) -> Any?): JavaOnlyMap {
        val answers = mutableListOf<JavaOnlyMap>()
        val made = call { answers += it }
        runCurrent()
        @Suppress("UNCHECKED_CAST")
        return ((made as? List<JavaOnlyMap>) ?: answers).single()
    }

    private fun read(metric: String) = mutableListOf<JavaOnlyMap>().also { answers ->
        reader.readings(metric, 0, 86_400_000, false) { answers += it }
    }

    private fun steps() = read("steps")

    private fun TestScope.readSteps(start: String, end: String = "2026-07-20T12:00") =
        answer { reader.readings("steps", millis(start), millis(end), false, it) }

    /** When an answer says that what the app may read starts. */
    private fun from(answer: JavaOnlyMap) = Instant.ofEpochMilli(answer.getDouble("readableFrom").toLong())

    private fun request(vararg data: String) = reader.requestPermission(data.toList()) {}

    private fun TestScope.permission(vararg data: String) =
        answer { reader.permission(data.toList(), it) }.getString("permission")

    private fun TestScope.refused(vararg data: String): List<String> {
        val names = answer { reader.refused(data.toList(), it) }.getArray("refused")
        return (0 until names.size()).map(names::getString)
    }

    private fun at(time: String): Instant = LocalDateTime.parse(time).atZone(zone).toInstant()

    private fun millis(time: String) = at(time).toEpochMilli()

    /** When each reading from [start] to [end] starts and ends. */
    private fun TestScope.readings(
        start: String,
        end: String,
        hourly: Boolean = false,
        metric: String = "steps",
    ): List<Pair<Instant, Instant>> {
        val readings = answer { reader.readings(metric, millis(start), millis(end), hourly, it) }.getArray("readings")
        return (0 until readings.size()).map(readings::getMap).map { reading ->
            Instant.ofEpochMilli(reading.getDouble("start").toLong()) to
                Instant.ofEpochMilli(reading.getDouble("end").toLong())
        }
    }

    /** How many hours each reading covers. */
    private fun TestScope.lengths(start: String, end: String, hourly: Boolean = false) =
        readings(start, end, hourly).map { (from, to) -> Duration.between(from, to).toHours().toInt() }

    /** A night from 22:00 with an hour of each of [types]. */
    private fun night(vararg types: Int): Night {
        val start = at("2026-06-01T22:00")
        val stages = types.mapIndexed { hour, type ->
            Night.Stage(start + Duration.ofHours(hour.toLong()), start + Duration.ofHours(hour + 1L), type)
        }
        return Night(start, stages.last().end, stages)
    }

    /** What `sleep()` reads of a night: each part's name, and its hours on the clock. */
    private fun TestScope.stages(night: Night, from: String = "2026-06-01T12:00"): List<String> {
        store.granted += SLEEP
        store.nights = listOf(night)
        val stages = answer { reader.sleep(millis(from), millis("2026-06-02T12:00"), it) }.getArray("stages")
        val hour = { time: Double -> Instant.ofEpochMilli(time.toLong()).atZone(zone).hour }
        return (0 until stages.size()).map(stages::getMap).map {
            "${it.getString("stage")} ${hour(it.getDouble("start"))}-${hour(it.getDouble("end"))}"
        }
    }

    /** Health Connect: what the person allowed, and what it keeps. */
    private inner class FakeStore : HealthStore {
        var unavailable: String? = null
        override var declared: Set<String> = HEALTH_PERMISSIONS.values.toSet()
        var known = emptySet<String>()
        val granted = mutableSetOf<String>()
        var amounts: (Instant, Instant) -> Amount? = { _, _ -> null }
        var variability = emptyList<Pair<Instant, Double>>()
        var nights = emptyList<Night>()
        var sessions = emptyList<Session>()
        var reads = 0
        var changes = 0
        var marked: Set<String>? = null
        var failure: Exception? = null

        /** The app is in the background, without the permission to read there. */
        var isInBackground = false

        /** The person takes the permission back as the app reads. */
        var isRevoked = false

        /** The person has been asked for [names], before the reader first looks. */
        fun asked(vararg names: String) = AskedPermissions(file).add(names.toSet())

        private fun <T> read(value: () -> T): T {
            failure?.let { throw it }
            if (isRevoked) granted.clear()
            if (isRevoked || isInBackground) throw SecurityException("Refused")
            reads++
            return value()
        }

        override fun unavailable() = unavailable

        override fun known() = known

        override suspend fun granted(): Set<String> = granted.toSet()

        override suspend fun amount(metric: String, start: Instant, end: Instant) = read { amounts(start, end) }

        override suspend fun amounts(metric: String, start: Instant, end: Instant, every: Duration) = read {
            val found = mutableMapOf<Instant, Amount>()
            var from = start
            while (from < end) {
                amounts(from, from + every)?.let { found[from] = it }
                from += every
            }
            // As Health Connect, which refuses to give more in one read.
            check(found.size <= 5000)
            found
        }

        // Health Connect finds a record by when it starts.
        private fun isIn(time: Instant, start: Instant, end: Instant) = time >= start && time < end

        override suspend fun variability(start: Instant, end: Instant) =
            read { variability.filter { isIn(it.first, start, end) } }

        override suspend fun nights(start: Instant, end: Instant) =
            read { nights.filter { isIn(it.start, start, end) } }

        override suspend fun sessions(start: Instant, end: Instant, granted: Set<String>) =
            read { sessions.filter { isIn(it.start, start, end) } }

        override suspend fun mark(data: Set<String>): String = read {
            marked = data
            changes.toString()
        }

        override suspend fun changedSince(mark: String) = read { mark != changes.toString() }
    }

    /** MainActivity's launcher: one request at a time, answered by the test. */
    private inner class FakeHost : PermissionHost {
        val requests = mutableListOf<Set<String>>()

        /** What Android says it would ask for again. */
        val shownAgain = mutableSetOf<String>()
        var isBusy = false
        private var open: ((Set<String>) -> Unit)? = null

        override fun requestPermissions(names: Array<String>, done: (Map<String, Boolean>) -> Unit) =
            throw UnsupportedOperationException("LynxHealth asks only for Health Connect's permissions")

        override fun canAskAgain(name: String) = name in shownAgain

        override fun isAsking() = isBusy || open != null

        override fun requestHealthPermissions(names: Set<String>, done: (Set<String>) -> Unit): Boolean {
            check(!isAsking())
            requests += names
            open = done
            return true
        }

        /**
         * The person allows [names], and refuses the others. Android 14 and
         * later report only what was asked for, and not what else the app has.
         */
        fun answer(vararg names: String) {
            val done = checkNotNull(open) { "No request is open" }
            open = null
            store.granted += names
            done(requests.last().filter { it in store.granted }.toSet())
        }
    }

    private companion object {
        val STEPS = HEALTH_PERMISSIONS.getValue("steps")
        val SLEEP = HEALTH_PERMISSIONS.getValue("sleep")
        val WEIGHT = HEALTH_PERMISSIONS.getValue("weight")
        val EXERCISE = HEALTH_PERMISSIONS.getValue("workouts")
        val HEART_RATE = HEALTH_PERMISSIONS.getValue("heartRate")
        val VARIABILITY = HEALTH_PERMISSIONS.getValue("heartRateVariability")
    }
}
