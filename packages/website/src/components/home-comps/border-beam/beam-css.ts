/**
 * What a stylesheet can't say, as the border-beam package names these after an
 * id of each beam's own (`{id}`): where the light is on its way round, and how
 * to hold it still for a reader who prefers reduced motion, which the package
 * doesn't. It still fades out, as the package waits for that to end.
 */
export const BEAM_CSS = `
[data-beam="{id}"] { --beam-angle: var(--beam-angle-{id}); }
@media (prefers-reduced-motion: reduce) {
  [data-beam="{id}"] { --beam-angle-{id}: 150deg; }
  [data-beam="{id}"][data-active] {
    --beam-opacity-{id}: 1;
    animation: none;
  }
  [data-beam="{id}"][data-fading] {
    animation: beam-fade-out-{id} 0.5s ease forwards;
  }
}`;
