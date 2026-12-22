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
// - a view's accessibility label changing from one text to another (the
//   Pokédex's heart: "Add to favorites" becomes "Remove from favorites").
//
// Watching UIKit means the time includes everything each framework does
// between a touch and the native view: its threads, its handlers, its diff
// and its mounting.

#import <QuartzCore/QuartzCore.h>
#import <mach/mach.h>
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
// screen's moving box.
static const uint8_t BenchProbeSentinels[][3] = {
    {0xFE, 0x01, 0x02},
    {0x02, 0x01, 0xFE},
    {0x01, 0xFE, 0x02},
};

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

static void (*BenchProbeOriginalSetBackgroundColor)(id, SEL, CGColorRef);
static void BenchProbeSetBackgroundColor(id self, SEL _cmd, CGColorRef color) {
  BenchProbeOriginalSetBackgroundColor(self, _cmd, color);
  int sentinel = BenchProbeSentinel(color);
  if (sentinel == 2) {
    if ([NSThread isMainThread]) BenchProbeWatchMover(self);
  } else if (sentinel >= 0) {
    BenchProbeNoteChange();
  }
}

static void (*BenchProbeOriginalSetAccessibilityLabel)(id, SEL, NSString *);
static void BenchProbeSetAccessibilityLabel(id self, SEL _cmd, NSString *label) {
  NSString *before = [self accessibilityLabel];
  BenchProbeOriginalSetAccessibilityLabel(self, _cmd, label);
  if (before.length > 0 && label.length > 0 && ![before isEqualToString:label]) {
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

  BenchProbeOriginalSetBackgroundColor = (void *)BenchProbeSwap(
      [CALayer class], @selector(setBackgroundColor:), (IMP)BenchProbeSetBackgroundColor);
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

// After Core Animation's commit, as BenchProbeAfterCommit is: the pass that
// first had a window visible has committed it.
static void BenchTimingAfterCommit(CFRunLoopObserverRef observer, CFRunLoopActivity activity,
                                   void *info) {
  if (!BenchTimingWindowVisible()) return;
  uint64_t now = BenchTimingNow();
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

  CFRunLoopObserverRef observer = CFRunLoopObserverCreate(
      NULL, kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, 2000001, BenchTimingAfterCommit, NULL);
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
