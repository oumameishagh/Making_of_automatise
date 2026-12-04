// Moteur WebGL2 de l'anneau de souvenirs : géométrie, caméra, papier, entrées, ouverture, fondu et goutte de thème.
// Tout mouvement répond à une entrée : rien ne bouge au chargement, rien ne tourne tout seul.

import { approach, clamp, EASE, mix, smoothstep, SoftSpring, Tween } from './motion.js';

const DEG = Math.PI / 180;
const TAN15 = Math.tan(15 * DEG);
const NEAR = 20;
const FAR = 16000;
const TILT_MIN = -78 * DEG;
const TILT_MAX = 84 * DEG;
const COLS = 12;
const ROWS = 14;
const HISTORY = 256;
const MACHINE_STEPS = 5;

export const THEMES = {
  dark: {
    page: '#05060a',
    ink: '#f3cf7a',
    text: '#e8e4da',
    muted: '#9c9686',
    dots: '#8a6a2c',
    accent: '#9fe1ff',
    alert: '#ff5a5f',
    glow: '#0d1a33',
    glowAmount: 0.9,
    vignette: 0.5,
  },
  light: {
    page: '#f3eee3',
    ink: '#0a1224',
    text: '#0a1224',
    muted: '#6b604a',
    dots: '#cdbf9c',
    accent: '#1d5f8a',
    alert: '#c8323a',
    glow: '#fffdf8',
    glowAmount: 0.75,
    vignette: 0.1,
  },
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const THEME_RGB = Object.fromEntries(
  Object.entries(THEMES).map(([name, t]) => [
    name,
    {
      page: rgb(t.page),
      ink: rgb(t.ink),
      dots: rgb(t.dots),
      accent: rgb(t.accent),
      glow: [...rgb(t.glow), t.glowAmount],
      vignette: t.vignette,
    },
  ]),
);
const mod = (a, n) => ((a % n) + n) % n;

/* ---------- GLSL ---------- */

const HEAD = '#version 300 es\nprecision highp float;\n';

const RAIL = `
uniform float uK;
uniform float uR;
vec3 railPos(float x) {
  if (uK < 1e-6) return vec3(x, 0.0, uR);
  float a = uK * x;
  float s = sin(0.5 * a);
  return vec3(sin(a) / uK, 0.0, uR - 2.0 * s * s / uK);
}
vec3 railNormal(float x) {
  if (uK < 1e-6) return vec3(0.0, 0.0, 1.0);
  float a = uK * x;
  return vec3(sin(a), 0.0, cos(a));
}
`;

const THEME = `
uniform vec2 uView;
uniform float uCanvasH;
uniform float uDpr;
uniform float uTime;
uniform vec3 uDrop;
uniform float uDropE;
uniform vec3 uPageA;
uniform vec3 uPageB;
vec2 cssCoord() {
  return vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y) / uDpr;
}
float themeT() {
  vec2 d = cssCoord() - uDrop.xy;
  float r = uDrop.z * (1.0 + 0.05 * (1.0 - uDropE) * sin(3.0 * atan(d.y, d.x) + uTime * 1.4));
  return 1.0 - smoothstep(r - 1.0, r + 1.0, length(d));
}
vec3 pageColor(float t) {
  return mix(uPageA, uPageB, t);
}
`;

const BG_VS = `${HEAD}
const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(P[gl_VertexID], 0.0, 1.0);
}`;

const BG_FS = `${HEAD}${THEME}
uniform vec4 uGlowA;
uniform vec4 uGlowB;
uniform vec2 uVig;
out vec4 outColor;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  float t = themeT();
  vec3 page = pageColor(t);
  vec4 glow = mix(uGlowA, uGlowB, t);
  float vig = mix(uVig.x, uVig.y, t);
  vec2 c = (cssCoord() - vec2(0.5 * uView.x, 0.38 * uView.y)) / uView.y;
  float r = length(c);
  vec3 col = mix(page, glow.rgb, glow.a * (1.0 - smoothstep(0.0, 0.85, r)));
  col *= 1.0 - vig * smoothstep(0.55, 1.35, r);
  col += (hash(floor(gl_FragCoord.xy)) - 0.5) * 0.02;
  outColor = vec4(col, 1.0);
}`;

const PRINT_VS = `${HEAD}
in vec2 aUV;
uniform mat4 uVP;
uniform float uCenter;
uniform vec2 uSize;
uniform float uSway;
uniform float uFlare;
uniform float uHem;
${RAIL}
out vec2 vUV;
out vec3 vN;
out vec3 vP;
vec3 sheet(vec2 uv) {
  float loose = pow(max(uv.y, 0.0), 1.7);
  float x = uCenter + (uv.x - 0.5) * uSize.x + uSway * loose;
  vec3 p = railPos(x) + railNormal(x) * (uFlare * loose);
  p.y = -uSize.y * uv.y + uHem * uv.y * uv.y;
  return p;
}
void main() {
  vec3 p = sheet(aUV);
  vec3 du = sheet(aUV + vec2(0.02, 0.0)) - p;
  vec3 dv = sheet(aUV + vec2(0.0, 0.02)) - p;
  vN = normalize(cross(dv, du));
  vUV = aUV;
  vP = p;
  gl_Position = uVP * vec4(p, 1.0);
}`;

const PRINT_FS = `${HEAD}${THEME}
uniform vec3 uEye;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform vec4 uCropA;
uniform vec4 uCropB;
uniform float uAspect;
uniform float uBorder;
uniform float uRoll;
uniform float uSoak;
uniform vec2 uSoakO;
uniform vec3 uSoakP;
uniform float uSoakPx;
in vec2 vUV;
in vec3 vN;
in vec3 vP;
out vec4 outColor;

vec2 toLocal(vec2 uv) {
  if (uBorder < 0.5) return uv;
  float ix = 0.062;
  float it = 0.062 * uAspect;
  float ib = it * 1.55;
  return vec2((uv.x - ix) / (1.0 - 2.0 * ix), (uv.y - it) / (1.0 - it - ib));
}

vec3 sampleBlur(sampler2D tex, vec4 crop, vec2 local, vec2 gx, vec2 gy, float spread) {
  vec2 uv = crop.xy + clamp(local, 0.0, 1.0) * crop.zw;
  if (spread < 1.01) return textureGrad(tex, uv, gx, gy).rgb;
  float widen = 1.0 + 0.42 * (spread - 1.0);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 10; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / 10.0) * 0.62 * (spread - 1.0);
    float a = fi * 2.39996;
    acc += textureGrad(tex, uv + gx * (cos(a) * r) + gy * (sin(a) * r), gx * widen, gy * widen).rgb;
  }
  return acc * 0.1;
}

void main() {
  if (vUV.y > 1.0 - uRoll) discard;
  float t = themeT();
  vec3 page = pageColor(t);
  vec2 local = toLocal(vUV);
  vec2 uvA = uCropA.xy + local * uCropA.zw;
  vec2 gxA = dFdx(uvA);
  vec2 gyA = dFdy(uvA);
  vec3 photo;
  if (uSoak > 0.5) {
    vec2 uvB = uCropB.xy + local * uCropB.zw;
    vec2 gxB = dFdx(uvB);
    vec2 gyB = dFdy(uvB);
    vec2 q = vec2(vUV.x * uAspect, vUV.y);
    vec2 dq = q - uSoakO;
    float dist = length(dq);
    float d = dist - uSoakP.x - uSoakP.y * sin(3.0 * atan(dq.y, dq.x) + uTime * 0.7);
    float wet = 1.0 - smoothstep(0.0, d > 0.0 ? 0.5 : 0.34, abs(d));
    wet = wet * wet * uSoakP.z;
    vec2 push = (dist > 1e-4 ? dq / dist : vec2(0.0)) * wet * 0.02;
    vec2 shifted = toLocal(vUV - vec2(push.x / uAspect, push.y));
    float spread = 1.0 + (exp2(3.7 * wet) - 1.0) * uSoakPx / 600.0;
    vec3 a = sampleBlur(uTexA, uCropA, shifted, gxA, gyA, spread);
    vec3 b = sampleBlur(uTexB, uCropB, shifted, gxB, gyB, spread);
    photo = mix(b, a, smoothstep(-0.26, 0.26, d));
  } else {
    photo = textureGrad(uTexA, uCropA.xy + clamp(local, 0.0, 1.0) * uCropA.zw, gxA, gyA).rgb;
  }
  vec3 col = photo;
  if (uBorder > 0.5) {
    vec2 fw = max(fwidth(local), vec2(1e-5));
    vec2 inside = smoothstep(vec2(0.0), fw, local) * smoothstep(vec2(0.0), fw, 1.0 - local);
    col = mix(vec3(0.961, 0.949, 0.965), col, inside.x * inside.y);
  }
  vec3 n = normalize(vN);
  bool front = dot(n, uEye - vP) > 0.0;
  if (!front) n = -n;
  col *= 0.9 + 0.12 * dot(n, normalize(vec3(-0.45, 0.35, 0.82)));
  if (!front) {
    float g = smoothstep(0.35, 0.9, page.g);
    col = mix(col, page, mix(0.22, 0.70, g)) + (1.0 - g) * 0.09;
  }
  outColor = vec4(col, 1.0);
}`;

const DOT_VS = `${HEAD}
in vec2 aLocal;
in vec3 aInst;
uniform mat4 uVP;
uniform float uSize;
uniform float uLift;
uniform float uPush;
${RAIL}
out float vVeil;
out vec3 vW;
void main() {
  float shear = tanh(aInst.y) * 0.9 * 0.6 * uSize * (aLocal.y + 0.5);
  float x = aInst.x + aLocal.x * uSize + shear;
  vec3 p = railPos(x) + railNormal(x) * uPush;
  p.y = uLift + aLocal.y * uSize;
  vW = p;
  vVeil = aInst.z;
  gl_Position = uVP * vec4(p, 1.0);
}`;

const DOT_FS = `${HEAD}${THEME}
uniform vec3 uDotA;
uniform vec3 uDotB;
uniform vec3 uAccA;
uniform vec3 uAccB;
uniform float uMarker;
uniform vec2 uBox;
uniform vec2 uFlow;
in float vVeil;
in vec3 vW;
out vec4 outColor;
void main() {
  float t = themeT();
  vec3 page = pageColor(t);
  if (uMarker > 0.5) {
    if (vW.z < 0.0 || abs(vW.x) > uBox.x || abs(vW.y - uBox.y) > uBox.x) discard;
    outColor = vec4(page, 1.0);
    return;
  }
  vec3 dotColor = mix(uDotA, uDotB, t);
  vec3 accent = mix(uAccA, uAccB, t);
  float fd = (vW.x - uFlow.x) / 46.0;
  float glow = uFlow.y * exp(-fd * fd);
  vec3 col = mix(dotColor, accent, clamp(glow, 0.0, 1.0));
  outColor = vec4(mix(col, page, vVeil), 1.0);
}`;

const QUAD_VS = `${HEAD}
in vec2 aCorner;
uniform mat4 uVP;
uniform vec4 uRect;
uniform float uZ;
void main() {
  vec2 p = mix(uRect.xy, uRect.zw, aCorner);
  gl_Position = uVP * vec4(p.x, p.y, uZ, 1.0);
}`;

const QUAD_FS = `${HEAD}${THEME}
uniform vec3 uInkA;
uniform vec3 uInkB;
uniform float uKind;
out vec4 outColor;
void main() {
  float t = themeT();
  outColor = vec4(mix(mix(uInkA, uInkB, t), pageColor(t), uKind), 1.0);
}`;

/* ---------- WebGL helpers ---------- */

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getShaderInfoLog(shader) || 'shader');
  }
  return shader;
}

function link(gl, vs, fs, attributes) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fs));
  for (const [name, index] of Object.entries(attributes)) gl.bindAttribLocation(program, index, name);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getProgramInfoLog(program) || 'link');
  }
  const u = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(program, i);
    u[info.name] = gl.getUniformLocation(program, info.name);
  }
  return { program, u: new Proxy(u, { get: (target, key) => target[key] ?? null }) };
}

/* ---------- Matrices (colonne majeure) ---------- */

function perspective(out, aspect, shiftNdc) {
  const f = 1 / TAN15;
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[9] = shiftNdc;
  out[10] = (FAR + NEAR) / (NEAR - FAR);
  out[11] = -1;
  out[14] = (2 * FAR * NEAR) / (NEAR - FAR);
  return out;
}

function lookAt(out, e, t) {
  let zx = e[0] - t[0];
  let zy = e[1] - t[1];
  let zz = e[2] - t[2];
  let l = Math.hypot(zx, zy, zz) || 1;
  zx /= l;
  zy /= l;
  zz /= l;
  let xx = zz;
  let xz = -zx;
  l = Math.hypot(xx, xz) || 1;
  xx /= l;
  xz /= l;
  const yx = zy * xz;
  const yy = zz * xx - zx * xz;
  const yz = -zy * xx;
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = 0;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * e[0] + xz * e[2]);
  out[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
  out[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
  out[15] = 1;
  return out;
}

function multiply(out, a, b) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/* ---------- Géométrie plane ---------- */

function signedDistance(poly, x, y) {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    const dx = xj - xi;
    const dy = yj - yi;
    const len = dx * dx + dy * dy || 1;
    const t = clamp(((x - xi) * dx + (y - yi) * dy) / len);
    best = Math.min(best, Math.hypot(x - (xi + dx * t), y - (yi + dy * t)));
  }
  return inside ? best : -best;
}

/* ---------- Moteur ---------- */

export function createRing(canvas, hooks) {
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: false, premultipliedAlpha: false });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  let prog;
  try {
    prog = {
      bg: link(gl, BG_VS, BG_FS, {}),
      print: link(gl, PRINT_VS, PRINT_FS, { aUV: 0 }),
      dots: link(gl, DOT_VS, DOT_FS, { aLocal: 0, aInst: 1 }),
      quad: link(gl, QUAD_VS, QUAD_FS, { aCorner: 0 }),
    };
  } catch (error) {
    canvas.dataset.error = String(error?.message || error);
    return null;
  }

  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* Buffers */
  const emptyVao = gl.createVertexArray();

  const meshVao = gl.createVertexArray();
  gl.bindVertexArray(meshVao);
  const uvs = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
  for (let j = 0, k = 0; j <= ROWS; j++) {
    for (let i = 0; i <= COLS; i++) {
      uvs[k++] = i / COLS;
      uvs[k++] = j / ROWS;
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const indices = [];
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) {
      const a = j * (COLS + 1) + i;
      const b = a + 1;
      const c = a + COLS + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
  const meshCount = indices.length;

  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(dotVao);
  const dotShape = [];
  for (let i = 0; i < 10; i++) {
    const a0 = (i / 10) * Math.PI * 2;
    const a1 = ((i + 1) / 10) * Math.PI * 2;
    dotShape.push(0, 0, 0.5 * Math.cos(a0), 0.5 * Math.sin(a0), 0.5 * Math.cos(a1), 0.5 * Math.sin(a1));
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dotShape), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const instBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, 4096 * 12, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);
  let instCapacity = 4096;
  let instData = new Float32Array(instCapacity * 3);

  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  gl.frontFace(gl.CW);
  gl.disable(gl.CULL_FACE);

  /* Textures */
  const textures = new Map();

  function setTexParams() {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (maxAniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
  }

  function uploadSource(entry, source) {
    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    setTexParams();
    entry.w = source.videoWidth || source.naturalWidth || source.width || 1;
    entry.h = source.videoHeight || source.naturalHeight || source.height || 1;
    entry.source = source;
  }

  function uploadColor(entry, color) {
    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    const px = new Uint8Array([color[0] * 255, color[1] * 255, color[2] * 255, 255]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.generateMipmap(gl.TEXTURE_2D);
    setTexParams();
    entry.w = 1;
    entry.h = 1;
    entry.source = null;
  }

  /* État */
  const S = {
    W: 1,
    H: 1,
    dpr: 1,
    tier: 'wide',
    scale: 1,
    H0: 504,
    U: 1,
    D: 1,
    R: 420,
    C: 2640,
    k: 0,
    pos: 0,
    posV: 0,
    goal: 0,
    target: 0,
    ringPos: 0,
    glides: [],
    wheelAt: 0,
    ignoreWheelUntil: 0,
    drag: null,
    tilt: 0,
    pitch: new SoftSpring(5),
    lift: new SoftSpring(3.2),
    dist: new SoftSpring(3),
    zoom: new SoftSpring(3.5, 1),
    top: new SoftSpring(3.5),
    centreX: 0,
    projectOffset: 0,
    mode: 'ring',
    lastKind: 'project',
    openIndex: -1,
    displayId: null,
    P: 0,
    pTween: null,
    openAt: 0,
    machineAt: 0,
    veilAtOpen: 0,
    veil1: 0,
    veil: 0,
    veilGoal: 0,
    closing: false,
    xPrev: null,
    xPrev2: null,
    ripple: 0,
    rippleV: 0,
    hist: new Float32Array(HISTORY),
    histIdx: 0,
    stepDt: 1 / 120,
    theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
    drop: null,
    soak: null,
    time: 0,
    frames: 0,
    settle: 0,
    dirty: true,
    lastFront: -1,
    keyInput: false,
    ui: [],
    dots: new Float32Array(0),
    flow: { x: 0, strength: 0, index: -1 },
    eye: [0, 0, 1],
  };
  let prints = [];

  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  const tmp = [0, 0, 0, 0, 1];

  function centerAt(i) {
    const count = prints.length;
    const turns = Math.floor(i / count);
    return prints[i - turns * count].center + turns * S.C;
  }

  function posToPx(p) {
    if (!prints.length) return p * 16 * S.U;
    const i = Math.floor(p);
    const a = centerAt(i);
    return a + (centerAt(i + 1) - a) * (p - i);
  }

  function stepPx(p) {
    if (!prints.length) return 16 * S.U;
    const i = Math.round(p);
    return Math.max(1, centerAt(i + 1) - centerAt(i));
  }

  const wrapX = (x) => x - S.C * Math.floor((x + S.C / 2) / S.C);

  function railPoint(x, k) {
    if (k < 1e-6) {
      tmp[0] = x;
      tmp[1] = 0;
      tmp[2] = S.R;
      tmp[3] = 0;
      tmp[4] = 1;
      return tmp;
    }
    const a = k * x;
    const s = Math.sin(a / 2);
    tmp[0] = Math.sin(a) / k;
    tmp[1] = 0;
    tmp[2] = S.R - (2 * s * s) / k;
    tmp[3] = Math.sin(a);
    tmp[4] = Math.cos(a);
    return tmp;
  }

  function sheetPoint(p, u, v) {
    const loose = Math.pow(v, 1.7);
    railPoint(p.xf + (u - 0.5) * p.w + p.swayD * loose, S.k);
    return [tmp[0] + tmp[3] * p.flareD * loose, -p.h * v + p.hem * v * v, tmp[2] + tmp[4] * p.flareD * loose];
  }

  function project(x, y, z) {
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    if (w <= 1e-3) return null;
    const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
    const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
    return { x: ((cx / w + 1) / 2) * S.W, y: ((1 - cy / w) / 2) * S.H, w };
  }

  function outline(p) {
    const pts = [];
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const q = sheetPoint(p, u, 0);
      const s = project(q[0], q[1], q[2]);
      if (!s) return null;
      pts.push([s.x, s.y]);
    }
    for (const u of [1, 0.75, 0.5, 0.25, 0]) {
      const q = sheetPoint(p, u, Math.max(0.02, 1 - p.rollEff));
      const s = project(q[0], q[1], q[2]);
      if (!s) return null;
      pts.push([s.x, s.y]);
    }
    return pts;
  }

  function printRect(p) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const u of [0, 0.5, 1]) {
      for (const v of [0, 1]) {
        const q = sheetPoint(p, u, v);
        const s = project(q[0], q[1], q[2]);
        if (!s) return null;
        left = Math.min(left, s.x);
        right = Math.max(right, s.x);
        top = Math.min(top, s.y);
        bottom = Math.max(bottom, s.y);
      }
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  /* ---------- Mise en page ---------- */

  function ringDistance(p) {
    const s = Math.abs(Math.sin(p));
    const k = 0.92 * 2 * TAN15;
    let d = Math.max(S.R + S.D, (2 * S.R * s + S.H0 * Math.cos(p)) / k);
    if (S.W < S.H) d = Math.max(d, (2 * S.R * s) / (k * (S.W / S.H)));
    return d;
  }

  const liftGoal = (p) => -S.H0 * (0.546 - 0.322 * (1 - Math.cos(p)));

  function machineRailY() {
    if (S.tier === 'tall') return S.W <= 560 ? 104 : 116;
    return Math.round((S.tier === 'short' ? 0.4 : 0.42) * S.H);
  }

  function machineSpacing() {
    return clamp(0.17 * S.W, 130, 250);
  }

  function projectTargets() {
    if (S.mode === 'machine' || (S.mode === 'ring' && S.lastKind === 'machine')) {
      return { zoom: 1, top: machineRailY(), centreX: S.W / 2 };
    }
    const p = prints[S.openIndex];
    if (!p) return null;
    const m = hooks.metrics?.() ?? { thumbW: 72, thumbH: 54, gap: 12, textTop: S.H };
    if (S.tier === 'wide') {
      const zoom = Math.max(1, Math.min((0.72 * S.H) / p.h, (0.42 * S.W) / p.w));
      return { zoom, centreX: 0.27 * S.W, top: S.H / 2 - zoom * (p.h / 2 + 8 * S.U) };
    }
    if (S.tier === 'short') {
      const room = S.H - 72 - (m.thumbH + 8) - 10;
      const zoom = Math.min(room / p.h, (0.39 * S.W) / p.w);
      return { zoom, centreX: 0.235 * S.W, top: 72 + (room - zoom * p.h) / 2 };
    }
    const head = S.W <= 560 ? 108 : 100;
    const room = Math.max(40, m.textTop - 16 - (m.thumbH + 8) - head);
    const zoom = Math.min(room / p.h, (0.78 * S.W) / p.w);
    return { zoom, centreX: S.W / 2, top: head + (room - zoom * p.h) / 2 };
  }

  function clampOffset(offset) {
    const p = prints[S.openIndex];
    if (!p || S.mode !== 'open') return 0;
    const half = (S.zoom.target * p.w) / 2;
    const lo = 24 + half - S.centreX;
    const hi = S.W - 24 - half - S.centreX;
    return lo > hi ? (lo + hi) / 2 : clamp(offset, lo, hi);
  }

  function buildDots() {
    const list = [];
    const step = 16 * S.U;
    if (!prints.length) {
      const count = Math.max(1, Math.round(S.C / step));
      for (let i = 0; i < count; i++) list.push((i * S.C) / count);
    } else {
      for (let i = 0; i < prints.length; i++) {
        const a = prints[i].center;
        const b = i + 1 < prints.length ? prints[i + 1].center : prints[0].center + S.C;
        const count = Math.max(1, Math.round((b - a) / step));
        for (let j = 0; j < count; j++) list.push(a + ((b - a) * j) / count);
      }
    }
    S.dots = new Float32Array(list);
    if (list.length > instCapacity) {
      instCapacity = list.length;
      instData = new Float32Array(instCapacity * 3);
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, instCapacity * 12, gl.DYNAMIC_DRAW);
    }
  }

  function measureUi() {
    S.ui = (hooks.uiRects?.() ?? []).map((r) => ({ left: r.left - 6, top: r.top - 6, right: r.right + 6, bottom: r.bottom + 6 }));
    for (const p of prints) p.numW = p.el ? p.el.offsetWidth || 20 : 20;
  }

  function layout() {
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    S.W = W;
    S.H = H;
    S.dpr = dpr;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    S.tier = W / H <= 1.05 ? 'tall' : H <= 520 || W <= 860 ? 'short' : 'wide';
    S.scale =
      S.tier === 'tall'
        ? Math.min((0.46 * H) / 504, W / 430)
        : Math.min(W / 1180, Math.min(0.56 * H, Math.max(560, 0.315 * W)) / 504);
    S.H0 = 504 * S.scale;
    S.U = Math.max(S.scale, 0.68);
    S.D = H / 2 / TAN15;
    let run = 0;
    for (const p of prints) {
      p.w = p.baseW * S.scale;
      p.h = p.baseH * S.scale;
      p.gap = p.baseGap * S.scale;
      p.center = run + p.w / 2;
      run += p.w + p.gap;
    }
    S.C = Math.max(run, 2 * Math.PI * 420 * S.scale);
    S.R = S.C / (2 * Math.PI);
    buildDots();
    S.pitch.snap(S.tilt);
    S.lift.snap(liftGoal(S.tilt));
    S.dist.snap(ringDistance(S.tilt));
    if (S.mode !== 'ring' || S.P > 0) {
      const t = projectTargets();
      if (t) {
        S.zoom.snap(t.zoom);
        S.top.snap(t.top);
        S.centreX = t.centreX;
        S.projectOffset = clampOffset(S.projectOffset);
      }
    }
    S.xPrev = null;
    S.snapHidden = true;
    measureUi();
    wake();
  }

  /* ---------- Simulation ---------- */

  function foldGlides() {
    for (const g of S.glides) {
      const done = g.amount * EASE.step(clamp((S.time - g.start) / g.dur));
      S.pos += done;
      S.goal += done;
      S.target += g.amount;
    }
    S.glides = [];
  }

  function glide(amount, duration) {
    S.glides.push({ amount, start: S.time, dur: reduce.matches ? 0.01 : duration });
    wake();
  }

  function simulate(dt) {
    S.time += dt;
    const now = S.time;
    const instant = reduce.matches;

    if (S.wheelAt && !S.drag && now - S.wheelAt > 0.16) {
      S.target = Math.round(S.target);
      S.wheelAt = 0;
    }
    const dragging = S.drag?.active && S.mode === 'ring';
    if (dragging) S.goal = S.target;
    else S.goal = approach(S.goal, S.target, 5, dt);
    if (instant) {
      S.pos = S.goal = S.target;
      S.posV = 0;
    } else {
      const k = dragging ? 140 : 30;
      S.posV += (k * (S.goal - S.pos) - 2 * Math.sqrt(k) * S.posV) * dt;
      S.pos += S.posV * dt;
      if (Math.abs(S.pos - S.target) < 1e-5 && Math.abs(S.posV) < 1e-5 && Math.abs(S.goal - S.target) < 1e-5) {
        S.pos = S.goal = S.target;
        S.posV = 0;
      }
    }

    let glideSum = 0;
    S.glides = S.glides.filter((g) => {
      const t = (now - g.start) / g.dur;
      if (t >= 1) {
        S.pos += g.amount;
        S.goal += g.amount;
        S.target += g.amount;
        return false;
      }
      glideSum += g.amount * EASE.step(Math.max(0, t));
      return true;
    });
    S.ringPos = S.pos + glideSum;

    // Papier
    const X = posToPx(S.ringPos);
    if (S.xPrev === null) {
      S.xPrev = X;
      S.xPrev2 = X;
    }
    let acc = clamp((X - 2 * S.xPrev + S.xPrev2) / (dt * dt), -30000, 30000);
    const spin = (X - S.xPrev) / dt / S.R;
    S.xPrev2 = S.xPrev;
    S.xPrev = X;
    if (instant) acc = 0;
    for (const p of prints) {
      if (instant) {
        p.sway = p.swayV = p.flare = p.flareV = 0;
        continue;
      }
      const w = 2 * Math.PI * Math.sqrt(S.H0 / p.h);
      p.swayV += (0.85 * acc - w * w * p.sway - 2 * 0.34 * w * p.swayV) * dt;
      p.sway = clamp(p.sway + p.swayV * dt, -0.6 * p.h, 0.6 * p.h);
      p.flareV += (spin * spin * S.R - w * w * p.flare - 2 * 0.7 * w * p.flareV) * dt;
      p.flare = clamp(p.flare + p.flareV * dt, 0, 0.8 * p.h);
    }
    const wr = 2 * Math.PI * 2.4;
    if (instant) {
      S.ripple = S.rippleV = 0;
    } else {
      S.rippleV += (0.1 * acc - wr * wr * S.ripple - 2 * 0.3 * wr * S.rippleV) * dt;
      S.ripple += S.rippleV * dt;
    }
    S.histIdx = (S.histIdx + 1) % HISTORY;
    S.hist[S.histIdx] = S.ripple;
    S.stepDt = dt;

    // Caméra
    S.pitch.target = S.tilt;
    if (instant) S.pitch.snap(S.tilt);
    else S.pitch.step(dt);
    S.lift.target = liftGoal(S.pitch.x);
    S.dist.target = ringDistance(S.pitch.x);
    for (const spring of [S.lift, S.dist, S.zoom, S.top]) {
      if (instant) spring.snap(spring.target);
      else spring.step(dt);
    }

    // Ouverture
    if (S.pTween) {
      S.P = S.pTween.value(now);
      if (S.pTween.done(now)) S.pTween = null;
    }
    for (const p of prints) {
      if (!p.rollTween) continue;
      p.roll = p.rollTween.value(now);
      if (p.rollTween.done(now)) p.rollTween = null;
    }
    const flat = S.P * S.P;
    S.veilGoal =
      S.mode === 'ring' ? clamp(14 * flat) : Math.max(S.veilAtOpen, smoothstep((now - S.openAt) / 1.7));
    S.veil1 = approach(S.veil1, S.veilGoal, S.veilGoal > S.veil1 ? 9 : 2.4, dt);
    S.veil = approach(S.veil, S.veil1, S.veil1 > S.veil ? 9 : 2.4, dt);
    if (instant) S.veil = S.veil1 = S.veilGoal;

    if (S.closing && !S.pTween && S.P <= 0 && prints.every((p) => !p.rollTween)) {
      S.closing = false;
      S.openIndex = -1;
      S.displayId = null;
      hooks.onClosed?.();
    }

    // Fondu « ink-soak »
    if (S.soak && now - S.soak.start >= S.soak.dur) {
      S.displayId = S.soak.to;
      const done = S.soak.done;
      S.soak = null;
      done?.();
    }

    // Goutte de thème
    if (S.drop && now - S.drop.start >= S.drop.dur) finishDrop();
  }

  function isActive() {
    if (S.drag?.active || S.glides.length || S.wheelAt || S.pTween || S.soak || S.drop || S.closing) return true;
    if (Math.abs(S.pos - S.target) > 1e-5 || Math.abs(S.posV) > 1e-5 || Math.abs(S.goal - S.target) > 1e-5) return true;
    if (Math.abs(S.tilt - S.pitch.target) > 1e-6) return true;
    if (![S.pitch, S.lift, S.dist, S.zoom, S.top].every((s) => s.resting)) return true;
    if (Math.abs(S.veil - S.veilGoal) > 1e-4 || Math.abs(S.veil1 - S.veilGoal) > 1e-4) return true;
    if (Math.abs(S.ripple) + Math.abs(S.rippleV) > 1e-3) return true;
    if (S.mode === 'machine' && !reduce.matches) return true;
    for (const p of prints) {
      if (p.rollTween) return true;
      if (Math.abs(p.sway) + Math.abs(p.swayV) + Math.abs(p.flare) + Math.abs(p.flareV) > 0.02) return true;
    }
    return false;
  }

  /* ---------- Rendu ---------- */

  function themeColors() {
    if (!S.drop) return { a: THEME_RGB[S.theme], b: THEME_RGB[S.theme], drop: [0, 0, 0], e: 0 };
    const t = clamp((S.time - S.drop.start) / S.drop.dur);
    const e = EASE.theme(t);
    return { a: THEME_RGB[S.drop.from], b: THEME_RGB[S.drop.to], drop: [S.drop.cx, S.drop.cy, e * S.drop.max], e };
  }

  function applyCommon(p, theme) {
    gl.uniform2f(p.u.uView, S.W, S.H);
    gl.uniform1f(p.u.uCanvasH, canvas.height);
    gl.uniform1f(p.u.uDpr, canvas.height / S.H);
    gl.uniform1f(p.u.uTime, S.time);
    gl.uniform3fv(p.u.uDrop, theme.drop);
    gl.uniform1f(p.u.uDropE, theme.e);
    gl.uniform3fv(p.u.uPageA, theme.a.page);
    gl.uniform3fv(p.u.uPageB, theme.b.page);
  }

  function cover(area, tex) {
    const ta = tex.w / tex.h;
    if (ta > area) {
      const sx = area / ta;
      return [0.5 * (1 - sx), 0, sx, 1];
    }
    const sy = ta / area;
    return [0, 0.5 * (1 - sy), 1, sy];
  }

  function photoAspect(p) {
    if (!p.border) return p.w / p.h;
    const it = 0.062 * (p.w / p.h);
    return (p.w * (1 - 0.124)) / (p.h * (1 - it * 2.55));
  }

  function draw(frameDt) {
    S.frames += 1;
    const count = prints.length;
    const X = posToPx(S.ringPos);
    const flat = S.P * S.P;
    S.k = (1 - flat) / S.R;
    const instant = reduce.matches;

    // Caméra
    const ringPitch = S.pitch.x;
    const steep = 1 - Math.cos(ringPitch);
    const zoom = Math.max(0.05, S.zoom.x);
    const pitch = mix(ringPitch, 0, S.P);
    const shift = mix(0.0714 * S.H0 * (1 - steep), 0, S.P);
    const dist = mix(S.dist.x, S.R + S.D / zoom, S.P);
    const lift = mix(S.lift.x, (S.top.x - S.H / 2) / zoom, S.P);
    const pan = mix(0, (S.W / 2 - (S.centreX + S.projectOffset)) / zoom, S.P);
    const eye = [pan, lift + Math.sin(pitch) * dist, Math.cos(pitch) * dist];
    S.eye = eye;
    perspective(proj, S.W / S.H, (2 * shift) / S.H);
    lookAt(view, eye, [pan, lift, 0]);
    multiply(vp, proj, view);

    // État de chaque tirage
    for (const p of prints) {
      p.xf = wrapX(p.center - X);
      p.angle = p.xf / S.R;
      p.cos = Math.cos(p.angle);
      const F = smoothstep((Math.abs(p.angle) - Math.PI / 2) / (0.35 * Math.PI));
      p.rollEff = Math.max(p.roll, S.veil * F);
      if (instant) {
        p.swayD = p.flareD = p.hem = 0;
      } else {
        p.swayD = 0.2 * p.h * Math.tanh(p.sway / (0.2 * p.h));
        p.flareD = 0.34 * p.h * Math.tanh(p.flare / (0.34 * p.h));
        p.hem = ((p.swayD * p.swayD + p.flareD * p.flareD) / (2 * p.h)) * 0.7;
      }
      railPoint(p.xf, S.k);
      const c = project(tmp[0], -p.h / 2, tmp[2]);
      p.depth = c ? c.w : Infinity;
    }

    const theme = themeColors();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    // Fond
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(prog.bg.program);
    applyCommon(prog.bg, theme);
    gl.uniform4fv(prog.bg.u.uGlowA, theme.a.glow);
    gl.uniform4fv(prog.bg.u.uGlowB, theme.b.glow);
    gl.uniform2f(prog.bg.u.uVig, theme.a.vignette, theme.b.vignette);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);

    // Tirages
    const pp = prog.print;
    gl.useProgram(pp.program);
    applyCommon(pp, theme);
    gl.uniformMatrix4fv(pp.u.uVP, false, vp);
    gl.uniform1f(pp.u.uK, S.k);
    gl.uniform1f(pp.u.uR, S.R);
    gl.uniform3fv(pp.u.uEye, eye);
    gl.uniform1i(pp.u.uTexA, 0);
    gl.uniform1i(pp.u.uTexB, 1);
    gl.bindVertexArray(meshVao);
    for (const p of prints) {
      if (p.rollEff >= 0.993) continue;
      const open = p.index === S.openIndex;
      const own = textures.get(p.id);
      const shown = open && S.displayId ? textures.get(S.displayId) ?? own : own;
      const area = photoAspect(p);
      gl.uniform1f(pp.u.uCenter, p.xf);
      gl.uniform2f(pp.u.uSize, p.w, p.h);
      gl.uniform1f(pp.u.uSway, p.swayD);
      gl.uniform1f(pp.u.uFlare, p.flareD);
      gl.uniform1f(pp.u.uHem, p.hem);
      gl.uniform1f(pp.u.uRoll, p.rollEff);
      gl.uniform1f(pp.u.uAspect, p.w / p.h);
      gl.uniform1f(pp.u.uBorder, p.border ? 1 : 0);
      gl.uniform4fv(pp.u.uCropA, cover(area, shown));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shown.tex);
      const soak = open && S.soak ? S.soak : null;
      if (soak) {
        const next = textures.get(soak.to) ?? own;
        const e = EASE.soak(clamp((S.time - soak.start) / soak.dur));
        const front = mix(soak.near - 0.5 * 0.56 - 0.03, soak.far + 0.34 + 0.03 + 0.01, e);
        const rect = printRect(p);
        gl.uniform1f(pp.u.uSoak, 1);
        gl.uniform2f(pp.u.uSoakO, soak.ox, soak.oy);
        gl.uniform3f(pp.u.uSoakP, front, 0.03 * (1 - 0.7 * e), smoothstep((S.time - soak.start) / 0.14));
        gl.uniform1f(pp.u.uSoakPx, rect ? rect.height : p.h);
        gl.uniform4fv(pp.u.uCropB, cover(area, next));
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, next.tex);
      } else {
        gl.uniform1f(pp.u.uSoak, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, shown.tex);
      }
      gl.drawElements(gl.TRIANGLES, meshCount, gl.UNSIGNED_SHORT, 0);
    }

    // Rail : points
    const dotCount = S.dots.length;
    for (let i = 0; i < dotCount; i++) {
      const x = wrapX(S.dots[i] - X);
      const angle = Math.abs(x / S.R);
      const F = smoothstep((angle - Math.PI / 2) / (0.35 * Math.PI));
      const delay = Math.min(HISTORY - 1, Math.round(((angle / Math.PI) * 0.5) / S.stepDt));
      instData[i * 3] = x;
      instData[i * 3 + 1] = instant ? 0 : S.hist[mod(S.histIdx - delay, HISTORY)];
      instData[i * 3 + 2] = S.veil * F;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, instData.subarray(0, dotCount * 3));
    const dp = prog.dots;
    const themeDots = (marker) => {
      gl.useProgram(dp.program);
      applyCommon(dp, theme);
      gl.uniformMatrix4fv(dp.u.uVP, false, vp);
      gl.uniform1f(dp.u.uK, S.k);
      gl.uniform1f(dp.u.uR, S.R);
      gl.uniform1f(dp.u.uSize, 6.6 * S.U);
      gl.uniform1f(dp.u.uLift, 12.5 * S.U);
      gl.uniform1f(dp.u.uPush, marker ? 3.5 : 0);
      gl.uniform1f(dp.u.uMarker, marker ? 1 : 0);
      gl.uniform2f(dp.u.uBox, 8 * S.U, 12.5 * S.U);
      gl.uniform3fv(dp.u.uDotA, theme.a.dots);
      gl.uniform3fv(dp.u.uDotB, theme.b.dots);
      gl.uniform3fv(dp.u.uAccA, theme.a.accent);
      gl.uniform3fv(dp.u.uAccB, theme.b.accent);
      gl.uniform2f(dp.u.uFlow, S.flow.x, S.flow.strength);
      gl.bindVertexArray(dotVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, dotCount);
    };

    // Machine : pulsation le long du rail droit
    const spacing = machineSpacing();
    const machineVisible = S.mode === 'machine' || (S.mode === 'ring' && S.lastKind === 'machine' && S.P > 0);
    if (machineVisible && !instant) {
      const phase = ((S.time - S.machineAt) % 4.2) / 3.6;
      S.flow.x = mix(-2.6 * spacing, 2.6 * spacing, Math.min(1, phase));
      S.flow.strength = phase <= 1 ? smoothstep((S.P - 0.6) / 0.4) : 0;
      const idx = Math.round(S.flow.x / spacing + 2);
      S.flow.index = S.flow.strength > 0 && idx >= 0 && idx < MACHINE_STEPS && Math.abs(S.flow.x - (idx - 2) * spacing) < spacing * 0.5 ? idx : -1;
    } else {
      S.flow.strength = 0;
      S.flow.index = -1;
    }
    themeDots(false);

    // Repère carré, fixe au centre du devant
    const qp = prog.quad;
    gl.useProgram(qp.program);
    applyCommon(qp, theme);
    gl.uniformMatrix4fv(qp.u.uVP, false, vp);
    gl.uniform3fv(qp.u.uInkA, theme.a.ink);
    gl.uniform3fv(qp.u.uInkB, theme.b.ink);
    gl.bindVertexArray(quadVao);
    const my = 12.5 * S.U;
    const half = 8 * S.U;
    const inner = half - 3.5 * S.U;
    gl.uniform4f(qp.u.uRect, -half, my - half, half, my + half);
    gl.uniform1f(qp.u.uZ, S.R + 1.5);
    gl.uniform1f(qp.u.uKind, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.uniform4f(qp.u.uRect, -inner, my - inner, inner, my + inner);
    gl.uniform1f(qp.u.uZ, S.R + 2.5);
    gl.uniform1f(qp.u.uKind, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    themeDots(true);
    gl.bindVertexArray(null);

    placeNumbers(frameDt, flat);

    const front = count ? mod(Math.round(S.ringPos), count) : -1;
    if (front !== S.lastFront) {
      S.lastFront = front;
      hooks.onFront?.(front, S.keyInput);
      S.keyInput = false;
    }

    let anchors = null;
    if (machineVisible) {
      anchors = [];
      for (let i = 0; i < MACHINE_STEPS; i++) {
        railPoint((i - 2) * spacing, S.k);
        anchors.push(project(tmp[0], 0, tmp[2]));
      }
    }
    railPoint(0, S.k);
    const rail = project(tmp[0], 0, tmp[2]);
    const openPrint = S.openIndex >= 0 ? prints[S.openIndex] : null;
    hooks.onFrame?.({
      mode: S.mode,
      P: S.P,
      tier: S.tier,
      openRect: openPrint ? printRect(openPrint) : null,
      railY: rail ? rail.y : 0,
      anchors,
      flowIndex: S.flow.index,
    });

    if (S.drop) paintDropText();
  }

  function placeNumbers(frameDt, flat) {
    const count = prints.length;
    const front = count ? mod(Math.round(S.ringPos), count) : -1;
    for (const p of prints) p.poly = p.rollEff < 0.98 && p.cos > 0.08 ? outline(p) : null;
    for (const p of prints) {
      const el = p.el;
      if (!el) continue;
      railPoint(p.xf - p.w / 2 + 8 * S.U, S.k);
      const s = project(tmp[0], 30 * S.U, tmp[2]);
      if (!s) {
        el.style.opacity = '0';
        continue;
      }
      let target = 0;
      for (const q of prints) {
        if (q === p || !q.poly) continue;
        const dd = s.w - q.depth;
        if (dd <= 4) continue;
        const v = smoothstep((signedDistance(q.poly, s.x, s.y) + 6) / 16) * clamp((q.cos - 0.08) / 0.3) * clamp((dd - 4) / 60);
        if (v > target) target = v;
      }
      p.hidden = reduce.matches || S.snapHidden ? target : approach(p.hidden, target, 11, frameDt);
      const base = 0.28 + 0.72 * smoothstep((Math.cos(p.angle * (1 - flat)) + 0.2) / 0.7);
      let op = base * (1 - p.rollEff) * (1 - p.hidden);
      const left = s.x;
      const bottom = s.y - 8;
      const top = bottom - 16;
      const right = left + p.numW;
      if (right < 0 || left > S.W || bottom < 0 || top > S.H) op = 0;
      else if (S.ui.some((r) => left < r.right && right > r.left && top < r.bottom && bottom > r.top)) op = 0;
      el.style.opacity = op < 0.01 ? '0' : op.toFixed(3);
      if (op >= 0.01) el.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
      const isFront = p.index === front;
      if (el.classList.contains('is-front') !== isFront) {
        el.classList.toggle('is-front', isFront);
        el.dataset.tone = isFront ? 'ink' : 'muted';
      }
    }
    S.snapHidden = false;
  }

  /* ---------- Goutte de thème ---------- */

  function paintDropText() {
    const d = S.drop;
    const t = clamp((S.time - d.start) / d.dur);
    const e = EASE.theme(t);
    const radius = e * d.max;
    for (const el of document.querySelectorAll('[data-tone]')) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const tone = el.dataset.tone;
      const from = THEMES[d.from][tone] ?? THEMES[d.from].text;
      const to = THEMES[d.to][tone] ?? THEMES[d.to].text;
      const ang = Math.atan2(rect.top + rect.height / 2 - d.cy, rect.left + rect.width / 2 - d.cx);
      const r = Math.max(0, radius * (1 + 0.05 * (1 - e) * Math.sin(3 * ang + S.time * 1.4)));
      const lx = (d.cx - rect.left).toFixed(1);
      const ly = (d.cy - rect.top).toFixed(1);
      el.style.color = 'transparent';
      el.style.backgroundImage = `radial-gradient(circle at ${lx}px ${ly}px, ${to} ${r.toFixed(1)}px, ${from} ${(r + 1.5).toFixed(1)}px)`;
      el.style.webkitBackgroundClip = 'text';
      el.style.backgroundClip = 'text';
      d.touched.add(el);
    }
  }

  function finishDrop() {
    const d = S.drop;
    S.drop = null;
    S.theme = d.to;
    for (const el of d.touched) {
      el.style.removeProperty('color');
      el.style.removeProperty('background-image');
      el.style.removeProperty('-webkit-background-clip');
      el.style.removeProperty('background-clip');
      if (!el.getAttribute('style')) el.removeAttribute('style');
    }
    document.documentElement.dataset.theme = d.to;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEMES[d.to].page);
    d.onDone?.();
    wake();
  }

  function themeDrop(cx, cy, to, onDone) {
    if (S.drop || to === S.theme || !THEMES[to]) return false;
    const far = Math.max(Math.hypot(cx, cy), Math.hypot(S.W - cx, cy), Math.hypot(cx, S.H - cy), Math.hypot(S.W - cx, S.H - cy));
    S.drop = { cx, cy, from: S.theme, to, start: S.time, dur: reduce.matches ? 0.01 : 1.9, max: 1.12 * far + 8, onDone, touched: new Set() };
    wake();
    return true;
  }

  /* ---------- Ouverture, Machine, fermeture ---------- */

  function rankFrom(center) {
    const count = prints.length;
    return prints
      .map((p) => {
        const d = mod(p.index - center, count);
        return { p, d: Math.min(d, count - d) };
      })
      .sort((a, b) => a.d - b.d || a.p.index - b.p.index);
  }

  function open(index) {
    const count = prints.length;
    if (!count || S.mode !== 'ring' || index < 0 || index >= count) return;
    S.mode = 'open';
    S.lastKind = 'project';
    S.closing = false;
    S.openIndex = index;
    S.displayId = prints[index].id;
    S.soak = null;
    hooks.onOpen?.(index);
    S.openAt = S.time;
    S.veilAtOpen = S.veil;
    S.projectOffset = 0;
    S.wheelAt = 0;
    foldGlides();
    const resting = S.target;
    const current = Math.round(resting);
    let d = mod(index - mod(current, count), count);
    if (d > count / 2) d -= count;
    const amount = current + d - resting;
    if (Math.abs(amount) > 1e-6) glide(amount, Math.min(2.2, 1.5 + 0.2 * Math.max(0, Math.abs(d) - 1)));
    const instant = reduce.matches;
    S.pTween = new Tween(S.P, 1, instant ? 0.01 : 2.4, EASE.open, 0, S.time);
    rankFrom(index).forEach(({ p }, order) => {
      p.rank = p.index === index ? 0 : Math.min(8, order);
      const to = p.index === index ? 0 : 1;
      p.rollTween = new Tween(p.roll, to, instant ? 0.01 : 1.75, EASE.roll, instant ? 0 : 0.06 * p.rank, S.time);
    });
    const t = projectTargets();
    if (t) {
      S.zoom.snap(t.zoom);
      S.top.snap(t.top);
      S.centreX = t.centreX;
    }
    wake();
  }

  function openMachine() {
    const count = prints.length;
    if (S.mode !== 'ring') return;
    S.mode = 'machine';
    S.lastKind = 'machine';
    S.closing = false;
    S.openIndex = -1;
    S.displayId = null;
    hooks.onMachine?.();
    S.openAt = S.time;
    S.machineAt = S.time;
    S.veilAtOpen = S.veil;
    S.projectOffset = 0;
    S.wheelAt = 0;
    foldGlides();
    const instant = reduce.matches;
    S.pTween = new Tween(S.P, 1, instant ? 0.01 : 2.4, EASE.open, 0, S.time);
    if (count) {
      rankFrom(mod(Math.round(S.target), count)).forEach(({ p }, order) => {
        p.rank = Math.min(8, order);
        p.rollTween = new Tween(p.roll, 1, instant ? 0.01 : 1.75, EASE.roll, instant ? 0 : 0.06 * p.rank, S.time);
      });
    }
    S.zoom.snap(1);
    S.top.snap(machineRailY());
    S.centreX = S.W / 2;
    wake();
  }

  function close() {
    if (S.mode === 'ring') return;
    const kind = S.mode;
    const wasOpen = S.P > 0.999;
    const count = prints.length;
    S.mode = 'ring';
    S.closing = true;
    S.drag = null;
    canvas.classList.remove('is-grabbing');
    hooks.onClose?.(kind);
    const instant = reduce.matches;
    S.pTween = new Tween(S.P, 0, instant ? 0.01 : 2.8, EASE.close, instant ? 0 : 0.15, S.time);
    if (count) {
      const center = kind === 'open' && S.openIndex >= 0 ? S.openIndex : mod(Math.round(S.target), count);
      rankFrom(center).forEach(({ p }, order) => {
        p.rank = kind === 'open' && p.index === center ? 0 : Math.min(8, order);
        p.rollTween = new Tween(p.roll, 0, instant ? 0.01 : 2, EASE.close, instant ? 0 : 0.4 + 0.07 * p.rank, S.time);
      });
    }
    S.soak = null;
    if (kind === 'open' && S.openIndex >= 0 && S.displayId !== prints[S.openIndex].id) {
      const p = prints[S.openIndex];
      startSoak(p.id, (p.w / p.h) / 2, 1.05);
    }
    S.tilt = 0;
    if (wasOpen) {
      S.pitch.snap(0);
      S.lift.snap(liftGoal(0));
      S.dist.snap(ringDistance(0));
    }
    canvas.focus({ preventScroll: true });
    wake();
  }

  function startSoak(toId, ox, oy, done) {
    const p = prints[S.openIndex];
    if (!p) return false;
    const aspect = p.w / p.h;
    const nx = clamp(ox, 0, aspect);
    const ny = clamp(oy, 0, 1);
    const near = Math.hypot(ox - nx, oy - ny);
    const far = Math.max(Math.hypot(ox, oy), Math.hypot(ox - aspect, oy), Math.hypot(ox, oy - 1), Math.hypot(ox - aspect, oy - 1));
    S.soak = { to: toId, start: S.time, ox, oy, near, far, dur: reduce.matches ? 0.01 : 2, done };
    wake();
    return true;
  }

  function soak(toId, sx, sy, done) {
    if (S.mode !== 'open' || S.soak || toId === S.displayId || !textures.has(toId)) return false;
    const p = prints[S.openIndex];
    const rect = p ? printRect(p) : null;
    if (!rect || rect.height < 1) return false;
    return startSoak(toId, (sx - rect.left) / rect.height, (sy - rect.top) / rect.height, done);
  }

  /* ---------- Entrées ---------- */

  function pick(x, y) {
    let best = -1;
    let bestDepth = Infinity;
    for (const p of prints) {
      if (p.cos < 0.15 || p.rollEff > 0.5) continue;
      const poly = outline(p);
      if (!poly || signedDistance(poly, x, y) < 0) continue;
      if (p.depth < bestDepth) {
        bestDepth = p.depth;
        best = p.index;
      }
    }
    return best;
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    canvas.setPointerCapture?.(event.pointerId);
    S.drag = {
      id: event.pointerId,
      x0: event.clientX,
      y0: event.clientY,
      active: false,
      target0: S.target,
      tilt0: S.tilt,
      offset0: S.projectOffset,
      dist: stepPx(S.target),
      samples: [],
    };
  }

  function onPointerMove(event) {
    const d = S.drag;
    if (!d || event.pointerId !== d.id) return;
    const dx = event.clientX - d.x0;
    const dy = event.clientY - d.y0;
    if (!d.active) {
      if (Math.hypot(dx, dy) < 6) return;
      d.active = true;
      canvas.classList.add('is-grabbing');
      if (S.mode === 'ring') {
        foldGlides();
        d.target0 = S.target;
      }
    }
    if (S.mode === 'ring') {
      S.target = d.target0 - dx / d.dist;
      S.goal = S.target;
      S.tilt = clamp(d.tilt0 + 0.28 * DEG * dy, TILT_MIN, TILT_MAX);
      S.wheelAt = 0;
      const now = performance.now();
      d.samples.push({ t: now, v: S.target });
      while (d.samples.length > 2 && now - d.samples[0].t > 120) d.samples.shift();
    } else if (S.mode === 'open') {
      S.projectOffset = clampOffset(d.offset0 + dx);
    }
    wake();
  }

  function onPointerUp(event) {
    const d = S.drag;
    if (!d || event.pointerId !== d.id) return;
    S.drag = null;
    canvas.classList.remove('is-grabbing');
    if (!d.active) {
      onTap(event.clientX, event.clientY);
      return;
    }
    if (S.mode !== 'ring') return;
    const first = d.samples[0];
    const last = d.samples[d.samples.length - 1];
    const span = first && last ? (last.t - first.t) / 1000 : 0;
    const speed = span > 0.01 && performance.now() - last.t < 100 ? (last.v - first.v) / span : 0;
    if (Math.abs(speed) > 0.4) {
      const dir = Math.sign(speed);
      let projected = S.target + speed * 0.3;
      projected = dir > 0 ? Math.max(projected, S.goal) : Math.min(projected, S.goal);
      let rounded = Math.round(projected);
      if ((rounded - S.pos) * dir < 0.14 * Math.abs(speed)) rounded += dir;
      S.target = rounded;
    } else {
      S.target = Math.round(S.target);
    }
    wake();
  }

  function onTap(x, y) {
    if (S.mode !== 'ring') {
      close();
      return;
    }
    const index = pick(x, y);
    if (index >= 0) open(index);
  }

  function onWheel(event) {
    if (event.ctrlKey) return;
    if (event.target instanceof Element && event.target.closest('.archive-list')) return;
    event.preventDefault();
    const now = performance.now() / 1000;
    if (S.mode !== 'ring') {
      close();
      S.ignoreWheelUntil = now + 0.9;
      return;
    }
    if (now < S.ignoreWheelUntil) {
      S.ignoreWheelUntil = Math.max(S.ignoreWheelUntil, now + 0.25);
      return;
    }
    if (!prints.length) return;
    let delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (event.deltaMode === 1) delta *= 33;
    else if (event.deltaMode === 2) delta *= S.H;
    S.target += delta / stepPx(S.target);
    S.wheelAt = S.time || 1e-6;
    wake();
  }

  function onKeyDown(event) {
    const count = prints.length;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        event.preventDefault();
        if (S.mode !== 'ring') {
          close();
          return;
        }
        if (!count) return;
        S.keyInput = true;
        glide(event.key === 'ArrowRight' ? 1 : -1, 1.5);
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        event.preventDefault();
        if (S.mode !== 'ring') return;
        S.tilt = clamp(S.tilt + (event.key === 'ArrowDown' ? 12 : -12) * DEG, TILT_MIN, TILT_MAX);
        wake();
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (S.mode !== 'ring') close();
        else if (count) open(mod(Math.round(S.target + S.glides.reduce((a, g) => a + g.amount, 0)), count));
        break;
      default:
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', () => {
    S.drag = null;
    canvas.classList.remove('is-grabbing');
    if (S.mode === 'ring') S.target = Math.round(S.target);
    wake();
  });
  canvas.addEventListener('keydown', onKeyDown);
  window.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  window.addEventListener('resize', layout);
  canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => window.location.reload());

  /* ---------- Boucle ---------- */

  let last = performance.now();
  function wake() {
    S.dirty = true;
    S.settle = Math.max(S.settle, 0.6);
  }
  function frame(nowMs) {
    window.requestAnimationFrame(frame);
    const dt = clamp((nowMs - last) / 1000, 1 / 240, 1 / 30);
    last = nowMs;
    if (gl.isContextLost()) return;
    const active = isActive();
    if (active) S.settle = 0.6;
    else S.settle -= dt;
    if (!active && !S.dirty && S.settle <= 0) return;
    simulate(dt / 2);
    simulate(dt / 2);
    draw(dt);
    S.dirty = false;
  }

  /* ---------- API ---------- */

  function setPrints(list, keepId) {
    const keep = new Set(list.map((d) => d.id));
    for (const [id, t] of textures) {
      if (!keep.has(id)) {
        gl.deleteTexture(t.tex);
        textures.delete(id);
      }
    }
    prints = list.map((d, index) => {
      let t = textures.get(d.id);
      if (!t) {
        t = { tex: gl.createTexture(), w: 1, h: 1, source: null };
        textures.set(d.id, t);
        if (d.source) uploadSource(t, d.source);
        else uploadColor(t, d.placeholder);
      } else if (d.source && d.source !== t.source) {
        uploadSource(t, d.source);
      }
      return {
        ...d,
        index,
        w: 1,
        h: 1,
        gap: 0,
        center: 0,
        sway: 0,
        swayV: 0,
        flare: 0,
        flareV: 0,
        swayD: 0,
        flareD: 0,
        hem: 0,
        roll: 0,
        rollTween: null,
        rank: 0,
        hidden: 0,
        xf: 0,
        angle: 0,
        cos: 1,
        rollEff: 0,
        depth: Infinity,
        poly: null,
        numW: 20,
        el: null,
      };
    });
    const layer = hooks.numbersLayer;
    if (layer) {
      layer.replaceChildren(
        ...prints.map((p) => {
          const span = document.createElement('span');
          span.className = 'num';
          span.dataset.tone = 'muted';
          span.textContent = String(p.index + 1).padStart(2, '0');
          p.el = span;
          return span;
        }),
      );
    }
    const found = keepId ? prints.findIndex((p) => p.id === keepId) : -1;
    const start = found >= 0 ? found : Math.max(0, prints.length - 1);
    S.glides = [];
    S.pos = S.goal = S.target = S.ringPos = start;
    S.posV = 0;
    S.wheelAt = 0;
    S.lastFront = -1;
    layout();
  }

  function updateSource(id, source) {
    const t = textures.get(id);
    if (!t || !source) return;
    uploadSource(t, source);
    wake();
  }

  function markNew(ids) {
    for (const p of prints) {
      if (!ids.includes(p.id) || !p.el) continue;
      p.el.classList.add('is-new');
      const el = p.el;
      window.setTimeout(() => el.classList.remove('is-new'), 8000);
    }
    measureUi();
    wake();
  }

  function frontView() {
    S.tilt = 0;
    wake();
  }

  function debug() {
    railPoint(0, S.k);
    const rail = project(tmp[0], 12.5 * S.U, tmp[2]);
    const top = project(tmp[0], 0, tmp[2]);
    return {
      pos: S.ringPos,
      target: S.target,
      tilt: S.tilt / DEG,
      pitch: S.pitch.x / DEG,
      P: S.P,
      mode: S.mode,
      frames: S.frames,
      theme: S.theme,
      R: S.R,
      scale: S.scale,
      tier: S.tier,
      railFrontY: rail ? rail.y : null,
      printTopY: top ? top.y : null,
      soak: Boolean(S.soak),
      drop: Boolean(S.drop),
      active: isActive(),
      count: prints.length,
      front: S.lastFront,
      displayId: S.displayId,
    };
  }

  layout();
  window.requestAnimationFrame(frame);

  return {
    setPrints,
    updateSource,
    markNew,
    open,
    openMachine,
    close,
    frontView,
    themeDrop,
    soak,
    refreshUi: () => {
      measureUi();
      wake();
    },
    get mode() {
      return S.mode;
    },
    get theme() {
      return S.theme;
    },
    get busy() {
      return Boolean(S.soak);
    },
    debug,
  };
}
