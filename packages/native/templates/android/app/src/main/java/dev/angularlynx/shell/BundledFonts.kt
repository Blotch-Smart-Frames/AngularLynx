package dev.angularlynx.shell

import android.content.Context
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import com.lynx.tasm.LynxSubErrorCode
import com.lynx.tasm.base.LLog
import com.lynx.tasm.behavior.LynxContext
import com.lynx.tasm.behavior.shadow.text.TextRendererCache
import com.lynx.tasm.behavior.shadow.text.TypefaceCache
import com.lynx.tasm.fontface.FontFace
import com.lynx.tasm.fontface.FontFaceManager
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
 *
 * Lynx asks its providers before the fonts `lynx.addFont()` adds, and keeps
 * the first answer, so a font added under one of these names would never
 * show. replace() puts it in this one's place.
 */
class BundledFonts(context: Context) : TypefaceCache.LazyProvider {
    private val assets = context.applicationContext.assets

    // Lazy, so it's read once MainActivity has told DevServer its address.
    private val files: Map<String, String> by lazy(::readList)

    // With null for a file Android couldn't read, so it's tried only once.
    private val typefaces = HashMap<String, Typeface?>()

    private val main = Handler(Looper.getMainLooper())

    // The families whose font addFont() has replaced. Used on the UI thread.
    private val replaced = HashSet<String>()

    // Counts the LynxViews, so a font that loads after its view has gone
    // isn't given to the next one, whose app hasn't added it. Used on the UI
    // thread.
    private var view = 0

    // TypefaceCache calls this under its own lock, and keeps what it returns.
    override fun getTypeface(fontFamily: String, style: Int): Typeface? {
        val file = files[fontFamily] ?: return null
        // Not getOrPut, which would read a file it has a null for again.
        if (fontFamily !in typefaces) typefaces[fontFamily] = read(file)
        val typeface = typefaces[fontFamily] ?: return null
        // Bold and italic drawn from the one file, as Lynx does for @font-face.
        return Typeface.create(typeface, style)
    }

    /**
     * Has text laid out from now on use the font `lynx.addFont()` has just
     * added for [family], once it's loaded, and then calls [done] with null. If
     * it doesn't load, the packaged font stays, and [done] gets the reason, so
     * addFont() can reject. A family with no packaged font is Lynx's alone, and one Android has too stays Android's, which
     * SystemFontFamilies gives before this class.
     *
     * Loads the font here, rather than have getTypeface() leave the family to
     * Lynx: until the font arrived, Lynx would draw text in a fallback, which
     * it doesn't always draw again.
     *
     * [forView] is what reset() returned for the caller's LynxView. The count
     * itself could already be the next view's: an activity that's finishing
     * can still run its app after a new one has started.
     */
    fun replace(context: LynxContext, forView: Int, family: String, done: (error: String?) -> Unit) {
        if (family !in files || SystemFontFamilies.getTypeface(family, Typeface.NORMAL) != null) {
            done(null)
            return
        }
        // Lynx reads a family's rule once per LynxView. Reading it here, while
        // addFont()'s is the last one set, keeps the stylesheet's from taking
        // its place when the first text with a font-family sets them all.
        val sources = context.getFontFace(family)?.src.orEmpty()
            .filter { it.first == FontFace.TYPE.URL }
            .map { it.second }
        load(context, family, sources.iterator(), forView, done)
    }

    // The first source that loads, as for a `src` in CSS. Lynx reports the
    // result on whichever thread loaded it.
    private fun load(
        context: LynxContext,
        family: String,
        sources: Iterator<String>,
        forView: Int,
        done: (error: String?) -> Unit,
    ) {
        if (!sources.hasNext()) {
            done("Couldn't load the font added as $family")
            return
        }
        FontFaceManager.getInstance().prefetchFont(context, sources.next(), null) { code, _ ->
            if (code == LynxSubErrorCode.E_SUCCESS) {
                // Typeface.create isn't thread-safe before Android 9, where
                // Lynx keeps it to the UI thread too.
                main.post {
                    if (forView == view) use(context, family)
                    done(null)
                }
            } else {
                load(context, family, sources, forView, done)
            }
        }
    }

    private fun use(context: LynxContext, family: String) {
        // Lynx has it from prefetchFont, so this returns it at once.
        val typeface = FontFaceManager.getInstance()
            .getTypeface(context, family, Typeface.NORMAL, null) ?: return
        // Every style, or bold text would still get the packaged font's.
        for (style in Typeface.NORMAL..Typeface.BOLD_ITALIC) {
            TypefaceCache.cacheTypeface(family, style, Typeface.create(typeface, style))
        }
        // Lynx gives a text the layout of an equal one it has drawn, which
        // would still be in the packaged font. Cleared on the engine thread,
        // which lays text out in this shell (MostOnTASM): from here, a text
        // being laid out in the packaged font could be cached after the clear.
        // addFont() resolves on that thread too, in a later task.
        context.runOnTasmThread { TextRendererCache.cache().clearCache() }
        replaced += family
    }

    /**
     * Puts the packaged fonts back, for a new LynxView: Lynx's cache is the
     * process's, and the app starting in the view hasn't added any font yet.
     * Returns the view's number, for replace().
     */
    fun reset(): Int {
        view++
        if (replaced.isEmpty()) return view
        for (family in replaced) TypefaceCache.removePreRegisteredFontCache(family)
        replaced.clear()
        TextRendererCache.cache().clearCache()
        return view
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
