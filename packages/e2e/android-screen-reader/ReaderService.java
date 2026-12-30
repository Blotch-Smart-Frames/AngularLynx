package dev.angularlynx.e2e.reader;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.graphics.Rect;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.FileDescriptor;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Stands in for TalkBack, which CI's emulator doesn't have: an accessibility
 * service that turns touch exploration on and off, as TalkBack does as it
 * starts and stops, and reads and clicks what TalkBack would reach.
 *
 * It does what src/native/late-screen-reader.ts asks through
 * `adb shell dumpsys activity service`, and answers in what that prints, each
 * line after "reader|":
 *
 * - `explore on` or `explore off`: "done".
 * - `tree <app>`: a line for each element with a name,
 *   "node|<click or ->|<left>,<top>,<right>,<bottom>|<name>", then "done".
 * - `click <app> <name>`: "done", or "refused" when the app has no such
 *   control or it doesn't answer.
 */
public class ReaderService extends AccessibilityService {
  @Override
  protected void onServiceConnected() {
    // Each answer is the app's own, not one Android remembers.
    setCacheEnabled(false);
  }

  @Override
  public void onAccessibilityEvent(AccessibilityEvent event) {}

  @Override
  public void onInterrupt() {}

  @Override
  protected void dump(FileDescriptor fd, PrintWriter out, String[] args) {
    String command = args.length > 1 ? args[0] : "";
    boolean done = true;
    if (command.equals("explore")) {
      explore(args[1].equals("on"));
    } else if (command.equals("tree")) {
      for (AccessibilityNodeInfo node : nodes(args[1])) print(node, out);
    } else if (command.equals("click")) {
      done = click(args[1], String.join(" ", Arrays.copyOfRange(args, 2, args.length)));
    }
    out.println(done ? "reader|done" : "reader|refused");
  }

  private void explore(boolean on) {
    AccessibilityServiceInfo info = getServiceInfo();
    if (on) {
      info.flags |= AccessibilityServiceInfo.FLAG_REQUEST_TOUCH_EXPLORATION_MODE;
    } else {
      info.flags &= ~AccessibilityServiceInfo.FLAG_REQUEST_TOUCH_EXPLORATION_MODE;
    }
    setServiceInfo(info);
  }

  /** What the app has on the screen, in every window: a dialog is in its own. */
  private List<AccessibilityNodeInfo> nodes(String app) {
    List<AccessibilityNodeInfo> nodes = new ArrayList<>();
    for (AccessibilityWindowInfo window : getWindows()) {
      AccessibilityNodeInfo root = window.getRoot();
      if (root != null && app.contentEquals(String.valueOf(root.getPackageName()))) add(root, nodes);
    }
    return nodes;
  }

  private void add(AccessibilityNodeInfo node, List<AccessibilityNodeInfo> nodes) {
    if (node.isVisibleToUser()) nodes.add(node);
    for (int i = 0; i < node.getChildCount(); i++) {
      // Null when the app took it away in the meantime.
      AccessibilityNodeInfo child = node.getChild(i);
      if (child != null) add(child, nodes);
    }
  }

  private String nameOf(AccessibilityNodeInfo node) {
    CharSequence name = node.getContentDescription();
    if (name == null || name.length() == 0) name = node.getText();
    return name == null ? "" : name.toString().trim().replaceAll("\\s+", " ");
  }

  private void print(AccessibilityNodeInfo node, PrintWriter out) {
    String name = nameOf(node);
    if (name.isEmpty()) return;
    Rect bounds = new Rect();
    node.getBoundsInScreen(bounds);
    out.println(
        "reader|node|" + (node.isClickable() ? "click" : "-") + "|"
            + bounds.left + "," + bounds.top + "," + bounds.right + "," + bounds.bottom + "|" + name);
  }

  private boolean click(String app, String name) {
    for (AccessibilityNodeInfo node : nodes(app)) {
      if (node.isClickable() && nameOf(node).equals(name)) {
        return node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
      }
    }
    return false;
  }
}
