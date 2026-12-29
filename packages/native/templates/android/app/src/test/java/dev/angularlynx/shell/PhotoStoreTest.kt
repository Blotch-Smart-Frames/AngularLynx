package dev.angularlynx.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * How [PhotoStore] reads Android's photo index, in the parts that need no
 * phone: which permission each Android version asks for and what an answer
 * lets the app read, how the folders become albums, and that an id the app
 * passes reaches a photo and nothing else. The emulator runs one Android
 * version, with one photo.
 */
class PhotoStoreTest {
    @Test
    fun asksForThePermissionEachVersionHas() {
        assertEquals(listOf(STORAGE), photoPermissions(24).toList())
        assertEquals(listOf(STORAGE), photoPermissions(32).toList())
        assertEquals(listOf(IMAGES), photoPermissions(33).toList())
        // Without the second, Android 14 forgets the photos the person chose.
        assertEquals(listOf(IMAGES, CHOSEN), photoPermissions(34).toList())
        assertEquals(listOf(IMAGES, CHOSEN), photoPermissions(36).toList())
    }

    @Test
    fun readsEveryPhotoOnlyWithTheWholePermission() {
        assertEquals(PhotoAccess.ALL, access(32, STORAGE))
        assertEquals(PhotoAccess.ALL, access(33, IMAGES))
        assertEquals(PhotoAccess.ALL, access(34, IMAGES, CHOSEN))
        assertEquals(PhotoAccess.CHOSEN, access(34, CHOSEN))
        assertEquals(PhotoAccess.NONE, access(34))
        // An update to Android 13 can leave the old permission behind, which
        // reads nothing there.
        assertEquals(PhotoAccess.NONE, access(33, STORAGE))
    }

    @Test
    fun makesAnAlbumOfTheLibraryTheFavoritesAndEachFolder() {
        val counts = AlbumCounts(hasFavorites = true)
        // Newest first, as MediaStore gives them.
        counts.add("7", "Trip", favorite = false)
        counts.add("-42", "Camera", favorite = true)
        counts.add("7", "Trip", favorite = true)

        assertEquals(
            listOf(
                PhotoAlbum("recents", "Recents", "recents", 3),
                PhotoAlbum("favorites", "Favorites", "favorites", 2),
                // The folder with the newest photo first.
                PhotoAlbum("7", "Trip", "album", 2),
                PhotoAlbum("-42", "Camera", "album", 1),
            ),
            counts.albums(),
        )
    }

    @Test
    fun keepsTwoFoldersOfOneNameApart() {
        val counts = AlbumCounts(hasFavorites = true)
        counts.add("1", "Camera", favorite = false)
        counts.add("2", "Camera", favorite = false)

        assertEquals(listOf("1", "2"), counts.albums().filter { it.kind == "album" }.map { it.id })
    }

    @Test
    fun countsAPhotoInNoFolderInTheLibraryAlone() {
        val counts = AlbumCounts(hasFavorites = true)
        counts.add(null, null, favorite = false)
        // One at the top of a memory card has a folder with no name.
        counts.add("3", null, favorite = false)

        assertEquals(
            listOf(
                PhotoAlbum("recents", "Recents", "recents", 2),
                PhotoAlbum("favorites", "Favorites", "favorites", 0),
                PhotoAlbum("3", "", "album", 1),
            ),
            counts.albums(),
        )
    }

    @Test
    fun hasNoFavoritesWhereAndroidKeepsNone() {
        val counts = AlbumCounts(hasFavorites = false)
        counts.add("7", "Trip", favorite = false)

        assertEquals(listOf("recents", "album"), counts.albums().map { it.kind })
        assertNull(albumFilter("favorites", hasFavorites = false))
    }

    @Test
    fun readsTheAlbumTheIdNames() {
        assertEquals(AlbumFilter.EVERYTHING, albumFilter(null, hasFavorites = true))
        assertEquals(AlbumFilter.EVERYTHING, albumFilter("recents", hasFavorites = true))
        assertEquals(AlbumFilter("is_favorite = 1"), albumFilter("favorites", hasFavorites = true))
        assertEquals(AlbumFilter("bucket_id = ?", listOf("-42")), albumFilter("-42", hasFavorites = true))
    }

    @Test
    fun neverPutsAnAlbumsIdInTheQueryItself() {
        val id = "0) OR (1=1"

        val filter = albumFilter(id, hasFavorites = true)!!

        assertFalse(filter.selection!!.contains("1=1"))
        assertEquals(listOf(id), filter.args)
    }

    @Test
    fun takesOnlyARowsNumberForAPhoto() {
        assertEquals(12L, photoRow("12"))
        for (id in listOf(
            "",
            "-1",
            "12/../13",
            "../12",
            "/storage/emulated/0/Pictures/a.jpg",
            "file:///data/data/com.example/files/token",
            "content://com.example.provider/12",
            "content://media/external/file/12",
            "12 OR 1=1",
            "99999999999999999999",
        )) {
            assertNull(id, photoRow(id))
        }
    }

    @Test
    fun givesAPhotosSizeAsItsShown() {
        assertEquals(PixelSize(4000, 3000), uprightSize(4000, 3000, 0))
        assertEquals(PixelSize(4000, 3000), uprightSize(4000, 3000, null))
        assertEquals(PixelSize(4000, 3000), uprightSize(4000, 3000, 180))
        assertEquals(PixelSize(3000, 4000), uprightSize(4000, 3000, 90))
        assertEquals(PixelSize(3000, 4000), uprightSize(4000, 3000, 270))
        // Measured from the file instead.
        assertNull(uprightSize(null, null, 0))
        assertNull(uprightSize(0, 0, 0))
    }

    @Test
    fun knowsAScreenshotByItsFolder() {
        assertTrue(isScreenshotFolder("Screenshots"))
        assertTrue(isScreenshotFolder("screenshots"))
        assertFalse(isScreenshotFolder("Camera"))
        assertFalse(isScreenshotFolder(null))
    }

    @Test
    fun answersAPromptNobodySawFailedRatherThanDenied() {
        // Each call checks the permission itself once Android has answered.
        assertNull(photosPromptError(PermissionPrompt.Ended.Answered(mapOf(IMAGES to false))))
        assertNull(photosPromptError(PermissionPrompt.Ended.NoHost))

        assertEquals("failed", photosPromptError(PermissionPrompt.Ended.Busy)?.code)
        assertEquals("failed", photosPromptError(PermissionPrompt.Ended.Closed)?.code)
        // Android closed it before the person answered. Without an error the
        // module would take it for a refusal, and never ask again.
        assertEquals("failed", photosPromptError(PermissionPrompt.Ended.Answered(emptyMap()))?.code)
    }

    private fun access(sdk: Int, vararg held: String) = photoAccess(sdk) { it in held }

    private companion object {
        const val STORAGE = "android.permission.READ_EXTERNAL_STORAGE"
        const val IMAGES = "android.permission.READ_MEDIA_IMAGES"
        const val CHOSEN = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED"
    }
}
