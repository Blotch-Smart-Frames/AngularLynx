package dev.angularlynx.shell

/**
 * Makes one of the shell's elements for a test. An element's constructor, like
 * a view's, needs a phone's screen, and these tests have none.
 */
internal fun withoutConstructor(type: Class<*>): Any {
    val unsafe = Class.forName("sun.misc.Unsafe")
    val instance = unsafe.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
    return unsafe.getMethod("allocateInstance", Class::class.java).invoke(instance, type)
}
