import { ANDROID_BLUR_CAPTURE_TARGET, isAndroid } from './android-blur-capture';

/** An attribute's name and value. */
export type ElementDefault = readonly [name: string, value: unknown];

const LIST_DEFAULT: ElementDefault = ['enable-async-list', true];

const ANDROID_BLUR_VIEW_DEFAULT: ElementDefault = [
  'android-capture-target',
  ANDROID_BLUR_CAPTURE_TARGET,
];

/**
 * The attribute the runtime gives each new native element of a tag, before
 * the app's own: see createListElement and createBlurViewElement for why.
 * LynxElement asks for it too, as an element rebuilt after a removal gets it
 * again, over an app's own that was cleared.
 */
export const elementDefault = (tag: string): ElementDefault | null => {
  if (tag === 'list') return LIST_DEFAULT;
  if (tag === 'blur-view' && !__WEB__ && isAndroid()) {
    return ANDROID_BLUR_VIEW_DEFAULT;
  }
  return null;
};
