import { useEffect, useRef } from 'react';
import { cssColor, fullCanvasProgram, type Rgb } from '../webgl';
import { BACKDROP_FRAGMENT, BACKDROP_VERTEX } from './box-backdrop-shader';
import styles from './index.module.scss';

/** Which way the colors run, clockwise from straight up. */
const ANGLE = (40 * Math.PI) / 180;
/** CSS pixels to one unit of the noise, which sets how large the folds are. */
const UNIT = 700;
/** How far the noise pulls the colors out of straight bands. */
const FLOW = 1.1;
/** Units from one splash of red to the next, with one of blue between. */
const REPEAT = 1.9;
/** How fast it drifts. */
const SPEED = 0.16;
/**
 * CSS pixels on a side of each pixel drawn. The gradient has no detail finer
 * than this, so a box two screens tall costs about as much as an icon.
 */
const PIXEL_SIZE = 8;
/** The drift is too slow to need more frames a second than this. */
const FRAME_MS = 1000 / 30;

/**
 * An sRGB color in OKLab, which the shader mixes the colors in.
 */
const toOklab = (rgb: Rgb): Rgb => {
  const [r, g, b] = rgb.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

/**
 * Draws the gradient into a canvas until the function it returns is called.
 * Its colors are the `--home-box-*` properties, so they follow the site's
 * light and dark themes. It draws only while it's on screen, and once for
 * each change when the reader prefers reduced motion. Throws without WebGL2.
 */
const drawBackdrop = (canvas: HTMLCanvasElement): (() => void) => {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('WebGL2 unavailable');
  const program = fullCanvasProgram(gl, BACKDROP_VERTEX, BACKDROP_FRAGMENT);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const uTime = uniform('uTime');
  const uSize = uniform('uSize');
  gl.uniform2f(uniform('uDir'), Math.sin(ANGLE), Math.cos(ANGLE));
  gl.uniform1f(uniform('uFlow'), FLOW);
  gl.uniform1f(uniform('uRepeat'), REPEAT);

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = true;
  let time = 0;
  let last = 0;
  let raf = 0;

  const request = () => {
    if (!raf && visible) raf = requestAnimationFrame(frame);
  };
  const frame = (now: number) => {
    raf = 0;
    const running = !reducedMotion.matches;
    if (!running || !last || now - last >= FRAME_MS) {
      // Cap the step, so it doesn't leap after the box was out of sight.
      if (running && last) time += Math.min((now - last) / 1000, 0.1) * SPEED;
      last = running ? now : 0;
      gl.uniform1f(uTime, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (running) request();
  };
  /**
   * Straight away, as a resized canvas is blank until it's drawn again.
   */
  const drawNow = () => {
    gl.uniform1f(uTime, time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    request();
  };

  const readColors = () => {
    for (const [name, property] of [
      ['uBase', '--home-box-bg'],
      ['uRed', '--home-box-red'],
      ['uBlue', '--home-box-blue'],
    ] as const) {
      gl.uniform3fv(uniform(name), toOklab(cssColor(canvas, property)));
    }
    drawNow();
  };
  // The theme toggle swaps the `dark` class on <html>, and the colors with it.
  const theme = new MutationObserver(readColors);
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });

  const resizer = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    canvas.width = Math.ceil(clientWidth / PIXEL_SIZE);
    canvas.height = Math.ceil(clientHeight / PIXEL_SIZE);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uSize, clientWidth / UNIT, clientHeight / UNIT);
    drawNow();
  });
  resizer.observe(canvas);

  const watcher = new IntersectionObserver((entries) => {
    visible = entries.at(-1)?.isIntersecting ?? false;
    request();
  });
  watcher.observe(canvas);
  reducedMotion.addEventListener('change', request);
  readColors();

  return () => {
    cancelAnimationFrame(raf);
    theme.disconnect();
    resizer.disconnect();
    watcher.disconnect();
    reducedMotion.removeEventListener('change', request);
    // Free the context now, rather than when it's collected: browsers cap how
    // many can be live, and each visit to the home page makes another.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
};

/**
 * The box's backdrop. The stylesheet draws the same colors as a still
 * gradient under it, which is all there is without WebGL2 or script.
 */
export const BoxBackdrop = () => {
  const slot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Made here rather than rendered: a canvas whose context was given up
    // can't have another, and React runs an effect twice in development.
    const canvas = document.createElement('canvas');
    canvas.className = styles['backdrop-canvas']!;
    slot.current?.prepend(canvas);
    let stop: (() => void) | undefined;
    const end = () => {
      canvas.removeEventListener('webglcontextlost', end);
      stop?.();
      canvas.remove();
    };
    // The browser can take the context back later, such as when the GPU resets.
    // The canvas would then sit blank over the still gradient, so it goes.
    canvas.addEventListener('webglcontextlost', end);
    try {
      stop = drawBackdrop(canvas);
    } catch {
      end();
    }
    return end;
  }, []);

  return <div ref={slot} className={styles['backdrop']} aria-hidden="true" />;
};
