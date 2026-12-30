/**
 * What the home page's WebGL backdrops share: the banner's Pixel Blast and
 * the feature box's color.
 */

export type Rgb = [number, number, number];

/**
 * Reads a color custom property, as it resolves on an element, as 0–1 sRGB channels.
 */
export const cssColor = (element: Element, property: string): Rgb => {
  const value = getComputedStyle(element).getPropertyValue(property).trim();
  // A 2D canvas parses any CSS color for us, where a regex would only cover the forms we wrote.
  const probe = document
    .createElement('canvas')
    .getContext('2d', { willReadFrequently: true });
  if (!probe) return [0, 0, 0];
  probe.fillStyle = value || '#000';
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
};

/**
 * Compiles a program and sets it up to draw one triangle that covers the
 * whole canvas, whose corners the vertex shader takes as `position`. Throws
 * when the shaders don't compile, for the caller to do without its backdrop.
 */
export const fullCanvasProgram = (
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): WebGLProgram => {
  const shader = (type: number, source: string) => {
    const unit = gl.createShader(type);
    if (!unit) throw new Error('shader');
    gl.shaderSource(unit, source);
    gl.compileShader(unit);
    if (!gl.getShaderParameter(unit, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(unit) || 'shader');
    }
    return unit;
  };
  const program = gl.createProgram();
  if (!program) throw new Error('program');
  gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
  gl.bindAttribLocation(program, 0, 'position');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'program');
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return program;
};
