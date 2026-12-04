// Fabrication des éléments : helpers DOM sûrs, cartes-tirages dessinées sur canvas, vignettes, lignes masquées.
// Les textes viennent d'une IA : tout passe par textContent / createElement / fillText, jamais par innerHTML.

const SVG_NS = 'http://www.w3.org/2000/svg';

export const KINDS = {
  commit: { label: 'Fragment de mémoire', one: 'fragment', many: 'fragments', announce: 'Nouveau fragment de mémoire archivé' },
  fail: { label: 'Anomalie temporelle', one: 'anomalie', many: 'anomalies', announce: 'Nouvelle anomalie temporelle détectée' },
  reel: { label: 'Transmission', one: 'transmission', many: 'transmissions', announce: 'Nouvelle transmission reçue' },
};

export const REACTIONS = [
  { key: 'fire', emoji: '🔥', label: 'Ça chauffe' },
  { key: 'lol', emoji: '😂', label: 'Ça me fait rire' },
  { key: 'wow', emoji: '😱', label: 'Ça me sidère' },
  { key: 'strong', emoji: '💪', label: 'Courage à l’équipe' },
];

/* ---------- DOM ---------- */

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  return node;
}

export function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) node.append(child);
  return node;
}

const ICONS = {
  loop: [
    ['path', { d: 'M20 12a8 8 0 1 1-2.6-5.9' }],
    ['path', { d: 'M20 4v5h-5' }],
  ],
};

export function icon(name, className = 'icon') {
  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', class: className, 'aria-hidden': 'true', focusable: 'false' },
    (ICONS[name] ?? []).map(([tag, attrs]) => svgEl(tag, attrs)),
  );
}

/* ---------- Temps, textes ---------- */

const parisHM = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const parisHMS = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function parts(formatter, date) {
  const out = {};
  for (const p of formatter.formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** « 02h14 », heure de Paris. */
export function parisTime(date) {
  const p = parts(parisHM, date);
  return `${p.hour}h${p.minute}`;
}

/** { hm: « 02:14 », s: « 07 » }, heure de Paris. */
export function parisClock(date) {
  const p = parts(parisHMS, date);
  return { hm: `${p.hour}:${p.minute}`, s: p.second };
}

/** N'accepte que des chemins relatifs ou des URL https. */
export function safeMediaUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > 512 || url.startsWith('//') || url.includes('\\')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return /^https:\/\//i.test(url) ? url : null;
  return url;
}

export const plural = (n, one, many) => (n > 1 ? many : one);

/** « Fragment de mémoire #3 », « Anomalie temporelle », « Transmission ». */
export function kindLabel(entry, number) {
  const kind = KINDS[entry.kind];
  return entry.kind === 'commit' && number ? `${kind.label} #${number}` : kind.label;
}

/* ---------- Lignes masquées ---------- */

const measureCtx = document.createElement('canvas').getContext('2d');

/** Découpe un texte en lignes qui tiennent dans `maxWidth`, selon la police calculée de `element`. */
export function splitLines(text, element, maxWidth) {
  const cs = window.getComputedStyle(element);
  measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const spacing = parseFloat(cs.letterSpacing) || 0;
  const upper = cs.textTransform === 'uppercase';
  const width = (s) => measureCtx.measureText(upper ? s.toUpperCase() : s).width + spacing * s.length;
  const lines = [];
  for (const paragraph of String(text).split(/\n+/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || width(candidate) <= maxWidth) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

/** Une ligne masquée : <span class="line"><span>…</span></span>. */
export function maskedLine(content, { tone = 'text', tag = 'span', part } = {}) {
  return el(tag, { class: 'line', dataset: part ? { part } : undefined }, [el('span', { dataset: { tone } }, content)]);
}

/* ---------- Réactions ---------- */

export function reactionBar(entry, current, onReact) {
  const group = el('div', { class: 'reactions', role: 'group', 'aria-label': 'Réagir à ce souvenir' });
  for (const r of REACTIONS) {
    const button = el(
      'button',
      {
        type: 'button',
        class: 'reaction',
        title: r.label,
        'aria-pressed': String(current === r.key),
        dataset: { reaction: r.key },
        onclick: () => onReact(entry.id, r.key, group, button),
      },
      [el('span', { class: 'reaction__emoji', 'aria-hidden': 'true', text: r.emoji }), el('span', { class: 'sr-only', text: r.label })],
    );
    group.append(button);
  }
  return group;
}

export function setReactionState(group, key) {
  for (const button of group.querySelectorAll('.reaction')) {
    button.setAttribute('aria-pressed', String(button.dataset.reaction === key));
  }
}

/* ---------- Cartes-tirages (canvas 2D, style CHRONOS) ---------- */

const ACCENT = {
  commit: { hex: '#f3cf7a', rgb: '243, 207, 122' },
  fail: { hex: '#ff5a5f', rgb: '255, 90, 95' },
  reel: { hex: '#9fe1ff', rgb: '159, 225, 255' },
};
const GOLD = '217, 164, 65';
const HOLO = '63, 184, 255';
const TEXT = '#e8e4da';
const MUTED = '#9c9686';

function seeded(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function spacing(g, px) {
  if ('letterSpacing' in g) g.letterSpacing = `${px}px`;
}

function wrapLines(g, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  let i = 0;
  for (; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (!line || g.measureText(test).width <= maxWidth) {
      line = test;
      continue;
    }
    lines.push(line);
    line = words[i];
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) {
    lines.push(line);
    i = words.length;
  }
  if (i < words.length && lines.length) {
    let tail = lines[lines.length - 1];
    while (tail.includes(' ') && g.measureText(`${tail}…`).width > maxWidth) tail = tail.split(' ').slice(0, -1).join(' ');
    lines[lines.length - 1] = `${tail}…`;
  }
  return lines;
}

function emblemFragment(g, cx, cy, r, u, number) {
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, r * 1.8);
  glow.addColorStop(0, `rgba(${ACCENT.commit.rgb}, 0.18)`);
  glow.addColorStop(1, `rgba(${ACCENT.commit.rgb}, 0)`);
  g.fillStyle = glow;
  g.fillRect(cx - r * 2, cy - r * 2, r * 4, r * 4);
  g.lineCap = 'round';
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    const long = i % 5 === 0;
    g.strokeStyle = `rgba(${GOLD}, ${long ? 0.7 : 0.38})`;
    g.lineWidth = u * (long ? 0.42 : 0.28);
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * r * 1.13, cy + Math.sin(a) * r * 1.13);
    g.lineTo(cx + Math.cos(a) * r * (long ? 1.27 : 1.2), cy + Math.sin(a) * r * (long ? 1.27 : 1.2));
    g.stroke();
  }
  g.strokeStyle = '#d9a441';
  g.lineWidth = u * 0.5;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([u * 1.1, u * 1.5]);
  g.strokeStyle = `rgba(${HOLO}, 0.7)`;
  g.lineWidth = u * 0.32;
  g.beginPath();
  g.arc(cx, cy, r * 0.82, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);
  g.strokeStyle = `rgba(${HOLO}, 0.35)`;
  g.lineWidth = u * 1.6;
  g.beginPath();
  g.arc(cx, cy, r * 0.66, -0.45 * Math.PI, 0.3 * Math.PI);
  g.stroke();
  g.fillStyle = ACCENT.commit.hex;
  g.shadowColor = `rgba(${GOLD}, 0.65)`;
  g.shadowBlur = u * 3;
  g.font = `600 ${r * 0.6}px Cinzel, Georgia, serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  spacing(g, 0);
  g.fillText(number ? `#${number}` : '◆', cx, cy + r * 0.04);
  g.shadowBlur = 0;
}

function emblemAnomaly(g, cx, cy, r, u, rand, W) {
  for (let i = 0; i < 9; i++) {
    const y = cy + (rand() - 0.5) * r * 3.2;
    const h = u * (0.5 + rand() * 1.9);
    const x = W * (0.04 + rand() * 0.3);
    const w = W * (0.25 + rand() * 0.55);
    g.fillStyle = rand() > 0.45 ? `rgba(${ACCENT.fail.rgb}, ${0.25 + rand() * 0.35})` : `rgba(${HOLO}, ${0.18 + rand() * 0.3})`;
    g.fillRect(x, y, w, h);
  }
  const diamond = (dx, color, width) => {
    g.save();
    g.translate(cx + dx, cy);
    g.rotate(Math.PI / 4);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.strokeRect(-r * 0.72, -r * 0.72, r * 1.44, r * 1.44);
    g.restore();
  };
  diamond(-u * 0.9, `rgba(${ACCENT.fail.rgb}, 0.55)`, u * 0.45);
  diamond(u * 0.9, `rgba(${HOLO}, 0.55)`, u * 0.45);
  diamond(0, ACCENT.fail.hex, u * 0.55);
  g.font = `600 ${r * 0.95}px Cinzel, Georgia, serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  spacing(g, 0);
  g.fillStyle = `rgba(${HOLO}, 0.6)`;
  g.fillText('!', cx + u * 0.6, cy + r * 0.05);
  g.fillStyle = ACCENT.fail.hex;
  g.fillText('!', cx, cy + r * 0.05);
}

function emblemReel(g, cx, cy, r, u, rand, W, m) {
  for (const [scale, alpha] of [
    [1.5, 0.18],
    [1.25, 0.32],
    [1, 0.7],
  ]) {
    g.strokeStyle = `rgba(${ACCENT.reel.rgb}, ${alpha})`;
    g.lineWidth = u * 0.4;
    g.beginPath();
    g.arc(cx, cy, r * scale, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = ACCENT.reel.hex;
  g.shadowColor = `rgba(${HOLO}, 0.8)`;
  g.shadowBlur = u * 3;
  g.beginPath();
  g.moveTo(cx - r * 0.3, cy - r * 0.42);
  g.lineTo(cx + r * 0.46, cy);
  g.lineTo(cx - r * 0.3, cy + r * 0.42);
  g.closePath();
  g.fill();
  g.shadowBlur = 0;
  const bars = 34;
  const left = m + u * 3;
  const span = W - 2 * left;
  const y = cy + r * 2.05;
  for (let i = 0; i < bars; i++) {
    const h = u * (0.6 + rand() * 4.2) * (0.5 + 0.5 * Math.sin((i / bars) * Math.PI));
    g.fillStyle = `rgba(${ACCENT.reel.rgb}, ${0.35 + rand() * 0.4})`;
    g.fillRect(left + (i / bars) * span, y - h / 2, span / bars - u * 0.5, h);
  }
}

/**
 * Dessine la carte d'un souvenir : la « photo » du tirage tant qu'aucune vraie image n'existe.
 * Comme les photos, elle ne change pas de couleur avec le thème.
 */
export function drawCard(entry, { number, time, scale = 1 }) {
  const reel = entry.kind === 'reel';
  const W = Math.round((reel ? 576 : 720) * scale);
  const H = Math.round((reel ? 1024 : 900) * scale);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  const u = W / 100;
  const accent = ACCENT[entry.kind];
  const rand = seeded(entry.id);
  const m = 5.5 * u;

  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0e1a33');
  bg.addColorStop(0.55, '#0a1224');
  bg.addColorStop(1, '#05060a');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W / 2, H * 0.34, 0, W / 2, H * 0.34, W * 0.8);
  glow.addColorStop(0, `rgba(${accent.rgb}, 0.2)`);
  glow.addColorStop(1, `rgba(${accent.rgb}, 0)`);
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  g.fillStyle = `rgba(255, 255, 255, ${reel ? 0.04 : 0.025})`;
  for (let y = 0; y < H; y += Math.max(3, Math.round(u * 0.6))) g.fillRect(0, y, W, 1);

  g.strokeStyle = `rgba(${GOLD}, 0.26)`;
  g.lineWidth = Math.max(1, u * 0.18);
  g.strokeRect(m, m, W - 2 * m, H - 2 * m);
  g.strokeStyle = accent.hex;
  g.lineWidth = u * 0.5;
  const c = 6 * u;
  g.beginPath();
  g.moveTo(m, m + c);
  g.lineTo(m, m);
  g.lineTo(m + c, m);
  g.moveTo(W - m, H - m - c);
  g.lineTo(W - m, H - m);
  g.lineTo(W - m - c, H - m);
  g.stroke();

  const inner = m + 3.5 * u;
  g.textBaseline = 'alphabetic';
  g.font = `500 ${2.9 * u}px "JetBrains Mono", ui-monospace, monospace`;
  spacing(g, 2.9 * u * 0.2);
  g.textAlign = 'left';
  g.fillStyle = accent.hex;
  g.fillText(kindLabel(entry, number).toUpperCase(), inner, m + 7 * u);
  g.textAlign = 'right';
  g.fillStyle = TEXT;
  spacing(g, 0);
  g.fillText(time, W - inner, m + 7 * u);
  g.strokeStyle = `rgba(${accent.rgb}, 0.32)`;
  g.lineWidth = Math.max(1, u * 0.15);
  g.beginPath();
  g.moveTo(inner, m + 9.6 * u);
  g.lineTo(W - inner, m + 9.6 * u);
  g.stroke();

  const cy = H * (reel ? 0.3 : 0.355);
  const r = W * (reel ? 0.2 : 0.17);
  if (entry.kind === 'commit') emblemFragment(g, W / 2, cy, r, u, number);
  else if (entry.kind === 'fail') emblemAnomaly(g, W / 2, cy, r, u, rand, W);
  else emblemReel(g, W / 2, cy, r, u, rand, W, m);

  const maxWidth = W - 2 * inner;
  const titleSize = (reel ? 6.2 : 5.4) * u;
  g.font = `600 ${titleSize}px Cinzel, Georgia, serif`;
  spacing(g, titleSize * 0.05);
  g.textAlign = 'left';
  const titleLines = wrapLines(g, (entry.titre || 'Souvenir sans titre').toUpperCase(), maxWidth, 3);
  let y = H * (reel ? 0.57 : 0.6);
  for (const line of titleLines) {
    if (entry.kind === 'fail') {
      g.fillStyle = `rgba(${ACCENT.fail.rgb}, 0.6)`;
      g.fillText(line, inner - u * 0.35, y);
      g.fillStyle = `rgba(${HOLO}, 0.5)`;
      g.fillText(line, inner + u * 0.35, y);
    }
    g.fillStyle = TEXT;
    g.fillText(line, inner, y);
    y += titleSize * 1.22;
  }

  const footY = H - m - 3.4 * u;
  const bodySize = (reel ? 3.5 : 3.05) * u;
  y += u * 1.6;
  if (reel) {
    g.font = `500 ${2.6 * u}px "JetBrains Mono", ui-monospace, monospace`;
    spacing(g, 2.6 * u * 0.2);
    g.fillStyle = accent.hex;
    g.fillText('VOIX OFF · IA DE CHRONOS', inner, y);
    y += bodySize * 1.7;
  }
  g.font = `400 ${bodySize}px Inter, system-ui, sans-serif`;
  spacing(g, 0);
  g.fillStyle = 'rgba(232, 228, 218, 0.74)';
  const room = Math.max(1, Math.floor((footY - 4 * u - y) / (bodySize * 1.5)) + 1);
  for (const line of wrapLines(g, entry.post || '', maxWidth, room)) {
    g.fillText(line, inner, y);
    y += bodySize * 1.5;
  }

  g.font = `500 ${2.4 * u}px "JetBrains Mono", ui-monospace, monospace`;
  spacing(g, 2.4 * u * 0.18);
  g.fillStyle = MUTED;
  g.textAlign = 'left';
  g.fillText('CHRONOS 2046 · ARCHIVES', inner, footY);
  g.textAlign = 'right';
  g.fillText(entry.sha ? entry.sha.slice(0, 7) : 'IA DE CHRONOS', W - inner, footY);
  return canvas;
}

/** Copie une source d'image dans une vignette, recadrée en « cover ». */
export function drawThumb(canvas, source) {
  const g = canvas.getContext('2d');
  const sw = source.videoWidth || source.naturalWidth || source.width;
  const sh = source.videoHeight || source.naturalHeight || source.height;
  if (!sw || !sh) return;
  const target = canvas.width / canvas.height;
  let sx = 0;
  let sy = 0;
  let w = sw;
  let h = sh;
  if (sw / sh > target) {
    w = sh * target;
    sx = (sw - w) / 2;
  } else {
    h = sw / target;
    sy = (sh - h) * 0.3;
  }
  g.drawImage(source, sx, sy, w, h, 0, 0, canvas.width, canvas.height);
}

/** Badge « lecture » au centre d'une image de reel : signale sur l'anneau que le tirage est une vidéo. */
export function drawPlayBadge(canvas) {
  const g = canvas.getContext('2d');
  const r = canvas.width * 0.11;
  const cx = canvas.width / 2;
  const cy = canvas.height * 0.5;
  g.save();
  g.fillStyle = 'rgba(5, 6, 10, 0.55)';
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = 'rgba(159, 225, 255, 0.9)';
  g.lineWidth = Math.max(2, r * 0.07);
  g.stroke();
  g.fillStyle = '#9fe1ff';
  g.beginPath();
  g.moveTo(cx - r * 0.3, cy - r * 0.42);
  g.lineTo(cx + r * 0.46, cy);
  g.lineTo(cx - r * 0.3, cy + r * 0.42);
  g.closePath();
  g.fill();
  g.restore();
  return canvas;
}

/** Image d'une vidéo copiée sur un canvas (même origine : le canvas reste lisible par WebGL). */
export function frameCanvas(video, maxHeight = 1024) {
  const scale = Math.min(1, maxHeight / video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}
