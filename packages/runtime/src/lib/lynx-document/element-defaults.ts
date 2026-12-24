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

/**
 * The list attributes Lynx's C++ list reads, each with the value a new list
 * has: its field's initial value in Lynx's `core/list`, the same in the
 * versions the shells ship (4.1.0 on iOS, 4.3.0 on Android). Lines are
 * 4.1.0's.
 */
const LIST_CLEARED_VALUES: ReadonlyMap<string, unknown> = new Map<
  string,
  unknown
>([
  // decoupled_list_layout_manager.h
  ['scroll-orientation', 'vertical'], // orientation_, line 169
  ['span-count', 1], // span_count_, line 170
  ['preload-buffer-count', 0], // preload_buffer_count_, line 176
  // decoupled_list_container_impl.h
  ['enable-insert-platform-view-operation', false], // line 140
  ['sticky', false], // sticky_enabled_, line 144
  ['experimental-search-ref-anchor-strategy', 0], // kNone, line 146
  ['sticky-offset', 0], // sticky_offset_, line 149
  ['list-type', 'single'], // layout_type_, line 152
  ['initial-scroll-index', -1], // kInvalidIndex: none, line 155
  ['layout-id', -1], // kInvalidIndex: none, line 165
  ['update-animation', 'none'], // update_animation_, line 168
  // decoupled_list_event_manager.h
  ['need-visible-item-info', false], // need_visible_cell_, line 97
  ['need-layout-complete-info', false], // line 98
  ['scroll-event-throttle', 200], // scroll_event_throttle_ms_, line 100
  ['lower-threshold-item-count', 0], // line 101
  ['upper-threshold-item-count', 0], // line 102
]);

/**
 * What native is sent when the app takes `name` away from a `tag` element: a
 * null, which resets it, but for an attribute of the C++ list its default.
 * Lynx hands a removal only to the platform's view (`Element::ResetAttribute`
 * in `core/renderer/dom/element.cc`), never to the C++ list, which kept the
 * old value: a grid stayed a grid. Android's view even reads a null `sticky`
 * as true. The web preview's list is a DOM element, which resets itself.
 */
export const clearedAttributeValue = (tag: string, name: string): unknown =>
  tag === 'list' && !__WEB__ ? (LIST_CLEARED_VALUES.get(name) ?? null) : null;
