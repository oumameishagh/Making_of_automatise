// Outils de mouvement partagés : courbes de Bézier CSS, ressorts, interpolations temporisées.

export const clamp = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
export const mix = (a, b, t) => a + (b - a) * t;

/** t²(3 − 2t), t borné à 0..1. */
export const smoothstep = (t) => {
  const x = clamp(t);
  return x * x * (3 - 2 * x);
};

/** Parcourt la fraction 1 − e^(−rate·dt) de la distance restante. */
export const approach = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));

/** Courbe cubic-bezier CSS standard, résolue en x. */
export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const solve = (x) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-6) return t;
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 40; i++) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-6) return t;
      if (x > value) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (x) => (x <= 0 ? 0 : x >= 1 ? 1 : sampleY(solve(x)));
}

export const EASE = {
  step: cubicBezier(0.45, 0, 0.12, 1),
  open: cubicBezier(0.25, 1, 0.5, 1),
  roll: cubicBezier(0.86, 0, 0.07, 1),
  words: cubicBezier(0.22, 1, 0.36, 1),
  soak: cubicBezier(0.22, 0.24, 0.6, 0.84),
  close: cubicBezier(0.65, 0.04, 0.4, 1),
  theme: cubicBezier(0.65, 0.04, 0.4, 1),
};

/** Ressort critique « adouci » : son but rejoint la cible à la vitesse `goalRate`, puis le ressort suit le but. */
export class SoftSpring {
  constructor(omega, value = 0, goalRate = 5) {
    this.omega = omega;
    this.goalRate = goalRate;
    this.snap(value);
  }

  snap(value) {
    this.x = value;
    this.v = 0;
    this.goal = value;
    this.target = value;
  }

  step(dt) {
    this.goal = approach(this.goal, this.target, this.goalRate, dt);
    const w = this.omega;
    this.v += (w * w * (this.goal - this.x) - 2 * w * this.v) * dt;
    this.x += this.v * dt;
    if (this.resting) {
      this.x = this.target;
      this.goal = this.target;
      this.v = 0;
    }
  }

  get resting() {
    return Math.abs(this.x - this.target) < 1e-5 && Math.abs(this.goal - this.target) < 1e-5 && Math.abs(this.v) < 1e-5;
  }
}

/** Interpolation temporisée sur une courbe nommée, évaluée sur l'horloge de simulation. */
export class Tween {
  constructor(from, to, duration, ease, delay, start) {
    this.from = from;
    this.to = to;
    this.duration = Math.max(1e-4, duration);
    this.ease = ease;
    this.delay = delay;
    this.start = start;
  }

  value(time) {
    const t = (time - this.start - this.delay) / this.duration;
    if (t <= 0) return this.from;
    if (t >= 1) return this.to;
    return mix(this.from, this.to, this.ease(t));
  }

  done(time) {
    return time - this.start - this.delay >= this.duration;
  }
}
