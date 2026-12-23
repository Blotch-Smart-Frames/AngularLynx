package dev.angularlynx.shell

import android.content.Context
import android.graphics.Typeface
import com.lynx.tasm.base.LLog
import com.lynx.tasm.behavior.shadow.text.TypefaceCache
import org.json.JSONArray

/**
 * Gives Lynx the fonts of the app's `@font-face` rules at the first text that
 * names one.
 *
 * Lynx loads an `@font-face` font in the background, starting at that text,
 * and draws the text in the next font it finds. It draws it again when the
 * font arrives only if it found no other in the `font-family` list, so text
 * with an installed fallback stayed in the fallback.
 *
 * The build plugin puts the main bundle's fonts in assets/ as files, listed in
 * fonts.json (its bundled-fonts.ts). Each is read when a text first needs it,
 * so a font the first screen doesn't use costs nothing at launch. A font that
 * isn't here, or that Android can't read, returns null, and Lynx loads it from
 * the bundle. So do all of them in the app `ng serve --platform android` runs,
 * whose bundle comes from the dev server: an ejected project still has the
 * last `ng build`'s files, which can be older.
 */
class BundledFonts(context: Context) : TypefaceCache.LazyProvider {
    private val assets = context.applicationContext.assets

    // Lazy, so it's read once MainActivity has told DevServer its address.
    private val files: Map<String, String> by lazy(::readList)

    // With null for a file Android couldn't read, so it's tried only once.
    private val typefaces = HashMap<String, Typeface?>()

    // TypefaceCache calls this under its own lock, and keeps what it returns.
    override fun getTypeface(fontFamily: String, style: Int): Typeface? {
        val file = files[fontFamily] ?: return null
        // Not getOrPut, which would read a file it has a null for again.
        if (fontFamily !in typefaces) typefaces[fontFamily] = read(file)
        val typeface = typefaces[fontFamily] ?: return null
        // Bold and italic drawn from the one file, as Lynx does for @font-face.
        return Typeface.create(typeface, style)
    }

    private fun readList(): Map<String, String> {
        if (DevServer.remoteUrl("$DIR/$LIST") != null) return emptyMap()
        // No list: the app has no fonts.
        if (assets.list(DIR)?.contains(LIST) != true) return emptyMap()
        return try {
            val fonts = JSONArray(assets.open("$DIR/$LIST").use { it.reader().readText() })
            (0 until fonts.length()).map(fonts::getJSONObject)
                .associate { it.getString("family") to "$DIR/${it.getString("file")}" }
        } catch (error: Exception) {
            LLog.w(TAG, "Couldn't read $DIR/$LIST: ${error.message}")
            emptyMap()
        }
    }

    private fun read(file: String): Typeface? = try {
        // Throws for a file that isn't there, but for one that isn't a font
        // gives back the default font, which would stop Lynx trying its own.
        Typeface.createFromAsset(assets, file).takeIf { it !== Typeface.DEFAULT }
            ?: throw RuntimeException("not a font")
    } catch (error: RuntimeException) {
        LLog.w(TAG, "Couldn't read the font $file: ${error.message}")
        null
    }

    private companion object {
        const val TAG = "BundledFonts"
        const val DIR = "angular-lynx-fonts"
        const val LIST = "fonts.json"
    }
}
