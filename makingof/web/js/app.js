// Les Archives de CHRONOS — données, interface et pilotage de l'anneau de souvenirs.

/* Début et fin de la nuit (heure de Paris). À ajuster si besoin. */
const NIGHT_START = '2026-12-03T16:39:00+01:00';
const NIGHT_END = '2026-12-04T08:00:00+01:00';

import { createRing } from './ring.js';
import {
  KINDS,
  REACTIONS,
  drawCard,
  drawPlayBadge,
  drawThumb,
  el,
  frameCanvas,
  icon,
  kindLabel,
  maskedLine,
  parisClock,
  parisTime,
  plural,
  reactionBar,
  safeMediaUrl,
  setReactionState,
  splitLines,
} from './render.js';

const FEED_URL = 'feed.json';
const REFRESH_MS = 30_000;
const STORAGE_KEY = 'chronos-archives:reactions';

/* Rythme des tirages, repris du tableau OMBRY (px d'un cadre 1440×900, multipliés par l'échelle). */
const HEIGHTS = [378, 438, 333, 374, 370, 404, 400, 360, 432, 384, 416, 372, 420, 392];
const GAPS = [96, 62, 36, 40, 74, 48, 48, 48, 48, 48, 48, 48, 48, 48];
const ASPECT = { commit: 4 / 5, fail: 4 / 5, reel: 9 / 16 };
const PLACEHOLDER = { commit: [0.06, 0.09, 0.16], fail: [0.13, 0.05, 0.08], reel: [0.04, 0.1, 0.17] };

const $ = (selector) => document.querySelector(selector);
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const cardScale = Math.min(window.screen.width, window.screen.height) * Math.min(2, window.devicePixelRatio || 1) < 820 ? 0.7 : 1;

const state = {
  ring: null,
  loaded: false,
  inFlight: false,
  lastFetch: 0,
  signature: '',
  entries: [],
  numbers: new Map(),
  ids: new Set(),
  cards: new Map(),
  media: new Map(),
  pending: null,
  fontsReady: false,
  mode: 'ring',
  openIndex: -1,
  displayIndex: -1,
  front: -1,
  captionLock: false,
  captionTimer: 0,
  hoverTimer: 0,
  soakQueue: null,
  theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  reactions: loadReactions(),
  frame: null,
};

/* ---------- Réactions (localStorage, toujours protégé) ---------- */

function loadReactions() {
  const valid = new Set(REACTIONS.map((r) => r.key));
  const map = new Map();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const data = raw ? JSON.parse(raw) : null;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const [id, key] of Object.entries(data)) if (valid.has(key)) map.set(id, key);
    }
  } catch {
    /* stockage indisponible : les réactions restent en mémoire */
  }
  return map;
}

function saveReactions() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(state.reactions)));
  } catch {
    /* stockage plein ou interdit : on ignore */
  }
}

function handleReact(id, key, group, button) {
  const next = state.reactions.get(id) === key ? null : key;
  if (next) state.reactions.set(id, next);
  else state.reactions.delete(id);
  saveReactions();
  setReactionState(group, next);
  if (next) {
    button.classList.remove('is-popping');
    void button.offsetWidth;
    button.classList.add('is-popping');
  }
}

/* ---------- Données ---------- */

const text = (value) => (typeof value === 'string' ? value.trim() : '');

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id);
  const kind = text(raw.kind);
  if (!id || !Object.hasOwn(KINDS, kind) || typeof raw.time !== 'string') return null;
  const date = new Date(raw.time);
  if (Number.isNaN(date.getTime())) return null;
  return {
    id,
    kind,
    time: raw.time,
    date,
    sha: text(raw.sha) || null,
    titre: text(raw.titre),
    post: text(raw.post),
    iteration: text(raw.iteration),
    card: text(raw.card),
    video: kind === 'reel' ? text(raw.video) : '',
  };
}

/** Entrées valides, sans doublon d'id, dans l'ordre chronologique (la plus ancienne d'abord). */
function parseFeed(data) {
  const byId = new Map();
  data.forEach((raw, index) => {
    const entry = normalize(raw);
    if (entry) byId.set(entry.id, { ...entry, index });
  });
  return [...byId.values()].sort((a, b) => a.date - b.date || a.index - b.index);
}

function fragmentNumbers(entries) {
  const numbers = new Map();
  entries.filter((e) => e.kind === 'commit').forEach((e, i) => numbers.set(e.id, i + 1));
  return numbers;
}

const entrySignature = (e) => JSON.stringify([e.id, e.kind, e.time, e.sha, e.titre, e.post, e.iteration, e.card, e.video]);

/* ---------- Visuels des tirages ---------- */

function cardFor(entry) {
  const number = state.numbers.get(entry.id) ?? null;
  const key = `${entrySignature(entry)}|${number}|${state.fontsReady}`;
  const cached = state.cards.get(entry.id);
  if (cached && cached.key === key) return cached.canvas;
  const canvas = drawCard(entry, { number, time: parisTime(entry.date), scale: cardScale });
  state.cards.set(entry.id, { key, canvas });
  return canvas;
}

function sourceFor(entry) {
  const media = state.media.get(entry.id);
  return media?.source ?? cardFor(entry);
}

function useMedia(entry, source) {
  state.media.set(entry.id, { ...state.media.get(entry.id), source });
  state.ring?.updateSource(entry.id, source);
  refreshThumbs();
}

function loadFrame(entry) {
  const url = safeMediaUrl(entry.video);
  if (!url) return;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.addEventListener('loadedmetadata', () => {
    video.currentTime = Math.min(0.5, (video.duration || 1) / 3);
  }, { once: true });
  video.addEventListener('seeked', () => {
    useMedia(entry, drawPlayBadge(frameCanvas(video)));
    video.removeAttribute('src');
    video.load();
  }, { once: true });
  video.src = url;
}

/** Photos et images de reels : remplacent la carte dès qu'elles existent (posts : `card`, reels : `card` ou `video`). */
function loadMedia(entries) {
  for (const entry of entries) {
    const card = safeMediaUrl(entry.card);
    const key = `${card}|${entry.video}`;
    if (state.media.get(entry.id)?.key === key) continue;
    state.media.set(entry.id, { key, source: null });
    if (card) {
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => useMedia(entry, img), { once: true });
      img.addEventListener('error', () => entry.kind === 'reel' && loadFrame(entry), { once: true });
      img.src = card;
    } else if (entry.kind === 'reel') {
      loadFrame(entry);
    }
  }
}

function printDescriptors(entries) {
  return entries.map((entry, i) => {
    const baseH = HEIGHTS[i % HEIGHTS.length];
    return {
      id: entry.id,
      kind: entry.kind,
      baseH,
      baseW: Math.round(baseH * ASPECT[entry.kind]),
      baseGap: GAPS[i % GAPS.length],
      border: entry.kind === 'fail',
      placeholder: PLACEHOLDER[entry.kind],
      source: sourceFor(entry),
    };
  });
}

function rebuild(entries, initial) {
  const previous = state.ids;
  const keepId = state.entries[state.front]?.id ?? null;
  state.entries = entries;
  state.numbers = fragmentNumbers(entries);
  state.ids = new Set(entries.map((e) => e.id));
  state.front = -1;
  state.ring?.setPrints(printDescriptors(entries), keepId);
  loadMedia(entries);
  renderStats();
  renderArchiveList();
  if (!state.ring) updateCaption();
  if (!initial) {
    const fresh = entries.filter((e) => !previous.has(e.id));
    if (fresh.length) {
      state.ring?.markNew(fresh.map((e) => e.id));
      const last = fresh[fresh.length - 1];
      announce(
        fresh.length === 1
          ? `${KINDS[last.kind].announce} : ${last.titre || 'sans titre'}.`
          : `${fresh.length} nouveaux souvenirs archivés. Le plus récent : ${last.titre || 'sans titre'}.`,
      );
    }
  }
}

/* ---------- Interface fixe ---------- */

function announce(message) {
  const region = $('#announcer');
  region.textContent = '';
  window.setTimeout(() => {
    region.textContent = message;
  }, 120);
}

function renderStats() {
  const count = { commit: 0, fail: 0, reel: 0 };
  for (const e of state.entries) count[e.kind] += 1;
  $('#memory-count').textContent = String(count.commit);
  $('#memory-unit').textContent = plural(count.commit, 'souvenir sauvegardé', 'souvenirs sauvegardés');
  $('#kinds').textContent = (['commit', 'fail', 'reel'])
    .map((k) => `${count[k]} ${plural(count[k], KINDS[k].one, KINDS[k].many)}`)
    .join(' · ');
  const latest = state.entries[state.entries.length - 1];
  const last = $('#last-archive');
  last.textContent = latest ? parisTime(latest.date) : '--h--';
}

function renderArchiveList() {
  const items = state.entries.map((entry) => {
    const number = state.numbers.get(entry.id);
    const head = `${kindLabel(entry, number)} · ${parisTime(entry.date)}`;
    return el('li', {}, [
      el('strong', { text: head }),
      el('span', { text: `${entry.titre || 'Souvenir sans titre'}. ` }),
      el('span', { text: entry.post }),
      entry.iteration ? el('span', { text: ` Itération : ${entry.iteration}` }) : null,
    ]);
  });
  $('#archive-items').replaceChildren(...items);
}

let captionShown = null;
function updateCaption() {
  const count = state.entries.length;
  const index = state.mode === 'open' && state.captionLock ? state.displayIndex : state.front;
  const entry = state.entries[index];
  $('#caption-count').textContent = entry ? `${String(index + 1).padStart(2, '0')} / ${String(count).padStart(2, '0')}` : '— / —';
  const title = entry ? entry.titre || 'Sans titre' : '';
  const node = $('#caption-title');
  if (title === captionShown) return;
  const first = captionShown === null;
  captionShown = title;
  node.textContent = title;
  if (!first && !reduce.matches) {
    node.classList.remove('is-rising');
    void node.offsetWidth;
    node.classList.add('is-rising');
  }
  state.ring?.refreshUi();
}

function setOnline(ok) {
  const message = ok ? '' : 'Connexion aux archives…';
  $('#status').classList.toggle('is-offline', !ok);
  $('#live-text').textContent = ok ? 'En direct' : 'Connexion aux archives…';
  const status = $('#feed-status');
  if (status.textContent !== message) status.textContent = message;
}

const nightStart = new Date(NIGHT_START);
const nightEnd = new Date(NIGHT_END);

function duration(ms) {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function tick() {
  const now = new Date();
  const clock = parisClock(now);
  setText($('#clock'), `${clock.hm}:${clock.s}`);
  $('#clock').setAttribute('datetime', now.toISOString());
  const span = nightEnd - nightStart;
  const progress = span > 0 ? Math.min(1, Math.max(0, (now - nightStart) / span)) : 0;
  const pct = Math.round(progress * 100);
  let label;
  if (now < nightStart) label = `Début dans ${duration(nightStart - now)}`;
  else if (now > nightEnd) label = `Nuit terminée · ${duration(span)}`;
  else label = `${duration(now - nightStart)} écoulées`;
  setText($('#night-elapsed'), `${label} · ${pct} %`);
  const bar = $('#night-bar');
  bar.setAttribute('aria-valuenow', String(pct));
  bar.setAttribute('aria-valuetext', `${pct} % de la nuit — ${label}`);
  $('#night-fill').style.setProperty('--progress', progress.toFixed(4));
}

/* ---------- Projet (souvenir ouvert) ---------- */

function numberLines(root) {
  root.querySelectorAll('.line').forEach((line, i) => line.style.setProperty('--d', String(i)));
}

function fillProject(entry) {
  const number = state.numbers.get(entry.id);
  const index = state.entries.indexOf(entry);
  $('#project-kicker').replaceChildren(`${kindLabel(entry, number)} · `, el('span', { class: 'nocase', text: parisTime(entry.date) }));

  const title = $('#project-title');
  title.replaceChildren();
  const titleWidth = title.clientWidth || $('#project-col').clientWidth || 300;
  for (const line of splitLines(entry.titre || 'Souvenir sans titre', title, titleWidth)) {
    title.append(maskedLine(`${line} `, { tone: 'ink' }));
  }

  const facts = [
    ['Type', KINDS[entry.kind].label],
    ['Heure', [el('span', { class: 'nocase', text: parisTime(entry.date) }), ' · Paris']],
    ['Commit', entry.sha ? [el('span', { class: 'nocase', text: entry.sha.slice(0, 7) })] : '—'],
    ['Auteur', 'IA de CHRONOS'],
    ['Souvenir', `${String(index + 1).padStart(2, '0')} / ${String(state.entries.length).padStart(2, '0')}`],
  ];
  $('#project-facts').replaceChildren(
    ...facts.flatMap(([label, value]) => [
      maskedLine(label, { tone: 'muted', tag: 'dt' }),
      maskedLine(value, { tone: 'text', tag: 'dd' }),
    ]),
  );

  const note = $('#project-note');
  note.replaceChildren();
  const width = Math.min(note.clientWidth || 340, 380);
  if (entry.kind === 'reel') note.append(maskedLine('Voix off · IA de CHRONOS ', { tone: 'muted', part: 'label' }));
  for (const line of splitLines(entry.post || '', note, width)) note.append(maskedLine(`${line} `, { part: 'post' }));
  if (entry.iteration) {
    splitLines(`Itération : ${entry.iteration}`, note, width - 20).forEach((line, i) => {
      const node = maskedLine(i === 0 ? [icon('loop', 'iteration-icon'), `${line} `] : `${line} `, { tone: 'accent', part: 'iter' });
      node.classList.add('line--accent');
      note.append(node);
    });
  }
  if (state.media.get(entry.id)?.videoFailed) appendVideoOff(note);

  $('#project-react').replaceChildren(reactionBar(entry, state.reactions.get(entry.id) ?? null, handleReact));
  numberLines($('#project'));
  trimToFit();
}

function appendVideoOff(note) {
  if (note.querySelector('[data-part="video"]')) return;
  const node = maskedLine('Signal vidéo indisponible pour le moment.', { tone: 'accent', part: 'video' });
  node.classList.add('line--accent');
  note.append(node);
}

/** Retire des lignes du post (puis de l'itération) jusqu'à ce que la colonne tienne, avec une ellipse. */
function trimToFit() {
  const col = $('#project-col');
  const note = $('#project-note');
  let trimmed = false;
  for (let guard = 0; guard < 60 && col.scrollHeight > col.clientHeight + 1; guard++) {
    const post = note.querySelectorAll('[data-part="post"]');
    const iter = note.querySelectorAll('[data-part="iter"]');
    if (post.length > 2) post[post.length - 1].remove();
    else if (iter.length > 1) iter[iter.length - 1].remove();
    else break;
    trimmed = true;
  }
  if (trimmed) {
    const post = note.querySelectorAll('[data-part="post"]');
    const last = post[post.length - 1]?.firstElementChild;
    if (last) last.textContent = `${last.textContent.trimEnd().replace(/[\s.,;:!?…]*\S*$/, '')}…`;
  }
}

function fillThumbs(index) {
  const row = $('#thumbs');
  const count = state.entries.length;
  const buttons = [];
  for (let slot = 0; slot < Math.min(4, count); slot++) {
    const i = (index + slot) % count;
    const entry = state.entries[i];
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    const button = el('button', {
      type: 'button',
      class: `thumb${slot === 0 ? ' is-active' : ''}`,
      'aria-label': `Afficher : ${entry.titre || kindLabel(entry, state.numbers.get(entry.id))}`,
      dataset: { index: String(i) },
    }, [canvas]);
    button.style.setProperty('--d', String(slot));
    button.addEventListener('pointerenter', () => {
      window.clearTimeout(state.hoverTimer);
      state.hoverTimer = window.setTimeout(() => requestSoak(i, button), 60);
    });
    button.addEventListener('pointerleave', () => window.clearTimeout(state.hoverTimer));
    button.addEventListener('click', () => requestSoak(i, button));
    buttons.push(button);
  }
  row.replaceChildren(...buttons);
  refreshThumbs();
}

function refreshThumbs() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const button of document.querySelectorAll('#thumbs .thumb')) {
    const entry = state.entries[Number(button.dataset.index)];
    const canvas = button.querySelector('canvas');
    if (!entry || !canvas) continue;
    canvas.width = Math.max(1, Math.round((button.offsetWidth || 72) * dpr));
    canvas.height = Math.max(1, Math.round((button.offsetHeight || 54) * dpr));
    drawThumb(canvas, sourceFor(entry));
  }
}

function setActiveThumb(index) {
  for (const button of document.querySelectorAll('#thumbs .thumb')) {
    button.classList.toggle('is-active', Number(button.dataset.index) === index);
  }
}

function requestSoak(index, button) {
  if (state.mode !== 'open' || !state.ring) return;
  if (index === state.displayIndex && !state.ring.busy) return;
  const entry = state.entries[index];
  const rect = button.getBoundingClientRect();
  const started = state.ring.soak(entry.id, rect.left + rect.width / 2, rect.top + rect.height / 2, onSoakEnd);
  if (!started) {
    if (state.ring.busy) state.soakQueue = { index, button };
    return;
  }
  state.displayIndex = index;
  setActiveThumb(index);
  swapText(entry);
  setupReel(entry);
  if (state.captionLock) updateCaption();
}

function onSoakEnd() {
  const next = state.soakQueue;
  state.soakQueue = null;
  if (next && next.index !== state.displayIndex) requestSoak(next.index, next.button);
}

function swapText(entry) {
  const project = $('#project');
  project.classList.remove('is-open');
  window.setTimeout(() => {
    if (state.mode !== 'open') return;
    fillProject(entry);
    project.classList.add('is-quick');
    window.requestAnimationFrame(() => project.classList.add('is-open'));
  }, reduce.matches ? 0 : 300);
}

function teardownReel() {
  const reel = $('#reel');
  reel.classList.remove('is-visible');
  reel.replaceChildren();
  reel.dataset.ready = '';
}

function setupReel(entry) {
  teardownReel();
  if (entry.kind !== 'reel') return;
  const url = safeMediaUrl(entry.video);
  const fail = () => {
    teardownReel();
    state.media.set(entry.id, { ...state.media.get(entry.id), videoFailed: true });
    if (state.mode === 'open' && state.entries[state.displayIndex] === entry) appendVideoOff($('#project-note'));
    numberLines($('#project'));
  };
  if (!url) {
    fail();
    return;
  }
  const video = el('video', {
    controls: true,
    playsinline: true,
    muted: true,
    loop: true,
    preload: 'auto',
    'aria-label': `Transmission vidéo : ${entry.titre || 'sans titre'}`,
  });
  video.muted = true;
  video.addEventListener('error', fail, { once: true });
  video.addEventListener('loadedmetadata', () => {
    $('#reel').dataset.ready = '1';
    placeAttachments(state.frame);
  }, { once: true });
  video.src = url;
  $('#reel').replaceChildren(video);
}

function openProject(index) {
  const entry = state.entries[index];
  if (!entry) return;
  state.mode = 'open';
  state.openIndex = index;
  state.displayIndex = index;
  state.captionLock = false;
  state.soakQueue = null;
  const project = $('#project');
  project.classList.remove('is-quick', 'is-open');
  project.inert = false;
  $('#thumbs').inert = false;
  document.body.classList.add('is-project');
  fillProject(entry);
  fillThumbs(index);
  setupReel(entry);
  window.requestAnimationFrame(() => {
    project.classList.add('is-open');
    $('#thumbs').classList.add('is-open');
  });
  window.clearTimeout(state.captionTimer);
  state.captionTimer = window.setTimeout(() => {
    state.captionLock = true;
    updateCaption();
  }, reduce.matches ? 0 : 2400);
  announce(`Souvenir ouvert : ${entry.titre || kindLabel(entry, state.numbers.get(entry.id))}. Échap pour revenir à l’anneau.`);
}

function openMachine() {
  state.mode = 'machine';
  const machine = $('#machine');
  machine.inert = false;
  numberLines(machine);
  document.body.classList.add('is-machine');
  $('#btn-machine').setAttribute('aria-expanded', 'true');
  window.requestAnimationFrame(() => machine.classList.add('is-open'));
  announce('La machine : chaque git push déclenche toute la chaîne d’archivage.');
}

function closePanels() {
  state.mode = 'ring';
  state.captionLock = false;
  state.soakQueue = null;
  window.clearTimeout(state.captionTimer);
  window.clearTimeout(state.hoverTimer);
  teardownReel();
  for (const node of [$('#project'), $('#thumbs'), $('#machine')]) node.classList.remove('is-open', 'is-quick');
  document.body.classList.remove('is-project', 'is-machine');
  $('#btn-machine').setAttribute('aria-expanded', 'false');
  window.setTimeout(() => {
    if (state.mode !== 'ring') return;
    $('#project').inert = true;
    $('#thumbs').inert = true;
    $('#machine').inert = true;
  }, 320);
  updateCaption();
}

/** Positionne ce qui suit l'anneau : vignettes, lecteur du reel, étapes de la machine. */
function placeAttachments(info) {
  if (!info) return;
  const W = window.innerWidth;
  if (info.mode === 'open' && info.openRect) {
    const r = info.openRect;
    const row = $('#thumbs');
    const rowW = row.offsetWidth;
    let left = Math.max(12, Math.min(r.left, W - 12 - rowW));
    if (info.tier === 'short') left = Math.min(left, 0.47 * W - 10 - rowW);
    const top = r.bottom + (info.tier === 'wide' ? 16 : 8);
    row.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
    const reel = $('#reel');
    if (reel.dataset.ready === '1' && info.P > 0.96) {
      reel.style.transform = `translate3d(${r.left.toFixed(1)}px, ${r.top.toFixed(1)}px, 0)`;
      reel.style.width = `${r.width.toFixed(1)}px`;
      reel.style.height = `${r.height.toFixed(1)}px`;
      reel.classList.add('is-visible');
      const video = reel.querySelector('video');
      // Lecture automatique, muette et en boucle, une fois le tirage posé (sauf mouvement réduit).
      if (video && !video.dataset.started && !reduce.matches) {
        video.dataset.started = '1';
        video.play().catch(() => {});
      }
    } else {
      reel.classList.remove('is-visible');
    }
  }
  const machine = $('#machine');
  machine.style.setProperty('--rail-y', `${info.railY.toFixed(1)}px`);
  if (info.anchors && info.tier !== 'tall') {
    const steps = machine.querySelectorAll('.machine__step');
    steps.forEach((step, i) => {
      const a = info.anchors[i];
      if (!a) return;
      step.style.transform = `translate3d(${(a.x - step.offsetWidth / 2).toFixed(1)}px, ${(info.railY + 26).toFixed(1)}px, 0)`;
      step.classList.toggle('is-lit', info.flowIndex === i);
    });
  } else if (info.tier === 'tall') {
    machine.querySelectorAll('.machine__step').forEach((step, i) => step.classList.toggle('is-lit', info.flowIndex === i));
  }
}

/* ---------- Commandes ---------- */

function setupControls() {
  $('#btn-front').addEventListener('click', () => state.ring?.frontView());
  $('#btn-machine').addEventListener('click', () => {
    if (!state.ring) return;
    if (state.ring.mode === 'ring') state.ring.openMachine();
    else state.ring.close();
  });
  $('#project-back').addEventListener('click', () => state.ring?.close());
  $('#machine-back').addEventListener('click', () => state.ring?.close());

  const themeButton = $('#btn-theme');
  themeButton.addEventListener('click', () => {
    const to = state.theme === 'dark' ? 'light' : 'dark';
    if (state.ring) {
      const r = themeButton.getBoundingClientRect();
      if (!state.ring.themeDrop(r.left + r.width / 2, r.top + r.height / 2, to)) return;
    } else {
      document.documentElement.dataset.theme = to;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', to === 'dark' ? '#05060a' : '#f3eee3');
    }
    state.theme = to;
    themeButton.textContent = to === 'dark' ? 'Clair' : 'Sombre';
    themeButton.setAttribute('aria-label', to === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre');
  });
}

/* ---------- Flux ---------- */

function applyPending() {
  if (!state.pending || state.mode !== 'ring') return;
  const entries = state.pending;
  state.pending = null;
  rebuild(entries, false);
}

function applyFeed(data) {
  const entries = parseFeed(data);
  const signature = entries.map(entrySignature).join('\n');
  const initial = !state.loaded;
  state.loaded = true;
  if (!initial && signature === state.signature) return;
  state.signature = signature;
  if (state.mode !== 'ring' || (state.ring && state.ring.mode !== 'ring')) {
    state.pending = entries;
    return;
  }
  rebuild(entries, initial);
}

async function refresh() {
  if (state.inFlight) return;
  state.inFlight = true;
  state.lastFetch = Date.now();
  try {
    const response = await fetch(`${FEED_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('Format inattendu');
    applyFeed(data);
    setOnline(true);
  } catch {
    setOnline(false);
  } finally {
    state.inFlight = false;
  }
}

/* ---------- Démarrage ---------- */

function uiRects() {
  return ['.brand', '.controls', '#caption', '#status']
    .map((selector) => $(selector))
    .filter((node) => node && window.getComputedStyle(node).opacity !== '0')
    .map((node) => node.getBoundingClientRect());
}

function metrics() {
  const row = $('#thumbs');
  const cs = window.getComputedStyle(document.documentElement);
  return {
    thumbW: parseFloat(cs.getPropertyValue('--thumb-w')) || 72,
    thumbH: parseFloat(cs.getPropertyValue('--thumb-h')) || 54,
    gap: parseFloat(window.getComputedStyle(row).columnGap) || 12,
    textTop: $('#project-col').getBoundingClientRect().top,
  };
}

const FONTS = ['600 40px Cinzel', '400 40px Cinzel', '400 16px Inter', '500 16px Inter', '500 16px "JetBrains Mono"', '400 16px "JetBrains Mono"'];

async function init() {
  setupControls();
  tick();
  window.setInterval(tick, 1000);

  state.ring = createRing($('#stage'), {
    numbersLayer: $('#numbers'),
    uiRects,
    metrics,
    onOpen: openProject,
    onMachine: openMachine,
    onClose: closePanels,
    onClosed: applyPending,
    onFront: (index, viaKey) => {
      state.front = index;
      updateCaption();
      const entry = state.entries[index];
      if (viaKey && entry) announce(`${String(index + 1).padStart(2, '0')} sur ${state.entries.length} : ${entry.titre || KINDS[entry.kind].label}`);
    },
    onFrame: (info) => {
      state.frame = info;
      placeAttachments(info);
    },
  });
  if (!state.ring) {
    document.documentElement.classList.add('no-webgl');
    $('#fallback').hidden = false;
  }
  if (new URLSearchParams(window.location.search).has('e2e')) {
    window.__archives = { debug: () => state.ring?.debug() ?? null, refresh, state };
  }

  const fonts = Promise.all(FONTS.map((f) => document.fonts.load(f, 'CHRONOS Éé 0123').catch(() => null)))
    .then(() => document.fonts.ready)
    .then(() => {
      const late = state.entries.length > 0;
      state.fontsReady = true;
      if (late) {
        for (const entry of state.entries) if (!state.media.get(entry.id)?.source) state.ring?.updateSource(entry.id, cardFor(entry));
        refreshThumbs();
      }
      state.ring?.refreshUi();
    });
  await Promise.race([fonts, new Promise((resolve) => window.setTimeout(resolve, 1500))]);

  await refresh();
  if (!state.loaded && state.ring) state.ring.setPrints([], null);
  window.setInterval(() => {
    if (!document.hidden) refresh();
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - state.lastFetch >= REFRESH_MS) refresh();
  });
}

init();
