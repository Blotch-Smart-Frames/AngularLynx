export {
  render,
  renderDirective,
  cleanup,
  setPlatform,
  waitForUpdate,
} from './render.js';
export type { FakePlatform } from './platform.js';
export type {
  RenderDirectiveOptions,
  RenderDirectiveResult,
  RenderInputs,
  RenderOptions,
  RenderResult,
} from './render.js';
export type { ComponentRef } from '@angular/core';
export { setAppState } from './app-state.js';
export type { AppState } from './app-state.js';
export { pressBackButton } from './back-button.js';
export {
  biometricPrompts,
  queueBiometricResult,
  setBiometrics,
} from './biometrics.js';
export type {
  BiometricPrompt,
  BiometricResult,
  FakeBiometrics,
} from './biometrics.js';
export {
  savedFiles,
  setFilePickerCanceled,
  setPickedFiles,
} from './file-picker.js';
export type { FakePickedFile, SavedFile } from './file-picker.js';
export {
  failImagePicker,
  imagePickerRequests,
  setPickedImage,
  setTakenPhoto,
} from './image-picker.js';
export type {
  FakeImage,
  FakeImageSource,
  ImagePickerRequest,
  ImagePickFailure,
} from './image-picker.js';
export {
  cancelBarcodeScan,
  failBarcodeScan,
  queueBarcodeScan,
} from './barcode-scanner.js';
export type {
  BarcodeScanFailure,
  QueuedBarcodeScan,
} from './barcode-scanner.js';
export {
  locationPrompts,
  setLocation,
  setLocationAlways,
  setLocationAlwaysAnswer,
  setLocationAnswer,
  setLocationEnabled,
  setLocationPermission,
  setLocationPreciseAnswer,
} from './geolocation.js';
export type { FakeLocation, FakeLocationPermission } from './geolocation.js';
export { addBluetoothDevice, setBluetoothState } from './bluetooth.js';
export type {
  FakeBluetoothCharacteristic,
  FakeBluetoothDevice,
  FakeBluetoothDeviceRef,
  FakeBluetoothWrite,
} from './bluetooth.js';
export { fireEvent, eventMap } from './fire-event.js';
export { savedPhotos, setPhotoLibraryPermission } from './photo-library.js';
export type {
  FakePhotoLibraryPermission,
  SavedPhoto,
} from './photo-library.js';
export {
  openedAppSettings,
  openedMailApp,
  openedURLs,
  openLink,
} from './linking.js';
export { setOnline } from './network.js';
export {
  emitMotion,
  setHeading,
  setMotionPermission,
  shakeDevice,
  takeSteps,
} from './motion.js';
export type {
  EmittedHeading,
  EmittedMotion,
  FakeMotionPermission,
  MotionVector,
  TakeStepsOptions,
} from './motion.js';
export type { OpenedURL } from './linking.js';
export { runShortcut } from './shortcuts.js';
export {
  setPlacedWidgets,
  setWidgetError,
  shownWidget,
  tapWidget,
} from './widgets.js';
export type { ShownWidget, ShownWidgetView } from './widgets.js';
export {
  dismissLiveActivity,
  expireLiveActivity,
  setLiveActivitiesError,
  setLiveActivitiesStatus,
  shownLiveActivities,
  tapLiveActivity,
} from './live-activities.js';
export type { ShownLiveActivity } from './live-activities.js';
export { receiveShare } from './share-target.js';
export {
  backgroundRefreshMinutes,
  runBackgroundRefresh,
  setBackgroundRefreshStatus,
} from './background-refresh.js';
export type { FakeShare } from './share-target.js';
export {
  answerOnWatch,
  requestFromWatch,
  sendFromWatch,
  sentToWatch,
  setStateOnWatch,
  setWatchAppStatus,
  unreadFromWatch,
} from './watch-app.js';
export { reviewRequests } from './store-review.js';
export {
  addProduct,
  setEntitlements,
  setPurchaseOutcome,
} from './purchases.js';
export type {
  FakeProduct,
  FakePurchase,
  FakePurchaseOutcome,
} from './purchases.js';
export { payRequests, setPayAvailability, setPayOutcome } from './pay.js';
export type {
  FakePayAddress,
  FakePayAvailability,
  FakePayment,
  FakePayOutcome,
  FakePayRequest,
} from './pay.js';
export {
  offeredWalletPasses,
  setWallet,
  setWalletPassOutcome,
} from './wallet-passes.js';
export type {
  FakeWallet,
  FakeWalletPassOffer,
  FakeWalletPassOutcome,
} from './wallet-passes.js';
export {
  openedGameScreens,
  reportedAchievements,
  reportedScores,
  setBestScore,
  setGamePlayer,
  setGames,
  setGamesError,
  setGameSignInAnswer,
  setGamesStatus,
} from './games.js';
export type {
  FakeGames,
  OpenedGameScreen,
  ReportedAchievement,
  ReportedScore,
} from './games.js';
export {
  FAKE_ADVERTISING_ID,
  setAdvertisingId,
  setTrackingAnswer,
  setTrackingStatus,
  trackingPrompts,
} from './tracking.js';
export type { FakeTrackingStatus } from './tracking.js';
export {
  answerCalendarSheet,
  calendarEvents,
  failCalendarSheet,
  savedCalendarEvents,
  setCalendarEvents,
  setCalendars,
  setCalendarPermission,
} from './calendar.js';
export type {
  CalendarSheetAnswer,
  CalendarSheetEvent,
  CalendarSheetFailure,
  FakeCalendar,
  FakeCalendarEvent,
  FakeCalendarPermission,
  FakeSavedCalendarEvent,
} from './calendar.js';
export {
  setActivityRings,
  setHealthLocked,
  setHealthPermission,
  setHealthReadableFrom,
  setHealthReadings,
  setHealthRefused,
  setSleepStages,
  setWorkouts,
} from './health.js';
export type {
  FakeActivityRings,
  FakeHealthData,
  FakeHealthMetric,
  FakeHealthPermission,
  FakeHealthReading,
  FakeSleepStage,
  FakeWorkout,
} from './health.js';
export { setWeather } from './weather.js';
export type { FakeWeather } from './weather.js';
export {
  setAppleHomePermission,
  setHomeAccessories,
  setHomes,
} from './apple-home.js';
export type {
  FakeAppleHomePermission,
  FakeHome,
  FakeHomeAccessory,
  FakeHomeState,
} from './apple-home.js';
export {
  setAppleMusicPermission,
  setNowPlaying,
  setPlayedTracks,
} from './apple-music.js';
export type {
  FakeAppleMusicPermission,
  FakeMusicTrack,
  FakePlayedTrack,
  NowPlayingOptions,
} from './apple-music.js';
export { setNowPlayingItem, setNowPlayingPermission } from './now-playing.js';
export type {
  FakeNowPlayingItem,
  FakeNowPlayingPermission,
} from './now-playing.js';
export { setPhotoAlbums, setPhotoAlbumsPermission } from './photo-albums.js';
export type {
  FakeAlbumPhoto,
  FakePhotoAlbum,
  FakePhotoAlbumsPermission,
} from './photo-albums.js';
export {
  setReminderLists,
  setReminders,
  setRemindersError,
  setRemindersPermission,
} from './reminders.js';
export type {
  FakeReminder,
  FakeReminderList,
  FakeRemindersError,
  FakeRemindersPermission,
} from './reminders.js';
export {
  setSyncedStorageError,
  setSyncedStorageFull,
  setSyncedStoragePermission,
  setSyncedValues,
} from './synced-storage.js';
export type {
  FakeSyncedStorageError,
  FakeSyncedStoragePermission,
} from './synced-storage.js';
export {
  badgeCount,
  deliverNotification,
  pendingNotifications,
  setNotificationPermission,
  tapNotification,
} from './notifications.js';
export type {
  FakeNotificationPermission,
  FakePendingNotification,
} from './notifications.js';
export { receivePush, setPushToken, tapPush } from './push-notifications.js';
export type { FakePush } from './push-notifications.js';
export {
  addContact,
  answerContactPicker,
  contactPicker,
  failContactPicker,
  setContactsPermission,
} from './contacts.js';
export type {
  AddContactOptions,
  AnswerContactPickerOptions,
  FakeContact,
  FakeContactPickerInfo,
  FakeContactsPermission,
} from './contacts.js';
export {
  audioPlayback,
  failAudioPlayback,
  interruptAudioPlayback,
  pressRemoteCommand,
  setAudioFile,
} from './audio-player.js';
export type { FakeAudioFile, FakeAudioPlaybackInfo } from './audio-player.js';
export {
  audioRecording,
  emitAudioLevel,
  failAudioRecording,
  interruptAudioRecording,
  setMicrophonePermission,
  setRecordedAudio,
} from './audio-recorder.js';
export type {
  FakeAudioRecordingInfo,
  FakeMicrophonePermission,
  FakeRecordedAudio,
} from './audio-recorder.js';
export {
  failNfcSession,
  nfcSession,
  nfcWrites,
  setNfcState,
  tapNfcTag,
} from './nfc.js';
export type { FakeNfcTag, NfcSessionFailure, NfcSessionInfo } from './nfc.js';
export {
  allowWifiNetworkRead,
  denyWifiNetworkRead,
  queueWifiJoinResult,
  setWifiNetwork,
  wifiJoins,
  wifiLeaves,
} from './wifi.js';
export type {
  FakeWifiFailure,
  FakeWifiNetwork,
  WifiJoinRequest,
} from './wifi.js';
export {
  appleSignInRequests,
  setAppleCredentialState,
  setAppleSignInAvailable,
  setAppleSignInError,
  setAppleSignInResult,
} from './apple-sign-in.js';
export type {
  AppleSignInRequest,
  FakeAppleCredentialState,
  FakeAppleSignInResult,
} from './apple-sign-in.js';
export {
  googleSignInRequests,
  isSignedInWithGoogle,
  setGoogleSignInAvailable,
  setGoogleSignInError,
  setGoogleSignInResult,
} from './google-sign-in.js';
export type {
  FakeGoogleSignInResult,
  GoogleSignInRequest,
} from './google-sign-in.js';
export { tapMapMarker } from './map-view.js';
export { screen, within, getQueriesForElement, queries } from './queries.js';
export type {
  BoundAccessibilityLabelQueries,
  BoundLynxQueries,
  LynxQueries,
  LynxScreen,
} from './queries.js';
export {
  queryAllByAccessibilityLabel,
  queryByAccessibilityLabel,
  getAllByAccessibilityLabel,
  getByAccessibilityLabel,
  findAllByAccessibilityLabel,
  findByAccessibilityLabel,
} from './accessibility-label-queries.js';
export {
  queryAllByRole,
  queryByRole,
  getAllByRole,
  getByRole,
  findAllByRole,
  findByRole,
} from './role-queries.js';

import { cleanup } from './render.js';

/**
 * Auto-cleanup after each test (matches @testing-library/react convention).
 * Set ATL_SKIP_AUTO_CLEANUP=true to opt out. Uses the global afterEach so this
 * works with vitest, jest, and jasmine.
 */
const registerAutoCleanup = (): void => {
  const _afterEach = (globalThis as any).afterEach;
  if (typeof _afterEach === 'function') {
    _afterEach(() => {
      cleanup();
      (globalThis as any).lynxTestingEnv?.reset();
    });
  }
};

// `process` is absent in non-Node runners (e.g. a browser). That guard cannot
// execute under Node/Vitest — and faking a process-less global crashes Angular's
// import (it reads process.platform) — so it is excluded from coverage. The
// Node path (the opt-out env check) is fully tested.
/* v8 ignore next 2 -- @preserve non-Node guard: unreachable + untestable under Vitest */
if (typeof process === 'undefined') {
  registerAutoCleanup();
} else if (process.env['ATL_SKIP_AUTO_CLEANUP'] !== 'true') {
  registerAutoCleanup();
}
