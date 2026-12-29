import type { Permission } from './options.ts';

/**
 * A manifest permission: its name alone, or with the attributes that narrow
 * it.
 */
export type AndroidPermission =
  | string
  | {
      readonly name: string;
      /**
       * The newest API level that gets the permission, for one a later
       * Android version replaced with another.
       */
      readonly maxSdkVersion?: number;
      /**
       * `|`-separated promises about how the app uses it, such as
       * `neverForLocation`.
       */
      readonly usesPermissionFlags?: string;
    };

/**
 * What each cross-platform permission becomes on each OS. iOS asks the user
 * with the app's own reason string (an Info.plist usage description); Android
 * declares manifest permissions and shows a system message instead.
 */
export const PERMISSION_MAP: Record<
  Permission,
  {
    readonly ios: readonly string[];
    readonly android: readonly AndroidPermission[];
    /**
     * Hardware the Android permission implies. Declared as not required
     * unless the app sets the permission's `required`, or Google Play hides
     * the app from devices without it (a tablet without a camera, say),
     * which a permission alone silently causes.
     */
    readonly androidFeatures?: readonly string[];
    /**
     * The same hardware as the App Store names it, in Info.plist's
     * `UIRequiredDeviceCapabilities`, which lists it only for a permission
     * set `required`: iOS has no optional capability to declare, so a
     * permission that isn't required lists nothing. A permission with
     * `androidFeatures` and none of these (`motion`) only changes Google
     * Play, since the App Store has no capability for that hardware.
     */
    readonly iosCapabilities?: readonly string[];
  }
> = {
  camera: {
    ios: ['NSCameraUsageDescription'],
    android: ['android.permission.CAMERA'],
    androidFeatures: ['android.hardware.camera'],
    iosCapabilities: ['still-camera'],
  },
  microphone: {
    ios: ['NSMicrophoneUsageDescription'],
    android: ['android.permission.RECORD_AUDIO'],
    androidFeatures: ['android.hardware.microphone'],
    iosCapabilities: ['microphone'],
  },
  // Where the phone is, while the app is in use, through LynxGeolocation.
  // iOS asks with this reason the first time the app asks for the location.
  // Android asks at runtime for both, and Android 12 and later let the
  // person grant only the coarse one ("Approximate"). The shells'
  // geolocation module is only in apps that ask for this: App Store Connect
  // flags an app whose code uses Core Location without the reason.
  location: {
    ios: ['NSLocationWhenInUseUsageDescription'],
    android: [
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
    ],
    androidFeatures: ['android.hardware.location'],
    // Any way of finding the phone, as Android's feature is, rather than
    // `gps`, which a Wi-Fi-only iPad lacks.
    iosCapabilities: ['location-services'],
  },
  // Where the phone is while the app isn't in use, for LynxGeolocation's
  // requestPermission({ always: true }) and watchRegion(), and needed with
  // `location`, whose module asks for it. iOS asks with this reason, once
  // the app has "while using" (or in the first prompt, which grants Always
  // for now and asks the person whether to keep it the first time the app
  // hears about an area in the background). Android 10 asks in a prompt,
  // and 11 and later send
  // the person to the app's location settings. Google Play only lets an app
  // declare ACCESS_BACKGROUND_LOCATION with its background location
  // declaration, which is why a watch that goes on in the background
  // (`backgroundLocation`) doesn't need it: a foreground service has the
  // "while using" permission. The shells' Always and area code is only in
  // apps that ask for this (`angular-lynx:location-always` markers): App
  // Store Connect flags an app whose code asks for Always without the reason.
  locationAlways: {
    ios: ['NSLocationAlwaysAndWhenInUseUsageDescription'],
    android: ['android.permission.ACCESS_BACKGROUND_LOCATION'],
  },
  // Reading the photo library, for LynxPhotoAlbums, whose photo albums module
  // is only in apps that ask for this. LynxImagePicker doesn't need it:
  // PHPicker and Android's Photo Picker need no permission. Android declares
  // nothing for the reason alone: Google Play reviews an app that declares
  // READ_MEDIA_IMAGES (its Photo and Video Permissions policy), so
  // `photos.android` asks for PHOTOS_ANDROID_PERMISSIONS instead.
  photos: {
    ios: ['NSPhotoLibraryUsageDescription'],
    android: [],
  },
  // Adding to the photo library only, as the share sheet's Save Image and
  // LynxPhotoLibrary do. The shells' photo library module is only in apps
  // that ask for this. Android 10 and later let an app add its own media
  // without a permission; Android 7 to 9 need WRITE_EXTERNAL_STORAGE, which
  // the module asks for as it first saves there. READ_EXTERNAL_STORAGE goes
  // with it: Android 8 and 9 mount shared storage writable for an app only
  // when it holds both, so with WRITE alone a save works until the app
  // restarts. Declared here, it also stops Android adding READ by itself,
  // uncapped. Both are capped at Android 9, so newer phones neither list nor
  // grant them.
  savePhotos: {
    ios: ['NSPhotoLibraryAddUsageDescription'],
    android: [
      { name: 'android.permission.READ_EXTERNAL_STORAGE', maxSdkVersion: 28 },
      { name: 'android.permission.WRITE_EXTERNAL_STORAGE', maxSdkVersion: 28 },
    ],
  },
  // Reading the address book, for LynxContacts.getAll(). iOS asks with this
  // reason the first time the app asks; Android asks at runtime. Picking a
  // contact needs neither: the system's picker runs outside the app, and
  // every app has it. The shells' module that reads is only in apps that
  // ask for this: App Store Connect flags an app whose code uses
  // CNContactStore without the reason.
  contacts: {
    ios: ['NSContactsUsageDescription'],
    android: ['android.permission.READ_CONTACTS'],
  },
  // Reading the person's events and saving events without the editor, with
  // LynxCalendar (`addEvent()`'s editor needs neither). iOS 17 asks with the
  // full-access reason, and earlier versions with NSCalendarsUsageDescription,
  // which gets the same reason. Android shows one prompt for the calendar,
  // and its provider lets only an app that reads it find a calendar to save
  // into, so both permissions declare both of its permissions.
  calendar: {
    ios: [
      'NSCalendarsFullAccessUsageDescription',
      'NSCalendarsUsageDescription',
    ],
    android: [
      'android.permission.READ_CALENDAR',
      'android.permission.WRITE_CALENDAR',
    ],
  },
  // Saving events without the editor and without reading any. iOS 17 asks
  // with the write-only reason; earlier versions have no write-only access
  // and ask with NSCalendarsUsageDescription, for full access.
  calendarWriteOnly: {
    ios: [
      'NSCalendarsWriteOnlyAccessUsageDescription',
      'NSCalendarsUsageDescription',
    ],
    android: [
      'android.permission.READ_CALENDAR',
      'android.permission.WRITE_CALENDAR',
    ],
  },
  // Reading the person's reminders with LynxReminders. iOS 17 asks with the
  // full-access reason, the only access reminders have, and earlier versions
  // with NSRemindersUsageDescription, which gets the same reason. The iOS
  // shell's reminders module is only in apps that ask for this. Android has
  // no reminders of the system's own, and so no permission: its module reads
  // Google Tasks, which Google asks the person about on a screen of its own,
  // and is only in apps that set `googleTasks`.
  reminders: {
    ios: [
      'NSRemindersFullAccessUsageDescription',
      'NSRemindersUsageDescription',
    ],
    android: [],
  },
  // Reading what the person plays in Apple's Music app with LynxAppleMusic.
  // Android has no Music app of the system's own, so it declares nothing. The
  // iOS shell's Apple Music module is only in apps that ask for this or
  // `nowPlaying`.
  appleMusic: {
    ios: ['NSAppleMusicUsageDescription'],
    android: [],
  },
  // Reading what's playing with LynxNowPlaying. On iOS that's the Music app
  // alone, through the same module as `appleMusic`, so an app with either has
  // both. Android has no permission to declare: the person turns on the app's
  // notification access in Settings, for the listener in the manifest
  // (nowPlayingEntries in android/project.ts), where they see this reason.
  // `appleMusic` doesn't bring it, since notification access is far more to
  // ask for than the Music app: an app gets it only by naming it here.
  nowPlaying: {
    ios: ['NSAppleMusicUsageDescription'],
    android: [],
  },
  // Reading the accessories in the person's Home app with LynxAppleHome.
  // Android has no home of the system's own, so it declares nothing. The iOS
  // shell's home module, and the HomeKit entitlement (IOS_ENTITLEMENTS), are
  // only in apps that ask for this.
  appleHome: {
    ios: ['NSHomeKitUsageDescription'],
    android: [],
  },
  // Reading the person's Health data with LynxHealth, which iOS shows the
  // first reason for. It never writes any, but App Store Connect has refused
  // apps that only read without the second: HealthKit has one call to ask for
  // both. iOS never shows that one here, so it gets the same reason. Android
  // has a permission for each kind of data, so it declares those of the data
  // the app names (HEALTH_CONNECT_PERMISSIONS), and nothing for a reason
  // alone. The iOS shell's health module, and the HealthKit entitlement
  // (IOS_ENTITLEMENTS), are only in apps that ask for this, and the Android
  // shell's only in those that name some data it has.
  health: {
    ios: ['NSHealthShareUsageDescription', 'NSHealthUpdateUsageDescription'],
    android: [],
  },
  // Connecting to a device or server on the local network, such as a printer,
  // a TV or a server on the Mac during development: iOS (14 and later) asks
  // first, with this reason. Android needs no permission for it.
  localNetwork: {
    ios: ['NSLocalNetworkUsageDescription'],
    android: [],
  },
  // Face ID, Touch ID or a fingerprint, for LynxBiometrics and the values
  // LynxSecureStorage keeps behind them. iOS shows the reason the first time
  // the app uses Face ID (Touch ID needs none), and ends nothing without it:
  // Face ID just fails. Android's USE_BIOMETRIC is granted at install. The
  // shells' biometrics module is only in apps that ask for this.
  biometrics: {
    ios: ['NSFaceIDUsageDescription'],
    android: ['android.permission.USE_BIOMETRIC'],
  },
  // Bluetooth LE devices, through LynxBluetooth. iOS asks with this reason the
  // first time the app uses Bluetooth. Android 12 replaced BLUETOOTH and
  // BLUETOOTH_ADMIN with the nearby devices permissions it asks for at
  // runtime, so the old ones stop where it starts; before it, a scan also
  // needs location. neverForLocation promises the app doesn't work out where
  // the phone is from what a scan finds, so scanning needs no location from
  // Android 12, which leaves some beacons out of the results in return. The
  // old permissions also imply a classic Bluetooth radio and location
  // hardware, so all three are declared optional: otherwise Google Play hides
  // the app from devices without them, as with `bluetooth_le` alone.
  bluetooth: {
    ios: ['NSBluetoothAlwaysUsageDescription'],
    android: [
      { name: 'android.permission.BLUETOOTH', maxSdkVersion: 30 },
      { name: 'android.permission.BLUETOOTH_ADMIN', maxSdkVersion: 30 },
      { name: 'android.permission.ACCESS_FINE_LOCATION', maxSdkVersion: 30 },
      {
        name: 'android.permission.BLUETOOTH_SCAN',
        usesPermissionFlags: 'neverForLocation',
      },
      'android.permission.BLUETOOTH_CONNECT',
    ],
    androidFeatures: [
      'android.hardware.bluetooth_le',
      'android.hardware.bluetooth',
      'android.hardware.location',
    ],
    // iOS's Bluetooth is Core Bluetooth's LE alone, and needs no location.
    iosCapabilities: ['bluetooth-le'],
  },
  // Tracking the person across other companies' apps and websites, as an ad
  // or install-attribution SDK does with the advertising ID: iOS (14.5 and
  // later) won't hand over the advertising ID until the person allows it in App
  // Tracking Transparency's prompt, which shows this reason, and ends an app
  // that asks without one. Android 13 and later give an app that doesn't
  // declare AD_ID a zeroed advertising ID. The shells' tracking module, and
  // Google Play's advertising ID library on Android, are only in apps that
  // ask for this (LynxTracking).
  tracking: {
    ios: ['NSUserTrackingUsageDescription'],
    android: ['com.google.android.gms.permission.AD_ID'],
  },
  // Reading and writing NFC tags, for LynxNfc. iOS ends an app that opens a
  // reader session without the reason, and refuses one signed without the
  // NFC Tag Reading entitlement, which this adds too (IOS_ENTITLEMENTS in
  // ios/project.ts). Android's NFC permission is granted at install. The feature isn't required, so Google Play still
  // offers the app to phones without NFC, where LynxNfc says unsupported.
  // The shells' NFC module is only in apps that ask for this.
  nfc: {
    ios: ['NFCReaderUsageDescription'],
    android: ['android.permission.NFC'],
    androidFeatures: ['android.hardware.nfc'],
    // Leaves out the iPads, which have no NFC reader.
    iosCapabilities: ['nfc'],
  },
  // Posting notifications with LynxNotifications. iOS asks at runtime with
  // its own message: there's no usage description for it. Android 13 and
  // later ask for POST_NOTIFICATIONS at runtime, and earlier versions grant
  // it. A scheduled notification is an alarm, which a restart clears, so
  // RECEIVE_BOOT_COMPLETED (granted at install) lets the shell's receiver
  // set them again. The shells' notifications module is only in apps that
  // ask for this.
  notifications: {
    ios: [],
    android: [
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.RECEIVE_BOOT_COMPLETED',
    ],
  },
  // Counting the person's steps with LynxMotion.steps() and stepsBetween().
  // iOS asks for Motion & Fitness with this reason the first time the app
  // reads the pedometer, and ends an app that does without one. Android 10
  // and later ask for ACTIVITY_RECOGNITION at runtime, and earlier versions
  // count steps without a permission. The step counter isn't required, so
  // Google Play still offers the app to phones without one, where steps()
  // errors `unavailable`. The other sensors need no permission. The shells'
  // pedometer module is only in apps that ask for this, which needs
  // `motion` too.
  motion: {
    ios: ['NSMotionUsageDescription'],
    android: ['android.permission.ACTIVITY_RECOGNITION'],
    androidFeatures: ['android.hardware.sensor.stepcounter'],
    // No iosCapabilities: the App Store has no capability for counting
    // steps, so `required` only changes Google Play.
  },
  // Reading the person's step history from Health Connect, for
  // LynxMotion.stepsBetween() on Android, which keeps it there: the step
  // counter keeps none. Health Connect asks for READ_STEPS with its own
  // screen, which shows a link to the app's screen with this reason (the
  // manifest's healthConnectEntries), and Google Play reviews an app that
  // declares it with its Health Connect declaration. iOS reads the history with
  // `motion`'s Motion & Fitness, so it declares nothing. The shell's Health
  // Connect code and client library are only in apps that ask for this,
  // which needs `motion` too.
  stepHistory: {
    ios: [],
    android: ['android.permission.health.READ_STEPS'],
  },
};

/**
 * Health Connect's permission to read each kind of data `LynxHealth` names,
 * which `permissions.health.data` declares on Android. Undefined for what
 * only Apple Health has.
 */
export const HEALTH_CONNECT_PERMISSIONS = {
  steps: 'android.permission.health.READ_STEPS',
  distance: 'android.permission.health.READ_DISTANCE',
  flightsClimbed: 'android.permission.health.READ_FLOORS_CLIMBED',
  activeEnergy: 'android.permission.health.READ_ACTIVE_CALORIES_BURNED',
  // How long the person's exercise sessions lasted.
  exerciseTime: 'android.permission.health.READ_EXERCISE',
  standTime: undefined,
  water: 'android.permission.health.READ_HYDRATION',
  timeInDaylight: undefined,
  heartRate: 'android.permission.health.READ_HEART_RATE',
  restingHeartRate: 'android.permission.health.READ_RESTING_HEART_RATE',
  heartRateVariability: 'android.permission.health.READ_HEART_RATE_VARIABILITY',
  weight: 'android.permission.health.READ_WEIGHT',
  sleep: 'android.permission.health.READ_SLEEP',
  activityRings: undefined,
  workouts: 'android.permission.health.READ_EXERCISE',
} as const satisfies Readonly<Record<string, string | undefined>>;

/** What `LynxHealth` reads, as `permissions.health.data` names it. */
export type HealthData = keyof typeof HEALTH_CONNECT_PERMISSIONS;

/**
 * What `permissions.photos.android` declares, to read the phone's photos:
 * Android 12 and earlier have one permission for every file in shared
 * storage, Android 13 one for the images alone, and Android 14 lets the
 * person choose which images, which an app hears about by declaring the
 * third. The app declares neither the videos' permission, since
 * LynxPhotoAlbums reads none, nor ACCESS_MEDIA_LOCATION, so Android keeps
 * where each photo was taken from it.
 */
export const PHOTOS_ANDROID_PERMISSIONS: readonly AndroidPermission[] = [
  { name: 'android.permission.READ_EXTERNAL_STORAGE', maxSdkVersion: 32 },
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
];
