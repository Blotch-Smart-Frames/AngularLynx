package dev.angularlynx.shell

import android.content.Context
import com.lynx.jsbridge.LynxContextModule
import com.lynx.jsbridge.LynxModule
import com.lynx.tasm.behavior.LynxContext
import java.io.File
import java.util.zip.ZipFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Lynx makes a module by reflection, from a constructor with exactly the types
 * it looks for. With another one the app builds, and at run time it has no such
 * module: Lynx only logs that.
 */
class ModuleConstructorsTest {
    @Test
    fun `every module has the constructor Lynx looks for`() {
        val modules = shellClasses().filter { LynxModule::class.java.isAssignableFrom(it) }
        // One of each kind, or the test looked in the wrong place.
        assertTrue(modules.toString(), modules.containsAll(listOf(ShellModule::class.java, LiveActivitiesModule::class.java)))
        val wrong = modules.filter { module ->
            val context = if (LynxContextModule::class.java.isAssignableFrom(module)) LynxContext::class.java else Context::class.java
            module.constructors.none { it.parameterTypes.contentEquals(arrayOf(context, Any::class.java)) }
        }
        assertEquals(emptyList<Class<*>>(), wrong)
    }

    /** The shell's own classes, from the folder or the JAR Gradle runs the tests with. */
    private fun shellClasses(): List<Class<*>> {
        val source = File(ShellModule::class.java.protectionDomain!!.codeSource.location.toURI())
        val files = if (source.isDirectory) {
            source.walk().filter { it.isFile }.map { it.relativeTo(source).invariantSeparatorsPath }.toList()
        } else {
            ZipFile(source).use { jar -> jar.entries().asSequence().map { it.name }.toList() }
        }
        return files
            .filter { it.startsWith("dev/angularlynx/shell/") && it.endsWith(".class") }
            .map { Class.forName(it.removeSuffix(".class").replace('/', '.'), false, javaClass.classLoader) }
    }
}
