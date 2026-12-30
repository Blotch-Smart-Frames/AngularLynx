/**
 * What a stylesheet can't say, as the border-beam package names these after an
 * id of each beam's own (`{id}`): where the light is on its way round, and how
 * to hold it still for a reader who prefers reduced motion, which the package
 * doesn't.
 */
export const BEAM_CSS = `
[data-beam="{id}"] { --beam-angle: var(--beam-angle-{id}); }
@media (prefers-reduced-motion: reduce) {
  [data-beam="{id}"][data-active] {
    --beam-opacity-{id}: 1;
    --beam-angle-{id}: 150deg;
    animation: none;
  }
}`;
