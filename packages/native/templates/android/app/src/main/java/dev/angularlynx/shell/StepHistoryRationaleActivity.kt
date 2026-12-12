package dev.angularlynx.shell

import android.app.Activity
import android.os.Bundle
import android.text.util.Linkify
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The screen Health Connect opens from its permissions page when the person
 * asks why the app reads their steps (StepHistory.kt): the app's name and
 * angular.json's `permissions.stepHistory`, with any web address in it a
 * link, such as the app's privacy policy's.
 *
 * Health Connect shows its permission request only to an app that declares
 * a screen for it: this activity for Android 13 and earlier
 * (`androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE`), and an alias of it
 * for Android 14 and later (`VIEW_PERMISSION_USAGE`), which the generator
 * writes into the manifest with the reason
 * (`res/values/step_history.xml`). An app without
 * `permissions.stepHistory` has neither.
 */
class StepHistoryRationaleActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val padding = (24 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(
                TextView(this@StepHistoryRationaleActivity).apply {
                    setTextAppearance(android.R.style.TextAppearance_Material_Headline)
                    setText(R.string.app_name)
                },
            )
            addView(
                TextView(this@StepHistoryRationaleActivity).apply {
                    setTextAppearance(android.R.style.TextAppearance_Material_Body1)
                    // Before the text, which it links as it's set.
                    autoLinkMask = Linkify.WEB_URLS
                    setText(R.string.angular_lynx_step_history_reason)
                    setPadding(0, padding / 2, 0, 0)
                },
            )
        }
        val scroll = ScrollView(this).apply {
            addView(content)
            setPadding(padding, padding, padding, padding)
        }
        // Android 15 draws an app that targets it under the system bars, so
        // the text keeps clear of them there. Earlier versions draw it
        // between them, and Android 14 didn't call this, hence the padding
        // set above.
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left + padding, bars.top + padding, bars.right + padding, bars.bottom + padding)
            insets
        }
        setContentView(scroll)
    }
}
