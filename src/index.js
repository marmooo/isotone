import {
  MidiOutput,
  WEB_MIDI_LINK_CHANNEL,
  webMidiLinkMessage,
} from "./midi-output.js";
import {
  simd as detectSimd,
  threads as detectThreads,
} from "https://cdn.jsdelivr.net/npm/wasm-feature-detect@1.10.1/dist/esm/index.js";

// ---------------------------------------------------------------------------
// Cross-origin isolation is established early via the inline <script> in
// <head> (SW registration + one-time reload). Here we only log the status
// and fall back gracefully if isolation is still missing.
// ---------------------------------------------------------------------------
if (!globalThis.crossOriginIsolated) {
  console.warn(
    "[isotone] crossOriginIsolated=false — SharedArrayBuffer / wasm-threads may be unavailable. " +
      "If this is the first visit, a reload should have been triggered by the early SW script.",
  );
}

// ---------------------------------------------------------------------------
// Select midy WASM build via wasm-feature-detect
// Priority: threaded-simd > threads > simd > plain wasm
// ---------------------------------------------------------------------------
const MIDY_BASE = "https://cdn.jsdelivr.net/gh/marmooo/midy@0.7.8/dist";
const MIDY_BUILDS = {
  "threaded-simd": `${MIDY_BASE}/midy.wasm-threaded-simd.js`,
  "threads": `${MIDY_BASE}/midy.wasm-threads.js`,
  "simd": `${MIDY_BASE}/midy.wasm-simd.js`,
  "wasm": `${MIDY_BASE}/midy.wasm.js`,
};

async function selectMidyBuild() {
  const [hasSimd, hasThreads] = await Promise.all([
    detectSimd(),
    detectThreads(),
  ]);
  let key;
  if (hasThreads && hasSimd) key = "threaded-simd";
  else if (hasThreads) key = "threads";
  else if (hasSimd) key = "simd";
  else key = "wasm";
  console.info(
    `[isotone] midy build: ${key} (simd=${hasSimd}, threads=${hasThreads}, crossOriginIsolated=${!!globalThis
      .crossOriginIsolated})`,
  );
  return { key, url: MIDY_BUILDS[key] };
}

const { url: midyUrl } = await selectMidyBuild();
const { Midy } = await import(midyUrl);

function toggleDarkMode() {
  const html = document.documentElement;
  const newTheme = html.getAttribute("data-bs-theme") === "dark"
    ? "light"
    : "dark";
  html.setAttribute("data-bs-theme", newTheme);
  localStorage.setItem("darkMode", newTheme);
}

function toggleHandMode(event) {
  panel.classList.toggle("single");
  if (handMode === 1) {
    handMode = 2;
    event.target.textContent = "2️⃣";
  } else {
    handMode = 1;
    event.target.textContent = "1️⃣";
  }
}

function changeLang() {
  const langObj = document.getElementById("lang");
  const lang = langObj.options[langObj.selectedIndex].value;
  location.href = `/isotone/${lang}/`;
}

function getGlobalCSS() {
  let cssText = "";
  for (const stylesheet of document.styleSheets) {
    for (const rule of stylesheet.cssRules) {
      cssText += rule.cssText;
    }
  }
  const css = new CSSStyleSheet();
  css.replaceSync(cssText);
  return css;
}

function defineShadowElement(tagName, callback) {
  class ShadowElement extends HTMLElement {
    constructor() {
      super();
      const shadow = this.attachShadow({ mode: "open" });
      shadow.adoptedStyleSheets = [globalCSS];
      shadow.appendChild(
        document.getElementById(tagName).content.cloneNode(true),
      );
      callback?.(shadow, this);
    }
  }
  customElements.define(tagName, ShadowElement);
}

const globalCSS = getGlobalCSS();
defineShadowElement("midi-instrument", (shadow) => {
  shadow.querySelector("select").onchange = setProgramChange;
});
defineShadowElement("midi-drum", (shadow) => {
  shadow.querySelector("select").onchange = setProgramChange;
});

function setEffect(groupId, channel, value) {
  if (effectTypes[groupId] === "expression") {
    synth.controlChange(channel, 11, value);
  } else {
    synth.controlChange(channel, 74, value);
  }
}

async function setProgramChange(event) {
  const target = event.target;
  const host = target.getRootNode().host;
  const programNumber = target.selectedIndex;
  const channelNumber = (host.id === "instrument-first") ? 0 : 15;
  const channel = midy.channels[channelNumber];
  const bankNumber = channel.isDrum ? 128 : channel.bankLSB;
  const index = midy.soundFontTable[programNumber][bankNumber];
  if (index === undefined) {
    const bank = bankNumber.toString().padStart(3, "0");
    const program = programNumber.toString().padStart(3, "0");
    const path = `${soundFontURL}/${bank}/${program}.sf3`;
    await midy.loadSoundFont(path);
  }
  synth.programChange(channelNumber, programNumber);
}

function getPointerArea(event) {
  return event.width * event.height;
}

function setPadColor(padHit, velocity) {
  const padView = padHit.parentNode.querySelector(".pad-view");
  if (velocity != null) {
    const lightness = 30 + (velocity / 127) * 40;
    padView.style.setProperty("background", `hsl(200, 80%, ${lightness}%)`);
  } else {
    padView.style.removeProperty("background");
  }
  return padView;
}

function highlightPad(padHit, velocity = 64) {
  setPadColor(padHit, velocity);
}

function clearPadColor(padHit) {
  setPadColor(padHit, null);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function toMidiValue(ratio) {
  return Math.max(1, Math.round(ratio * 127));
}

function getCenter(rect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function getHitOrientation(padA, padB) {
  const c1 = getCenter(padA.getBoundingClientRect());
  const c2 = getCenter(padB.getBoundingClientRect());
  const dx = Math.abs(c1.x - c2.x);
  const dy = Math.abs(c1.y - c2.y);
  return dx > dy ? "horizontal" : "vertical";
}

function calcPitchBendRatio(event, padRect) {
  const inset = padRect.width * 0.1;
  const { clientX: x, clientY: y } = event;
  if (x < padRect.left) {
    return {
      ratio: clamp(1 + (x - padRect.left) / inset, 0, 1),
      direction: "horizontal",
    };
  }
  if (x > padRect.right) {
    return {
      ratio: clamp(1 + (padRect.right - x) / inset, 0, 1),
      direction: "horizontal",
    };
  }
  if (y < padRect.top) {
    return {
      ratio: clamp(1 + (y - padRect.top) / inset, 0, 1),
      direction: "vertical",
    };
  }
  if (y > padRect.bottom) {
    return {
      ratio: clamp(1 + (padRect.bottom - y) / inset, 0, 1),
      direction: "vertical",
    };
  }
  return null; // inside pad
}

function calcContinuousPitchBend(event, state) {
  const semitoneDiff = state.toNote - state.fromNote;
  let ratio = 1;
  if (state.targetPadHit && state.currentPadHit) {
    const fromRect = state.currentPadHit.getBoundingClientRect();
    const toRect = state.targetPadHit.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (state.bendDirection === "horizontal") {
      const left = Math.max(fromRect.left, toRect.left);
      const right = Math.min(fromRect.right, toRect.right);
      ratio = clamp((x - left) / (right - left), 0, 1);
    } else {
      const top = Math.max(fromRect.top, toRect.top);
      const bottom = Math.min(fromRect.bottom, toRect.bottom);
      ratio = clamp((y - top) / (bottom - top), 0, 1);
    }
  } else if (state.currentPadHit) {
    const padRect = state.currentPadHit.getBoundingClientRect();
    const result = calcPitchBendRatio(event, padRect);
    if (result) {
      ratio = result.ratio;
      state.bendDirection ??= result.direction;
    }
  } else {
    state.bendDirection = null;
  }
  const sensitivity =
    midy.channels[state.channelNumber].state.pitchWheelSensitivity *
    128 * 2;
  return Math.round(8192 + (8192 * semitoneDiff * ratio) / sensitivity);
}

function calcExpressionFromMovement(event, state) {
  if (!state.currentPadHit || !state.bendDirection) return null;
  const padRect = state.currentPadHit.parentNode.getBoundingClientRect();
  const ratio = state.bendDirection === "horizontal"
    ? 1 - clamp(event.clientY - padRect.top, 0, padRect.height) / padRect.height
    : clamp(event.clientX - padRect.left, 0, padRect.width) / padRect.width;
  return toMidiValue(ratio);
}

function calcVelocityFromY(event, padHit) {
  const rect = padHit.getBoundingClientRect();
  const y = event.clientY - rect.top;
  const ratio = 1 - clamp(y / rect.height, 0, 1);
  return toMidiValue(ratio);
}

function calcInitialChordExpression(event, padA, padB) {
  const r1 = padA.getBoundingClientRect();
  const r2 = padB.getBoundingClientRect();
  const left = Math.min(r1.left, r2.left);
  const right = Math.max(r1.right, r2.right);
  const ratio = clamp((event.clientX - left) / (right - left), 0, 1);
  return Math.round(ratio * 127);
}

function createMPEPointerState(channelNumber, groupId) {
  return {
    groupId,
    channelNumber,
    baseNotes: new Set(),
    padHits: new Set(),
    baseCenterNote: null,
    chordExpression: 64,
    initialOrientation: null,
    currentPadHit: null,
    targetPadHit: null,
    fromNote: null,
    toNote: null,
    bendDirection: null,
    // aftertouch
    baseArea: 1,
    pressure: 0,
    pressureDirection: 0,
    pressureInterval: null,
    lastMoveTime: 0,
  };
}

function getOrCreateState(pointerId, groupId) {
  if (!mpePointers.has(pointerId)) {
    const channelNumber = midy.allocMPEChannel(groupId);
    if (channelNumber == null) return null;
    mpePointers.set(pointerId, createMPEPointerState(channelNumber, groupId));
  }
  return mpePointers.get(pointerId);
}

function handlePointerDown(event, panel, groupId) {
  if (!isInsidePanel(event)) return;
  panel.setPointerCapture(event.pointerId);
  if (mpePointers.has(event.pointerId)) {
    handlePointerUp(event, panel);
  }
  const hits = document.elementsFromPoint(event.clientX, event.clientY)
    .filter((el) => el.classList?.contains("pad-hit"));
  if (hits.length === 0 || hits.length > 2) return;
  const state = getOrCreateState(event.pointerId, groupId);
  if (!state) return;
  if (hits.length === 2) {
    state.initialOrientation = getHitOrientation(hits[0], hits[1]);
    if (state.initialOrientation === "vertical") {
      state.chordExpression = calcInitialChordExpression(
        event,
        hits[0],
        hits[1],
      );
      setEffect(groupId, state.channelNumber, state.chordExpression);
    }
  }
  for (const padHit of hits) {
    activatePad(event, padHit, state);
  }
  mpeHitMap.set(event.pointerId, new Set(hits));
}

function activatePad(event, padHit, state) {
  padHit.setPointerCapture(event.pointerId);
  const note = Number(padHit.dataset.index);
  if (state.baseNotes.has(note)) return;
  if (state.baseNotes.size === 0) {
    if (state.initialOrientation !== "vertical") {
      state.chordExpression = calcVelocityFromY(event, padHit);
    }
    setEffect(state.groupId, state.channelNumber, state.chordExpression);
    if (afterTouchEnabled) {
      state.baseArea = getPointerArea(event);
      state.pressure = 0;
      state.pressureDirection = 0;
      synth.channelPressure(state.channelNumber, 0);
      state.pressureInterval = setInterval(() => {
        const next = clamp(state.pressure + state.pressureDirection, 0, 127);
        if (next === state.pressure) return;
        state.pressure = next;
        synth.channelPressure(state.channelNumber, state.pressure);
      }, 0);
    }
  }
  highlightPad(padHit, state.chordExpression);
  if (state.baseCenterNote == null) {
    state.baseCenterNote = note;
    if (bendEnabled[state.groupId]) {
      midy.channels[state.channelNumber].setPitchBendRange(8192);
    }
  }
  synth.noteOn(state.channelNumber, note, 127);
  state.baseNotes.add(note);
  state.padHits.add(padHit);
  state.currentPadHit = padHit;
  state.fromNote = state.baseCenterNote ?? note;
  state.toNote = note;
}

function syncNoteOnMove(event, state, hits) {
  const hitMap = new Map(hits.map((h) => [Number(h.dataset.index), h]));
  for (const note of [...state.baseNotes]) {
    if (!hitMap.has(note)) {
      synth.noteOff(state.channelNumber, note);
      state.baseNotes.delete(note);
    }
  }
  for (const [note] of hitMap) {
    if (!state.baseNotes.has(note)) {
      synth.noteOn(state.channelNumber, note, 127);
      state.baseNotes.add(note);
    }
  }
  state.currentPadHit = hits[0] ?? state.currentPadHit;
  state.bendDirection = state.baseNotes.size > 1
    ? state.initialOrientation
    : "horizontal"; // keeps the vertical axis driving expression
  const expression = calcExpressionFromMovement(event, state);
  const vel = expression ?? state.chordExpression;
  if (expression !== null) {
    state.chordExpression = expression;
    setEffect(state.groupId, state.channelNumber, expression);
  }
  hits.forEach((p) => highlightPad(p, vel));
}

function handlePointerMove(event) {
  const state = mpePointers.get(event.pointerId);
  if (!state) return;
  if (afterTouchEnabled) {
    const now = event.timeStamp;
    state.lastMoveTime = now;
    const area = getPointerArea(event);
    state.pressureDirection = state.baseArea < area ? 1 : -1;
  }
  const hits = document.elementsFromPoint(event.clientX, event.clientY)
    .filter((el) => el.classList?.contains("pad-hit"));
  const newHitSet = new Set(hits);
  for (const padHit of state.padHits) {
    if (!newHitSet.has(padHit)) clearPadColor(padHit);
  }
  state.padHits = newHitSet;
  mpeHitMap.set(event.pointerId, newHitSet);
  if (!bendEnabled[state.groupId]) {
    syncNoteOnMove(event, state, hits);
    return;
  }
  if (hits.length === 2 && state.baseNotes.size === 1) {
    const padA = hits.find((p) => Number(p.dataset.index) === state.fromNote);
    const padB = hits.find((p) => Number(p.dataset.index) !== state.fromNote);
    if (padA && padB) {
      state.currentPadHit = padA;
      state.targetPadHit = padB;
      state.toNote = Number(padB.dataset.index);
      state.bendDirection = getHitOrientation(padA, padB);
    }
  } else if (hits.length === 1) {
    const note = Number(hits[0].dataset.index);
    state.currentPadHit = hits[0];
    state.targetPadHit = null;
    state.toNote = note;
  } else if (hits.length === 0) {
    state.currentPadHit = null;
    state.targetPadHit = null;
    state.toNote = state.fromNote;
  }
  if (state.baseNotes.size > 1 && hits.length >= 1) {
    state.currentPadHit = hits[0];
    state.bendDirection = state.initialOrientation;
    const expression = calcExpressionFromMovement(event, state);
    const vel = expression ?? state.chordExpression;
    if (expression !== null) {
      setEffect(state.groupId, state.channelNumber, expression);
    }
    hits.forEach((p) => highlightPad(p, vel));
  } else {
    const bend = calcContinuousPitchBend(event, state);
    synth.pitchBend(state.channelNumber, bend);
    const expression = calcExpressionFromMovement(event, state);
    const vel = expression ?? state.chordExpression;
    if (expression !== null) {
      setEffect(state.groupId, state.channelNumber, expression);
    }
    hits.forEach((p) => highlightPad(p, vel));
  }
}

function handlePointerUp(event, panel) {
  const state = mpePointers.get(event.pointerId);
  if (state) {
    if (state.pressureInterval !== null) {
      clearInterval(state.pressureInterval);
      state.pressureInterval = null;
    }
    state.padHits.forEach(clearPadColor);
    state.baseNotes.forEach((note) => synth.noteOff(state.channelNumber, note));
    synth.pitchBend(state.channelNumber, 8192);
    synth.channelPressure(state.channelNumber, 0);
    synth.releaseChannel(state.channelNumber);
    mpePointers.delete(event.pointerId);
  }
  if (mpeHitMap.has(event.pointerId)) {
    mpeHitMap.get(event.pointerId).clear();
    mpeHitMap.delete(event.pointerId);
  }
  try {
    panel.releasePointerCapture(event.pointerId);
  } catch { /* skip */ }
}

function setMPEKeyEvents(panel, groupId) {
  panel.addEventListener(
    "pointerdown",
    (event) => handlePointerDown(event, panel, groupId),
  );
  panel.addEventListener("pointermove", handlePointerMove);
  panel.addEventListener("pointerup", (event) => handlePointerUp(event, panel));
  panel.addEventListener(
    "pointercancel",
    (event) => handlePointerUp(event, panel),
  );
}

function isInsidePanel(event) {
  const rect = panel.getBoundingClientRect();
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

function getTranslatedLabel(engLabel) {
  if (engLabel === "⬇" || engLabel === "⬆") return engLabel;
  const map = noteMap[htmlLang];
  return map[engLabel[0]] + engLabel.slice(1);
}

function parseNote(note) {
  const match = note.match(/^([A-Ga-g][#b]?)(-?\d+)$/);
  if (!match) throw new Error(`Invalid note: ${note}`);
  return { name: match[1].toUpperCase(), octave: parseInt(match[2], 10) };
}

function toNoteNumber(note) {
  const match = note.match(/^([A-Ga-g])([#b]?)(\d+)$/);
  if (!match) return -1;
  const pitchMap = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let n = pitchMap[match[1].toUpperCase()];
  if (match[2] === "#") n += 1;
  if (match[2] === "b") n -= 1;
  return n + (parseInt(match[3]) + 1) * 12;
}

function initButtons() {
  const allKeys = [[], []];
  document.querySelectorAll(".group").forEach((group, groupId) => {
    const octaveButtons = [];
    for (const label of baseLabels) {
      const noteNumber = toNoteNumber(label);
      const button = document.createElement("div");
      button.role = "button";
      button.setAttribute("aria-pressed", "false");
      if (0 <= noteNumber) {
        button.className = label.includes("#")
          ? "bg-dark-subtle border rounded pad"
          : "bg-light-subtle border rounded pad";
        const padHit = document.createElement("div");
        padHit.className = "pad-hit";
        padHit.dataset.index = noteNumber.toString();
        const padView = document.createElement("div");
        padView.className = "pad-view";
        padView.textContent = getTranslatedLabel(label);
        padView.name = label;
        button.append(padHit, padView);
        setMPEKeyEvents(padHit, groupId);
        allKeys[groupId].push(button);
      } else {
        button.className = label === "⬆"
          ? "btn btn-outline-primary pad"
          : "btn btn-outline-danger pad";
        button.textContent = label;
        button.name = label;
        octaveButtons.push(button);
      }
      group.appendChild(button);
    }
    octaveButtons.forEach((btn) => setChangeOctaveEvents(groupId, btn));
  });
  return allKeys;
}

function setChangeOctaveEvents(groupId, octaveButton) {
  octaveButton.addEventListener("pointerdown", () => {
    const direction = octaveButton.name === "⬆" ? 1 : -1;
    const nextOctave = currOctaves[groupId] + direction;
    if (nextOctave <= 0 || nextOctave >= 11) return;
    currOctaves[groupId] = nextOctave;
    for (const button of allKeys[groupId]) {
      const padView = button.querySelector(".pad-view");
      const padHit = button.querySelector(".pad-hit");
      const { name, octave } = parseNote(padView.name);
      const newLabel = `${name}${octave + direction}`;
      padView.name = newLabel;
      padView.textContent = getTranslatedLabel(newLabel);
      padHit.dataset.index = (Number(padHit.dataset.index) + direction * 12)
        .toString();
    }
  });
}

function initConfig() {
  const ccHandlers = [
    (ch, v) => synth.controlChange(ch, 1, v),
    (ch, v) => synth.controlChange(ch, 76, v),
    (ch, v) => synth.controlChange(ch, 77, v),
    (ch, v) => synth.controlChange(ch, 78, v),
    (ch, v) => synth.controlChange(ch, 91, v),
    (ch, v) => synth.controlChange(ch, 93, v),
  ];
  document.getElementById("config").querySelectorAll("div.col")
    .forEach((config, groupId) => {
      const channelNumber = groupId === 0 ? 0 : 15;
      initMode(config, groupId);
      initEffect(config, groupId);
      initDrumToggle(config, channelNumber);
      initRangeControls(config, channelNumber, ccHandlers);
    });
}

function initMode(config, groupId) {
  const form = config.querySelectorAll("form")[0];
  form.addEventListener("change", (event) => {
    bendEnabled[groupId] = event.target.value === "bend";
  });
}

function initEffect(config, groupId) {
  const form = config.querySelector("form");
  form.addEventListener("change", (event) => {
    effectTypes[groupId] = event.target.value;
  });
}

function initDrumToggle(config, channelNumber) {
  const checkbox = config.querySelector("input[role=switch]");
  const hand = channelNumber === 0 ? 0 : 1;
  checkbox.addEventListener("change", (event) => {
    config.querySelector("midi-instrument").parentNode
      .classList.toggle("d-none");
    // The MIDI output sends a hand in drum mode on channel 10 only (see midi-output.js).
    // Not sending the bank select / program change below is on purpose.
    midiOut.setDrum(hand, event.target.checked);
    if (event.target.checked) {
      midy.setControlChange(channelNumber, 0, 120); // bankMSB
      midy.setProgramChange(channelNumber, 0);
    } else {
      midy.setControlChange(channelNumber, 0, 121); // bankMSB
      const select = config.querySelector("midi-instrument").shadowRoot
        .querySelector("select");
      select.selectedIndex = 0;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
}

function initRangeControls(config, channelNumber, ccHandlers) {
  config.querySelectorAll("input[type=range]").forEach((input, j) => {
    const handler = ccHandlers[j];
    if (!handler) return;
    input.addEventListener("change", (event) => {
      handler(channelNumber, event.target.value);
    });
  });
}

const mpeHitMap = new Map();
const mpePointers = new Map();

// deno-fmt-ignore
const baseLabels = [
  "C4",  "D4",  "C#4", "D#4", "⬇",
  "E4",  "F4",  "F#4", "G#4", "⬇",
  "G4",  "A4",  "B4",  "A#4", "⬇",
  "C5",  "D5",  "C#5", "D#5", "⬆",
  "E5",  "F5",  "F#5", "G#5", "⬆",
  "G5",  "A5",  "B5",  "A#5", "⬆",
];
const htmlLang = document.documentElement.lang;
const noteMap = {
  ja: { C: "ド", D: "レ", E: "ミ", F: "ファ", G: "ソ", A: "ラ", B: "シ" },
  en: { C: "C", D: "D", E: "E", F: "F", G: "G", A: "A", B: "B" },
};

const afterTouchEnabled = true;
const currOctaves = [4, 4];
const effectTypes = ["expression", "expression"];
const bendEnabled = [true, true];
let handMode = 1;

const panel = document.getElementById("panel");
const allKeys = initButtons();

const soundFontURL = "https://soundfonts.pages.dev/GeneralUser_GS_v2.0.3";
const audioContext = new AudioContext();
// The settings are under the reverb / chorus ones (#midiOutput in the HTML).
// What the pads play goes to Midy (this device's sound) and to the MIDI output port.

// Score practice apps that take this keyboard as their "MIDI keyboard" input.
// To list another app, add it here: the favicon is ${url}favicon/favicon.svg.
// WebMidiLink sends to these windows (and to the window that opened this
// one), so the links keep window.opener: target="_blank" alone implies
// noopener, so rel="opener" is set explicitly (no opener = null either).
// A practice app opened separately is reached over BroadcastChannel
// instead (same origin, same browser): the notes go one way or the other,
// never both, so they are not delivered twice.
const midiLinkTargets = new Map(); // Window -> targetOrigin for postMessage
let onMidiLinkTarget = null; // set by initMidiOutput

function addMidiLinkTarget(win, origin) {
  if (!win || win === window) return false;
  const isNew = !midiLinkTargets.has(win);
  if (isNew) midiLinkTargets.set(win, origin);
  onMidiLinkTarget?.(win, isNew);
  return isNew;
}
// The practice-app links are written in the HTML. They keep window.opener
// (rel="opener": target="_blank" alone implies noopener) for WebMidiLink.
// On localhost they open the local copy of the app (the same server root
// serves the sibling apps), not the published one: the published copy may
// not speak WebMidiLink yet, and a separately opened tab only reaches the
// same origin.
function openInWindow(event) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
    return;
  }
  const method = document.querySelector(
    'input[name="trainerOpenMethod"]:checked',
  )?.value;
  const popup = window.open(
    event.currentTarget.href,
    "_blank",
    method === "tab" ? "" : "popup,width=1000,height=720",
  );
  if (popup === null) return; // blocked: the link opens a new tab (rel="opener" keeps window.opener)
  addMidiLinkTarget(popup, new URL(event.currentTarget.href).origin);
  event.preventDefault();
}

for (const link of document.querySelectorAll("#trainerLinks a")) {
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
    link.href = location.origin + new URL(link.href).pathname;
  }
  link.addEventListener("click", openInWindow);
}

function initMidiOutput() {
  const i18n = document.getElementById("i18n");
  const enabledEl = document.getElementById("midiOut");
  const controlsEl = document.getElementById("midiOutControls");
  const linkEl = document.getElementById("midiOutLink");
  const linkStatusEl = document.getElementById("midiOutLinkStatus");
  const portRowEl = document.getElementById("midiOutPortRow");
  const portEl = document.getElementById("midiOutPort");
  const localEl = document.getElementById("midiOutLocal");
  const errorEl = document.getElementById("midiOutError");
  const errorTextEl = document.getElementById("midiOutErrorText");
  let access = null;
  let currentId = null;
  // Windows that announced themselves ("link,ready" / Active Sensing):
  // they are listening, so the MPE
  // configuration sent on attach reaches them (a just-opened window may
  // still be loading when it is first attached).
  const confirmedTargets = new Set();
  const readyAt = new Map(); // Window -> when its last announcement arrived
  const linkChannel = "BroadcastChannel" in window
    ? new BroadcastChannel(WEB_MIDI_LINK_CHANNEL)
    : null;
  let broadcastPeerAt = 0; // when a BroadcastChannel announcement arrived

  // key: a key of #i18n (midiOutUnsupported, ...)
  class OutputError extends Error {}

  function showError(key) {
    errorTextEl.textContent = i18n.dataset[key];
    errorEl.hidden = false;
  }

  function updateLocalSound() {
    // The sound of this device is always on while the MIDI output is off
    synth.localSound = !enabledEl.checked || localEl.checked;
  }

  function connection() {
    return linkEl.checked ? "link" : "webmidi";
  }

  function linkActive() {
    return enabledEl.checked && connection() === "link";
  }

  function liveTargets() {
    for (const win of [...midiLinkTargets.keys()]) {
      if (win.closed) {
        midiLinkTargets.delete(win);
        confirmedTargets.delete(win);
        readyAt.delete(win);
      }
    }
    return [...midiLinkTargets.entries()];
  }

  // Related windows that are actually listening: their Active Sensing (or
  // "link,ready") arrived within the timeout above. A confirmed window of
  // another origin stays routed even when its sensing is stale (a hidden
  // tab's timers can be throttled far past 2 seconds): BroadcastChannel
  // cannot reach it, so falling back to broadcast would lose the notes.
  // A merely related window (the page that opened this one, a practice app
  // that is not listening yet) is not routed to: the notes broadcast to a
  // separately opened tab instead of vanishing into that window.
  function routedTargets() {
    const now = Date.now();
    return liveTargets().filter(([win, origin]) =>
      confirmedTargets.has(win) &&
      (now - (readyAt.get(win) ?? 0) < 2000 ||
        (origin !== "*" && origin !== location.origin))
    );
  }

  function updateLinkStatus() {
    linkStatusEl.hidden = !linkActive();
    if (!linkActive()) return;
    // Connected means Active Sensing arrived recently. It is sent every
    // 150ms, but a hidden tab's timers are throttled to about 1 second, so
    // the timeout is 2 seconds. A window merely existing is not enough.
    const now = Date.now();
    const connected = now - broadcastPeerAt < 2000 ||
      [...readyAt.entries()].some(([win, at]) =>
        !win.closed && now - at < 2000
      );
    linkStatusEl.textContent = i18n.dataset[
      connected ? "midiOutLinkConnected" : "midiOutLinkWaiting"
    ];
    linkStatusEl.className = `badge ${
      connected ? "text-bg-success" : "text-bg-secondary"
    }`;
  }

  // A practice app window can close at any time: keep the status current
  // (liveTargets drops closed windows) instead of staying "connected".
  setInterval(updateLinkStatus, 250);
  // Active Sensing both ways: this sender sends "midi,fe" while its output
  // is on, the receiver sends it while listening. 150ms is half the 300ms
  // Active Sensing period, leaving room for latency.
  setInterval(() => {
    if (linkActive()) senseLink();
  }, 150);

  function senseLink() {
    for (const [win, origin] of liveTargets()) {
      win.postMessage("midi,fe", origin);
    }
    // Broadcast only while no related window is listening. Otherwise a
    // separately opened practice app would show "connected" from this
    // sensing while the notes go to the related window, never to it.
    if (routedTargets().length === 0) linkChannel?.postMessage("midi,fe");
  }

  // Send to every listening related window; with none, broadcast to a
  // separately opened tab of this origin instead. Active Sensing announces
  // this sender; the receiver answers with its own while it listens.
  function attachLink() {
    midiOut.detach();
    senseLink();
    updateLinkStatus();
    midiOut.attach((bytes) => {
      const message = webMidiLinkMessage(bytes);
      const targets = routedTargets();
      if (targets.length === 0) {
        linkChannel?.postMessage(message);
        return;
      }
      for (const [win, origin] of targets) {
        win.postMessage(message, origin);
      }
    });
  }

  onMidiLinkTarget = () => {
    if (linkActive()) attachLink();
    else updateLinkStatus();
  };
  window.addEventListener("message", (event) => {
    if (
      (event.data !== "link,ready" && event.data !== "midi,fe") ||
      !event.source
    ) return;
    const wasConfirmed = confirmedTargets.has(event.source);
    confirmedTargets.add(event.source);
    readyAt.set(event.source, Date.now());
    updateLinkStatus();
    const isNew = addMidiLinkTarget(event.source, event.origin || "*");
    // addMidiLinkTarget already attached when the window was new; a known
    // window announcing itself (it finished loading / started listening)
    // needs the configuration sent again, once.
    if (
      event.data === "link,ready" && !wasConfirmed && !isNew && linkActive()
    ) attachLink();
  });
  if (linkChannel) {
    linkChannel.onmessage = (event) => {
      if (event.data !== "link,ready" && event.data !== "midi,fe") return;
      broadcastPeerAt = Date.now();
      updateLinkStatus();
    };
  }
  // Opened from a practice app (or embedded in one): that window is a target.
  if (window.opener && !window.opener.closed) {
    addMidiLinkTarget(window.opener, "*");
  } else if (window.parent !== window) {
    addMidiLinkTarget(window.parent, "*");
  }

  function refreshPorts() {
    const previous = currentId;
    portEl.replaceChildren();
    for (const output of access.outputs.values()) {
      const option = document.createElement("option");
      option.value = output.id;
      option.textContent = output.name;
      portEl.appendChild(option);
    }
    if (previous !== null && access.outputs.has(previous)) {
      portEl.value = previous;
    }
  }

  function attachSelectedPort() {
    midiOut.detach();
    const output = access.outputs.get(portEl.value);
    currentId = output ? output.id : null;
    if (output) midiOut.attach((bytes) => output.send(bytes));
  }

  function stopWebMidi() {
    if (access) access.onstatechange = null;
    access = null;
    currentId = null;
  }

  function stop() {
    midiOut.detach();
    stopWebMidi();
    controlsEl.hidden = true;
    updateLocalSound();
    updateLinkStatus();
  }

  async function startWebMidi() {
    if (!navigator.requestMIDIAccess) {
      throw new OutputError("midiOutUnsupported");
    }
    try {
      access = await navigator.requestMIDIAccess();
    } catch (err) {
      console.error("MIDI access failed:", err);
      throw new OutputError("midiOutDenied");
    }
    refreshPorts();
    if (portEl.options.length === 0) {
      access = null;
      throw new OutputError("midiOutNoPort");
    }
    attachSelectedPort();
    access.onstatechange = () => {
      const lost = currentId !== null && !access.outputs.has(currentId);
      refreshPorts();
      if (lost) {
        stop();
        enabledEl.checked = false;
        showError("midiOutLost");
      }
    };
  }

  async function applyOutput() {
    errorEl.hidden = true;
    controlsEl.hidden = !enabledEl.checked;
    portRowEl.hidden = connection() !== "webmidi";
    updateLocalSound();
    if (!enabledEl.checked) {
      stop();
      return;
    }
    try {
      if (connection() === "link") {
        stopWebMidi();
        attachLink(); // no Web MIDI access needed: Safari works too
      } else {
        midiOut.detach();
        updateLinkStatus();
        await startWebMidi();
      }
    } catch (err) {
      console.error("Failed to start the MIDI output:", err);
      stop();
      enabledEl.checked = false;
      showError(err instanceof OutputError ? err.message : "midiOutDenied");
    }
  }

  enabledEl.addEventListener("change", applyOutput);
  for (
    const el of document.querySelectorAll('input[name="midiOutConnection"]')
  ) {
    el.addEventListener("change", applyOutput);
  }
  portEl.addEventListener("change", attachSelectedPort);
  localEl.addEventListener("change", updateLocalSound);
}

const midy = new Midy(audioContext);
await Promise.all([
  midy.loadSoundFont(`${soundFontURL}/000/000.sf3`),
  midy.loadSoundFont(`${soundFontURL}/128/000.sf3`),
]);
for (let i = 0; i < 16; i++) {
  midy.channels[i].setPitchBendRange(1200);
}
midy.channels[9].setBankMSB(121);
midy.setProgramChange(9, 0);
midy.setMIDIPolyphonicExpression(0, 7);
midy.setMIDIPolyphonicExpression(15, 7);
const midiOut = new MidiOutput();
const synth = {
  localSound: true, // false: only the MIDI output sounds
  noteOn(channel, note, velocity) {
    if (synth.localSound) midy.noteOn(channel, note, velocity);
    midiOut.noteOn(channel, note, velocity);
  },
  noteOff(channel, note) {
    midy.noteOff(channel, note); // always: it must not leave a note when the local sound is turned off
    midiOut.noteOff(channel, note);
  },
  pitchBend(channel, value) {
    midy.setPitchBend(channel, value);
    midiOut.pitchBend(channel, value);
  },
  channelPressure(channel, value) {
    midy.setChannelPressure(channel, value);
    midiOut.channelPressure(channel, value);
  },
  controlChange(channel, controller, value) {
    midy.setControlChange(channel, controller, value);
    midiOut.controlChange(channel, controller, value);
  },
  programChange(channel, program) {
    midy.setProgramChange(channel, program);
    midiOut.programChange(channel, program);
  },
  releaseChannel(channel) {
    midy.releaseMPEChannel(channel);
    midiOut.releaseChannel(channel);
  },
};
initConfig();
initMidiOutput();

document.getElementById("toggleDarkMode").onclick = toggleDarkMode;
document.getElementById("toggleHandMode").onclick = toggleHandMode;
document.getElementById("lang").onchange = changeLang;
document.addEventListener("visibilitychange", async () => {
  if (document.hidden) {
    if (midy.audioContext.state === "running") {
      await midy.audioContext.suspend();
    }
  } else {
    if (midy.audioContext.state === "suspended") {
      await midy.audioContext.resume();
    }
  }
});
if (CSS.supports("-webkit-touch-callout: default")) { // iOS
  // prevent double click zoom
  document.addEventListener("dblclick", (event) => event.preventDefault());
  // prevent text selection
  const preventDefault = (event) => event.preventDefault();
  const panel = document.getElementById("panel");
  panel.addEventListener("touchstart", () => {
    document.addEventListener("touchstart", preventDefault, {
      passive: false,
    });
  });
  panel.addEventListener("touchend", () => {
    document.removeEventListener("touchstart", preventDefault, {
      passive: false,
    });
  });
}
