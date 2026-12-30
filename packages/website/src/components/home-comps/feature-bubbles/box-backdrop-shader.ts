/**
 * The feature box's gradient: a splash of red, then one of blue, over and over down the box on its
 * base color, pulled about by slow noise.
 *
 * Ported from Grainient by React Bits (https://reactbits.dev/c/backgrounds/grainient), without its
 * radial form, its folds' shading (which turned colors this pale gray) and what follows the pointer.
 * Its grain is a still texture in the stylesheet instead of a second pass, so the gradient can be
 * drawn small and scaled up.
 * MIT + Commons Clause License Condition v1.0, Copyright (c) 2026 David Haz.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, and distribute the
 * Software as part of an application, website, or product, subject to the following conditions: the
 * above copyright notice and this permission notice shall be included in all copies or substantial
 * portions of the Software. Commons Clause Restriction: you may use this Software, including for any
 * commercial purpose, so long as you do not sell, sublicense, or redistribute the components
 * themselves, whether alone, in a bundle, or as a ported version. THE SOFTWARE IS PROVIDED "AS IS",
 * WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
 * ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
 * THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

export const BACKDROP_VERTEX = `#version 300 es
in vec2 position;
out vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

export const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;

// The box's size, in units of the noise's: the splashes stay one size however tall the box is.
uniform vec2 uSize;
uniform float uTime;
uniform vec3 uBase;
uniform vec3 uRed;
uniform vec3 uBlue;
uniform vec2 uDir;
uniform float uFlow;
// How far it is from one red splash to the next, in the same units.
uniform float uRepeat;

in vec2 vUv;
out vec4 fragColor;

vec2 hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.103, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash2(i), f);
  float b = dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return 0.5 + 0.5 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec2 drift(vec2 p, float t) {
  vec2 w1 = vec2(
    noise(p * 0.85 + vec2(t * 0.11, t * 0.07)),
    noise(p * 0.85 + vec2(4.1, 1.7) - vec2(t * 0.08, t * 0.12))
  );
  vec2 w2 = vec2(
    noise(p * 1.55 + w1 * 1.8 + vec2(1.3, 7.1) + t * 0.05),
    noise(p * 1.55 + w1 * 1.8 + vec2(6.4, 2.2) - t * 0.06)
  );
  return (w1 - 0.5) * 1.1 + (w2 - 0.5) * 0.55;
}

vec3 labToRgb(vec3 lab) {
  float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 p = (vUv - 0.5) * uSize;
  vec2 q = p + vec2(-uDir.y, uDir.x) * uTime * 0.45;
  float along = fract(dot(p + drift(q, uTime) * uFlow, uDir) / uRepeat + 0.5) * 4.0;

  // Base, red, base, blue and back to base, in OKLab, so that no color passes through gray.
  float red = smoothstep(0.0, 1.0, 1.0 - abs(along - 1.0));
  float blue = smoothstep(0.0, 1.0, 1.0 - abs(along - 3.0));
  vec3 lab = uBase + (uRed - uBase) * red + (uBlue - uBase) * blue;

  fragColor = vec4(encode(labToRgb(lab)), 1.0);
}
`;
