package dev.angularlynx.shell

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a share is there to take, and in which order. */
class SharesReadTest {
    /** What's to run, for the test to run in the order it likes. */
    private val threads = mutableListOf<Runnable>()
    private val shares = SharesRead<String>(threads::add)
    private var arrivals = 0

    private fun read(share: String?) = shares.read({ arrivals++ }) { share }

    @Test
    fun waitsUntilItIsTakenOnce() {
        read("photo")
        assertEquals(emptyList<String>(), shares.take())
        assertEquals(0, arrivals)
        threads.single().run()
        assertEquals(1, arrivals)
        assertEquals(listOf("photo"), shares.take())
        assertEquals(emptyList<String>(), shares.take())
    }

    @Test
    fun isThereToTakeOnceItSaysSo() {
        val taken = mutableListOf<String>()
        shares.read({ taken += shares.take() }) { "photo" }
        threads.single().run()
        assertEquals(listOf("photo"), taken)
    }

    @Test
    fun givesThoseThatWaitInTheOrderTheyCameIn() {
        listOf("first", "second", "third").forEach(::read)
        threads.reversed().forEach { it.run() }
        assertEquals(listOf("first", "second", "third"), shares.take())
    }

    @Test
    fun leavesOutAShareWithNothingInIt() {
        read(null)
        threads.single().run()
        assertEquals(0, arrivals)
        assertEquals(emptyList<String>(), shares.take())
    }

    @Test
    fun arrivesWhileAnEarlierOneIsStillRead() {
        val pool = Executors.newCachedThreadPool()
        val answer = CountDownLatch(1)
        val arrived = mapOf("slow" to CountDownLatch(1), "quick" to CountDownLatch(1))
        val shares = SharesRead<String>(Executor(pool::execute))
        try {
            shares.read({ arrived.getValue("slow").countDown() }) {
                answer.await()
                "slow"
            }
            shares.read({ arrived.getValue("quick").countDown() }) { "quick" }
            assertTrue(arrived.getValue("quick").await(10, TimeUnit.SECONDS))
            assertEquals(listOf("quick"), shares.take())
            answer.countDown()
            assertTrue(arrived.getValue("slow").await(10, TimeUnit.SECONDS))
            assertEquals(listOf("slow"), shares.take())
        } finally {
            answer.countDown()
            pool.shutdown()
        }
    }
}
