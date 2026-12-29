package dev.angularlynx.shell

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.ContentUris
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import java.io.FileNotFoundException
import java.io.IOException

/** Which photos the person lets the app read. */
internal enum class PhotoAccess { ALL, CHOSEN, NONE }

/**
 * What an app asks for to read the photos on Android [sdk]. From Android 14
 * it names READ_MEDIA_VISUAL_USER_SELECTED too, or Android takes the photos
 * the person chose back once the app leaves the screen.
 */
@SuppressLint("InlinedApi")
internal fun photoPermissions(sdk: Int): Array<String> = when {
    sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
    )
    sdk >= Build.VERSION_CODES.TIRAMISU -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
    else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
}

/**
 * What the permissions the app holds let it read on Android [sdk]. With every
 * photo allowed it holds both of Android 14's, and with some of them
 * READ_MEDIA_VISUAL_USER_SELECTED alone.
 */
internal fun photoAccess(sdk: Int, holds: (String) -> Boolean): PhotoAccess {
    val permissions = photoPermissions(sdk)
    return when {
        holds(permissions.first()) -> PhotoAccess.ALL
        permissions.any(holds) -> PhotoAccess.CHOSEN
        else -> PhotoAccess.NONE
    }
}

internal data class PhotoAlbum(val id: String, val title: String, val kind: String, val count: Int)

internal data class AlbumPhoto(
    val id: String,
    val taken: Long?,
    val size: PixelSize,
    val favorite: Boolean,
    val screenshot: Boolean,
)

/**
 * The images in MediaStore, Android's index of the media files on the phone
 * and its memory card, for [PhotoAlbumsModule]. Its rows are only the ones
 * the person lets the app read, with the ones the app saved itself, and
 * leave out what's in the trash or still being written.
 *
 * Nothing here logs or throws with a photo's name or path, which say more
 * about a person than an error needs to.
 */
internal class PhotoStore(private val resolver: ContentResolver) {
    /** A photo that's gone, or that the app may not read. */
    class NotFound : Exception()

    fun albums(): List<PhotoAlbum> {
        val counts = AlbumCounts(HAS_FAVORITES)
        read(ALBUM_COLUMNS, AlbumFilter.EVERYTHING) { row ->
            counts.add(
                folder = row.text(MediaStore.Images.ImageColumns.BUCKET_ID),
                name = row.text(MediaStore.Images.ImageColumns.BUCKET_DISPLAY_NAME),
                favorite = row.favorite(),
            )
        }
        return counts.albums()
    }

    /** The [limit] newest photos in [album] after the first [skip], or in every one without it. */
    fun photos(album: String?, limit: Int, skip: Int): List<AlbumPhoto> {
        val filter = albumFilter(album, HAS_FAVORITES) ?: return emptyList()
        val photos = mutableListOf<AlbumPhoto>()
        read(PHOTO_COLUMNS, filter, limit, skip) { row ->
            val id = row.getLong(row.getColumnIndexOrThrow(MediaStore.Images.ImageColumns._ID))
            photos += AlbumPhoto(
                id = id.toString(),
                taken = row.number(MediaStore.Images.ImageColumns.DATE_TAKEN)?.takeIf { it > 0 },
                size = uprightSize(
                    width = row.number(MediaStore.Images.ImageColumns.WIDTH),
                    height = row.number(MediaStore.Images.ImageColumns.HEIGHT),
                    degrees = row.number(MediaStore.Images.ImageColumns.ORIENTATION),
                ) ?: measure(id),
                favorite = row.favorite(),
                screenshot = isScreenshotFolder(row.text(MediaStore.Images.ImageColumns.BUCKET_DISPLAY_NAME)),
            )
        }
        return photos
    }

    /**
     * The photo as a JPEG no larger than [maxDimension], or null for one
     * Android can't decode. Throws [NotFound] for an [id] that isn't one of
     * the images the app may read: it's a row's number and nothing else, so
     * no id reaches another file.
     */
    fun jpeg(id: String, maxDimension: Int, quality: Double): ScaledJpeg? {
        val row = photoRow(id) ?: throw NotFound()
        var found = false
        read(
            arrayOf(MediaStore.Images.ImageColumns._ID),
            AlbumFilter("${MediaStore.Images.ImageColumns._ID} = ?", listOf(row.toString())),
        ) { found = true }
        if (!found) throw NotFound()
        return try {
            ScaledJpeg.of({ open(row) }, maxDimension, quality)
        } catch (_: FileNotFoundException) {
            // Deleted since the row was read, or since Android last indexed
            // the file.
            throw NotFound()
        }
    }

    private fun open(row: Long) = resolver.openInputStream(ContentUris.withAppendedId(IMAGES, row))

    /**
     * The size of a photo Android's index has none for, as one another app
     * added without its size, or 0 by 0 when it can't be read: that leaves
     * the other photos in the list.
     */
    private fun measure(row: Long): PixelSize =
        try {
            ScaledJpeg.uprightSize { open(row) }
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        } ?: PixelSize(0, 0)

    /** Calls [each] with the cursor at every image [filter] finds, newest first. */
    private fun read(
        columns: Array<String>,
        filter: AlbumFilter,
        limit: Int? = null,
        skip: Int = 0,
        each: (Cursor) -> Unit,
    ) {
        val args = filter.args.toTypedArray()
        val cursor = if (limit != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 11's MediaStore refuses a LIMIT in the sort order.
            resolver.query(
                IMAGES,
                columns,
                Bundle().apply {
                    putString(ContentResolver.QUERY_ARG_SQL_SELECTION, filter.selection)
                    putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args)
                    putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, NEWEST_FIRST)
                    putInt(ContentResolver.QUERY_ARG_LIMIT, limit)
                    putInt(ContentResolver.QUERY_ARG_OFFSET, skip)
                },
                null,
            )
        } else {
            // Android 10's reads one nowhere else.
            val order = if (limit == null) NEWEST_FIRST else "$NEWEST_FIRST LIMIT $limit OFFSET $skip"
            resolver.query(IMAGES, columns, filter.selection, args, order)
        }
        // None is Android's index not answering, which isn't an empty library.
        checkNotNull(cursor) { "Android's photo index didn't answer." }.use { while (it.moveToNext()) each(it) }
    }

    private fun Cursor.text(column: String): String? = getString(getColumnIndexOrThrow(column))

    private fun Cursor.number(column: String): Long? =
        getColumnIndexOrThrow(column).let { if (isNull(it)) null else getLong(it) }

    private fun Cursor.favorite(): Boolean =
        HAS_FAVORITES && number(MediaStore.MediaColumns.IS_FAVORITE) == 1L

    @SuppressLint("InlinedApi")
    private companion object {
        /** Every volume's images: the phone's own and a memory card's. */
        val IMAGES: Uri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI

        /** Whether this Android keeps which photos are favorites. */
        val HAS_FAVORITES = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

        val FAVORITE_COLUMN = if (HAS_FAVORITES) arrayOf(MediaStore.MediaColumns.IS_FAVORITE) else emptyArray()

        // ImageColumns has had the folder's two since the first Android. The
        // documentation says Android 10, when they moved to MediaColumns.
        val ALBUM_COLUMNS = arrayOf(
            MediaStore.Images.ImageColumns.BUCKET_ID,
            MediaStore.Images.ImageColumns.BUCKET_DISPLAY_NAME,
        ) + FAVORITE_COLUMN

        val PHOTO_COLUMNS = arrayOf(
            MediaStore.Images.ImageColumns._ID,
            MediaStore.Images.ImageColumns.BUCKET_DISPLAY_NAME,
            MediaStore.Images.ImageColumns.DATE_TAKEN,
            MediaStore.Images.ImageColumns.WIDTH,
            MediaStore.Images.ImageColumns.HEIGHT,
            MediaStore.Images.ImageColumns.ORIENTATION,
        ) + FAVORITE_COLUMN

        /**
         * By when each was taken, and one that doesn't say (a screenshot, a
         * picture from a chat) by when its file was last changed, the order
         * Android 16 names MEDIA_STANDARD_SORT_ORDER. The id settles a tie,
         * so paging never repeats a photo or misses one.
         */
        const val NEWEST_FIRST =
            "coalesce(${MediaStore.Images.ImageColumns.DATE_TAKEN}, " +
                "${MediaStore.Images.ImageColumns.DATE_MODIFIED} * 1000) DESC, " +
                "${MediaStore.Images.ImageColumns._ID} DESC"
    }
}

/** The whole library's id and its kind. A folder's id is a number, so neither is one's. */
internal const val RECENTS = "recents"

/** The favorites' id and their kind. */
internal const val FAVORITES = "favorites"

/**
 * Makes the albums out of every photo's row, given newest first: the whole
 * library, the favorites on an Android that [hasFavorites], then each folder,
 * the one with the newest photo first. Android has no albums but its folders,
 * and its index refuses to count them by itself.
 */
internal class AlbumCounts(private val hasFavorites: Boolean) {
    private class Folder(val name: String, var count: Int = 0)

    private var all = 0
    private var favorites = 0
    private val folders = LinkedHashMap<String, Folder>()

    fun add(folder: String?, name: String?, favorite: Boolean) {
        all++
        if (favorite) favorites++
        if (folder != null) folders.getOrPut(folder) { Folder(name.orEmpty()) }.count++
    }

    // Android has no names for the first two, and the app knows them by
    // their kind.
    fun albums(): List<PhotoAlbum> = buildList {
        add(PhotoAlbum(RECENTS, "Recents", RECENTS, all))
        if (hasFavorites) add(PhotoAlbum(FAVORITES, "Favorites", FAVORITES, favorites))
        folders.mapTo(this) { (id, folder) -> PhotoAlbum(id, folder.name, "album", folder.count) }
    }
}

/** Which of MediaStore's images to read. */
internal data class AlbumFilter(val selection: String?, val args: List<String> = emptyList()) {
    companion object {
        val EVERYTHING = AlbumFilter(null)
    }
}

/**
 * The images in the album with this [id], or in all of them without one, or
 * null for an id no album has. The id comes from the app, so it only ever
 * goes to Android as an argument, never in the query's own text.
 */
@SuppressLint("InlinedApi")
internal fun albumFilter(id: String?, hasFavorites: Boolean): AlbumFilter? = when {
    id == null || id == RECENTS -> AlbumFilter.EVERYTHING
    id == FAVORITES ->
        if (hasFavorites) AlbumFilter("${MediaStore.MediaColumns.IS_FAVORITE} = 1") else null
    else -> AlbumFilter("${MediaStore.Images.ImageColumns.BUCKET_ID} = ?", listOf(id))
}

/**
 * The number of the row a photo's [id] names, or null for text that isn't
 * one: a path, or another provider's `content://` address, which this app
 * could open and the code that asked couldn't.
 */
internal fun photoRow(id: String): Long? = id.toLongOrNull()?.takeIf { it >= 0 }

/**
 * A photo's size as it's shown, from the one it's stored at and how many
 * [degrees] it's turned to show it, or null when Android's index has none.
 * Android's documentation doesn't say which of the two WIDTH and HEIGHT are:
 * its scanner fills them in from the file as it's stored, before ORIENTATION.
 * This makes them the shape of [PhotoStore.jpeg]'s image, which is upright.
 */
internal fun uprightSize(width: Long?, height: Long?, degrees: Long?): PixelSize? {
    if (width == null || height == null || width <= 0 || height <= 0) return null
    val onItsSide = degrees == 90L || degrees == 270L
    return if (onItsSide) PixelSize(height.toInt(), width.toInt()) else PixelSize(width.toInt(), height.toInt())
}

/**
 * Whether a folder's [name] is the one Android keeps screenshots in
 * (`Environment.DIRECTORY_SCREENSHOTS`), wherever the phone's maker puts it.
 * Android doesn't mark the photos themselves.
 */
internal fun isScreenshotFolder(name: String?): Boolean = name.equals("Screenshots", ignoreCase = true)
