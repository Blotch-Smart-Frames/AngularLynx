package dev.angularlynx.shell

import dev.angularlynx.shell.ContactPickerModule.Birthday
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * How [ContactPickerModule.parseBirthday] reads the text Android keeps for a
 * birthday, which each account that syncs contacts writes its own way.
 */
class ContactBirthdayTest {
    @Test
    fun readsADateWithAYear() {
        val birthday = Birthday(month = 5, day = 17, year = 1990)
        for (text in listOf("1990-05-17", "19900517", "1990-05-17T00:00:00.000Z", " 1990-05-17 ")) {
            assertEquals(text, birthday, ContactPickerModule.parseBirthday(text))
        }
    }

    @Test
    fun readsADateWithoutAYear() {
        val birthday = Birthday(month = 2, day = 29, year = null)
        for (text in listOf("--02-29", "--0229", "0000-02-29", "1604-02-29")) {
            assertEquals(text, birthday, ContactPickerModule.parseBirthday(text))
        }
    }

    @Test
    fun leavesOutWhatIsNoDate() {
        for (text in listOf("", "17 May", "17/05/1990", "1990-13-01", "1990-00-10", "1990-05-32", "05-17")) {
            assertNull(text, ContactPickerModule.parseBirthday(text))
        }
    }

    @Test
    fun leavesOutADayTheMonthDoesNotHave() {
        for (text in listOf("1990-02-31", "1990-02-29", "1990-04-31", "--02-30", "1604-02-30")) {
            assertNull(text, ContactPickerModule.parseBirthday(text))
        }
        val leapDay = Birthday(month = 2, day = 29, year = 1992)
        assertEquals(leapDay, ContactPickerModule.parseBirthday("1992-02-29"))
    }
}
