import {
  createAppleSignInButtonElement,
  updateAppleSignInButton,
} from './element-creators/create-apple-sign-in-button-element';
import { createListElement } from './element-creators/create-list-element';
import {
  setAppleSignInButtonParts,
  setListElementFactory,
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
