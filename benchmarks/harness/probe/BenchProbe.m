// The benchmark's probe: the same few marks in every app, made in UIKit rather
// than in each framework, so a tap is timed the same way whatever answers it.
// (benchmarks/SPEC.md, "Probe".)
//
// Every app compiles this file. It does nothing unless the app is launched
// with BENCH_PROBE=1 in its environment, which the harness passes
// (`xctrace record --env`), so the launch benchmarks run without it.
//
// It also times the launch from inside the app, for ios_session.py, when the
// app is launched with BENCH_TIMING=<token> in its environment ("Timing",
// at the end of this file). The two are independent: either, both or
// neither can be on.
//
// And it hands a Lynx app the screen to open on at launch, when the app is
// launched with BENCH_SCREEN=<screen> in its environment ("Screen", near
// the end), as each other app's own native code does.
//
// And it signposts a UIScrollView's scrolling the way Flutter's app signposts
// its own list's, to check the scroll test's two measures against each
// other, when the app is launched with BENCH_SCROLL_CHECK=1 ("Scroll check",
// at the very end).
//
// And it measures how much of a list is blank while it scrolls, for
// ios_scroll.py's --blank, when the app is launched with BENCH_BLANK=<token>
// in its environment ("Blank", before "Screen").
//
// And it taps the app itself, from its first window on, for the first tap
// benchmark, when the app is launched with BENCH_TAP=<x>,<y> in its
// environment ("Tap", after "Screen").
//
// It emits os_signpost events in the Points of Interest category, which the
// harness reads with Instruments, as it reads fully drawn:
//
// - "Touch": a touch reaching the app, in -[UIApplication sendEvent:], before
//   UIKit hands it to a view: `phase=down|up now=<s> hid=<s>`. `now` is when
//   the app got it, `hid` the touch's own timestamp (UIEvent.timestamp, when
//   the touch screen reported it). Both are CACurrentMediaTime() in whole
//   microseconds, as every time in these messages is: Instruments shows a
//   %f to four decimals, which would cut a time to a tenth of a millisecond.
// - "Commit": the end of a main run loop pass that changed a watched
//   property, after Core Animation has committed that pass's transaction, so
//   the change is on its way to the render server: `changes=<n> first=<s>
//   last=<s> commit=<s>`.
// - "Frame": the next display link tick after that commit, whose
//   `targetTimestamp` is the frame the commit can first be shown in:
//   `target=<s> commit=<s> changes=<n>`.
// - "Stall": the busy screen's moving box (the third sentinel color) stood
//   still on screen for one or more display link ticks in a row, or the
//   ticks themselves came late (the main thread was busy), then it moved
//   again: `from=<s> to=<s> ticks=<n>`, from the last tick it moved at to
//   the next. Read from its presentation layer, which is what the screen
//   shows, whether the app moves the layer each frame or Core Animation
//   does.
//
// The watched properties are the ones a benchmark screen changes, chosen so
// that no framework sets them for anything else:
//
// - a layer's background color set to one of the sentinel colors below
//   (CALayer is where UIKit, Lynx and React Native all end up setting a
//   view's background);
// - a view's accessibility label changing from one of the Pokédex's heart's
//   two labels to the other ("Add to favorites" becomes "Remove from
//   favorites", and back). Only those: counting any label that changed put
//   React Native's first tap about 20 ms before its Pokédex was fully
//   drawn, and with the heart's alone its first change came about 125 ms
//   later, so some other label changes there as the app starts.
//
// Watching UIKit means the time includes everything each framework does
// between a touch and the native view: its threads, its handlers, its diff
// and its mounting.

#import <QuartzCore/QuartzCore.h>
#import <dlfcn.h>
#import <mach/mach.h>
#import <mach/mach_time.h>
#import <math.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import <os/lock.h>
#import <os/signpost.h>
#import <sys/sysctl.h>
#import <time.h>

static os_log_t BenchProbeLog;

// Changes seen since the last commit the probe reported, and that commit.
static NSUInteger BenchProbeChanges;
static CFTimeInterval BenchProbeFirstChange;
static CFTimeInterval BenchProbeLastChange;
static NSUInteger BenchProbePendingChanges;
static CFTimeInterval BenchProbePendingCommit;
static CADisplayLink *BenchProbeLink;

// The busy screen's moving box, and where it was at the last tick.
static __weak CALayer *BenchProbeMover;
static CADisplayLink *BenchProbeMoverLink;
static CGFloat BenchProbeMoverX = NAN;
static CFTimeInterval BenchProbeMovedAt;
static NSUInteger BenchProbeStillTicks;
static CFTimeInterval BenchProbeLastTick;

// The sentinel colors, as 8-bit sRGB: the tap screen's box and the update
// screen's rows switch between the first two; the third is the busy
// screen's moving box; the fourth is the row marker, a 1-pt strip down each
// row of a Pokédex launched on a `pokedex` screen ("Blank", below), near
// enough to white that a row looks the same with it.
static const uint8_t BenchProbeSentinels[][3] = {
    {0xFE, 0x01, 0x02},
    {0x02, 0x01, 0xFE},
    {0x01, 0xFE, 0x02},
    {0xFE, 0xFE, 0xFD},
};
static const int BenchProbeMoverSentinel = 2;
static const int BenchProbeRowSentinel = 3;

// "Blank"'s, defined there: whether it's on, and what it does with a layer
// whose background is or was the row marker.
static const char *BenchBlankToken;
static void BenchBlankNoteBackground(CALayer *layer, BOOL marker);

// Which sentinel the color is (an index into BenchProbeSentinels), or -1.
static int BenchProbeSentinel(CGColorRef color) {
  if (color == NULL) return -1;
  // Each framework makes its colors in its own color space (sRGB, extended
  // sRGB, the device's RGB); converting to sRGB compares them alike.
  CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGColorRef converted =
      CGColorCreateCopyByMatchingToColorSpace(srgb, kCGRenderingIntentDefault, color, NULL);
  CGColorSpaceRelease(srgb);
  if (converted == NULL) return -1;
  int match = -1;
  if (CGColorGetNumberOfComponents(converted) == 4) {
    const CGFloat *c = CGColorGetComponents(converted);
    for (size_t i = 0; i < sizeof(BenchProbeSentinels) / sizeof(BenchProbeSentinels[0]); i++) {
      if (fabs(c[0] * 255 - BenchProbeSentinels[i][0]) < 0.6 &&
          fabs(c[1] * 255 - BenchProbeSentinels[i][1]) < 0.6 &&
          fabs(c[2] * 255 - BenchProbeSentinels[i][2]) < 0.6) {
        match = (int)i;
        break;
      }
    }
  }
  CGColorRelease(converted);
  return match;
}

@interface BenchProbeTicker : NSObject
@end

// Times go out as whole microseconds (see "Touch" above).
static unsigned long long BenchProbeMicros(CFTimeInterval seconds) {
  return (unsigned long long)llround(seconds * 1e6);
}

@implementation BenchProbeTicker
- (void)tick:(CADisplayLink *)link {
  if (BenchProbePendingChanges == 0) {
    link.paused = YES;
    return;
  }
  os_signpost_event_emit(BenchProbeLog, OS_SIGNPOST_ID_EXCLUSIVE, "Frame",
                         "target=%llu commit=%llu changes=%lu", BenchProbeMicros(link.targetTimestamp),
                         BenchProbeMicros(BenchProbePendingCommit), (unsigned long)BenchProbePendingChanges);
  BenchProbePendingChanges = 0;
}
@end

@interface BenchProbeMoverTicker : NSObject
@end

@implementation BenchProbeMoverTicker
- (void)tick:(CADisplayLink *)link {
  CALayer *layer = BenchProbeMover.presentationLayer ?: BenchProbeMover;
  if (layer == nil) return;
  // A tick that came late is frames the main thread couldn't draw at all,
  // whatever moves the box: counted as still.
  CFTimeInterval frame = link.targetTimestamp - link.timestamp;
  if (BenchProbeLastTick > 0 && frame > 0) {
    CFTimeInterval late = link.timestamp - BenchProbeLastTick;
    if (late > frame * 1.5) BenchProbeStillTicks += (NSUInteger)llround(late / frame) - 1;
  }
  BenchProbeLastTick = link.timestamp;
  // Where the box is drawn, along the line it moves on: its position and
  // its transform's translation, which is what an animation changes.
  CGFloat x = layer.position.x + layer.transform.m41;
  if (x == BenchProbeMoverX) {
    BenchProbeStillTicks++;
    return;
  }
  if (BenchProbeStillTicks > 0 && !isnan(BenchProbeMoverX)) {
    os_signpost_event_emit(BenchProbeLog, OS_SIGNPOST_ID_EXCLUSIVE, "Stall",
                           "from=%llu to=%llu ticks=%lu", BenchProbeMicros(BenchProbeMovedAt),
                           BenchProbeMicros(link.timestamp),
                           (unsigned long)BenchProbeStillTicks);
  }
  BenchProbeStillTicks = 0;
  BenchProbeMoverX = x;
  BenchProbeMovedAt = link.timestamp;
}
@end

static BenchProbeTicker *BenchProbeTickerInstance;
static BenchProbeMoverTicker *BenchProbeMoverTickerInstance;

// Starts watching the busy screen's box once a layer is given its color.
static void BenchProbeWatchMover(CALayer *layer) {
  BenchProbeMover = layer;
  if (BenchProbeMoverLink != nil) return;
  BenchProbeMoverTickerInstance = [BenchProbeMoverTicker new];
  BenchProbeMoverLink = [CADisplayLink displayLinkWithTarget:BenchProbeMoverTickerInstance
                                                    selector:@selector(tick:)];
  BenchProbeMoverLink.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
  [BenchProbeMoverLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
}

// UIKit's setters run on the main thread; so does everything here.
static void BenchProbeNoteChange(void) {
  if (![NSThread isMainThread]) return;
  CFTimeInterval now = CACurrentMediaTime();
  if (BenchProbeChanges == 0) BenchProbeFirstChange = now;
  BenchProbeLastChange = now;
  BenchProbeChanges++;
}

// After Core Animation's own commit at the end of a run loop pass (its
// observer's order is 2000000), so the pass's changes are committed.
static void BenchProbeAfterCommit(CFRunLoopObserverRef observer, CFRunLoopActivity activity,
                                  void *info) {
  if (BenchProbeChanges == 0) return;
  CFTimeInterval commit = CACurrentMediaTime();
  os_signpost_event_emit(BenchProbeLog, OS_SIGNPOST_ID_EXCLUSIVE, "Commit",
                         "changes=%lu first=%llu last=%llu commit=%llu",
                         (unsigned long)BenchProbeChanges, BenchProbeMicros(BenchProbeFirstChange),
                         BenchProbeMicros(BenchProbeLastChange), BenchProbeMicros(commit));
  BenchProbePendingChanges += BenchProbeChanges;
  BenchProbePendingCommit = commit;
  BenchProbeChanges = 0;
  BenchProbeLink.paused = NO;
}

static IMP BenchProbeSwap(Class cls, SEL selector, IMP replacement);
static void (*BenchProbeOriginalSetBackgroundColor)(id, SEL, CGColorRef);
static void BenchProbeSetBackgroundColor(id self, SEL _cmd, CGColorRef color) {
  BenchProbeOriginalSetBackgroundColor(self, _cmd, color);
  int sentinel = BenchProbeSentinel(color);
  // Every background goes to "Blank" when it's on, a marker or not: a layer
  // that was a row's marker and is given another color is no longer one.
  if (BenchBlankToken != NULL) BenchBlankNoteBackground(self, sentinel == BenchProbeRowSentinel);
  // The rest is the probe's own, which may be off when "Blank" is on.
  if (BenchProbeLog == NULL) return;
  if (sentinel == BenchProbeMoverSentinel) {
    if ([NSThread isMainThread]) BenchProbeWatchMover(self);
  } else if (sentinel >= 0 && sentinel != BenchProbeRowSentinel) {
    BenchProbeNoteChange();
  }
}

// Swaps CALayer's background setter once, for the probe, "Blank" or both,
// whichever +load runs first.
static void BenchProbeWatchBackgrounds(void) {
  if (BenchProbeOriginalSetBackgroundColor != NULL) return;
  BenchProbeOriginalSetBackgroundColor = (void *)BenchProbeSwap(
      [CALayer class], @selector(setBackgroundColor:), (IMP)BenchProbeSetBackgroundColor);
}

// The heart's two labels (see "watched properties" above).
static BOOL BenchProbeIsHeartLabel(NSString *label) {
  return [label isEqualToString:@"Add to favorites"] || [label isEqualToString:@"Remove from favorites"];
}

static void (*BenchProbeOriginalSetAccessibilityLabel)(id, SEL, NSString *);
static void BenchProbeSetAccessibilityLabel(id self, SEL _cmd, NSString *label) {
  NSString *before = [self accessibilityLabel];
  BenchProbeOriginalSetAccessibilityLabel(self, _cmd, label);
  if (BenchProbeIsHeartLabel(before) && BenchProbeIsHeartLabel(label) && ![before isEqualToString:label]) {
    BenchProbeNoteChange();
  }
}

static void (*BenchProbeOriginalSendEvent)(id, SEL, UIEvent *);
static void BenchProbeSendEvent(id self, SEL _cmd, UIEvent *event) {
  if (event.type == UIEventTypeTouches) {
    CFTimeInterval now = CACurrentMediaTime();
    for (UITouch *touch in event.allTouches) {
      const char *phase = touch.phase == UITouchPhaseBegan                                 ? "down"
                          : (touch.phase == UITouchPhaseEnded || touch.phase == UITouchPhaseCancelled) ? "up"
                                                                                         : NULL;
      if (phase == NULL) continue;
      os_signpost_event_emit(BenchProbeLog, OS_SIGNPOST_ID_EXCLUSIVE, "Touch",
                             "phase=%{public}s now=%llu hid=%llu", phase, BenchProbeMicros(now),
                             BenchProbeMicros(touch.timestamp));
    }
  }
  BenchProbeOriginalSendEvent(self, _cmd, event);
}

// Replaces cls's own method, adding it there first if cls only inherits it,
// so the swap doesn't reach the superclass's other subclasses.
static IMP BenchProbeSwap(Class cls, SEL selector, IMP replacement) {
  Method method = class_getInstanceMethod(cls, selector);
  if (method == NULL) return NULL;
  class_addMethod(cls, selector, method_getImplementation(method), method_getTypeEncoding(method));
  return method_setImplementation(class_getInstanceMethod(cls, selector), replacement);
}

@interface BenchProbe : NSObject
@end

@implementation BenchProbe
+ (void)load {
  const char *enabled = getenv("BENCH_PROBE");
  if (enabled == NULL || strcmp(enabled, "1") != 0) return;
  BenchProbeLog = os_log_create("com.angularlynx.bench.probe", "PointsOfInterest");

  BenchProbeWatchBackgrounds();
  BenchProbeOriginalSetAccessibilityLabel = (void *)BenchProbeSwap(
      [UIView class], @selector(setAccessibilityLabel:), (IMP)BenchProbeSetAccessibilityLabel);
  BenchProbeOriginalSendEvent = (void *)BenchProbeSwap(
      [UIApplication class], @selector(sendEvent:), (IMP)BenchProbeSendEvent);

  CFRunLoopObserverRef observer = CFRunLoopObserverCreate(
      NULL, kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, 2000001, BenchProbeAfterCommit, NULL);
  CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);

  BenchProbeTickerInstance = [BenchProbeTicker new];
  BenchProbeLink = [CADisplayLink displayLinkWithTarget:BenchProbeTickerInstance
                                               selector:@selector(tick:)];
  // As fast as the app may draw, so a frame isn't rounded up to a slower
  // tick: 120 Hz on a ProMotion iPhone for an app that opts in
  // (CADisableMinimumFrameDurationOnPhone), 60 Hz otherwise, as the app's
  // own drawing is.
  BenchProbeLink.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
  BenchProbeLink.paused = YES;
  [BenchProbeLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
}
@end

// MARK: - Timing
//
// The launch and mount benchmarks' times, measured by the app itself rather
// than by an Instruments recording of each launch (benchmarks/SPEC.md,
// "Timing"). On only when the app is launched with BENCH_TIMING=<token> in
// its environment: ios_session.py passes a new token with each launch, and
// reads it back to know the report is that launch's.
//
// Every time is the wall clock (CLOCK_REALTIME) in nanoseconds, the clock
// the kernel stamps a process's start with, so each one is a duration from
// the process starting:
//
// - start: the kernel's start time of this process (sysctl KERN_PROC_PID),
//   when launchd spawned it, before dyld loaded anything.
// - first_frame: the end of the first main run loop pass, after Core
//   Animation's commit, in which one of the app's windows was visible: the
//   app's first frame on its way to the render server. For an app that keeps
//   a splash screen up, that frame is the splash screen.
// - fully_drawn: the app's first fully drawn mark (TTFD, or the Lynx shell's
//   Fully Drawn), taken where the app makes it.
// - mount_start: its earliest MountStart mark.
// - app_report: what the app measured itself, when it hands the probe a mark
//   named "Report <json>" (the rows screen's steps, benchmarks/SPEC.md,
//   "Rows"), as that JSON's text.
//
// The marks reach the probe the same way in every app, at the moment the app
// emits its signpost: each app's native module posts a BenchMark
// notification with the mark's name, which is delivered on the posting
// thread; the Lynx apps' shell (generated by `ng build --platform ios`, so
// not the benchmark's to edit) has its reportFullyDrawn and markEvent:
// methods wrapped instead, which the shell's module system calls by
// selector. Either way the time is taken on the thread that marks, before
// the call returns.
//
// The report is a JSON file in the app's container,
// Library/Caches/bench-timing.json, which the harness copies off the phone
// (devicectl) or reads from the Simulator's container: no network request,
// so it needs no local network permission and adds no traffic to the
// fixture server's. It's written on a background queue once the app is
// fully drawn, and again with the memory (task_info's physical footprint, as
// Xcode's gauge and Activity Monitor read it, and its peak) at
// BENCH_MEMORY_AT seconds after the process started, when that's set.

static const char *BenchTimingToken;
static os_unfair_lock BenchTimingLock = OS_UNFAIR_LOCK_INIT;
static uint64_t BenchTimingStart;
static uint64_t BenchTimingFirstFrame;
static uint64_t BenchTimingFullyDrawn;
static uint64_t BenchTimingMountStart;
// The app's own report of what it measured, as the rows screen's steps:
// the text after "Report " in its mark, kept as it came (JSON).
static NSString *BenchTimingAppReport;
static double BenchTimingMemoryAt;
// The memory reading, once made: every write after it carries it, as each
// write replaces the file.
static uint64_t BenchTimingMemory;
static uint64_t BenchTimingPeakMemory;
static uint64_t BenchTimingMemoryReadAt;

static uint64_t BenchTimingNow(void) { return clock_gettime_nsec_np(CLOCK_REALTIME); }

// When the kernel started this process, in the same clock as BenchTimingNow.
static uint64_t BenchTimingProcessStart(void) {
  struct kinfo_proc info;
  size_t size = sizeof(info);
  int name[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()};
  if (sysctl(name, 4, &info, &size, NULL, 0) != 0 || size == 0) return 0;
  struct timeval start = info.kp_proc.p_starttime;
  return (uint64_t)start.tv_sec * NSEC_PER_SEC + (uint64_t)start.tv_usec * NSEC_PER_USEC;
}

static NSString *BenchTimingThermalState(void) {
  switch (NSProcessInfo.processInfo.thermalState) {
    case NSProcessInfoThermalStateNominal: return @"Nominal";
    case NSProcessInfoThermalStateFair: return @"Fair";
    case NSProcessInfoThermalStateSerious: return @"Serious";
    case NSProcessInfoThermalStateCritical: return @"Critical";
  }
  return @"Unknown";
}

// Writes what's known so far. readMemory reads the footprint first.
static void BenchTimingWrite(BOOL readMemory) {
  if (readMemory) {
    task_vm_info_data_t vm;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &count) == KERN_SUCCESS) {
      os_unfair_lock_lock(&BenchTimingLock);
      BenchTimingMemory = vm.phys_footprint;
      if (count >= TASK_VM_INFO_REV4_COUNT) BenchTimingPeakMemory = vm.ledger_phys_footprint_peak;
      BenchTimingMemoryReadAt = BenchTimingNow();
      os_unfair_lock_unlock(&BenchTimingLock);
    }
  }
  os_unfair_lock_lock(&BenchTimingLock);
  NSMutableDictionary *report = [@{
    @"token" : @(BenchTimingToken),
    @"pid" : @(getpid()),
    @"start_ns" : @(BenchTimingStart),
    // iOS can start an app's process ahead of time, before anyone opens it
    // (prewarming), and runs it only up to its main(): its start would then
    // say nothing of the launch. The harness drops such a run.
    @"prewarmed" : @(getenv("ActivePrewarm") != NULL && strcmp(getenv("ActivePrewarm"), "1") == 0),
    @"thermal_state" : BenchTimingThermalState(),
  } mutableCopy];
  if (BenchTimingFirstFrame) report[@"first_frame_ns"] = @(BenchTimingFirstFrame);
  if (BenchTimingFullyDrawn) report[@"fully_drawn_ns"] = @(BenchTimingFullyDrawn);
  if (BenchTimingMountStart) report[@"mount_start_ns"] = @(BenchTimingMountStart);
  if (BenchTimingAppReport) report[@"app_report"] = BenchTimingAppReport;
  if (BenchTimingMemoryReadAt) {
    report[@"memory_bytes"] = @(BenchTimingMemory);
    if (BenchTimingPeakMemory) report[@"peak_memory_bytes"] = @(BenchTimingPeakMemory);
    report[@"memory_at_ns"] = @(BenchTimingMemoryReadAt);
  }
  os_unfair_lock_unlock(&BenchTimingLock);
  NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:NULL];
  NSString *caches = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject;
  [json writeToFile:[caches stringByAppendingPathComponent:@"bench-timing.json"] atomically:YES];
}

// Every write goes through one serial queue, so a later report can't be
// overwritten by an earlier one, and none holds the lock the app's threads
// take at a mark while it writes.
static dispatch_queue_t BenchTimingQueue;

static void BenchTimingWriteLater(BOOL readMemory, double delay) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), BenchTimingQueue, ^{
    BenchTimingWrite(readMemory);
  });
}

// A mark the app made, by its signpost's name: the shell's Mark event passes
// its message (MountStart) instead.
static void BenchTimingMark(NSString *name) {
  uint64_t now = BenchTimingNow();
  if (![name isKindOfClass:[NSString class]]) return;
  BOOL write = NO;
  os_unfair_lock_lock(&BenchTimingLock);
  if ([name isEqualToString:@"TTFD"] || [name isEqualToString:@"Fully Drawn"]) {
    // The first only, as the harness read the trace's.
    if (BenchTimingFullyDrawn == 0) {
      BenchTimingFullyDrawn = now;
      write = YES;
    }
  } else if ([name isEqualToString:@"MountStart"]) {
    // The earliest: a ReactLynx screen marks it from each of its threads.
    if (BenchTimingMountStart == 0 || now < BenchTimingMountStart) BenchTimingMountStart = now;
  } else if ([name hasPrefix:@"Report "]) {
    // The rows screen's times, which the app measured itself: the harness
    // waits for them in the report rather than for a mark's time.
    BenchTimingAppReport = [[name substringFromIndex:7] copy];
    write = YES;
  }
  os_unfair_lock_unlock(&BenchTimingLock);
  // Off the marking thread, which is the app's own (its JavaScript's, or the
  // main thread), so the write takes nothing from what's measured.
  if (write) BenchTimingWriteLater(NO, 0);
}

static BOOL BenchTimingWindowVisible(void) {
  UIApplication *application = UIApplication.sharedApplication;
  if (application == nil) return NO;
  for (UIScene *scene in application.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) {
      if (!window.hidden) return YES;
    }
  }
  return NO;
}

// How long the main run loop may go without sleeping before the end of a
// pass is taken from the start of the next one instead (BenchTimingAfterCommit,
// and "Blank"'s first row), in nanoseconds.
//
// A frame is timed when the run loop is about to sleep (or exits), after
// Core Animation's commit, as a rule. A main thread with work always due
// never sleeps, though: an app busy from its launch on
// (pokedex?busy=…&from=launch) in NativeScript or Flutter, whose busy thread
// is the main thread, ran hundreds of passes without one on the Simulator,
// and its first frame and first row were never timed (issue #1639). So the
// start of the pass after the one that carried the frame stands in for its
// end, but only once the run loop has gone this long since without
// sleeping: an app's launch often runs a few passes in a row without
// sleeping, and taking the first of those would time its frame a few
// milliseconds earlier than the harness always has (10 ms in both Lynx apps
// on the Simulator), while a run loop that never sleeps waits only this long
// for its time to be written.
static const uint64_t BenchPassEndWait = NSEC_PER_SEC;

// Whether a window was visible at the start of the main run loop pass under
// way, and the start of the first pass after one that had it visible
// (BenchTimingAfterCommit's kCFRunLoopBeforeTimers).
static BOOL BenchTimingVisibleAtPassStart;
static uint64_t BenchTimingPassEnd;

// After Core Animation's commit, as BenchProbeAfterCommit is: the pass that
// first had a window visible has committed it. When the run loop is about to
// sleep, or after BenchPassEndWait without, the start of the pass after it
// (see BenchPassEndWait).
static void BenchTimingAfterCommit(CFRunLoopObserverRef observer, CFRunLoopActivity activity,
                                   void *info) {
  BOOL visible = BenchTimingWindowVisible();
  uint64_t now = BenchTimingNow();
  if (activity == kCFRunLoopBeforeTimers) {
    BOOL ended = BenchTimingVisibleAtPassStart;
    BenchTimingVisibleAtPassStart = visible;
    if (!ended || !visible) return;
    if (BenchTimingPassEnd == 0) BenchTimingPassEnd = now;
    if (now - BenchTimingPassEnd < BenchPassEndWait) return;
    now = BenchTimingPassEnd;
  } else if (!visible) {
    return;
  }
  os_unfair_lock_lock(&BenchTimingLock);
  BenchTimingFirstFrame = now;
  BOOL drawn = BenchTimingFullyDrawn != 0;
  os_unfair_lock_unlock(&BenchTimingLock);
  CFRunLoopObserverInvalidate(observer);
  // A Lynx app's engine thread can report it fully drawn before the main
  // thread's first pass has committed: the report then goes out again.
  if (drawn) BenchTimingWriteLater(NO, 0);
}

static void (*BenchTimingShellFullyDrawnOriginal)(id, SEL);
static void BenchTimingShellFullyDrawn(id self, SEL _cmd) {
  BenchTimingMark(@"Fully Drawn");
  BenchTimingShellFullyDrawnOriginal(self, _cmd);
}

static void (*BenchTimingShellMarkEventOriginal)(id, SEL, NSString *);
static void BenchTimingShellMarkEvent(id self, SEL _cmd, NSString *name) {
  BenchTimingMark(name);
  BenchTimingShellMarkEventOriginal(self, _cmd, name);
}

// The Lynx shell's module (ShellModule.swift, a Swift class whose runtime
// name ends in ShellModule), if this app has one: looked up among the main
// executable's own classes by name first, so no other class is loaded.
static void BenchTimingWrapShell(void) {
  const char *executable = NSBundle.mainBundle.executablePath.fileSystemRepresentation;
  if (executable == NULL) return;
  unsigned int count = 0;
  const char **names = objc_copyClassNamesForImage(executable, &count);
  for (unsigned int i = 0; i < count; i++) {
    size_t length = strlen(names[i]);
    if (length < 11 || strcmp(names[i] + length - 11, "ShellModule") != 0) continue;
    Class shell = objc_getClass(names[i]);
    if (shell == Nil || !class_getInstanceMethod(shell, @selector(reportFullyDrawn)) ||
        !class_getInstanceMethod(shell, NSSelectorFromString(@"markEvent:"))) {
      continue;
    }
    BenchTimingShellFullyDrawnOriginal = (void *)BenchProbeSwap(
        shell, @selector(reportFullyDrawn), (IMP)BenchTimingShellFullyDrawn);
    BenchTimingShellMarkEventOriginal = (void *)BenchProbeSwap(
        shell, NSSelectorFromString(@"markEvent:"), (IMP)BenchTimingShellMarkEvent);
    break;
  }
  free(names);
}

@interface BenchTiming : NSObject
@end

@implementation BenchTiming
+ (void)load {
  BenchTimingToken = getenv("BENCH_TIMING");
  if (BenchTimingToken == NULL || BenchTimingToken[0] == '\0') return;
  BenchTimingStart = BenchTimingProcessStart();
  BenchTimingQueue = dispatch_queue_create(
      "com.angularlynx.bench.timing",
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));

  // Every app posts its marks as it emits their signposts (see above).
  [NSNotificationCenter.defaultCenter addObserverForName:@"BenchMark"
                                                  object:nil
                                                   queue:nil
                                              usingBlock:^(NSNotification *note) {
                                                BenchTimingMark(note.object);
                                              }];
  BenchTimingWrapShell();

  CFRunLoopObserverRef observer =
      CFRunLoopObserverCreate(NULL, kCFRunLoopBeforeTimers | kCFRunLoopBeforeWaiting | kCFRunLoopExit, true,
                              2000001, BenchTimingAfterCommit, NULL);
  CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);
  CFRelease(observer);

  const char *memoryAt = getenv("BENCH_MEMORY_AT");
  BenchTimingMemoryAt = memoryAt ? atof(memoryAt) : 0;
  if (BenchTimingMemoryAt > 0) {
    // From the process's start, not from now: dyld has already run.
    double elapsed = (double)(BenchTimingNow() - BenchTimingStart) / NSEC_PER_SEC;
    double delay = MAX(0, BenchTimingMemoryAt - elapsed);
    BenchTimingWriteLater(YES, delay);
  }
}
@end

// MARK: - Blank
//
// How much of a list is blank while it scrolls (benchmarks/SPEC.md,
// "Blank"), for ios_scroll.py's --blank. On only when the app is launched
// with BENCH_BLANK=<token> in its environment: the scroll test passes it,
// and ios_scroll.py reads it back to know the report is that launch's.
//
// A Pokédex launched on a `pokedex` screen draws a 1-pt strip in the row
// marker color (the fourth sentinel) down the whole height of each row. A
// row is drawn once its strip is in the window, so at every display link
// tick the probe finds the scroll view the strips are in, and adds up the
// stretches of it, top to bottom, that no strip covers. A stretch of at
// least BenchBlankMinimumGap points is blank: a row that hasn't been built
// yet, or the end of the rows loaded so far. Anything shorter is the gap
// between two rows, and the borders the strip sits inside.
//
// It's all measured in UIKit, on the main thread, from what's in the window:
// the list scrolls there in every app, whichever thread builds its rows, so
// a row that the app's own thread is too busy to build shows up as blank
// here, the same way in every framework. A row that's built but hasn't had
// its details yet (the types) isn't blank.
//
// A swipe is from the list's scroll view starting to track a finger until
// it's neither dragged nor decelerating, the interval UIKit's own scroll
// signposts time (XCTest's scrollingAndDecelerationMetric). For each one the
// report has:
//
// - duration_ms: how long it lasted, by the ticks;
// - ticks: the display link ticks in it;
// - blank_ticks and blank_ms: the ticks in which some of the list was blank,
//   and their time (each tick counts from the one before, so a tick that
//   came late counts in full);
// - blank_max_pct: the most of the list's height blank at any tick;
// - blank_mean_pct: the share of the list's height blank, averaged over the
//   swipe's time.
//
// And first_row_ns: the wall clock at the end of the main run loop pass,
// after Core Animation's commit, whose display link tick first found a row
// in the window, beside the process's start_ns (as in "Timing"): the first
// frame with a row on its way to the render server, measured as "Timing"
// measures the first frame. The tick alone could come before its pass's
// commit, which may be the one that carries the row.
//
// The report is Library/Caches/bench-blank.json in the app's container,
// written on a background queue when the first row shows and after each
// swipe, which the harness copies off the phone after the run.

// The shortest stretch with no row that counts as blank, in points: taller
// than the 8 pt between two rows and the 1 pt borders above and below the
// strip, and shorter than a row (about 100 pt in every app).
static const CGFloat BenchBlankMinimumGap = 16;

// The row markers' layers, weakly held (main thread only).
static NSHashTable<CALayer *> *BenchBlankMarkers;
static CADisplayLink *BenchBlankLink;
static __weak UIScrollView *BenchBlankList;
static CFTimeInterval BenchBlankLastTick;
static uint64_t BenchBlankStart;
static uint64_t BenchBlankFirstRow;
static BOOL BenchBlankFirstRowPending;
// The swipe in progress, and the swipes done.
static BOOL BenchBlankInSwipe;
static NSUInteger BenchBlankTicks;
static NSUInteger BenchBlankBlankTicks;
static CFTimeInterval BenchBlankDuration;
static CFTimeInterval BenchBlankBlankTime;
static double BenchBlankArea;
static double BenchBlankMax;
static NSMutableArray<NSDictionary *> *BenchBlankSwipes;
static dispatch_queue_t BenchBlankQueue;

static void BenchBlankAddMarker(CALayer *layer, BOOL marker) {
  if (marker) {
    [BenchBlankMarkers addObject:layer];
    BenchBlankLink.paused = NO;
  } else {
    [BenchBlankMarkers removeObject:layer];
  }
}

static void BenchBlankNoteBackground(CALayer *layer, BOOL marker) {
  if ([NSThread isMainThread]) {
    // Most layers never are a marker: nothing to do for them.
    if (marker || [BenchBlankMarkers containsObject:layer]) BenchBlankAddMarker(layer, marker);
    return;
  }
  if (!marker) return;
  // A framework that sets a background off the main thread: noted on it.
  __weak CALayer *weakLayer = layer;
  dispatch_async(dispatch_get_main_queue(), ^{
    CALayer *strong = weakLayer;
    if (strong != nil) BenchBlankAddMarker(strong, YES);
  });
}

// Writes the report so far, off the main thread.
static void BenchBlankWrite(void) {
  NSMutableDictionary *report = [@{
    @"token" : @(BenchBlankToken),
    @"pid" : @(getpid()),
    @"start_ns" : @(BenchBlankStart),
    @"swipes" : [BenchBlankSwipes copy],
  } mutableCopy];
  if (BenchBlankFirstRow) report[@"first_row_ns"] = @(BenchBlankFirstRow);
  dispatch_async(BenchBlankQueue, ^{
    NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:NULL];
    NSString *caches =
        NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject;
    [json writeToFile:[caches stringByAppendingPathComponent:@"bench-blank.json"] atomically:YES];
  });
}

@interface BenchBlankTicker : NSObject
@end

@implementation BenchBlankTicker
- (void)tick:(CADisplayLink *)link {
  CFTimeInterval interval = BenchBlankLastTick > 0 ? link.timestamp - BenchBlankLastTick
                                                   : link.targetTimestamp - link.timestamp;
  BenchBlankLastTick = link.timestamp;

  // Each visible marker's span, top to bottom in the window, in the first
  // scroll view one is in (the list).
  UIScrollView *list = nil;
  UIWindow *window = nil;
  NSMutableArray<NSValue *> *spans = [NSMutableArray array];
  for (CALayer *layer in BenchBlankMarkers) {
    BOOL visible = YES;
    UIScrollView *scroll = nil;
    UIWindow *host = nil;
    for (CALayer *l = layer; l != nil; l = l.superlayer) {
      if (l.hidden || l.opacity <= 0.01) {
        visible = NO;
        break;
      }
      id delegate = l.delegate;
      if (scroll == nil && [delegate isKindOfClass:[UIScrollView class]]) scroll = delegate;
      if ([delegate isKindOfClass:[UIWindow class]]) {
        host = delegate;
        break;
      }
    }
    if (!visible || host == nil || scroll == nil) continue;
    if (list == nil) {
      list = scroll;
      window = host;
    } else if (scroll != list) {
      continue;
    }
    CGRect rect = [layer convertRect:layer.bounds toLayer:host.layer];
    if (!CGRectIntersectsRect(rect, host.bounds)) continue;
    [spans addObject:[NSValue valueWithCGPoint:CGPointMake(CGRectGetMinY(rect), CGRectGetMaxY(rect))]];
  }
  if (spans.count > 0 && BenchBlankFirstRow == 0 && !BenchBlankFirstRowPending) {
    // Timed after this pass's commit, as BenchTimingAfterCommit times the
    // first frame (order 2000001, after Core Animation's 2000000), once:
    // when the run loop is about to sleep (or exits), or after
    // BenchPassEndWait without sleeping, at the start of the pass after the
    // next one. The tick runs at the end of one pass of CFRunLoop's loop,
    // after its wait, and the commit that carries what it found comes in the
    // next (on the Simulator, in that pass's sources, before it sleeps): the
    // first pass start after the tick is too early, the second is after it.
    BenchBlankFirstRowPending = YES;
    __block BOOL nextPass = NO;
    __block uint64_t passEnd = 0;
    CFRunLoopObserverRef observer = CFRunLoopObserverCreateWithHandler(
        NULL, kCFRunLoopBeforeTimers | kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, 2000001,
        ^(CFRunLoopObserverRef o, CFRunLoopActivity activity) {
          uint64_t now = clock_gettime_nsec_np(CLOCK_REALTIME);
          if (activity == kCFRunLoopBeforeTimers) {
            if (!nextPass) {
              nextPass = YES;
              return;
            }
            if (passEnd == 0) passEnd = now;
            if (now - passEnd < BenchPassEndWait) return;
            now = passEnd;
          }
          CFRunLoopObserverInvalidate(o);
          BenchBlankFirstRow = now;
          BenchBlankWrite();
        });
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);
    CFRelease(observer);
  }
  // A list whose rows are all blank has no marker in it to find it by: the
  // one found last, while it's still in a window.
  if (list == nil) {
    list = BenchBlankList;
    window = list.window;
  }
  if (list == nil || window == nil) return;
  BenchBlankList = list;

  BOOL moving = list.isTracking || list.isDragging || list.isDecelerating;
  if (!moving) {
    if (!BenchBlankInSwipe) return;
    BenchBlankInSwipe = NO;
    [BenchBlankSwipes addObject:@{
      @"duration_ms" : @(BenchBlankDuration * 1000),
      @"ticks" : @(BenchBlankTicks),
      @"blank_ticks" : @(BenchBlankBlankTicks),
      @"blank_ms" : @(BenchBlankBlankTime * 1000),
      @"blank_max_pct" : @(BenchBlankMax * 100),
      @"blank_mean_pct" : @(BenchBlankDuration > 0 ? BenchBlankArea / BenchBlankDuration * 100 : 0),
    }];
    BenchBlankWrite();
    return;
  }
  if (!BenchBlankInSwipe) {
    BenchBlankInSwipe = YES;
    BenchBlankTicks = 0;
    BenchBlankBlankTicks = 0;
    BenchBlankDuration = 0;
    BenchBlankBlankTime = 0;
    BenchBlankArea = 0;
    BenchBlankMax = 0;
  }

  // The list's part of the window, and the stretches of it no row covers.
  CGRect visible = CGRectIntersection([list convertRect:list.bounds toView:nil], window.bounds);
  CGFloat height = CGRectGetHeight(visible);
  if (CGRectIsNull(visible) || height <= 0) return;
  [spans sortUsingComparator:^NSComparisonResult(NSValue *a, NSValue *b) {
    CGFloat ay = a.CGPointValue.x, by = b.CGPointValue.x;
    return ay < by ? NSOrderedAscending : ay > by ? NSOrderedDescending : NSOrderedSame;
  }];
  CGFloat blank = 0;
  CGFloat covered = CGRectGetMinY(visible);
  for (NSValue *span in spans) {
    CGPoint s = span.CGPointValue;
    if (s.x - covered >= BenchBlankMinimumGap) blank += MIN(s.x, CGRectGetMaxY(visible)) - covered;
    covered = MAX(covered, s.y);
    if (covered >= CGRectGetMaxY(visible)) break;
  }
  if (CGRectGetMaxY(visible) - covered >= BenchBlankMinimumGap) blank += CGRectGetMaxY(visible) - covered;
  double fraction = MAX(0, MIN(1, blank / height));

  BenchBlankTicks++;
  BenchBlankDuration += interval;
  if (fraction > 0) {
    BenchBlankBlankTicks++;
    BenchBlankBlankTime += interval;
  }
  BenchBlankArea += fraction * interval;
  BenchBlankMax = MAX(BenchBlankMax, fraction);
}
@end

static BenchBlankTicker *BenchBlankTickerInstance;

@interface BenchBlank : NSObject
@end

@implementation BenchBlank
+ (void)load {
  const char *token = getenv("BENCH_BLANK");
  if (token == NULL || token[0] == '\0') return;
  BenchBlankMarkers = [NSHashTable weakObjectsHashTable];
  BenchBlankSwipes = [NSMutableArray array];
  BenchBlankStart = BenchTimingProcessStart();
  BenchBlankQueue = dispatch_queue_create(
      "com.angularlynx.bench.blank",
      dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
  BenchBlankTickerInstance = [BenchBlankTicker new];
  BenchBlankLink = [CADisplayLink displayLinkWithTarget:BenchBlankTickerInstance
                                               selector:@selector(tick:)];
  // Every frame the app may draw, as the probe's own link (above).
  BenchBlankLink.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
  // Until the first marker: an app without them pays for no ticks.
  BenchBlankLink.paused = YES;
  [BenchBlankLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
  // Last, so the setter never sees the token before the table is there.
  BenchBlankToken = token;
  BenchProbeWatchBackgrounds();
}
@end

// MARK: - Screen
//
// The benchmark screen a launch opens on (benchmarks/SPEC.md, "Benchmark
// screens"), such as `mount?kind=view&count=1500`, when the app is launched
// with BENCH_SCREEN=<screen> in its environment: ios_session.py passes it, so
// one build of an app opens on the Pokédex and on every mount screen.
//
// The other apps read the variable in their own code (their startup module,
// or straight from the process's environment), but a Lynx app's JavaScript
// has no way to reach it before its first screen, and asking a native module
// would mean waiting for an answer. The shell's global props are there
// before the bundle runs (LynxViewController sends them before it loads the
// template, and with every update), so the probe adds the screen to them as
// `benchScreen`, which the Lynx apps read as their router starts. In an app
// with no LynxView this does nothing.

// LynxTemplateData's, declared here so the probe compiles without Lynx's
// headers, which only the Lynx apps have.
@interface NSObject (BenchScreenTemplateData)
- (void)updateObject:(id)object forKey:(NSString *)key;
@end

static NSString *BenchScreenValue;
static void (*BenchScreenUpdateGlobalPropsOriginal)(id, SEL, id);

static void BenchScreenUpdateGlobalProps(id self, SEL _cmd, id data) {
  // A LynxTemplateData: updateObject:forKey: adds the key to what it sends,
  // and the shell makes a new one for every update, so the key is in each.
  if ([data respondsToSelector:@selector(updateObject:forKey:)]) {
    [data updateObject:BenchScreenValue forKey:@"benchScreen"];
  }
  BenchScreenUpdateGlobalPropsOriginal(self, _cmd, data);
}

@interface BenchScreen : NSObject
@end

@implementation BenchScreen
+ (void)load {
  const char *screen = getenv("BENCH_SCREEN");
  if (screen == NULL || screen[0] == '\0') return;
  // Lynx.framework is linked by the app, so it's loaded before the app's own
  // +load methods run, and its classes can be looked up here.
  Class lynxView = NSClassFromString(@"LynxView");
  SEL update = NSSelectorFromString(@"updateGlobalPropsWithTemplateData:");
  if (lynxView == Nil || !class_getInstanceMethod(lynxView, update)) return;
  BenchScreenValue = [NSString stringWithUTF8String:screen];
  BenchScreenUpdateGlobalPropsOriginal =
      (void *)BenchProbeSwap(lynxView, update, (IMP)BenchScreenUpdateGlobalProps);
}
@end

// MARK: - Tap
//
// The first tap benchmark's taps (benchmarks/SPEC.md, "first tap"), made by
// the app itself, when it's launched with BENCH_TAP=<x>,<y> in its
// environment: a point as fractions of its window, the Pokédex's first
// heart, which ios_tap.py finds once per app. From the first run loop pass
// in which the app has a window, the probe taps there every
// BENCH_TAP_INTERVAL seconds (0.05 by default), BENCH_TAP_COUNT times (60 by
// default), holding each touch down for half the interval.
//
// The touches are made in the app, rather than by the tapper, because iOS
// hands an app no touch until well after its first screen is drawn: on the
// Simulator, taps sent through XCTest's event synthesizer, with none of
// XCTest's idle waits, from before the process had even started, first
// reached the app 350-450 ms after it was fully drawn, the moment XCTest's
// own tap() reached it too (issue #1435). So a tap from outside can only
// time how fast the app answers once iOS lets it, not how soon it can
// answer: a framework that draws its list early but stays busy for half a
// second afterwards would look as ready as one that's idle at once.
//
// Each touch is a UITouch, and the event it's in, made as UIKit makes them
// from the touch screen's events (an IOHIDEvent behind each, as UIKit's
// gesture recognizers expect, and as KIF's in-app taps make them), and
// handed to -[UIApplication sendEvent:]: the same call UIKit makes for a
// real touch, so the probe's "Touch" mark times it as it does one (its
// `hid` is when the probe made it), and everything from there on, the
// window's hit test, gesture recognizers, the framework's threads, is what
// a finger's touch goes through. They're UIKit's and IOKit's private
// methods and functions, looked up when the app runs: fine for the
// benchmark's apps, which only a harness launches with BENCH_TAP, and a
// missing one ends the taps with an error in the log rather than a crash.
// Every tap is on the main thread, from the main queue, so a main thread
// that's busy delays it, as it delays a real touch's delivery, and each
// tap starts only once the one before it has lifted.
//
// The taps start before the app's first screen, so the heart must start
// each launch the same, as no favorite: the Pokédex draws its rows before it
// has read the favorites it saved, then redraws a saved heart, and that
// change, made by no tap, would count as the first tap's answer (the taps
// from outside came after it). So the probe removes the saved favorites
// first: the Lynx apps' `favorites` key of the shell's LocalStorageModule's
// suite, which both keep them in, and the React Native apps' `favorites`
// key of AsyncStorage, which Zustand's persist reads back after the first
// render (benchmarks/SPEC.md, "first tap").

typedef struct __IOHIDEvent *BenchTapHIDEvent;

// IOKit's functions for a touch screen's events, as UIKit receives them.
static BenchTapHIDEvent (*BenchTapCreateDigitizerEvent)(CFAllocatorRef, uint64_t timeStamp, uint32_t transducerType,
                                                         uint32_t index, uint32_t identity, uint32_t eventMask,
                                                         uint32_t buttonMask, double x, double y, double z,
                                                         double tipPressure, double barrelPressure, Boolean range,
                                                         Boolean touch, uint32_t options);
static BenchTapHIDEvent (*BenchTapCreateFingerEvent)(CFAllocatorRef, uint64_t timeStamp, uint32_t index,
                                                      uint32_t identity, uint32_t eventMask, double x, double y,
                                                      double z, double tipPressure, double twist, Boolean range,
                                                      Boolean touch, uint32_t options);
static void (*BenchTapAppendEvent)(BenchTapHIDEvent, BenchTapHIDEvent, uint32_t options);
static void (*BenchTapSetIntegerValue)(BenchTapHIDEvent, uint32_t field, CFIndex value);

// IOHIDEventTypes.h's values: a hand holding one finger, in range and
// touching while it's down, on the built-in screen.
static const uint32_t BenchTapTransducerHand = 3;
static const uint32_t BenchTapEventRange = 1 << 0;
static const uint32_t BenchTapEventTouch = 1 << 1;
static const uint32_t BenchTapFieldBuiltIn = 4;
static const uint32_t BenchTapFieldDisplayIntegrated = (11 << 16) | 25;

// UIKit's own methods for building a touch and its event, which a touch
// from the screen gets from UIKit itself.
@interface UITouch (BenchTap)
- (void)setWindow:(UIWindow *)window;
- (void)setView:(UIView *)view;
- (void)setPhase:(UITouchPhase)phase;
- (void)setTimestamp:(NSTimeInterval)timestamp;
- (void)setTapCount:(NSUInteger)count;
- (void)_setLocationInWindow:(CGPoint)location resetPrevious:(BOOL)reset;
- (void)_setIsFirstTouchForView:(BOOL)first;
- (void)_setHidEvent:(BenchTapHIDEvent)event;
- (void)setGestureView:(UIView *)view;
@end

// UITouchesEvent's, the UIEvent subclass _touchesEvent returns.
@interface UIEvent (BenchTap)
- (void)_clearTouches;
- (void)_addTouch:(UITouch *)touch forDelayedDelivery:(BOOL)delayed;
- (void)_setHIDEvent:(BenchTapHIDEvent)event;
@end

@interface UIApplication (BenchTap)
- (UIEvent *)_touchesEvent;
@end

static CGPoint BenchTapPoint;
static NSUInteger BenchTapLeft;
static CFTimeInterval BenchTapInterval;
static os_log_t BenchTapLog;

// The touch screen's event for a touch at `location` in the window, down or
// lifted.
static BenchTapHIDEvent BenchTapCreateHIDEvent(CGPoint location, BOOL down) {
  uint64_t now = mach_absolute_time();
  // The hand only carries its fingers: they're what's in range and touching.
  BenchTapHIDEvent hand = BenchTapCreateDigitizerEvent(kCFAllocatorDefault, now, BenchTapTransducerHand, 0, 0,
                                                       BenchTapEventTouch, 0, 0, 0, 0, 0, 0, false, false, 0);
  BenchTapSetIntegerValue(hand, BenchTapFieldDisplayIntegrated, 1);
  BenchTapSetIntegerValue(hand, BenchTapFieldBuiltIn, 1);
  BenchTapHIDEvent finger =
      BenchTapCreateFingerEvent(kCFAllocatorDefault, now, 1, 2, BenchTapEventRange | BenchTapEventTouch, location.x,
                                location.y, 0, down ? 1 : 0, 0, down, down, 0);
  BenchTapSetIntegerValue(finger, BenchTapFieldDisplayIntegrated, 1);
  BenchTapAppendEvent(hand, finger, 0);
  CFRelease(finger);
  return hand;
}

static void BenchTapSend(UITouch *touch, UITouchPhase phase, CGPoint location) {
  [touch setPhase:phase];
  [touch setTimestamp:CACurrentMediaTime()];
  BenchTapHIDEvent hid = BenchTapCreateHIDEvent(location, phase == UITouchPhaseBegan);
  [touch _setHidEvent:hid];
  // UIKit's one touches event, which it fills with each touch screen event's
  // touches before it sends it.
  UIEvent *event = [UIApplication.sharedApplication _touchesEvent];
  [event _clearTouches];
  [event _setHIDEvent:hid];
  [event _addTouch:touch forDelayedDelivery:NO];
  CFRelease(hid);
  [UIApplication.sharedApplication sendEvent:event];
}

// The window a finger would touch: the key window, or else the first one
// showing.
static UIWindow *BenchTapWindow(void) {
  UIWindow *showing = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) {
      if (window.isKeyWindow) return window;
      if (!window.hidden && showing == nil) showing = window;
    }
  }
  return showing;
}

// One tap: the touch down now, its lift half an interval later, and the
// next tap an interval after this one went down. Each is chained to the lift
// before it rather than run from a repeating timer, so a main thread that's
// busy past a tap's time delays the taps after it without ever starting one
// while the last is still down: a late tap's lift would otherwise come after
// the next tap's touch down.
static void BenchTapNext(void) {
  UIWindow *window = BenchTapWindow();
  CGPoint location =
      CGPointMake(BenchTapPoint.x * CGRectGetWidth(window.bounds), BenchTapPoint.y * CGRectGetHeight(window.bounds));
  UIView *view = [window hitTest:location withEvent:nil];
  UITouch *touch = [UITouch new];
  [touch setWindow:window];
  [touch setView:view];
  [touch setTapCount:1];
  [touch _setLocationInWindow:location resetPrevious:YES];
  [touch _setIsFirstTouchForView:YES];
  // Where UIKit looks for the gesture recognizers a touch goes to, on the
  // iOS versions that have it.
  if ([touch respondsToSelector:@selector(setGestureView:)]) [touch setGestureView:view];
  CFTimeInterval down = CACurrentMediaTime();
  BenchTapSend(touch, UITouchPhaseBegan, location);
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(BenchTapInterval / 2 * NSEC_PER_SEC)),
                 dispatch_get_main_queue(), ^{
                   BenchTapSend(touch, UITouchPhaseEnded, location);
                   if (--BenchTapLeft == 0) return;
                   CFTimeInterval wait = MAX(0, down + BenchTapInterval - CACurrentMediaTime());
                   dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)),
                                  dispatch_get_main_queue(), ^{
                                    BenchTapNext();
                                  });
                 });
}

// How often the probe looks for the app's first window, which the taps start
// with: far more often than they come, so the first goes within a few
// milliseconds of the pass that has a window, not up to an interval later.
static const CFTimeInterval BenchTapWindowPoll = 0.002;

static void BenchTapLookForWindow(CFRunLoopTimerRef timer, void *info) {
  if (BenchTapWindow() == nil) return;
  CFRunLoopTimerInvalidate(timer);
  BenchTapNext();
}

// Whether every private function and method the taps use is there, checked
// before the probe removes the favorites, so a launch it can't tap loses
// nothing.
static BOOL BenchTapAvailable(void) {
  BenchTapCreateDigitizerEvent = (__typeof__(BenchTapCreateDigitizerEvent))dlsym(RTLD_DEFAULT, "IOHIDEventCreateDigitizerEvent");
  BenchTapCreateFingerEvent = (__typeof__(BenchTapCreateFingerEvent))dlsym(RTLD_DEFAULT, "IOHIDEventCreateDigitizerFingerEvent");
  BenchTapAppendEvent = (__typeof__(BenchTapAppendEvent))dlsym(RTLD_DEFAULT, "IOHIDEventAppendEvent");
  BenchTapSetIntegerValue = (__typeof__(BenchTapSetIntegerValue))dlsym(RTLD_DEFAULT, "IOHIDEventSetIntegerValue");
  if (!BenchTapCreateDigitizerEvent || !BenchTapCreateFingerEvent || !BenchTapAppendEvent ||
      !BenchTapSetIntegerValue) {
    return NO;
  }
  for (NSString *name in @[
         @"setWindow:", @"setView:", @"setPhase:", @"setTimestamp:", @"setTapCount:",
         @"_setLocationInWindow:resetPrevious:", @"_setIsFirstTouchForView:", @"_setHidEvent:"
       ]) {
    if (![UITouch instancesRespondToSelector:NSSelectorFromString(name)]) return NO;
  }
  // UIKit's touches event is a UITouchesEvent, which has the methods
  // BenchTapSend fills it with; UIEvent itself doesn't.
  Class touchesEvent = NSClassFromString(@"UITouchesEvent");
  for (NSString *name in @[ @"_clearTouches", @"_addTouch:forDelayedDelivery:", @"_setHIDEvent:" ]) {
    if (![touchesEvent instancesRespondToSelector:NSSelectorFromString(name)]) return NO;
  }
  return [UIApplication instancesRespondToSelector:@selector(_touchesEvent)];
}

// The React Native apps' saved favorites: the `favorites` key of
// AsyncStorage's manifest (@react-native-async-storage 2.x's
// RNCAsyncStorage.mm), in Application Support/<bundle ID>/
// RCTAsyncLocalStorage_V1/manifest.json. Taken out of the manifest, the key
// reads as never set, even for a value over AsyncStorage's 1 KB inline
// limit, which it keeps in a file of its own that only the manifest's key
// points to. An app with no manifest (a Lynx app, or a fresh install) has
// nothing to remove, and one that isn't a JSON object AsyncStorage starts
// afresh itself. Returns NO if favorites may still be saved.
static BOOL BenchTapRemoveAsyncStorageFavorites(void) {
  NSString *support =
      NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
  NSString *bundle = [[NSBundle mainBundle] bundleIdentifier];
  if (support == nil || bundle == nil) return NO;
  NSString *path = [[[support stringByAppendingPathComponent:bundle]
      stringByAppendingPathComponent:@"RCTAsyncLocalStorage_V1"] stringByAppendingPathComponent:@"manifest.json"];
  if (![[NSFileManager defaultManager] fileExistsAtPath:path]) return YES;
  NSData *data = [NSData dataWithContentsOfFile:path];
  if (data == nil) return NO;
  id manifest = [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:nil];
  if (![manifest isKindOfClass:[NSMutableDictionary class]] || manifest[@"favorites"] == nil) return YES;
  [manifest removeObjectForKey:@"favorites"];
  NSData *written = [NSJSONSerialization dataWithJSONObject:manifest options:0 error:nil];
  // Atomically, so a launch that ends here can't leave AsyncStorage half a
  // manifest, which it would throw away whole.
  return written != nil && [written writeToFile:path atomically:YES];
}

@interface BenchTap : NSObject
@end

@implementation BenchTap
+ (void)load {
  const char *point = getenv("BENCH_TAP");
  if (point == NULL || point[0] == '\0') return;
  BenchTapLog = os_log_create("com.angularlynx.bench.probe", "Tap");
  double x, y;
  if (sscanf(point, "%lf,%lf", &x, &y) != 2) {
    os_log_error(BenchTapLog, "BENCH_TAP is x,y as fractions of the window, not %{public}s", point);
    return;
  }
  if (!BenchTapAvailable()) {
    os_log_error(BenchTapLog, "no taps: this iOS lacks a method or function the probe makes them with");
    return;
  }
  BenchTapPoint = CGPointMake(x, y);
  // Before the app's code reads them (see above).
  [[[NSUserDefaults alloc] initWithSuiteName:@"dev.angularlynx.storage"] removeObjectForKey:@"favorites"];
  if (!BenchTapRemoveAsyncStorageFavorites()) {
    // No taps rather than doubtful ones: a saved heart's redraw would pass
    // for the first tap's answer, while the harness records a launch no
    // touch reached as an error, which no summary counts.
    os_log_error(BenchTapLog, "no taps: couldn't remove AsyncStorage's saved favorites");
    return;
  }
  const char *count = getenv("BENCH_TAP_COUNT");
  const char *interval = getenv("BENCH_TAP_INTERVAL");
  BenchTapLeft = count ? (NSUInteger)MAX(1, atoi(count)) : 60;
  BenchTapInterval = interval ? atof(interval) : 0;
  if (BenchTapInterval <= 0) BenchTapInterval = 0.05;
  // On the main run loop, which UIApplicationMain runs once the app's own
  // +load methods and main() have, in every mode, so a scroll or a gesture
  // in the way doesn't hold the taps back: the taps themselves go on the
  // main queue, which the main run loop serves in every mode too.
  CFRunLoopTimerRef timer =
      CFRunLoopTimerCreate(NULL, CFAbsoluteTimeGetCurrent(), BenchTapWindowPoll, 0, 0, BenchTapLookForWindow, NULL);
  CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopCommonModes);
  CFRelease(timer);
}
@end

// MARK: - Scroll check
//
// The scroll benchmark's own interval (benchmarks/SPEC.md, "Scrolling"),
// emitted for a UIScrollView, to check it against UIKit's. The scroll test
// measures an app's swipes with UIKit's Scroll_DraggingAndDeceleration
// signposts, which only a UIScrollView emits, or, for an app whose list isn't
// one (Flutter), with the "Scroll" animation interval the app emits itself in
// the benchmark's subsystem. For the two to be charted side by side, the
// second has to measure what the first does: so with BENCH_SCROLL_CHECK=1 in
// its environment (`ios_scroll.py --check`), a UIScrollView app emits the
// app's interval too, over the same span, and one run measures each swipe
// both ways.
//
// The interval begins as a scroll view's pan gesture begins, which is where
// UIKit's begins (its drag), and ends once the drag has ended and the
// deceleration it threw, if any, has stopped: the first display link tick
// at which the scroll view isn't decelerating, up to a frame after UIKit's
// own end (see the link's rate below). It's an animation interval, as UIKit's is and Flutter's is, so iOS
// counts the frames and hitches in it the same way.

static os_log_t BenchScrollLog;
static os_signpost_id_t BenchScrollID;
static __weak UIScrollView *BenchScrollView;
static CADisplayLink *BenchScrollLink;
static void (*BenchScrollOriginalDidMoveToWindow)(id, SEL);

static void BenchScrollEnd(void) {
  if (BenchScrollID == OS_SIGNPOST_ID_NULL) return;
  os_signpost_interval_end(BenchScrollLog, BenchScrollID, "Scroll");
  BenchScrollID = OS_SIGNPOST_ID_NULL;
  BenchScrollLink.paused = YES;
}

@interface BenchScrollWatcher : NSObject
@end

@implementation BenchScrollWatcher
- (void)pan:(UIPanGestureRecognizer *)pan {
  UIScrollView *view = (UIScrollView *)pan.view;
  if (pan.state == UIGestureRecognizerStateBegan) {
    // A drag that catches the list as it decelerates is a new interval, as
    // it's a new one of UIKit's.
    BenchScrollEnd();
    BenchScrollView = view;
    BenchScrollID = os_signpost_id_generate(BenchScrollLog);
    os_signpost_animation_interval_begin(BenchScrollLog, BenchScrollID, "Scroll");
  } else if (pan.state >= UIGestureRecognizerStateEnded) {
    // Ended, canceled or failed (the states from Ended on). The deceleration
    // starts after the pan's action, so the link looks from the next tick on.
    if (view == BenchScrollView && BenchScrollID != OS_SIGNPOST_ID_NULL) BenchScrollLink.paused = NO;
  }
}

- (void)tick:(CADisplayLink *)link {
  UIScrollView *view = BenchScrollView;
  if (view == nil || !view.isDecelerating) BenchScrollEnd();
}
@end

static BenchScrollWatcher *BenchScrollWatcherInstance;

// Every scroll view that reaches a window gets the watcher on its pan
// gesture, once: Lynx, React Native and UIKit's own lists alike.
static void BenchScrollDidMoveToWindow(id self, SEL _cmd) {
  BenchScrollOriginalDidMoveToWindow(self, _cmd);
  UIScrollView *view = self;
  static char watched;
  if (view.window == nil || objc_getAssociatedObject(view, &watched) != nil) return;
  objc_setAssociatedObject(view, &watched, @YES, OBJC_ASSOCIATION_RETAIN);
  [view.panGestureRecognizer addTarget:BenchScrollWatcherInstance action:@selector(pan:)];
}

@interface BenchScrollCheck : NSObject
@end

@implementation BenchScrollCheck
+ (void)load {
  const char *enabled = getenv("BENCH_SCROLL_CHECK");
  if (enabled == NULL || strcmp(enabled, "1") != 0) return;
  // The subsystem, category and name the scroll test asks for
  // (harness/ios-scroll/Tests/ScrollBench.swift), and Flutter's app emits.
  BenchScrollLog = os_log_create("com.angularlynx.bench", "Scroll");
  BenchScrollWatcherInstance = [BenchScrollWatcher new];
  BenchScrollLink = [CADisplayLink displayLinkWithTarget:BenchScrollWatcherInstance selector:@selector(tick:)];
  // No faster than 60 Hz, so the link doesn't raise the screen's rate above
  // the one UIKit asks for as the deceleration slows (a ProMotion screen
  // runs at the fastest rate anything on it asks for), at the cost of an
  // end up to 17 ms late. The link changes no layer, so the app sends the
  // screen no frame for it.
  BenchScrollLink.preferredFrameRateRange = CAFrameRateRangeMake(30, 60, 60);
  BenchScrollLink.paused = YES;
  [BenchScrollLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
  BenchScrollOriginalDidMoveToWindow = (void *)BenchProbeSwap(
      [UIScrollView class], @selector(didMoveToWindow), (IMP)BenchScrollDidMoveToWindow);
}
@end
