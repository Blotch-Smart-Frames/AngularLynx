import { LynxVideoElement } from '../canvas/video-element';
import {
  createAppleSignInButtonElement,
  updateAppleSignInButton,
} from './element-creators/create-apple-sign-in-button-element';
import { createListElement } from './element-creators/create-list-element';
import {
  setAppleSignInButtonParts,
  setListElementFactory,
  setVideoElementFactory,
} from './optional-elements';

/**
 * @internal Brings in `<list>` (see optional-elements.ts). The build calls it
 * at the top of every main-thread module that names `'list'`, as a
 * template's `<list>` does. Calling it again changes nothing.
 */
export const ɵenableList = (): void => {
  setListElementFactory(createListElement);
};

/**
 * @internal Brings in the drawn `<apple-sign-in-button>` (see
 * optional-elements.ts). The build calls it at the top of every main-thread
 * module that names `'apple-sign-in-button'`, as a template's button does.
 * Calling it again changes nothing.
 */
export const ɵenableAppleSignInButton = (): void => {
  setAppleSignInButtonParts({
    create: createAppleSignInButtonElement,
    update: updateAppleSignInButton,
  });
};

/**
 * @internal Brings in `<video>`'s wrapper, which a canvas can read the frame
 * of (see optional-elements.ts). The build calls it at the top of every
 * main-thread module that names `'video'`, as a template's `<video>` does.
 * Calling it again changes nothing.
 */
export const ɵenableVideo = (): void => {
  setVideoElementFactory((element) => new LynxVideoElement(element));
};
