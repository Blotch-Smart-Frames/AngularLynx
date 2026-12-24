"""Measuring only (issue 1660), never merged: notes a launch's moments to a file."""
def sub(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a, s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)

IOS = "packages/native/templates/ios/App/"
sub(IOS + "SplashScreen.swift", [
    ("import UIKit\n", '''import UIKit

@_cdecl("BenchNote") public func benchNoteC(_ s: UnsafePointer<CChar>) { benchNote(String(cString: s)) }
private let benchLock = NSLock()
let benchEnv = ProcessInfo.processInfo.environment
func benchNote(_ s: String) {
  guard let path = benchEnv["BENCH_OUT"] else { return }
  let at = Date().timeIntervalSince1970 * 1000
  benchLock.lock(); defer { benchLock.unlock() }
  guard let f = fopen(path, "a") else { return }
  fputs(String(format: "%.2f ", at) + s + "\\n", f); fclose(f)
}
'''),
    ("    overlay.isUserInteractionEnabled = false\n",
     '    benchNote("cover-goes")\n    if benchEnv["PASS"] == "1" { overlay.isUserInteractionEnabled = false }\n'),
    ("completion: { _ in overlay.removeFromSuperview() })",
     'completion: { _ in overlay.removeFromSuperview(); benchNote("cover-gone") })'),
])
sub(IOS + "ShellModule.swift", [
    ("  @objc func hideSplashScreen() {\n", '  @objc func hideSplashScreen() {\n    benchNote("ask-background")\n'),
    ("  @objc func markEvent(_ name: String) {\n", '''  @objc func markEvent(_ name: String) {
    if name == "AskDirect" {
      benchNote("ask-direct")
      if benchEnv["DIRECT"] == "1" { DispatchQueue.main.async { SplashScreen.shared.hide() } }
      return
    }
'''),
    ("    ShellModule.fullyDrawn = true\n", '    ShellModule.fullyDrawn = true\n    benchNote("fully-drawn")\n'),
])
# Both ways in each launch: the direct one marks (and hides with DIRECT=1),
# the background one always hides, which does nothing the second time.
sub("packages/runtime/src/lib/splash-screen/splash-screen.ts", [
    ("import { callShell } from '../shell-module';", "import { callOnBackground } from '../background-call';"),
    ("afterNextFlush(() => callShell('hideSplashScreen'));", '''afterNextFlush(() => {
      (globalThis as any).lynx.module('AngularLynxShell').invoke('markEvent', 'AskDirect');
      callOnBackground('callModule', 'native', 'AngularLynxShell', 'hideSplashScreen', []).catch(() => {});
    });'''),
])
P = "benchmarks/harness/probe/BenchProbe.m"
sub(P, [
    ("static os_log_t BenchProbeLog;\n", "static os_log_t BenchProbeLog;\nextern void BenchNote(const char *);\nstatic BOOL BenchAnswered;\n"),
    ("  CFTimeInterval commit = CACurrentMediaTime();\n  os_signpost_event_emit(",
     '  CFTimeInterval commit = CACurrentMediaTime();\n  if (!BenchAnswered) BenchNote("answered");\n  BenchAnswered = YES;\n  os_signpost_event_emit('),
    ("  UIView *view = [window hitTest:location withEvent:nil];\n", '''  UIView *view = [window hitTest:location withEvent:nil];
  if (!BenchAnswered) BenchNote([NSString stringWithFormat:@"tap %@", NSStringFromClass(view.class)].UTF8String);
'''),
    ("@interface BenchTap : NSObject\n@end\n", '''@interface BenchTap : NSObject
@end

static UIView *BenchFindHeart(UIView *v) {
  if ([v.accessibilityLabel isEqualToString:@"Add to favorites"]) return v;
  for (UIView *c in v.subviews) { UIView *f = BenchFindHeart(c); if (f) return f; }
  return nil;
}
static void BenchLocate(void) {
  UIWindow *w = BenchTapWindow();
  UIView *h = w ? BenchFindHeart(w) : nil;
  if (!h) { dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ BenchLocate(); }); return; }
  CGRect r = [h convertRect:h.bounds toView:w];
  BenchNote([NSString stringWithFormat:@"heart %f,%f", CGRectGetMidX(r) / w.bounds.size.width, CGRectGetMidY(r) / w.bounds.size.height].UTF8String);
}
'''),
    ('  const char *point = getenv("BENCH_TAP");\n', '''  if (getenv("BENCH_OUT")) {
    struct kinfo_proc p; size_t n = sizeof p; int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()};
    sysctl(mib, 4, &p, &n, NULL, 0);
    BenchNote([NSString stringWithFormat:@"start %.2f", p.kp_proc.p_starttime.tv_sec * 1000.0 + p.kp_proc.p_starttime.tv_usec / 1000.0].UTF8String);
  }
  if (getenv("BENCH_LOCATE")) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ BenchLocate(); });
  const char *point = getenv("BENCH_TAP");
'''),
])
