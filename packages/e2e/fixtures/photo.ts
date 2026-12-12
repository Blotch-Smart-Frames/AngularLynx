import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { take } from 'rxjs';
import {
  AudioRecorderError,
  BarcodeScannerError,
  ImagePickerError,
  LYNX_ELEMENTS,
  LynxAudioRecorder,
  LynxBarcodeScanner,
  LynxImagePicker,
  LynxMotion,
  LynxPhotoLibrary,
  MotionError,
  PhotoLibraryError,
} from '@blotch/angular-lynx';

/**
 * How long the photo page waits for LynxPhotoLibrary.save() before it shows
 * "Not saved", within native/save-photo.yaml's wait for the button to change.
 * A save that answers does so within a second.
 */
const SAVE_LIMIT_MS = 20_000;

/**
 * How long "Rec" records: the maxDuration it starts with, which the shell's
 * module ends the recording at by itself.
 */
const RECORD_MS = 1000;

/**
 * An 8x8 red PNG for "Save": the photo library takes only an image it can
 * read, and the fixture has no canvas to make one with.
 */
const RED_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02,
  0x00, 0x00, 0x00, 0x4b, 0x6d, 0x29, 0xdc, 0x00, 0x00, 0x00, 0x11, 0x49, 0x44,
  0x41, 0x54, 0x78, 0xda, 0x63, 0x78, 0xe0, 0xe0, 0x80, 0x15, 0x31, 0x0c, 0x2d,
  0x09, 0x00, 0x8a, 0xc6, 0x58, 0x01, 0xbc, 0x3b, 0x52, 0xd4, 0x00, 0x00, 0x00,
  0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/**
 * The static server's echo (HTTP_DATA in src/static-server.ts), which
 * answers with the Content-Type the request arrived with and how many bytes
 * its body had. A fixed URL, as in counter.ts: Lynx has no page URL.
 */
const ECHO_URL = 'http://127.0.0.1:3210/e2e-echo';

/**
 * Sends `blob` with XMLHttpRequest, as Firebase Storage's uploadBytes does.
 */
const upload = (blob: Blob): Promise<{ reply: string; bytes: number }> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', ECHO_URL);
    xhr.responseType = 'json';
    xhr.onload = () => resolve(xhr.response);
    xhr.onerror = () => reject(new Error('upload failed'));
    xhr.send(blob);
  });

/**
 * E2E fixture for LynxImagePicker (issue #305), loaded through
 * `loadComponent` like storage.ts; canvas.ts links here. "Pick photo" opens
 * the platform's picker (the browser's file dialog on the web), asks for the
 * photo scaled to 64 pixels, then uploads the Blob it got to the echo and
 * shows "Photo: uploaded as image/jpeg" when every byte arrived with the
 * Blob's type as its Content-Type. That's the whole path a profile picture
 * takes: the shell's module, the bytes' way to the main thread, the Blob, and
 * the main thread's XMLHttpRequest and fetch relay.
 *
 * Closing the picker shows "Photo: canceled". Lynx Explorer has no picker,
 * and shows "Photo: unavailable".
 *
 * "Take photo", under "Saved:" at the bottom, opens the camera
 * with `pick({ source: 'camera' })` (issue #919), which the app has because
 * the harness gives it `permissions.camera` (addCameraPermission in
 * src/scaffold.ts). It shows the error's code and message on the photo line:
 * the iOS Simulator has no camera, so the shell's module answers
 * "unavailable, This device has no camera.", and its message rather than the
 * runtime's for an app built without the camera shows the camera's lines
 * stayed in the shell (native/camera.yaml). It's last, below what CI's
 * 320x640 Android emulator shows: on the first row, it shrank the buttons
 * there until their text wrapped, which pushed the motion row off the
 * screen.
 *
 * "Open web view", beside "Pick photo", opens webview.ts. On CI's 320x640
 * Android emulator, the canvas page's row of links is the last thing on the
 * screen, so there's no room for another there. "Open video", under the
 * status, opens video-toggle.ts: the row has no room for it either. "Scan
 * code", beside it, opens LynxBarcodeScanner (see scan()), and "Save",
 * beside that, saves a photo with LynxPhotoLibrary (see save()).
 *
 * "Motion", before the scan's status on the last row CI's emulator shows,
 * reads the phone's motion sensors with LynxMotion (issue #920), which the
 * app has because the harness sets angular.json's `motion`. A tap shows the
 * size of the first acceleration it samples in m/s², gravity included, so
 * `Motion: 9.8` on a phone at rest, or `Motion: none` without an
 * accelerometer. The Android emulator has one, so native/motion.yaml sees a
 * sample come through the shell's module and its event; the iOS Simulator
 * has none. "Rec", beside it, records from the microphone with
 * LynxAudioRecorder (issue #922; see record()). The scan's status takes the
 * rest of the row, and wraps there: only the iOS flow reads it, on a wider
 * screen.
 *
 * "Steps", before the photo's status, asks to count steps with LynxMotion
 * (issue #973), whose step counter the app has because the harness gives it
 * `permissions.motion`, and shows the permission, whether the phone has a
 * step counter, and today's steps from the history, which on Android come
 * from Health Connect with `permissions.stepHistory` (issue #1363; see
 * readSteps()). It's that high up because CI's Android
 * emulator, 320x640, shows nothing below the motion row, and the page
 * doesn't scroll. The photo's status takes the rest of the row, and wraps
 * there.
 */
@Component({
  selector: 'app-photo',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <view
      style="display: flex; flex-direction: row; margin-top: 16px; align-self: flex-start;"
    >
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Pick photo"
        accessibility-traits="button"
        style="padding: 12px; background-color: #e0e0e0;"
        (bindtap)="pick()"
      >
        <text>Pick photo</text>
      </view>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Open web view"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        routerLink="/webview"
      >
        <text>Open web view</text>
      </view>
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="readSteps()">Steps: {{ steps() }}</text>
      <text flatten="false" style="margin-left: 16px; flex: 1;"
        >Photo: {{ status() }}</text
      >
    </view>
    <view
      style="display: flex; flex-direction: row; margin-top: 8px; align-self: flex-start;"
    >
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Open video"
        accessibility-traits="button"
        style="padding: 12px; background-color: #e0e0e0;"
        routerLink="/video-toggle"
      >
        <text>Open video</text>
      </view>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Scan code"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="scan()"
      >
        <text>Scan code</text>
      </view>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        [accessibility-label]="saveLabel()"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="save()"
      >
        <text>{{ saveLabel() }}</text>
      </view>
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="readMotion()"
        >Motion: {{ motion() }}</text
      >
      <text flatten="false" style="margin-left: 16px;" (bindtap)="record()"
        >Rec: {{ recorded() }}</text
      >
      <text flatten="false" style="margin-left: 16px; flex: 1;"
        >Scan: {{ scanned() }}</text
      >
    </view>
    <text flatten="false" style="margin-top: 8px;">Saved: {{ saved() }}</text>
    <view
      [flatten]="false"
      [accessibility-element]="true"
      accessibility-label="Take photo"
      accessibility-traits="button"
      style="margin-top: 8px; padding: 12px; background-color: #e0e0e0; align-self: flex-start;"
      (bindtap)="takePhoto()"
    >
      <text>Take photo</text>
    </view>
  `,
})
export class PhotoRoute {
  readonly #picker = inject(LynxImagePicker);
  readonly #scanner = inject(LynxBarcodeScanner);
  readonly #motion = inject(LynxMotion);
  readonly motion = signal('tap');
  readonly steps = signal('tap');
  readonly #recorder = inject(LynxAudioRecorder);
  readonly recorded = signal('tap');
  readonly #photos = inject(LynxPhotoLibrary);
  readonly status = signal('none');
  readonly scanned = signal('none');
  readonly saved = signal('none');
  /**
   * How the save went, on the button itself: CI's 320x640 Android emulator
   * shows nothing below the scan line, where "Saved:" has the details.
   */
  readonly saveLabel = computed(() => {
    const saved = this.saved();
    if (saved === 'none') return 'Save';
    if (saved === '…') return 'Saving';
    return saved === 'yes' ? 'Saved' : 'Not saved';
  });

  /**
   * Saves RED_PNG to the photo library with LynxPhotoLibrary (issue #927),
   * which the app has because the harness gives it `permissions.savePhotos`
   * (addSavePhotosPermission in src/scaffold.ts). The button reads "Saved",
   * and the line under it "Saved: yes", once the shell's module answers with
   * the new photo's ID; otherwise the line has the error's code and message
   * (native/save-photo.yaml).
   */
  async save(): Promise<void> {
    this.saved.set('…');
    try {
      // Bounded, so a save the phone never answers fails the flow with a
      // message on screen rather than leaving the button on "Saving": GitHub's
      // iOS 27.2 Simulator's Photos daemon has taken an add and never answered.
      const id = await Promise.race([
        this.#photos.save({
          blob: new Blob([RED_PNG], { type: 'image/png' }),
          name: 'e2e-red.png',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`no answer in ${SAVE_LIMIT_MS / 1000}s`)),
            SAVE_LIMIT_MS,
          ),
        ),
      ]);
      this.saved.set(id ? 'yes' : 'no ID');
    } catch (error) {
      this.saved.set(
        error instanceof PhotoLibraryError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }

  /**
   * Opens LynxBarcodeScanner (issue #917), which the app has because the
   * harness gives it the camera permission (addCameraPermission in
   * src/scaffold.ts). The iOS Simulator has no camera, so the shell's
   * module answers that the device has no scanner: its message, rather than
   * the runtime's for a host without the module, shows the shell registered
   * it (native/scanner.yaml).
   */
  readMotion(): void {
    this.motion.set('…');
    void this.#motion.availability().then(({ acceleration }) => {
      if (!acceleration) {
        this.motion.set('none');
        return;
      }
      // The first sample is enough: take(1) ends the subscription, which
      // stops the accelerometer.
      this.#motion
        .acceleration()
        .pipe(take(1))
        .subscribe(({ x, y, z }) =>
          this.motion.set(Math.hypot(x, y, z).toFixed(1)),
        );
    });
  }

  /**
   * Asks to count the person's steps with LynxMotion (issue #973), and shows
   * the permission the shell's step counter module answers with and whether
   * the phone counts steps: `Steps: granted, no counter` on the simulators,
   * which have no step counter. Without the module, the permission would be
   * `unsupported`, so any other answer shows the shell registered it. Android
   * shows its physical activity prompt first; iOS can't ask on the Simulator,
   * which has no pedometer, and the harness grants Motion & Fitness there.
   *
   * Then it reads today's steps with `stepsBetween()` (issue #1363), and
   * shows them, or the code it rejected with: `history 0` on the Android
   * emulator, whose Health Connect asks for its permission with its own
   * screen and holds no steps, and `history unavailable` on the iOS
   * Simulator, which has no pedometer. Without Health Connect's reader,
   * Android's would be `unavailable` too.
   */
  readSteps(): void {
    this.steps.set('…');
    void (async () => {
      try {
        const permission = await this.#motion.requestPermission();
        const { steps } = await this.#motion.availability();
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        const history = await this.#motion
          .stepsBetween(midnight, new Date())
          .then(String, (error: unknown) =>
            error instanceof MotionError ? error.code : String(error),
          );
        this.steps.set(
          `${permission}, ${steps ? 'counter' : 'no counter'}, history ${history}`,
        );
      } catch (error) {
        this.steps.set(
          error instanceof MotionError ? error.code : String(error),
        );
      }
    })();
  }

  /**
   * Records RECORD_MS from the microphone with LynxAudioRecorder (issue
   * #922), which the app has because the harness gives it
   * `permissions.microphone` (addMicrophone in src/scaffold.ts). The first
   * tap asks for the microphone. The recording ends by itself at its
   * maxDuration, which only the shell's meter does, and then the line reads
   * `Rec: auto`, the clip's length and its size in bytes: a file the shell
   * recorded AAC into (native/record-audio.yaml). The simulators record
   * silence, which still makes a file. Then it deletes the clip with
   * AudioClip.delete() (issue #1040), and the line ends `deleted` once the
   * shell's module has removed the file. Otherwise it has the error's code.
   */
  async record(): Promise<void> {
    this.recorded.set('…');
    try {
      const recording = await this.#recorder.start({ maxDuration: RECORD_MS });
      await new Promise((resolve) => setTimeout(resolve, RECORD_MS + 1500));
      // Read before stop(), which stops it either way.
      const ended = recording.state() === 'stopped' ? 'auto' : 'late';
      const clip = await recording.stop();
      await clip.delete();
      this.recorded.set(`${ended} ${clip.durationMs}ms ${clip.size}B deleted`);
    } catch (error) {
      this.recorded.set(
        error instanceof AudioRecorderError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }

  async scan(): Promise<void> {
    this.scanned.set('…');
    try {
      const code = await this.#scanner.scan({ formats: ['qr'] });
      this.scanned.set(`${code.format} ${code.value}`);
    } catch (error) {
      this.scanned.set(
        error instanceof BarcodeScannerError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }

  async takePhoto(): Promise<void> {
    this.status.set('…');
    try {
      const photo = await this.#picker.pick({
        source: 'camera',
        maxDimension: 64,
      });
      this.status.set(photo ? `taken as ${photo.type}` : 'canceled');
    } catch (error) {
      this.status.set(
        error instanceof ImagePickerError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }

  async pick(): Promise<void> {
    this.status.set('…');
    try {
      const picked = await this.#picker.pick({
        maxDimension: 64,
        quality: 0.8,
      });
      if (!picked) {
        this.status.set('canceled');
        return;
      }
      const { reply, bytes } = await upload(picked.blob);
      this.status.set(
        bytes === picked.blob.size && picked.name.endsWith('.jpg')
          ? `uploaded as ${reply}`
          : `${bytes} of ${picked.blob.size} bytes arrived as ${reply}, named ${picked.name}`,
      );
    } catch (error) {
      this.status.set(
        error instanceof ImagePickerError
          ? error.code
          : (error as Error).message,
      );
    }
  }
}
