/** What `LynxImagePicker` calls, as the shells name their module. */
const MODULE = 'AngularLynxImagePicker';

/** An image {@link setPickedImage} or {@link setTakenPhoto} hands the app. */
export type FakeImage = {
  /** Its file name, such as `me.jpg`. */
  readonly name: string;
  /** Its MIME type. `image/jpeg` when it's left out. */
  readonly type?: string;
  /** Its bytes, or text, which is stored as UTF-8. */
  readonly content: string | Uint8Array;
};

/** Where `LynxImagePicker.pick()` gets the image, as its `source` names it. */
export type FakeImageSource = 'library' | 'camera';

/** Why a pick gave no image, as `ImagePickerError`'s `code` names it. */
export type ImagePickFailure = 'unavailable' | 'denied' | 'failed';

/** A pick the app asked for, as {@link imagePickerRequests} lists it. */
export type ImagePickerRequest = {
  readonly source: FakeImageSource;
  readonly maxDimension?: number;
  readonly quality?: number;
};

type Answer = Record<string, unknown>;
type Done = (answer: Answer) => void;
type Request = { maxDimension?: number; quality?: number };

type FakeImagePickerModule = {
  /** What each source answers with, until a spec sets it. */
  readonly answers: Record<FakeImageSource, Answer>;
  readonly requests: ImagePickerRequest[];
  pick(request: Request, done: Done): void;
  takePhoto(request: Request, done: Done): void;
};

/**
 * What a source answers before a spec says what the person picks: the
 * runtime's own `unavailable`, as a host without the shells' module gives,
 * so a spec written before this fake, which expected that, still passes.
 */
const UNSET: Answer = {
  error: 'unavailable',
  message:
    'The testing library has no image for LynxImagePicker. Give it one with setPickedImage() or setTakenPhoto().',
};

const toBase64 = (content: string | Uint8Array): string => {
  const bytes =
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

/**
 * Gives the environment's background thread an `AngularLynxImagePicker`
 * module, as the apps `ng build --platform` makes have, with the camera's
 * `takePhoto` that `permissions.camera` brings. There's no library to pick
 * from nor camera to point in a spec, so each source rejects with
 * `unavailable` until a spec says what the person picks
 * ({@link setPickedImage}) or takes ({@link setTakenPhoto}), or how it ends
 * ({@link failImagePicker}). The runtime reaches it through the background
 * thread, as it reaches the shells' module, so specs see the runtime's own
 * behavior.
 *
 * The image comes back as the spec gave it: the fake doesn't scale or
 * re-encode it for `maxDimension` or `quality`, which
 * {@link imagePickerRequests} shows the app asked for.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with nothing to pick and no requests.
 */
export const installImagePickerModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const answer = (
    module: FakeImagePickerModule,
    source: FakeImageSource,
    request: Request,
    done: Done,
  ) => {
    module.requests.push({
      source,
      ...(request.maxDimension !== undefined && {
        maxDimension: request.maxDimension,
      }),
      ...(request.quality !== undefined && { quality: request.quality }),
    });
    done(module.answers[source]);
  };
  const module: FakeImagePickerModule = {
    answers: { library: UNSET, camera: UNSET },
    requests: [],
    pick(request, done) {
      answer(this, 'library', request, done);
    },
    takePhoto(request, done) {
      answer(this, 'camera', request, done);
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this module.
 */
const fakeModule = (helper: string): FakeImagePickerModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeImagePickerModule | undefined;
  if (!module) {
    throw new Error(
      `${helper}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

const imageAnswer = (image: FakeImage | null): Answer =>
  image === null
    ? { canceled: true }
    : {
        base64: toBase64(image.content),
        name: image.name,
        type: image.type ?? 'image/jpeg',
      };

/**
 * Has the person pick `image` from the library each time the app opens
 * `LynxImagePicker`'s picker in this test, so `pick()` resolves with it, or
 * close the picker without choosing with `null`, so `pick()` resolves with
 * `null`.
 *
 * @example
 * ```ts
 * setPickedImage({ name: 'me.jpg', content: jpegBytes });
 * fireEvent.tap(screen.getByText('Choose from library'));
 * await waitForUpdate();
 * expect(screen.getByText('me.jpg')).toBeInTheDocument();
 * ```
 */
export const setPickedImage = (image: FakeImage | null): void => {
  fakeModule('setPickedImage').answers.library = imageAnswer(image);
};

/**
 * Has the person take `image` with the camera each time the app opens it
 * with `pick({ source: 'camera' })` in this test, or close the camera
 * without taking one with `null`.
 *
 * @example
 * ```ts
 * setTakenPhoto({ name: 'IMG_20261129_142305.jpg', content: jpegBytes });
 * fireEvent.tap(screen.getByText('Take photo'));
 * await waitForUpdate();
 * expect(screen.getByText('Receipt added')).toBeInTheDocument();
 * ```
 */
export const setTakenPhoto = (image: FakeImage | null): void => {
  fakeModule('setTakenPhoto').answers.camera = imageAnswer(image);
};

/**
 * Has `LynxImagePicker.pick()` reject with an `ImagePickerError` of `code`
 * for the rest of this test: `denied` for a person who doesn't let the app
 * use the camera, `unavailable` for a phone without one, or `failed`. Both
 * sources fail when `source` is left out.
 */
export const failImagePicker = (
  code: ImagePickFailure,
  source?: FakeImageSource,
): void => {
  const module = fakeModule('failImagePicker');
  const failure = {
    error: code,
    message: `The testing library's image picker failed with ${code}.`,
  };
  for (const each of source ? [source] : (['library', 'camera'] as const)) {
    module.answers[each] = failure;
  }
};

/**
 * The picks the app asked for in this test, oldest first: where from, and
 * the `maxDimension` and `quality` it asked for (whole pixels, as the
 * runtime sends them to the shells).
 */
export const imagePickerRequests = (): readonly ImagePickerRequest[] => [
  ...fakeModule('imagePickerRequests').requests,
];
