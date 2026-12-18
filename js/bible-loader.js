import {
  bookNames,
  bookOrder,
  osisBookAbbr,
  saveLastRead,
  getLastRead,
  parseBookChapterInput,
  resolveBookAlias,
} from "./bible-utils.js";
import {
  openSuggestModal,
  buildSuggestNewLink,
  maybeResumeSuggestDraft,
} from "./bp-suggest.js";
import { initAccountWidget } from "./bp-account-widget.js";

// js/bible-loader.js - loads a chapter from bible.json and displays it in <main>

let bpBibleDataCache = null;

async function getBibleData() {
  if (bpBibleDataCache) return bpBibleDataCache;
  const response = await fetch("data/bible.json");
  bpBibleDataCache = await response.json();
  return bpBibleDataCache;
}

const BIBLE_METADATA_CREDIT = "Theographic Bible Metadata (CC BY-SA 4.0, viz.bible)";

let bpBibleMetadataPromise = null;

async function fetchJsonOrNull(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

// Timeline/People/Places data, generated offline by js/build-bible-metadata.js
// from Theographic Bible Metadata. Fetched once and cached; any file that
// fails to load (e.g. optional overrides.json) just yields empty data rather
// than breaking the rest of the app.
// Snap the chapter-position track (see loadBibleChapter's header markup) to a
// width where every slot is a whole number of device pixels. The track is
// authored as 10em, which almost never divides evenly by the chapter count,
// so without this adjacent slots render 2px/3px/2px and look unevenly spaced.
// Re-run on resize because browser zoom changes devicePixelRatio.
function snapChapterPosTrack() {
  const track = document.querySelector(".bp-chapter-pos__track");
  if (!track) return;
  const n = track.children.length;
  if (n < 2) return;
  track.style.width = ""; // measure the authored em width, not a prior snap
  track.style.columnGap = "";
  const dpr = window.devicePixelRatio || 1;
  const gapCss = parseFloat(getComputedStyle(track).columnGap) || 0;
  // No dividers (books over the --ticks threshold, e.g. Psalms, Isaiah): the
  // slots read as one unbroken bar, so uneven slot widths are invisible and
  // snapping would only throw away track width (floor() over 150 slots can
  // lose nearly half of it). Keep the authored 10em.
  if (gapCss === 0) {
    for (const slot of track.children) slot.style.flexBasis = "";
    return;
  }
  const gapDev = Math.round(gapCss * dpr);
  // The authored 1px gap is 1.25 / 1.5 device px at 125% / 150% OS scaling,
  // which gives the slots a fractional pitch and makes them snap differently
  // along the track (one half visibly brighter). Pin it to whole device px.
  track.style.columnGap = gapDev / dpr + "px";
  const trackDev = track.getBoundingClientRect().width * dpr;
  const slotDev = Math.floor((trackDev - (n - 1) * gapDev) / n);
  if (slotDev < 1) return; // too many chapters to snap; flex does its best
  // The current slot has a CSS min-width; when slots are narrower than that
  // it must get the extra room explicitly, or flex shaves it off the others.
  const cur = track.querySelector(".is-current");
  const curMinDev = cur
    ? Math.round((parseFloat(getComputedStyle(cur).minWidth) || 0) * dpr)
    : 0;
  const curDev = Math.max(slotDev, curMinDev);
  track.style.width =
    (slotDev * (n - 1) + curDev + (n - 1) * gapDev) / dpr + "px";
  // Explicit per-slot widths too, so nothing depends on flex rounding.
  for (const slot of track.children) {
    slot.style.flexBasis =
      (slot.classList.contains("is-current") ? curDev : slotDev) / dpr + "px";
  }
}
let _chapterPosResizeHooked = false;
function getBibleMetadata() {
  if (!bpBibleMetadataPromise) {
    bpBibleMetadataPromise = Promise.all([
      fetchJsonOrNull("data/timeline/events.json"),
      fetchJsonOrNull("data/timeline/milestones.json"),
      fetchJsonOrNull("data/timeline/overrides.json"),
      fetchJsonOrNull("data/verse-tags/people.json"),
      fetchJsonOrNull("data/verse-tags/places.json"),
      fetchJsonOrNull("data/book-info.json"),
    ]).then(([timeline, milestones, overrides, people, places, bookInfo]) => ({
      timeline: timeline || { events: [], byChapter: {} },
      milestones: milestones || { ot: [], gospels: [], earlyChurch: [] },
      overrides: overrides || {},
      people: people || { byChapter: {}, people: {} },
      places: places || { byChapter: {}, places: {} },
      bookInfo: bookInfo || { books: {} },
    }));
  }
  return bpBibleMetadataPromise;
}

const FULL_TEXT_URLS = {
  people: "data/verse-tags/people-full.json",
  places: "data/verse-tags/places-full.json",
  book: "data/book-info-full.json",
};

const bpFullTextPromises = { people: null, places: null, book: null };

// Full, untruncated descriptions are a separate, lazily-fetched file —
// only downloaded the first time a reader actually expands a card, not as
// part of the eager per-chapter metadata load.
function getFullTextMap(kind) {
  if (!bpFullTextPromises[kind]) {
    bpFullTextPromises[kind] = fetchJsonOrNull(FULL_TEXT_URLS[kind]).then(
      (data) => data || {},
    );
  }
  return bpFullTextPromises[kind];
}

const OUTLINE_PREF_KEY = "bpShowOutlines";

function getOutlinePref() {
  if (typeof window === "undefined" || !window.localStorage) return true;
  const stored = localStorage.getItem(OUTLINE_PREF_KEY);
  return stored === null ? true : stored === "1";
}

function applyOutlinePref(show) {
  document.documentElement.classList.toggle("bp-hide-outlines", !show);
}

const STUDY_NOTES_PREF_KEY = "bpShowStudyNotes";

function getStudyNotesPref() {
  if (typeof window === "undefined" || !window.localStorage) return true;
  const stored = localStorage.getItem(STUDY_NOTES_PREF_KEY);
  return stored === null ? true : stored === "1";
}

function applyStudyNotesPref(show) {
  document.documentElement.classList.toggle("bp-hide-study-notes", !show);
}

// A persistent footer toggle for the developer's own study-note buttons —
// "label" buttons (left sidebar) and "highlight" toggle buttons (right
// sidebar), both hand-curated annotations layered on top of the neutral
// chapter outline. Outline buttons (topic-outline-btn) are never affected.
// Hiding is pure CSS (buttons stay in the DOM, just display:none), so no
// other rendering logic needs to change.
// Splits a "<emoji> <Text>" footer-button label into separate icon/label
// spans so mobile CSS can hide just the label and keep icon-only buttons.
function setMetaBtnContent(btn, label) {
  const spaceIdx = label.indexOf(" ");
  const icon = label.slice(0, spaceIdx);
  const text = label.slice(spaceIdx + 1);
  btn.innerHTML = "";
  const iconSpan = document.createElement("span");
  iconSpan.className = "bp-meta-btn__icon";
  iconSpan.textContent = icon;
  const labelSpan = document.createElement("span");
  labelSpan.className = "bp-meta-btn__label";
  labelSpan.textContent = " " + text;
  btn.append(iconSpan, labelSpan);
  if (!btn.hasAttribute("aria-label")) btn.setAttribute("aria-label", text);
}

// Appends the decorative iOS-style switch (track + thumb) used by the
// Outline/Notes footer toggles. Purely visual (aria-hidden) — the button's
// own aria-pressed attribute carries the actual state; .bp-meta-btn--off
// (already toggled by each button's refreshButton()) drives which way the
// track/thumb render via CSS, so no JS here needs to touch on/off state.
function appendToggleSwitch(btn) {
  const track = document.createElement("span");
  track.className = "toggle-switch";
  track.setAttribute("aria-hidden", "true");
  const thumb = document.createElement("span");
  thumb.className = "toggle-switch__thumb";
  track.appendChild(thumb);
  btn.appendChild(track);
}

function ensureOutlineToggle(footer) {
  applyOutlinePref(getOutlinePref());

  let btn = document.getElementById("bp-outline-toggle");

  function refreshButton() {
    const shown = getOutlinePref();
    btn.classList.toggle("bp-meta-btn--off", !shown);
    btn.setAttribute("aria-pressed", shown ? "true" : "false");
    const tooltip = shown ? "Don't show outline" : "Show outline";
    btn.dataset.tooltip = tooltip;
    btn.setAttribute("aria-label", tooltip);
  }

  if (!btn) {
    btn = document.createElement("button");
    btn.id = "bp-outline-toggle";
    btn.type = "button";
    btn.className = "bp-meta-btn bp-meta-btn--toggle bp-tooltip-up";
    setMetaBtnContent(btn, "\u{1F4D1} Outline");
    appendToggleSwitch(btn);
    btn.addEventListener("click", () => {
      const nowShow = !getOutlinePref();
      if (typeof window !== "undefined" && window.localStorage) {
        localStorage.setItem(OUTLINE_PREF_KEY, nowShow ? "1" : "0");
      }
      applyOutlinePref(nowShow);
      refreshButton();
    });
    footer.appendChild(btn);
  }
  refreshButton();
}

function ensureStudyNotesToggle(footer) {
  applyStudyNotesPref(getStudyNotesPref());

  let btn = document.getElementById("bp-study-notes-toggle");

  function refreshButton() {
    const shown = getStudyNotesPref();
    btn.classList.toggle("bp-meta-btn--off", !shown);
    btn.setAttribute("aria-pressed", shown ? "true" : "false");
    const tooltip = shown ? "Don't show notes" : "Show notes";
    // Custom tooltip (data-tooltip + .bp-tooltip-up) instead of the native
    // title attribute — native tooltips always open downward, which clips
    // or runs off-screen for a button sitting at the bottom of the page.
    btn.dataset.tooltip = tooltip;
    btn.setAttribute("aria-label", tooltip);
  }

  if (!btn) {
    btn = document.createElement("button");
    btn.id = "bp-study-notes-toggle";
    btn.type = "button";
    btn.className = "bp-meta-btn bp-meta-btn--toggle bp-tooltip-up";
    setMetaBtnContent(btn, "\u{1F3F7}\u{FE0F} Notes");
    appendToggleSwitch(btn);
    btn.addEventListener("click", () => {
      const nowShow = !getStudyNotesPref();
      if (typeof window !== "undefined" && window.localStorage) {
        localStorage.setItem(STUDY_NOTES_PREF_KEY, nowShow ? "1" : "0");
      }
      applyStudyNotesPref(nowShow);
      refreshButton();
    });
    footer.appendChild(btn);
  }
  refreshButton();
}

// Builds a fresh pair of off-state sidebar hints (Outlines, then Notes) —
// called at every left/right panel insertion point so ordering (outline
// hint above notes hint, when both toggles are off) stays consistent.
// isEntireBook must match how the caller is rendering (chapter view vs.
// Entire Book view): the footer — and thus the Outline/Notes toggles
// themselves — is hidden entirely in Entire Book mode (.bp-entire-book-mode
// .bp-footer { display: none }), so that variant tells the reader to exit
// the mode first instead of pointing at a toggle they can't see.
function buildOffToggleHints(isEntireBook) {
  const scope = isEntireBook ? "Book" : "Chapter";
  const outlineHint = document.createElement("div");
  outlineHint.className = "bp-outline-hint";
  outlineHint.innerHTML = isEntireBook
    ? `${scope} outlines are off. Exit Entire Book mode and use the <strong>Outlines</strong> toggle at the bottom of the page to turn them on.`
    : `${scope} outlines are off. Click the <strong>Outlines</strong> toggle at the bottom to turn them on.`;
  const notesHint = document.createElement("div");
  notesHint.className = "bp-study-notes-hint";
  notesHint.innerHTML = isEntireBook
    ? `${scope} notes are off. Exit Entire Book mode and use the <strong>Notes</strong> toggle at the bottom of the page to turn them on.`
    : `${scope} notes are off. Click the <strong>Notes</strong> toggle at the bottom to turn them on.`;
  return { outlineHint, notesHint };
}

function setBpViewMode(mode) {
  const app = document.querySelector(".bp-app");
  if (!app) return;
  app.classList.toggle("bp-entire-book-mode", mode === "entireBook");
  window._currentViewMode = mode;
  if (window.updateEntireBookButton) {
    window.updateEntireBookButton(mode);
  }
  if (window.updateBookViewNavButtons) {
    window.updateBookViewNavButtons();
  }
}

const bpBookNameToId = Object.entries(bookNames).reduce((acc, [id, name]) => {
  acc[String(name).toLowerCase()] = id;
  return acc;
}, {});
// Deliberately the only non-canonical name accepted in `references`: verse
// lists pasted from outside sources often say "Psalm 23:1" for a single
// psalm. Every other book must use its full bookNames name — run
// scripts/check-references.js to find any that don't.
bpBookNameToId["psalm"] = "PSA";

const BOOK_AND_CHAPTER_RE =
  /^((?:[1-3]\s+)?[A-Za-z]+(?:\s+[A-Za-z]+)*)\s+(\d+)/;
const FULL_REFERENCE_RE =
  /^((?:[1-3]\s+)?[A-Za-z]+(?:\s+[A-Za-z]+)*)\s+(\d+)(?::(\d+)(?:[-–](\d+))?)?$/;
const REFERENCE_CORE_RE =
  /^((?:[1-3]\s+)?[A-Za-z]+(?:\s+[A-Za-z]+)*)\s+\d+(?::\d+(?:[-–]\d+)?)?/;

function extractReferenceCore(reference) {
  if (typeof reference !== "string") return null;
  const trimmed = reference.trim();
  // Supports human-readable suffixes by parsing only the leading canonical reference.
  const match = trimmed.match(REFERENCE_CORE_RE);
  return match ? match[0] : null;
}

// Some topic entries mix real references with organizational filler
// ("REPENT:", "KINGDOM:", "-", " ") used to group/space out the list for
// readers. Those aren't real Bible references, so they're excluded from
// compare — they still render fine in the plain reference popup, which
// isn't touched by this check.
function isComparableReference(reference) {
  return Boolean(extractReferenceCore(reference));
}

// "Matthew 4:17" / "Matthew 4:3, 5-6, 8-9" for the compare header — only
// meaningful for chapter-scoped topics, where verses are simple in-chapter
// numbers/ranges (book-wide entries use a different cross-chapter format).
function formatChapterVerseLabel(bookId, chapterNum, verses) {
  if (!bookId || !chapterNum || !Array.isArray(verses) || !verses.length) {
    return null;
  }
  const versePart = verses.filter(Boolean).join(", ");
  if (!versePart) return null;
  const bookLabel = bookNames[bookId] || bookId;
  return `${bookLabel} ${chapterNum}:${versePart}`;
}

function normalizePhraseList(phrases) {
  const list = Array.isArray(phrases) ? phrases : [];
  const seen = new Set();
  const out = [];
  list.forEach((p) => {
    if (typeof p !== "string") return;
    if (!p.trim()) return;
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  });
  return out.sort((a, b) => b.length - a.length);
}

// Expands a topic.verses-style token array (e.g. ["1-5","7"]) into a flat
// array of verse numbers. Shared by whole-verse .verse-highlight targeting
// and by emphasis-phrase verse-key scoping.
function expandVerseRangeTokens(tokens) {
  const verses = [];
  (Array.isArray(tokens) ? tokens : []).forEach((v) => {
    if (typeof v === "string" && v.includes("-")) {
      const [start, end] = v.split("-").map(Number);
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = start; i <= end; i++) verses.push(i);
      }
    } else {
      const n = Number(v);
      if (!isNaN(n)) verses.push(n);
    }
  });
  return verses;
}

// Like normalizePhraseList but for { phrase, className, scopeVerseKeys }
// entries. Dedupes by className+phrase (not phrase alone) since the same
// text under two different classes/scopes must stay two distinct entries.
function normalizePhraseEntries(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const seen = new Set();
  const out = [];
  list.forEach((e) => {
    if (!e || typeof e.phrase !== "string" || !e.phrase.trim()) return;
    const className = e.className || "search-highlight";
    const key = className + " " + e.phrase.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      phrase: e.phrase,
      className,
      scopeVerseKeys: e.scopeVerseKeys || null,
      wholeWord: !!e.wholeWord,
    });
  });
  return out.sort((a, b) => b.phrase.length - a.phrase.length);
}

// Phrase entries for one active highlight button: `text` in the usual yellow,
// the optional `text2` (orange) to set against it, the optional `text3` (violet)
// to set something apart. Shared by chapter view and Entire Book.
function highlightButtonEntries(btn) {
  const toEntries = (phrases, className) =>
    (Array.isArray(phrases) ? phrases : [])
      .filter(Boolean)
      .map((phrase) => ({ phrase, className, scopeVerseKeys: null }));
  return [
    ...toEntries(btn._highlightPhrases, "search-highlight"),
    ...toEntries(btn._highlight2Phrases, "search-highlight search-highlight--text2"),
    ...toEntries(btn._highlight3Phrases, "search-highlight search-highlight--text3"),
  ];
}

// ─── Chiasm viewer ──────────────────────────────────────────────────────
// A chiasm is a mirrored literary structure (A, B, ..., X, ..., B, A) that
// some chapters/books have. Entries live alongside outline/label/highlight
// topics in the same JSON files, discriminated by `topic.chiasm` (button
// label, a string) + `topic.parts` (array of { part: "A1"/"B2"/"X"/"X1"/
// "X2"/..., verses, label? }). `parts` can be authored in any order and
// with any number of letters (A/B/X, or A/B/C/D/X, ...) — the mirrored
// display order and the shading/indent level are computed here rather than
// stored redundantly in the JSON.

// Distinct hues for the chapter-text highlight (chapterColorOf below) — a
// separate concern from shadeOf()'s grayscale-by-depth ramp, which the
// chiasm modal still uses unchanged. Cycles via modulo for a hypothetical
// 5th+ tier; X always uses --chiasm-focus instead, same as shadeOf().
const CHIASM_TIER_PALETTE = [
  "var(--chiasm-tier-1, #5b9bd5)", // A
  "var(--chiasm-tier-2, #3fae8a)", // B
  "var(--chiasm-tier-3, #9b7fd4)", // C
  "var(--chiasm-tier-4, #d97a91)", // D (rare)
];

// Parses a chiasm layout from its `parts` array: computes the mirrored
// display order (A1, B1, ..., X..., ..., B2, A2), a shading level per
// letter (0 = outermost/A, increasing = lighter, used for both highlight
// color and modal indent depth), and a color for each part.
function computeChiasmLayout(parts) {
  const parsed = (Array.isArray(parts) ? parts : [])
    .map((p) => {
      const m = /^([A-Za-z]+)(1|2)?$/.exec(String(p && p.part ? p.part : "").trim());
      if (!m) return null;
      const letter = m[1].toUpperCase();
      const suffix = m[2] || null;
      return { part: p, letter, suffix, isX: letter === "X" };
    })
    .filter(Boolean);

  const letters = Array.from(
    new Set(parsed.filter((p) => !p.isX).map((p) => p.letter)),
  ).sort();
  const levelByLetter = {};
  letters.forEach((letter, idx) => {
    levelByLetter[letter] = idx;
  });

  const firstHalf = [];
  letters.forEach((letter) => {
    const entry =
      parsed.find((p) => p.letter === letter && p.suffix === "1") ||
      parsed.find((p) => p.letter === letter && !p.suffix);
    if (entry) firstHalf.push(entry);
  });
  const xParts = parsed.filter((p) => p.isX);
  const secondHalf = [];
  for (let i = letters.length - 1; i >= 0; i--) {
    const letter = letters[i];
    const entry = parsed.find((p) => p.letter === letter && p.suffix === "2");
    if (entry) secondHalf.push(entry);
  }

  const displayOrder = firstHalf.concat(xParts, secondHalf);

  function levelOf(entry) {
    return entry.isX ? letters.length : levelByLetter[entry.letter] || 0;
  }

  // Dark grey (level 0 / outermost) to light grey (innermost) — deliberately
  // theme-independent (not tied to the seasonal accent colors), so a chiasm
  // reads the same regardless of the active color theme. X gets a fixed
  // focus color instead of a shade of grey.
  function shadeOf(entry) {
    if (entry.isX) return "var(--chiasm-focus, #a78e33)";
    const level = levelByLetter[entry.letter] || 0;
    const lightness =
      letters.length <= 1 ? 32 : 22 + (level / (letters.length - 1)) * 40;
    return `hsl(0, 0%, ${lightness}%)`;
  }

  // Same ramp as shadeOf(), but floored so the outermost (darkest) tiers
  // stay legible as TEXT against the chiasm modal's own dark background —
  // shadeOf()'s raw value is tuned for use as a highlight background
  // instead, where a dark tier like A1 reads fine under fixed white text.
  function markerColorOf(entry) {
    if (entry.isX) return "var(--chiasm-focus, #a78e33)";
    const level = levelByLetter[entry.letter] || 0;
    const lightness =
      letters.length <= 1 ? 32 : 22 + (level / (letters.length - 1)) * 40;
    return `hsl(0, 0%, ${Math.max(lightness, 46)}%)`;
  }

  // Chapter-text highlight color: a distinct hue per tier (see
  // CHIASM_TIER_PALETTE) instead of shadeOf()'s grayscale ramp, so A/B/C
  // are told apart by color rather than by how dark/light they are —
  // sidesteps the contrast problem a lightness ramp has at its light end.
  function chapterColorOf(entry) {
    if (entry.isX) return "var(--chiasm-focus, #a78e33)";
    const level = levelByLetter[entry.letter] || 0;
    return CHIASM_TIER_PALETTE[level % CHIASM_TIER_PALETTE.length];
  }

  return { displayOrder, levelOf, shadeOf, markerColorOf, chapterColorOf };
}

function formatChiasmVerseRange(tokens) {
  return (Array.isArray(tokens) ? tokens : []).join(", ");
}

function clearChiasmHighlight() {
  document.querySelectorAll(".chiasm-highlight").forEach((el) => {
    el.classList.remove("chiasm-highlight");
    el.style.removeProperty("--chiasm-tier-color");
  });
}

// Renders (or removes) the "Chiasms" section pinned to the bottom of the
// right sidebar. `entries` is the pre-filtered list of topic objects with
// `chiasm` + `parts`. `resolveElements(part)` maps one chiasm part to the
// DOM verse-num/verse-text elements it covers — the only thing that
// differs between per-chapter (data-verse) and book-wide (data-verse-key)
// rendering, so it's injected by the caller.
function renderChiasmSection(aside, entries, resolveElements) {
  if (!aside) return;
  const existing = aside.querySelector(".bp-chiasm-section");
  if (!entries || !entries.length) {
    if (existing) existing.remove();
    return;
  }

  let section = existing;
  if (!section) {
    section = document.createElement("div");
    section.className = "bp-chiasm-section";
    section.innerHTML =
      '<div class="bp-chiasm-section__header">Chiasms</div>' +
      '<div class="bp-chiasm-section__buttons"></div>';
    aside.appendChild(section);
  }
  const buttonsWrap = section.querySelector(".bp-chiasm-section__buttons");
  buttonsWrap.innerHTML = "";

  entries.forEach((topic) => {
    const layout = computeChiasmLayout(topic.parts);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "topic-btn topic-chiasm-btn topic-btn--with-reference";
    btn.appendChild(document.createTextNode(topic.chiasm));
    btn.onclick = () => {
      const wasActive = btn.classList.contains("active");
      clearChiasmHighlight();
      buttonsWrap
        .querySelectorAll(".topic-chiasm-btn")
        .forEach((b) => b.classList.remove("active"));
      if (wasActive) return;
      btn.classList.add("active");
      layout.displayOrder.forEach((entry) => {
        const tierColor = layout.chapterColorOf(entry);
        resolveElements(entry.part).forEach((el) => {
          el.classList.add("chiasm-highlight");
          el.style.setProperty("--chiasm-tier-color", tierColor);
        });
      });
    };

    // "Chi" (X, the letter chiasm gets its name from) mirrors the
    // 📖/📝 reference/note icons on other topic buttons — an inline icon
    // in the button's trailing icon cluster, not a separate button.
    const chiIcon = document.createElement("span");
    chiIcon.className = "outline-link-icon chiasm-chi-icon";
    chiIcon.textContent = "Χ";
    const chiTooltipText = `View ${topic.chiasm} chiasm structure`;
    chiIcon.setAttribute("aria-label", chiTooltipText);
    const hideChiTooltip = attachIconHoverTooltip(chiIcon, chiTooltipText);
    chiIcon.style.cursor = "pointer";
    chiIcon.addEventListener("click", (e) => {
      e.stopPropagation();
      if (hideChiTooltip) hideChiTooltip();
      openChiasmModal(topic.chiasm, layout, topic.source);
    });
    getTopicBtnIcons(btn).appendChild(chiIcon);

    buttonsWrap.appendChild(btn);
  });
}

function openChiasmModal(titleText, layout, sourceText) {
  document.querySelectorAll(".bp-chiasm-overlay").forEach((el) => el.remove());

  const overlay = document.createElement("div");
  overlay.className = "bp-chiasm-overlay";

  const modal = document.createElement("div");
  modal.className = "bp-chiasm-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-chiasm-modal__header";

  const title = document.createElement("h2");
  title.className = "bp-chiasm-modal__title";
  title.textContent = titleText;

  const explainBtn = document.createElement("button");
  explainBtn.type = "button";
  explainBtn.className = "bp-chiasm-modal__explain-btn";
  explainBtn.textContent = "What's a Chiasm?";
  explainBtn.addEventListener("click", openChiasmExplainerModal);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-chiasm-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close");

  header.appendChild(title);
  header.appendChild(explainBtn);
  header.appendChild(closeBtn);
  modal.appendChild(header);
  attachModalDrag(modal, header);

  const list = document.createElement("div");
  list.className = "bp-chiasm-modal__list";
  layout.displayOrder.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "bp-chiasm-modal__row";
    row.style.paddingLeft = `${layout.levelOf(entry) * 1.4}em`;
    row.style.setProperty("--chiasm-shade", layout.shadeOf(entry));
    row.style.setProperty("--chiasm-marker-shade", layout.markerColorOf(entry));

    const marker = document.createElement("span");
    marker.className = "bp-chiasm-modal__marker";
    marker.textContent = entry.part.part;
    row.appendChild(marker);

    if (entry.part.label) {
      const labelEl = document.createElement("span");
      labelEl.className = "bp-chiasm-modal__label";
      labelEl.textContent = entry.part.label;
      row.appendChild(labelEl);
    }

    const verses = document.createElement("span");
    verses.className = "bp-chiasm-modal__verses";
    verses.textContent = formatChiasmVerseRange(entry.part.verses);
    row.appendChild(verses);

    list.appendChild(row);
  });
  modal.appendChild(list);

  if (typeof sourceText === "string" && sourceText.trim()) {
    const source = document.createElement("div");
    source.className = "bp-chiasm-modal__source";
    source.textContent = `Source: ${sourceText.trim()}`;
    modal.appendChild(source);
  }

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  }
  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }
  // No click-outside-to-close: the overlay is pointer-events:none outside
  // the modal box (see .bp-chiasm-overlay) so a click on, say, this
  // chiasm's own sidebar toggle button reaches it instead of closing this
  // modal — close via the ✕ button or Escape.
  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  document.body.appendChild(overlay);
}

function openChiasmExplainerModal() {
  document
    .querySelectorAll(".bp-chiasm-explainer-overlay")
    .forEach((el) => el.remove());

  const overlay = document.createElement("div");
  overlay.className = "bp-chiasm-explainer-overlay";

  const modal = document.createElement("div");
  modal.className = "bp-chiasm-explainer-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-chiasm-explainer-modal__header";

  const title = document.createElement("h2");
  title.className = "bp-chiasm-explainer-modal__title";
  title.textContent = "What is a Chiasm?";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-chiasm-explainer-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close");

  header.appendChild(title);
  header.appendChild(closeBtn);
  modal.appendChild(header);

  const body = document.createElement("div");
  body.className = "bp-chiasm-explainer-modal__body";
  body.innerHTML =
    "<p>A <strong>chiasm</strong> (from the Greek letter chi, Χ — Χιασμός, “chiasmos”) is a literary pattern where ideas are presented, then presented again in reverse order, forming a mirror image: A, B, …, X, …, B, A.</p>" +
    "<p>The center point, marked <strong>X</strong>, is usually the passage’s main idea or turning point — everything before and after it mirrors back outward from that center.</p>" +
    "<p>Biblical authors used this structure often; recognizing it can reveal which verse or idea a passage is actually building toward.</p>";
  modal.appendChild(body);

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  }
  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) closeModal();
  });
  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  document.body.appendChild(overlay);
}

// ─── Diagram viewer ─────────────────────────────────────────────────────
// A chapter or whole book can optionally carry one summary diagram — a
// directed graph of `nodes` ({ id, label, note?, color? }) and `edges`
// ({ from, to, label? }), e.g. Acts 17's Athens → Corinth → Ephesus, then
// splitting into Paul's and Apollos's separate onward paths. Authors only
// describe the relationships; layout (rank/row + left-to-right order) is
// computed here rather than hand-placed, the same division of labor as
// computeChiasmLayout() above. Order within a row follows the order nodes
// first appear in `nodes` (and, secondarily, in `edges`) rather than a
// crossing-minimization heuristic, so the on-screen layout stays
// predictable from reading the JSON.
//
// A node's `color` names one of these four pre-matched tags (defined in
// css/style.css's :root) instead of a hand-picked hex value — so JSON
// authoring never needs a color picker. An unrecognized name falls through
// to being used as a raw CSS color string (e.g. a hex value still works),
// so existing hex-authored diagrams keep rendering unchanged.
const DIAGRAM_NODE_COLORS = {
  blue: "var(--diagram-color-blue, #3a4a6b)",
  purple: "var(--diagram-color-purple, #5a3f7a)",
  teal: "var(--diagram-color-teal, #2f6b5e)",
  amber: "var(--diagram-color-amber, #8a5a2f)",
};

// Splits a node label into lines of at most `maxChars`, balanced rather
// than greedy-filled (a 50-character label becomes three ~17-character
// lines, not two full ones and an orphan word). A label that already fits
// is returned as a single line, so short-label diagrams are unaffected.
function wrapDiagramLabel(label, maxChars) {
  const text = String(label || "").trim();
  if (text.length <= maxChars) return [text];
  const words = text.split(/\s+/);
  const lineCount = Math.ceil(text.length / maxChars);
  const limit = Math.min(maxChars, Math.ceil(text.length / lineCount) + 3);
  const lines = [];
  let current = "";
  words.forEach((word) => {
    if (!current) current = word;
    else if (current.length + 1 + word.length <= limit) current += " " + word;
    else {
      lines.push(current);
      current = word;
    }
  });
  if (current) lines.push(current);
  return lines;
}

// How a diagram joins its nodes — the diagram's own `connectors` value:
// "arrows" (default), "lines" (same paths, no arrowheads), "none" (boxes
// only), or "table" (a bordered grid, see computeDiagramLayout). A single
// edge can override the first three with its own `connector`.
const DIAGRAM_CONNECTORS = ["arrows", "lines", "none", "table"];
function normalizeDiagramConnector(value, fallback) {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return DIAGRAM_CONNECTORS.includes(v) ? v : fallback;
}

function computeDiagramLayout(nodes, edges, options) {
  const connectors = normalizeDiagramConnector(
    options && options.connectors,
    "arrows",
  );
  const tableColumns =
    options && Number.isInteger(options.columns) && options.columns > 0
      ? options.columns
      : 0;
  const safeNodes = (Array.isArray(nodes) ? nodes : []).filter(
    (n) => n && typeof n.id === "string" && n.id,
  );
  const safeEdges = (Array.isArray(edges) ? edges : []).filter(
    (e) => e && typeof e.from === "string" && typeof e.to === "string",
  );
  const byId = new Map(safeNodes.map((n) => [n.id, n]));
  const outgoing = new Map(safeNodes.map((n) => [n.id, []]));
  const indegree = new Map(safeNodes.map((n) => [n.id, 0]));
  safeEdges.forEach((e) => {
    if (!byId.has(e.from) || !byId.has(e.to)) return;
    outgoing.get(e.from).push(e.to);
    indegree.set(e.to, (indegree.get(e.to) || 0) + 1);
  });

  // Rank = longest path from a root (indegree-0 node), via Kahn's
  // algorithm so a node reachable by more than one path lands below all
  // of its parents. Any node left unvisited (a cycle, or indegree>0 with
  // no reachable root — shouldn't happen in hand-authored data) is
  // appended as its own trailing rank rather than dropped silently.
  const rank = new Map();
  const queue = safeNodes.filter((n) => (indegree.get(n.id) || 0) === 0).map((n) => n.id);
  queue.forEach((id) => rank.set(id, 0));
  const remaining = new Map(indegree);
  let qi = 0;
  while (qi < queue.length) {
    const id = queue[qi++];
    const r = rank.get(id) || 0;
    (outgoing.get(id) || []).forEach((childId) => {
      rank.set(childId, Math.max(rank.get(childId) || 0, r + 1));
      remaining.set(childId, (remaining.get(childId) || 0) - 1);
      if (remaining.get(childId) === 0) queue.push(childId);
    });
  }
  let nextStrayRank = queue.length
    ? Math.max(...queue.map((id) => rank.get(id) || 0)) + 1
    : 0;
  safeNodes.forEach((n) => {
    if (!rank.has(n.id)) rank.set(n.id, nextStrayRank++);
  });

  const rows = [];
  safeNodes.forEach((n) => {
    const r = rank.get(n.id) || 0;
    if (!rows[r]) rows[r] = [];
    rows[r].push(n);
  });

  const boxH = 44;
  const lineH = 16;

  // Size every node before placing any: a label longer than one line is
  // wrapped (wrapDiagramLabel), and the column/row gaps grow to fit the
  // widest/tallest node, so a diagram of short labels keeps the original
  // 168 x 108 grid while one with sentence-length labels spreads out
  // instead of overlapping.
  const metrics = new Map();
  safeNodes.forEach((n) => {
    const label = typeof n.label === "string" ? n.label : n.id;
    const labelLines = wrapDiagramLabel(label, 24);
    const longest = labelLines.reduce((m, l) => Math.max(m, l.length), 0);
    const w = Math.max(90, Math.min(200, 16 + longest * 7.5));
    const note = typeof n.note === "string" ? n.note.trim() : "";
    const ref = typeof n.ref === "string" ? n.ref.trim() : "";
    // `note` and `ref` are shown as separate lines when both are present
    // and differ (ref is also the click target, note is free-form
    // context) — but authors will often set them to the same verse
    // string, so avoid printing that string twice.
    const subLines = [];
    if (note) subLines.push({ text: note, isRef: false });
    if (ref && ref !== note) subLines.push({ text: ref, isRef: true });
    const h =
      boxH +
      Math.max(0, subLines.length - 1) * lineH +
      (labelLines.length - 1) * lineH;
    metrics.set(n.id, { label, labelLines, w, note, ref, subLines, h });
  });
  const allMetrics = Array.from(metrics.values());

  // Table: a bordered grid instead of boxes and connectors. Rows come from
  // `columns` (nodes fill row by row in authored order, no edges needed) or,
  // without it, from the same edge-derived ranks as a normal diagram. Every
  // cell takes its column's widest and its row's tallest content, and the
  // first row is the header.
  if (connectors === "table") {
    const tableRows = [];
    if (tableColumns) {
      for (let i = 0; i < safeNodes.length; i += tableColumns) {
        tableRows.push(safeNodes.slice(i, i + tableColumns));
      }
    } else {
      rows.forEach((row) => {
        if (row && row.length) tableRows.push(row);
      });
    }
    const cellPadX = 20;
    const cellPadY = 12;
    const colW = [];
    const rowH = [];
    tableRows.forEach((row, r) => {
      row.forEach((n, c) => {
        const m = metrics.get(n.id);
        colW[c] = Math.max(colW[c] || 0, m.w + cellPadX);
        rowH[r] = Math.max(rowH[r] || 0, m.h + cellPadY);
      });
    });
    const tablePad = 16;
    const cells = [];
    let y = tablePad;
    tableRows.forEach((row, r) => {
      let x = tablePad;
      row.forEach((n, c) => {
        const m = metrics.get(n.id);
        cells.push({
          id: n.id,
          label: m.label,
          labelLines: m.labelLines,
          note: m.note,
          ref: m.ref,
          subLines: m.subLines,
          color:
            typeof n.color === "string"
              ? DIAGRAM_NODE_COLORS[n.color] || n.color
              : "",
          x,
          y,
          w: colW[c],
          h: rowH[r],
          isHeader: r === 0,
        });
        x += colW[c];
      });
      y += rowH[r];
    });
    return {
      nodes: cells,
      edges: [],
      width: colW.reduce((sum, w) => sum + w, 0) + tablePad * 2,
      height: y + tablePad,
      table: true,
    };
  }

  const colGap = Math.max(168, ...allMetrics.map((m) => m.w + 24));
  const rowGap = Math.max(108, ...allMetrics.map((m) => m.h + 48));
  const maxRowWidth = rows.reduce(
    (max, row) => Math.max(max, (row.length - 1) * colGap),
    0,
  );

  // `x` below is each node's CENTER (not left edge) while rows are being
  // laid out, since nodes in the same row can have different widths
  // (auto-sized from label length) — only once every node's width is
  // known does the bounding-box pass further down convert center to a
  // left edge, so a wide label never gets clipped against its neighbors.
  const positioned = [];
  const posById = new Map();
  rows.forEach((row, r) => {
    if (!row) return;
    const rowWidth = (row.length - 1) * colGap;
    const offsetX = (maxRowWidth - rowWidth) / 2;
    row.forEach((n, i) => {
      const { label, labelLines, w, note, ref, subLines, h } = metrics.get(n.id);
      const entry = {
        id: n.id,
        label,
        labelLines,
        note,
        ref,
        subLines,
        color:
          typeof n.color === "string"
            ? DIAGRAM_NODE_COLORS[n.color] || n.color
            : "",
        x: offsetX + i * colGap - w / 2,
        y: r * rowGap,
        w,
        h,
      };
      positioned.push(entry);
      posById.set(n.id, entry);
    });
  });

  const laidOutEdges = [];
  safeEdges.forEach((e) => {
    const from = posById.get(e.from);
    const to = posById.get(e.to);
    if (!from || !to) return;
    const connector = normalizeDiagramConnector(e.connector, connectors);
    laidOutEdges.push({
      from,
      to,
      connector: connector === "table" ? connectors : connector,
      label: typeof e.label === "string" ? e.label : "",
    });
  });

  const padding = 28;
  // Bounding box from the actual positioned+sized nodes, not an assumed
  // average width — a single long label (e.g. "Achaia (Apollos)") can be
  // wider than colGap, and a fixed guess would clip it.
  const minX = positioned.length ? Math.min(...positioned.map((p) => p.x)) : 0;
  const maxX = positioned.length
    ? Math.max(...positioned.map((p) => p.x + p.w))
    : 0;
  const width = maxX - minX + padding * 2;
  const maxH = positioned.length
    ? Math.max(...positioned.map((p) => p.h))
    : boxH;
  const height = Math.max(0, rows.length - 1) * rowGap + maxH + padding * 2;
  positioned.forEach((p) => {
    p.x += padding - minX;
    p.y += padding;
  });

  return { nodes: positioned, edges: laidOutEdges, width, height };
}

// Bare "chapter", "chapter:verse", or "chapter:verseStart-verseEnd" — a
// diagram node's `ref` is scoped to the diagram's own book by default (no
// book name needed), matching how `verses` tokens work elsewhere in the
// topics JSON. A full "Book chapter:verse" string (parseReferenceDetails,
// used by in-app cross-references) also works, for the rare node that
// should jump to a different book. Deliberately NOT supported: a single
// `ref` spanning chapters (e.g. "17:16-18:3") — the app only ever shows one
// chapter at a time, so there's no single destination a cross-chapter span
// could resolve to. A node describing a cross-chapter span should still
// set `ref` to one concrete chapter/verse (its most relevant anchor) and
// can say whatever it wants in `note`, which is display-only.
const BARE_DIAGRAM_REF_RE = /^(\d+)(?::(\d+)(?:[-–](\d+))?)?$/;

function resolveDiagramRef(ref, hostBookId) {
  if (typeof ref !== "string" || !ref.trim()) return null;
  const trimmed = ref.trim();
  const bare = trimmed.match(BARE_DIAGRAM_REF_RE);
  if (bare) {
    if (!hostBookId) return null;
    const chapterNum = parseInt(bare[1], 10);
    if (Number.isNaN(chapterNum)) return null;
    const verseStart = bare[2] ? parseInt(bare[2], 10) : null;
    const verseEnd = bare[3] ? parseInt(bare[3], 10) : verseStart;
    return { bookId: hostBookId, chapterNum, verseStart, verseEnd };
  }
  const details = parseReferenceDetails(trimmed);
  if (details && details.bookId && details.chapterNum) {
    return {
      bookId: details.bookId,
      chapterNum: details.chapterNum,
      verseStart: details.verseStart,
      verseEnd: details.verseEnd || details.verseStart,
    };
  }
  return null;
}

// Navigates to a diagram node's target chapter and highlights its verse(s)
// — same loadBibleChapter()+autoHighlightVerseRange() pattern as following
// an in-chapter cross-reference (openChapterTopicReference above). The
// diagram modal itself is untouched (it's appended to document.body, a
// sibling of the chapter text that loadBibleChapter() replaces), so by
// design it stays open and draggable while the reader clicks through
// several nodes in sequence.
function navigateDiagramNodeRef(ref, hostBookId) {
  const target = resolveDiagramRef(ref, hostBookId);
  if (!target) return;
  followVerseTarget(target);
}

// Hover preview for a clickable diagram node: the verse text of its `ref`,
// in the same popover look as the reference menu's preview. Display-only
// (pointer-events: none, never pinned) so it cannot sit between the pointer
// and the node — hovering shows it, leaving or clicking removes it, and the
// click itself always reaches the node.
let diagramPreviewTimer = null;
let diagramPreviewToken = 0;

function removeDiagramNodePreview() {
  if (diagramPreviewTimer) {
    clearTimeout(diagramPreviewTimer);
    diagramPreviewTimer = null;
  }
  diagramPreviewToken++;
  document.querySelectorAll(".bp-diagram-preview").forEach((el) => el.remove());
}

async function showDiagramNodePreview(anchorEl, target, token) {
  const data = await getBibleData();
  if (token !== diagramPreviewToken || !anchorEl.isConnected) return;
  const book = (Array.isArray(data?.books) ? data.books : []).find(
    (b) => b.id === target.bookId,
  );
  const chapter =
    book && Array.isArray(book.chapters)
      ? book.chapters.find((c) => c.number === target.chapterNum)
      : null;
  if (!chapter || !Array.isArray(chapter.verses)) return;
  const end = target.verseEnd || target.verseStart;
  const lines = chapter.verses
    .filter((v) => {
      const n = parseInt(v?.n, 10);
      return Number.isInteger(n) && n >= target.verseStart && n <= end;
    })
    .map((v) => `${v.n}. ${v.text}`);
  if (!lines.length) return;

  const pop = document.createElement("div");
  pop.className = "reference-preview-popover bp-diagram-preview";
  const titleEl = document.createElement("div");
  titleEl.className = "reference-preview-popover__title";
  titleEl.textContent = `${bookNames[target.bookId] || target.bookId} ${target.chapterNum}:${target.verseStart}${end > target.verseStart ? `-${end}` : ""}`;
  const textEl = document.createElement("div");
  textEl.className = "reference-preview-popover__text";
  textEl.textContent = lines.join("\n");
  pop.appendChild(titleEl);
  pop.appendChild(textEl);
  document.body.appendChild(pop);

  // Beside the node (right, else left), clamped to the viewport.
  const pad = 8;
  const a = anchorEl.getBoundingClientRect();
  const p = pop.getBoundingClientRect();
  let left = a.right + pad;
  if (left + p.width > window.innerWidth - pad) left = a.left - p.width - pad;
  left = Math.max(pad, Math.min(left, window.innerWidth - p.width - pad));
  const top = Math.max(pad, Math.min(a.top, window.innerHeight - p.height - pad));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function attachDiagramNodePreview(el, target) {
  if (!target || !target.verseStart) return;
  if (!window.matchMedia("(hover: hover)").matches) return;
  el.addEventListener("mouseenter", () => {
    removeDiagramNodePreview();
    const token = diagramPreviewToken;
    diagramPreviewTimer = setTimeout(() => {
      diagramPreviewTimer = null;
      showDiagramNodePreview(el, target, token).catch(() => {});
    }, 220);
  });
  el.addEventListener("mouseleave", removeDiagramNodePreview);
  el.addEventListener("mousedown", removeDiagramNodePreview);
}

function buildDiagramSVG(layout, hostBookId) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
  svg.setAttribute("width", layout.width);
  svg.setAttribute("height", layout.height);
  svg.classList.add("bp-diagram-svg");
  if (layout.table) svg.classList.add("bp-diagram-svg--table");

  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML =
    '<marker id="bp-diagram-arrow" viewBox="0 0 10 10" refX="9" refY="5" ' +
    'markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
    '<path d="M0,0 L10,5 L0,10 z" fill="var(--bp-diagram-edge, #8a9099)" />' +
    "</marker>";
  svg.appendChild(defs);

  const edgeLayer = document.createElementNS(svgNS, "g");
  edgeLayer.classList.add("bp-diagram-edges");
  layout.edges.forEach((edge) => {
    if (edge.connector === "none") return;
    const x1 = edge.from.x + edge.from.w / 2;
    const y1 = edge.from.y + edge.from.h;
    const x2 = edge.to.x + edge.to.w / 2;
    const y2 = edge.to.y;
    const midY = (y1 + y2) / 2;
    const path = document.createElementNS(svgNS, "path");
    const d =
      Math.abs(x1 - x2) < 1
        ? `M${x1},${y1} L${x2},${y2}`
        : `M${x1},${y1} C${x1},${midY} ${x2},${midY} ${x2},${y2}`;
    path.setAttribute("d", d);
    path.setAttribute("class", "bp-diagram-edge-path");
    if (edge.connector !== "lines") {
      path.setAttribute("marker-end", "url(#bp-diagram-arrow)");
    }
    edgeLayer.appendChild(path);

    if (edge.label) {
      const lx = (x1 + x2) / 2;
      const ly = midY;
      const text = document.createElementNS(svgNS, "text");
      text.setAttribute("x", lx);
      text.setAttribute("y", ly);
      text.setAttribute("class", "bp-diagram-edge-label");
      text.textContent = edge.label;
      edgeLayer.appendChild(text);
    }
  });
  svg.appendChild(edgeLayer);

  const nodeLayer = document.createElementNS(svgNS, "g");
  nodeLayer.classList.add("bp-diagram-nodes");
  layout.nodes.forEach((node) => {
    const g = document.createElementNS(svgNS, "g");
    g.setAttribute("transform", `translate(${node.x}, ${node.y})`);
    g.setAttribute("class", "bp-diagram-node");

    const clickable = !!resolveDiagramRef(node.ref, hostBookId);
    if (clickable) g.classList.add("bp-diagram-node--clickable");
    if (layout.table) {
      g.classList.add(
        node.isHeader ? "bp-diagram-node--header" : "bp-diagram-node--cell",
      );
    }

    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("width", node.w);
    rect.setAttribute("height", node.h);
    rect.setAttribute("rx", layout.table ? 0 : 8);
    rect.setAttribute("class", "bp-diagram-node-rect");
    if (node.color) rect.style.setProperty("--bp-diagram-node-color", node.color);
    g.appendChild(rect);

    const lineCount = node.subLines.length;
    // A wrapped label's extra lines push the block half a line up and the
    // note/ref lines half a line down each, keeping the whole stack
    // centered; with a one-line label both shifts are zero.
    const labelLines =
      node.labelLines && node.labelLines.length ? node.labelLines : [node.label];
    const wrapShift = (labelLines.length - 1) * 8;
    const labelY = (lineCount ? node.h / 2 - 6 : node.h / 2) - wrapShift;
    labelLines.forEach((lineText, i) => {
      const label = document.createElementNS(svgNS, "text");
      label.setAttribute("x", node.w / 2);
      label.setAttribute("y", labelY + i * 16);
      label.setAttribute("class", "bp-diagram-node-label");
      label.textContent = lineText;
      g.appendChild(label);
    });

    node.subLines.forEach((line, i) => {
      const lineEl = document.createElementNS(svgNS, "text");
      lineEl.setAttribute("x", node.w / 2);
      lineEl.setAttribute("y", node.h / 2 + 12 + wrapShift + i * 16);
      lineEl.setAttribute(
        "class",
        line.isRef ? "bp-diagram-node-ref" : "bp-diagram-node-note",
      );
      lineEl.textContent = line.text;
      g.appendChild(lineEl);
    });

    // A clickable node is a real SVG link to its chapter URL, so the
    // browser itself handles middle-click, Ctrl/Cmd/Shift+click and the
    // right-click "open in new tab" menu. Only a plain left click is taken
    // over, to navigate in place and keep the diagram open.
    const target = clickable ? resolveDiagramRef(node.ref, hostBookId) : null;
    const href = target
      ? buildChapterUrl(
          target.bookId,
          target.chapterNum,
          target.verseStart,
          target.verseEnd,
        )
      : null;
    if (target && href) {
      const link = document.createElementNS(svgNS, "a");
      link.setAttribute("href", href);
      link.setAttribute("class", "bp-diagram-node-link");
      link.addEventListener("click", (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
          return;
        }
        e.preventDefault();
        removeDiagramNodePreview();
        navigateDiagramNodeRef(node.ref, hostBookId);
      });
      attachDiagramNodePreview(link, target);
      link.appendChild(g);
      nodeLayer.appendChild(link);
      return;
    }
    if (clickable) {
      g.addEventListener("click", () =>
        navigateDiagramNodeRef(node.ref, hostBookId),
      );
    }

    nodeLayer.appendChild(g);
  });
  svg.appendChild(nodeLayer);

  return svg;
}

function openDiagramModal(diagramData, hostBookId) {
  document.querySelectorAll(".bp-diagram-overlay").forEach((el) => el.remove());

  const overlay = document.createElement("div");
  overlay.className = "bp-diagram-overlay";

  const modal = document.createElement("div");
  modal.className = "bp-diagram-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-diagram-modal__header";

  const title = document.createElement("h2");
  title.className = "bp-diagram-modal__title";
  title.textContent = diagramData.title || diagramData.buttonLabel || "Diagram";

  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.className = "bp-diagram-modal__zoom-btn";
  zoomOutBtn.textContent = "−";
  zoomOutBtn.setAttribute("aria-label", "Zoom out");

  const zoomLevel = document.createElement("span");
  zoomLevel.className = "bp-diagram-modal__zoom-level";
  zoomLevel.title = "Click to reset zoom";

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "bp-diagram-modal__zoom-btn";
  zoomInBtn.textContent = "+";
  zoomInBtn.setAttribute("aria-label", "Zoom in");

  const zoomWrap = document.createElement("div");
  zoomWrap.className = "bp-diagram-modal__zoom";
  zoomWrap.appendChild(zoomOutBtn);
  zoomWrap.appendChild(zoomLevel);
  zoomWrap.appendChild(zoomInBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-diagram-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close");

  header.appendChild(title);
  header.appendChild(zoomWrap);
  header.appendChild(closeBtn);
  modal.appendChild(header);
  attachModalDrag(modal, header);

  const body = document.createElement("div");
  body.className = "bp-diagram-modal__body";
  const layout = computeDiagramLayout(diagramData.nodes, diagramData.edges, {
    connectors: diagramData.connectors,
    columns: diagramData.columns,
  });
  const svgEl = buildDiagramSVG(layout, hostBookId);
  body.appendChild(svgEl);
  modal.appendChild(body);

  // Simple zoom: resize the SVG in place (it stays centered while it fits
  // and grows into the modal body's own scrollable overflow once it
  // doesn't — see the body/svg CSS note about why that relies on block
  // layout + margin:auto rather than flex centering). No click-drag pan or
  // scroll/pinch zoom: trackpad two-finger scroll already pans a diagram
  // too big to fit, and wheel/pinch zoom would fight the browser's own
  // page zoom and the body's native scrolling.
  const ZOOM_MIN = 0.5;
  const ZOOM_MAX = 2.5;
  const ZOOM_STEP = 0.15;
  // The diagram is drawn in fixed px (12.5px labels), which is tiny on a 4K
  // layout, so "100%" there is a larger base size. Sizing is done through
  // the SVG's own width/height (the viewBox scales the drawing), not a CSS
  // transform, so the modal body lays out and scrolls the real size.
  const baseScale = window.innerWidth >= 3000 ? 1.75 : 1;
  let zoom = 1;
  function applyZoom() {
    svgEl.setAttribute("width", layout.width * baseScale * zoom);
    svgEl.setAttribute("height", layout.height * baseScale * zoom);
    zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
    zoomOutBtn.disabled = zoom <= ZOOM_MIN + 1e-9;
    zoomInBtn.disabled = zoom >= ZOOM_MAX - 1e-9;
  }
  zoomOutBtn.addEventListener("click", () => {
    zoom = Math.max(ZOOM_MIN, +(zoom - ZOOM_STEP).toFixed(2));
    applyZoom();
  });
  zoomInBtn.addEventListener("click", () => {
    zoom = Math.min(ZOOM_MAX, +(zoom + ZOOM_STEP).toFixed(2));
    applyZoom();
  });
  zoomLevel.addEventListener("click", () => {
    zoom = 1;
    applyZoom();
    body.scrollLeft = 0;
    body.scrollTop = 0;
  });
  applyZoom();

  if (typeof diagramData.source === "string" && diagramData.source.trim()) {
    const source = document.createElement("div");
    source.className = "bp-diagram-modal__source";
    source.textContent = `Source: ${diagramData.source.trim()}`;
    modal.appendChild(source);
  }

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    removeDiagramNodePreview();
    overlay.remove();
  }
  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }
  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  document.body.appendChild(overlay);
}

// Markup for the chapter-header Focus Reader (eye) button, shared by the
// per-chapter and entire-book header templates. Always shown (unlike the
// Diagram button, it needs no per-chapter data). The click is handled by a
// document-level listener in js/bp-rsvp.js, since this button is
// re-rendered with every chapter load; only the hover tooltip is wired here.
function rsvpButtonMarkup() {
  return `<button class="bp-diagram-btn bp-rsvp-btn" id="bp-rsvp-btn" type="button" aria-pressed="false" aria-label="Focus Reader">
    <svg class="bp-diagram-btn__icon" aria-hidden="true" viewBox="0 0 16 16" width="15" height="15">
      <path d="M1.5 8s2.4-4.3 6.5-4.3S14.5 8 14.5 8s-2.4 4.3-6.5 4.3S1.5 8 1.5 8z"></path>
      <circle cx="8" cy="8" r="2.1"></circle>
    </svg>
    <span class="bp-diagram-btn__label">Focus</span>
  </button>`;
}
function wireRsvpButton() {
  const btn = document.getElementById("bp-rsvp-btn");
  if (!btn || btn._bpTooltipWired) return;
  btn._bpTooltipWired = true;
  attachIconHoverTooltip(
    btn,
    "Focus Reader: paces your reading at a speed you set, starting from the verse in view. It shows one word at a time, or marks each word on the page so you can see where you are. Space pauses.",
  );
}

// Markup for the chapter-header Diagram button, shared by the per-chapter
// and entire-book header templates. Starts hidden (shown only once
// wireDiagramButton() confirms this chapter/book actually has one) with a
// placeholder label — wireDiagramButton() always overwrites the label text
// before revealing the button, from the JSON's own `buttonLabel`.
function diagramButtonMarkup() {
  return `<button class="bp-diagram-btn" id="bp-diagram-btn" type="button" style="display:none">
    <svg class="bp-diagram-btn__icon" aria-hidden="true" viewBox="0 0 16 16" width="15" height="15">
      <rect x="1" y="1" width="5" height="4" rx="1"></rect>
      <rect x="10" y="1" width="5" height="4" rx="1"></rect>
      <rect x="5.5" y="11" width="5" height="4" rx="1"></rect>
      <path d="M3.5 5v2a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5M8 8v3"></path>
    </svg>
    <span class="bp-diagram-btn__label" id="bp-diagram-btn-label">Diagram</span>
  </button>`;
}

// Shows/hides a chapter-header Diagram button and wires its click handler.
// `diagramData` is the raw `{ title, buttonLabel?, nodes, edges, source? }`
// object (or null/undefined when this chapter/book has none). The button's
// visible text comes from `buttonLabel` (author-set per diagram, since one
// book can have several differently-scoped diagrams) and falls back to
// "Diagram" when omitted.
function wireDiagramButton(diagramData, hostBookId) {
  const btn = document.getElementById("bp-diagram-btn");
  if (!btn) return;
  if (
    !diagramData ||
    !Array.isArray(diagramData.nodes) ||
    !diagramData.nodes.length
  ) {
    btn.style.display = "none";
    btn.onclick = null;
    return;
  }
  const label = btn.querySelector("#bp-diagram-btn-label, .bp-diagram-btn__label");
  if (label) {
    label.textContent =
      typeof diagramData.buttonLabel === "string" && diagramData.buttonLabel.trim()
        ? diagramData.buttonLabel.trim()
        : "Diagram";
  }
  btn.style.display = "";
  btn.onclick = () => openDiagramModal(diagramData, hostBookId);
}

function getLiteralSearchPhrase(inputEl) {
  if (!inputEl || typeof inputEl.value !== "string") return "";
  return inputEl.value.trim() ? inputEl.value : "";
}

// ─── Typed highlight fields ─────────────────────────────────────────────
// The right panel's "Highlight text…" boxes, shared by chapter view and
// Entire Book. Three fields, each with its own color (field 1 is the same
// yellow as the highlight buttons; 2 and 3 redefine --search-highlight on
// their spans — see .search-highlight--2/3 in style.css), so two or three
// words can be followed at once and told apart.
//
// What is typed is kept in memory for the session, so it stays lit while
// paging through chapters or switching to Entire Book (the fields
// themselves are rebuilt on every load).
//
// Fields 2 and 3 take no space until they're useful: each appears once the
// one before it has text (or whenever study notes are hidden, where the
// panel is otherwise empty).
const BP_TYPED_HIGHLIGHT_CLASSES = [
  "search-highlight",
  "search-highlight search-highlight--2",
  "search-highlight search-highlight--3",
];
const bpTypedHighlightPhrases = BP_TYPED_HIGHLIGHT_CLASSES.map(() => "");

function countPhraseInCache(verseTextCache, phrase) {
  let n = 0;
  if (!phrase || !verseTextCache) return n;
  // Same matcher the highlighting uses, so the number is what is lit.
  const entries = [{ phrase, className: "search-highlight" }];
  verseTextCache.forEach((entry) => {
    n += collectNonOverlappingMatches(entry.lower, entries).length;
  });
  return n;
}

// insert(el): places a row in the panel. getCache(): the current verse text
// cache (for the match counts). onChange(): re-render highlights.
// Returns { entries(), hasAny(), refresh() }.
function buildTypedHighlightFields({ isBook, insert, getCache, onChange }) {
  const scopeWord = isBook ? "book" : "chapter";
  const idBase = isBook ? "book-search-field" : "chapter-search-field";
  const rows = BP_TYPED_HIGHLIGHT_CLASSES.map((className, i) => {
    const row = document.createElement("div");
    row.className =
      i === 0 ? "bp-hl-field" : `bp-hl-field bp-hl-field--extra bp-hl-field--${i + 1}`;
    const field = document.createElement("input");
    field.type = "text";
    field.id = i === 0 ? idBase : `${idBase}-${i + 1}`;
    field.className = isBook ? "bp-book-search-field" : "bp-chapter-search-field";
    field.placeholder = i === 0 ? "Highlight text…" : `Highlight text ${i + 1}…`;
    field.setAttribute("autocomplete", "off");
    field.value = bpTypedHighlightPhrases[i];
    const count = document.createElement("span");
    count.className = "bp-hl-field__count";
    count.hidden = true;
    count.addEventListener("click", () => field.focus());
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "bp-hl-field__clear";
    clear.textContent = "×";
    clear.title = "Clear (Esc)";
    clear.setAttribute("aria-label", "Clear highlight text");
    clear.hidden = true;
    row.appendChild(field);
    row.appendChild(count);
    row.appendChild(clear);
    insert(row);
    return { row, field, count, clear, className };
  });

  function syncReveal() {
    rows.forEach((r, i) => {
      r.clear.hidden = !r.field.value;
      if (i === 0) return;
      const open =
        !!getLiteralSearchPhrase(rows[i - 1].field) ||
        !!getLiteralSearchPhrase(r.field) ||
        document.activeElement === r.field;
      r.row.classList.toggle("bp-hl-field--open", open);
    });
  }

  function refresh() {
    syncReveal();
    const cache = getCache();
    rows.forEach((r) => {
      const phrase = getLiteralSearchPhrase(r.field);
      if (!phrase) {
        r.count.hidden = true;
        return;
      }
      const n = countPhraseInCache(cache, phrase);
      r.count.hidden = false;
      r.count.textContent = String(n);
      r.count.title = `${n} ${n === 1 ? "match" : "matches"} in this ${scopeWord}`;
      r.count.classList.toggle("bp-hl-field__count--none", n === 0);
    });
  }

  rows.forEach((r, i) => {
    let debounceTimer = null;
    r.field.addEventListener("input", () => {
      bpTypedHighlightPhrases[i] = r.field.value;
      syncReveal();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        onChange();
        refresh();
      }, 300);
    });
    // × button, or Esc while typing: empty this field at once (no debounce).
    const clearField = () => {
      if (!r.field.value) return;
      clearTimeout(debounceTimer);
      r.field.value = "";
      bpTypedHighlightPhrases[i] = "";
      onChange();
      refresh();
    };
    r.clear.addEventListener("click", () => {
      clearField();
      r.field.focus();
    });
    r.field.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && r.field.value) {
        e.preventDefault();
        e.stopPropagation();
        clearField();
      }
    });
  });

  return {
    entries() {
      const out = [];
      rows.forEach((r) => {
        const phrase = getLiteralSearchPhrase(r.field);
        if (phrase) out.push({ phrase, className: r.className, scopeVerseKeys: null });
      });
      return out;
    },
    hasAny() {
      return rows.some((r) => !!getLiteralSearchPhrase(r.field));
    },
    refresh,
  };
}

function getBookIdFromReference(reference) {
  const canonicalReference = extractReferenceCore(reference);
  if (!canonicalReference) return null;
  const match = canonicalReference.match(BOOK_AND_CHAPTER_RE);
  if (!match) return null;
  const normalizedBookName = match[1].replace(/\s+/g, " ").trim().toLowerCase();
  return bpBookNameToId[normalizedBookName] || null;
}

function parseReferenceDetails(reference) {
  const canonicalReference = extractReferenceCore(reference);
  if (!canonicalReference) return null;
  const match = canonicalReference.match(FULL_REFERENCE_RE);
  if (!match) return null;
  const [, rawBookName, rawChapterNum, rawVerseStart, rawVerseEnd] = match;
  const normalizedBookName = rawBookName
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const chapterNum = parseInt(rawChapterNum, 10);
  const verseStart = rawVerseStart ? parseInt(rawVerseStart, 10) : null;
  const verseEnd = rawVerseEnd ? parseInt(rawVerseEnd, 10) : null;
  return {
    bookId: bpBookNameToId[normalizedBookName] || null,
    chapterNum: Number.isNaN(chapterNum) ? null : chapterNum,
    verseStart: Number.isNaN(verseStart) ? null : verseStart,
    verseEnd: Number.isNaN(verseEnd) ? null : verseEnd,
  };
}

// Looks for a chapter-topic label/outline button (in the chapter that is
// showing) whose verses are exactly [verseStart, verseEnd], and if found,
// selects it — reusing its normal highlight/active/note/pin behavior rather
// than drawing a separate ad-hoc highlight. Exact, not "covers": a link to
// verse 7 must light verse 7, not the 12-verse outline section around it.
// Matched on the buttons themselves (btn._topicEntry), so it cannot drift
// from the sidebar's order. Shared by in-app reference-following, diagram
// nodes and the external verse deep link (?book=&chapter=&verse=).
function autoSelectMatchingChapterTopic(chapterNum, verseStart, verseEnd) {
  const sidebarTopicBar = document.getElementById("chapter-topic-bar");
  if (!sidebarTopicBar || !verseStart) return false;
  if (window._currentChapterNum !== chapterNum) return false;
  const rangeEnd = verseEnd || verseStart;
  const wanted = rangeEnd - verseStart + 1;
  const match = Array.from(
    sidebarTopicBar.querySelectorAll(".topic-btn"),
  ).find((btn) => {
    const entry = btn._topicEntry;
    if (!entry || !Array.isArray(entry.verses)) return false;
    const verses = new Set(expandVerseRangeTokens(entry.verses));
    if (verses.size !== wanted) return false;
    for (let verse = verseStart; verse <= rangeEnd; verse++) {
      if (!verses.has(verse)) return false;
    }
    return true;
  });
  if (!match) return false;
  // Already selected (a second click on the same diagram node or reference
  // without a reload in between): clicking again would toggle it off.
  if (!match.classList.contains("active")) match.click();
  return true;
}

// Fallback for when a followed/linked reference doesn't line up with any
// study-note topic entry in the target chapter (no matching label/outline
// verses to auto-select) — highlight the referenced verses directly so the
// reader can still see what the link pointed to. Reuses the .verse-highlight
// class so it clears the same way a topic button's highlight does: the next
// topic/highlight click, or leaving the chapter (DOM is torn down on
// navigation). Shared by in-app reference-following and the external verse
// deep link (?book=&chapter=&verse=, e.g. from BiblePlaces).
function highlightReferencedVerses(verseStart, verseEnd) {
  const sidebarTopicBar = document.getElementById("chapter-topic-bar");
  let hadActiveTopic = false;
  if (sidebarTopicBar) {
    sidebarTopicBar.querySelectorAll(".topic-btn.active").forEach((b) => {
      b.classList.remove("active");
      hadActiveTopic = true;
    });
  }
  // A label that was selected may have painted its emphasis phrases into the
  // verse text; deselecting it here has to repaint, exactly as clicking the
  // button off would. (Unneeded while every call followed a fresh chapter
  // render; followVerseTarget() now highlights without one.)
  if (
    hadActiveTopic &&
    window._currentViewMode === "chapter" &&
    typeof window._bpRerenderActiveHighlights === "function"
  ) {
    window._bpRerenderActiveHighlights();
  }
  document
    .querySelectorAll(".verse-highlight")
    .forEach((el) => el.classList.remove("verse-highlight"));
  const rangeEnd = verseEnd || verseStart;
  let firstEl = null;
  for (let verse = verseStart; verse <= rangeEnd; verse++) {
    document
      .querySelectorAll(`.verse-num[data-verse='${verse}']`)
      .forEach((el) => el.classList.add("verse-highlight"));
    document
      .querySelectorAll(`.verse-text[data-verse='${verse}']`)
      .forEach((el) => {
        el.classList.add("verse-highlight");
        if (!firstEl) firstEl = el;
      });
  }
  if (firstEl) {
    firstEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

// Selects the topic entry matching [verseStart, verseEnd] if one exists,
// otherwise falls back to a direct verse-range highlight. Used after
// navigating to a chapter via reference/deep-link, once the chapter (and its
// topic sidebar) has had time to render.
function autoHighlightVerseRange(chapterNum, verseStart, verseEnd) {
  const matched = autoSelectMatchingChapterTopic(chapterNum, verseStart, verseEnd);
  if (!matched) {
    highlightReferencedVerses(verseStart, verseEnd);
  }
}

// Full passage lookup for the compare view. Unlike the hover-preview
// resolver (which caps unbounded refs to two lines), a reference with no
// verse range shows the whole chapter here since side-by-side reading is
// the point of comparing.
async function resolveReferenceForCompare(reference) {
  const details = parseReferenceDetails(reference);
  if (!details || !details.bookId || !details.chapterNum) return null;

  const data = await getBibleData();
  const books = Array.isArray(data?.books) ? data.books : [];
  const book = books.find((b) => b.id === details.bookId);
  if (!book || !Array.isArray(book.chapters)) return null;

  const chapter = book.chapters.find((c) => c.number === details.chapterNum);
  if (!chapter || !Array.isArray(chapter.verses) || !chapter.verses.length) {
    return null;
  }

  const bookLabel = bookNames[details.bookId] || details.bookId;
  let title = `${bookLabel} ${details.chapterNum}`;
  let verses = chapter.verses;

  if (Number.isInteger(details.verseStart) && details.verseStart > 0) {
    const verseEnd =
      Number.isInteger(details.verseEnd) &&
      details.verseEnd >= details.verseStart
        ? details.verseEnd
        : details.verseStart;
    title = `${bookLabel} ${details.chapterNum}:${details.verseStart}${verseEnd > details.verseStart ? `-${verseEnd}` : ""}`;
    verses = chapter.verses.filter((v) => {
      const n = parseInt(v?.n, 10);
      return Number.isInteger(n) && n >= details.verseStart && n <= verseEnd;
    });
  }

  if (!verses.length) return null;
  return {
    title,
    verses: verses.map((v) => ({ n: v.n, text: v.text })),
  };
}

// Parses a topic.verses-style token ("15" or "3-6") into { start, end },
// keeping ranges grouped (unlike expandVerseRangeTokens, which flattens them
// into individual verse numbers) since callers here want one passage per token.
function parseVerseToken(token) {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  const rangeMatch = trimmed.match(/^(\d+)-(\d+)$/);
  if (rangeMatch) {
    const start = parseInt(rangeMatch[1], 10);
    const end = parseInt(rangeMatch[2], 10);
    if (Number.isNaN(start) || Number.isNaN(end)) return null;
    return { start, end: end >= start ? end : start };
  }
  const n = parseInt(trimmed, 10);
  if (Number.isNaN(n)) return null;
  return { start: n, end: n };
}

// Builds passage descriptors for a chapter-scoped topic's own verses, so the
// compare modal/menu can include the source verse(s) in copy/share output
// even though they aren't one of the topic's compared cross-references.
function buildChapterSourcePassages(bookId, chapterNum, verses) {
  if (!bookId || !chapterNum) return [];
  return (Array.isArray(verses) ? verses : [])
    .map((token) => {
      const range = parseVerseToken(token);
      if (!range) return null;
      return {
        bookId,
        startChapter: chapterNum,
        startVerse: range.start,
        endChapter: chapterNum,
        endVerse: range.end,
      };
    })
    .filter(Boolean);
}

// Same idea for bookWideLabels/bookWideOutline entries, whose verses tokens
// are "chapter:verse", "chapter:verse-verse" (same-chapter shorthand), or
// "chapter:verse-chapter:verse" (parseBookWideRangeToken, defined further
// below — safe to call here since function declarations hoist).
function buildBookWideSourcePassages(bookId, verses) {
  if (!bookId) return [];
  return (Array.isArray(verses) ? verses : [])
    .map((token) => {
      const parsed = parseBookWideRangeToken(token);
      if (!parsed) return null;
      return {
        bookId,
        startChapter: parsed.startChapter,
        startVerse: parsed.startVerse,
        endChapter: parsed.endChapter,
        endVerse: parsed.endVerse,
      };
    })
    .filter(Boolean);
}

// Resolves an explicit passage descriptor (bookId + start/end chapter+verse)
// into a display title and ordered verse texts. Unlike resolveReferenceForCompare
// (string-based, single-chapter only), this walks chapter/verse numbers
// directly, so it also covers bookWideLabels' cross-chapter passages. The
// title format ("Book C:V", "Book C:V-V", "Book C1:V1-C2:V2") matches the
// GospelGo Verse List app's reference grammar exactly.
async function resolvePassage(passage) {
  if (!passage || !passage.bookId) return null;
  const data = await getBibleData();
  const books = Array.isArray(data?.books) ? data.books : [];
  const book = books.find((b) => b.id === passage.bookId);
  if (!book || !Array.isArray(book.chapters)) return null;

  const bookLabel = bookNames[passage.bookId] || passage.bookId;
  const verses = [];
  for (let ch = passage.startChapter; ch <= passage.endChapter; ch++) {
    const chapter = book.chapters.find((c) => c.number === ch);
    if (!chapter || !Array.isArray(chapter.verses)) continue;
    const fromVerse = ch === passage.startChapter ? passage.startVerse : 1;
    const toVerse = ch === passage.endChapter ? passage.endVerse : Infinity;
    chapter.verses.forEach((v) => {
      const n = parseInt(v?.n, 10);
      if (Number.isInteger(n) && n >= fromVerse && n <= toVerse) {
        verses.push({ n: v.n, text: v.text });
      }
    });
  }
  if (!verses.length) return null;

  let title = `${bookLabel} ${passage.startChapter}:${passage.startVerse}`;
  if (passage.endChapter !== passage.startChapter) {
    title += `-${passage.endChapter}:${passage.endVerse}`;
  } else if (passage.endVerse !== passage.startVerse) {
    title += `-${passage.endVerse}`;
  }
  return { title, verses };
}

// Clipboard helper duplicated from js/app.js's private DOMContentLoaded
// closure (not reachable from this ES module) — same navigator.clipboard-
// with-textarea-fallback pattern, returning success instead of throwing.
async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the execCommand fallback below
    }
  }
  try {
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.left = "-9999px";
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    document.body.removeChild(temp);
    return true;
  } catch {
    return false;
  }
}

// Briefly swaps a button's label to show copy feedback, then restores it.
function flashButtonText(button, nextText, ms = 1500) {
  if (!button.dataset.originalLabel) {
    button.dataset.originalLabel = button.textContent;
  }
  const original = button.dataset.originalLabel;
  button.textContent = nextText;
  setTimeout(() => {
    button.textContent = original;
  }, ms);
}

// Resolves the source passage(s) a topic's own button represents (if any,
// via compareContext.sourcePassages) followed by each given reference string
// — source first, per the modal's "include the verse(s) referenced in the
// button from which the modal arose" requirement — into one ordered list of
// { title, verses } ready for copy/share formatting.
async function resolveCompareRefsAndSources(refs, compareContext) {
  const sourcePassages = compareContext?.sourcePassages || [];
  const sourceResolved = (
    await Promise.all(sourcePassages.map((p) => resolvePassage(p)))
  ).filter(Boolean);

  // Both resolvePassage (source verses) and resolveReferenceForCompare
  // (references) format their title the same way ("Book C:V-V"), so a
  // reference that names the same passage as a source verse resolves to an
  // identical core title. Compared pre-annotation so "Matthew 5:3-5 see also"
  // still matches "Matthew 5:3-5".
  const refResolvedRaw = await Promise.all(
    (refs || []).map(async (ref) => {
      const resolved = await resolveReferenceForCompare(ref);
      if (!resolved) return null;
      const core = extractReferenceCore(ref);
      const annotation = core
        ? ref.slice(ref.indexOf(core) + core.length).trim()
        : "";
      return { coreTitle: resolved.title, annotation, verses: resolved.verses };
    }),
  );

  // A source passage already named in references is left at its own position
  // there (keeping its annotation and any manual ordering) rather than being
  // hoisted to the top as an unannotated duplicate.
  const refTitlesPresent = new Set(
    refResolvedRaw.filter(Boolean).map((r) => r.coreTitle),
  );
  const seenTitles = new Set();
  const leadingSource = [];
  sourceResolved.forEach((s) => {
    if (seenTitles.has(s.title) || refTitlesPresent.has(s.title)) return;
    seenTitles.add(s.title);
    leadingSource.push(s);
  });

  const refResolved = [];
  refResolvedRaw.filter(Boolean).forEach(({ coreTitle, annotation, verses }) => {
    if (seenTitles.has(coreTitle)) return;
    seenTitles.add(coreTitle);
    refResolved.push({
      title: annotation ? `${coreTitle} ${annotation}` : coreTitle,
      verses,
    });
  });

  return [...leadingSource, ...refResolved];
}

function formatReferenceListText(resolvedList) {
  return resolvedList.map((r) => `"${r.title}"`).join(", ");
}

function formatVersesText(resolvedList) {
  return resolvedList
    .map((r) => {
      const verseLines = r.verses.map((v) => `${v.n} ${v.text}`).join("\n");
      return `${r.title}\n${verseLines}`;
    })
    .join("\n\n");
}

// A topic entry's `links` may hold { "explorer": true } in place of a
// { label, url } pair: a request for a generated link that opens Bible
// Explorer on this entry's own verses plus its references. The format is
// Bible Explorer's shared-verse link (its docs/shared-verse-links.md):
// ?refs=ROM.6.4-5,COL.3.3&from=peruser — USFM book codes, one chapter per
// item, no title (Explorer shows no text taken from a link). Heading lines
// in `references` and anything else that is not a reference are skipped; a
// source passage spanning chapters is left out, since an item cannot.
const BIBLE_EXPLORER_URL = "https://bible-explorer.gospelgo.org/";
const BIBLE_EXPLORER_LINK_LABEL = "Open these verses in Bible Explorer";

function buildExplorerRefsUrl(references, sourcePassages) {
  const items = [];
  const add = (bookId, chapter, verseStart, verseEnd) => {
    if (!bookId || !chapter) return;
    let item = `${bookId}.${chapter}`;
    if (verseStart) {
      item += `.${verseStart}`;
      if (verseEnd && verseEnd > verseStart) item += `-${verseEnd}`;
    }
    if (!items.includes(item)) items.push(item);
  };
  (sourcePassages || []).forEach((p) => {
    if (!p || p.startChapter !== p.endChapter) return;
    add(p.bookId, p.startChapter, p.startVerse, p.endVerse);
  });
  (references || []).forEach((ref) => {
    const d = parseReferenceDetails(ref);
    if (d) add(d.bookId, d.chapterNum, d.verseStart, d.verseEnd);
  });
  if (!items.length) return null;
  return `${BIBLE_EXPLORER_URL}?refs=${items.join(",")}&from=peruser`;
}

// Turns `links` into plain { label, url } pairs, generating the URL for any
// { explorer: true } entry (dropped when nothing in the entry converts).
function resolveTopicLinks(links, references, compareContext) {
  if (!Array.isArray(links)) return links;
  return links
    .map((link) => {
      if (!link || !link.explorer) return link;
      const url = buildExplorerRefsUrl(
        references,
        compareContext?.sourcePassages,
      );
      if (!url) return null;
      return { label: link.label || BIBLE_EXPLORER_LINK_LABEL, url };
    })
    .filter(Boolean);
}

function buildVerseListShareUrl(resolvedList, title) {
  const params = new URLSearchParams();
  params.set("refs", resolvedList.map((r) => r.title).join(";"));
  if (title) params.set("title", title);
  return `https://verselist.gospelgo.org/#${params.toString()}`;
}

// Shared by every attachModalDrag caller: a grabber bar centered on the
// header's top edge (.bp-modal-drag-grip, positioned against
// .bp-modal-drag-host) so the modal reads as draggable at a glance, not only
// once the reader happens to hover the header and notices the grab cursor.
// Dragging the window aside is what lets a reader use it next to the text,
// so the handle has to be seen: a wide bar, not the small dots it used to
// be (in front of the title they read as part of the heading; centered at
// 12px they went unnoticed). Appended last and taken out of flow, so
// headerEl's first child is still the title and each modal's own markup is
// untouched. The constant's name is historical — it is a span now, so it
// can carry a native tooltip.
const DRAG_GRIP_ICON_SVG =
  '<span class="bp-modal-drag-grip" aria-hidden="true" title="Drag to move this window"></span>';
function addModalDragGripIcon(headerEl) {
  if (headerEl.querySelector(".bp-modal-drag-grip")) return;
  headerEl.classList.add("bp-modal-drag-host");
  headerEl.insertAdjacentHTML("beforeend", DRAG_GRIP_ICON_SVG);
}

// Makes the compare modal draggable by its header, so the reader can slide
// it aside to read a referenced verse in its chapter context underneath —
// the overlay no longer dims/blocks the page (see .bp-compare-overlay CSS),
// so dragging is the only way to reveal what's behind it. Desktop only.
function attachModalDrag(modalEl, headerEl) {
  if (window.bpIsMobileMode && window.bpIsMobileMode()) return;

  headerEl.classList.add("bp-compare-modal__header--draggable");
  addModalDragGripIcon(headerEl);
  let dragging = false;
  let hasSwitchedToFixed = false;
  let startX = 0;
  let startY = 0;
  let startTop = 0;
  let startLeft = 0;

  headerEl.addEventListener("pointerdown", (e) => {
    if (typeof e.button === "number" && e.button !== 0) return;
    // Generic: skip drag-start on any button inside the header (close,
    // and whatever other action buttons a given modal's header has —
    // e.g. the chiasm modal's "What's a Chiasm?" button) rather than one
    // modal's specific close-button class.
    if (e.target.closest("button")) return;

    if (!hasSwitchedToFixed) {
      const rect = modalEl.getBoundingClientRect();
      modalEl.style.position = "fixed";
      modalEl.style.margin = "0";
      modalEl.style.top = `${rect.top}px`;
      modalEl.style.left = `${rect.left}px`;
      hasSwitchedToFixed = true;
    }

    dragging = true;
    headerEl.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startY = e.clientY;
    startTop = parseFloat(modalEl.style.top);
    startLeft = parseFloat(modalEl.style.left);
    headerEl.classList.add("bp-compare-modal__header--dragging");
  });

  headerEl.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const margin = 80; // keep at least this much of the modal reachable
    const modalRect = modalEl.getBoundingClientRect();
    let newTop = startTop + (e.clientY - startY);
    let newLeft = startLeft + (e.clientX - startX);
    // Unlike the other three edges, the top edge is never allowed off-screen
    // (min 0, not margin - height) — the header (and its close button) lives
    // there, and it's the only side without a keyboard-free way back once
    // it's gone; Escape still closes the modal, but the mouse shouldn't have
    // to fall back to that.
    newTop = Math.max(0, Math.min(newTop, window.innerHeight - margin));
    newLeft = Math.max(
      margin - modalRect.width,
      Math.min(newLeft, window.innerWidth - margin),
    );
    modalEl.style.top = `${newTop}px`;
    modalEl.style.left = `${newLeft}px`;
  });

  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    headerEl.classList.remove("bp-compare-modal__header--dragging");
    if (e && e.pointerId != null) {
      try {
        headerEl.releasePointerCapture(e.pointerId);
      } catch {}
    }
  }
  headerEl.addEventListener("pointerup", endDrag);
  headerEl.addEventListener("pointercancel", endDrag);
}
// Exposed for app.js (a classic script, outside this module) to make its own
// modals (e.g. the About modal) draggable the same way.
window.bpAttachModalDrag = attachModalDrag;

function openCompareModal(references, compareContext) {
  document.querySelectorAll(".bp-compare-overlay").forEach((el) => el.remove());

  const refs = Array.from(
    new Set((references || []).filter(isComparableReference)),
  );
  if (!refs.length) return;

  const overlay = document.createElement("div");
  overlay.className = "bp-compare-overlay";

  const modal = document.createElement("div");
  modal.className = "bp-compare-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-compare-modal__header";

  const title = document.createElement("h2");
  title.className = "bp-compare-modal__title";
  const contextLabel = compareContext?.title
    ? `${compareContext.title}${compareContext.verseRef ? ` (${compareContext.verseRef})` : ""}`
    : "";
  title.textContent = contextLabel
    ? `Compare References — ${contextLabel}`
    : "Compare References";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-compare-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close compare view");

  header.appendChild(title);
  header.appendChild(closeBtn);
  modal.appendChild(header);
  attachModalDrag(modal, header);

  const body = document.createElement("div");
  body.className = "bp-compare-modal__body";
  modal.appendChild(body);

  const sidebar = document.createElement("div");
  sidebar.className = "bp-compare-sidebar";
  const sidebarHint = document.createElement("div");
  sidebarHint.className = "bp-compare-sidebar__hint";
  sidebarHint.textContent = "Drag ≡ to reorder. Uncheck to hide.";
  sidebar.appendChild(sidebarHint);
  const sidebarList = document.createElement("div");
  sidebarList.className = "bp-compare-sidebar__list";
  sidebar.appendChild(sidebarList);
  body.appendChild(sidebar);

  const content = document.createElement("div");
  content.className = "bp-compare-modal__list";
  body.appendChild(content);

  const emptyMsg = document.createElement("div");
  emptyMsg.className = "bp-compare-modal__empty";
  emptyMsg.textContent = "Check a reference on the left to show it here.";
  content.appendChild(emptyMsg);

  const footer = document.createElement("div");
  footer.className = "bp-compare-modal__footer";
  modal.appendChild(footer);

  function addFooterButton(label, tooltip) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bp-compare-modal__footer-btn";
    button.textContent = label;
    button.title = tooltip;
    button.setAttribute("aria-label", tooltip);
    footer.appendChild(button);
    return button;
  }

  const refListBtn = addFooterButton(
    "Reference List",
    "Copy verse references (comma separated)",
  );
  const copyVersesBtn = addFooterButton(
    "Copy Verses",
    "Copy Verse references with verse text",
  );
  const shareRefsBtn = addFooterButton(
    "Share References",
    "Create a link to share. Link will open referenced verses in the GospelGo Verse List web app.",
  );
  addFooterButton(
    "Verse List",
    "Visit Verse List web app to see and share verse lists.",
  ).addEventListener("click", () => {
    window.open("https://verselist.gospelgo.org/", "_blank", "noopener,noreferrer");
  });

  refListBtn.addEventListener("click", async () => {
    const resolved = await resolveCompareRefsAndSources(
      getOrderedCheckedRefs(),
      compareContext,
    );
    const ok = await copyTextToClipboard(formatReferenceListText(resolved));
    flashButtonText(refListBtn, ok ? "Copied!" : "Copy failed");
  });

  copyVersesBtn.addEventListener("click", async () => {
    const resolved = await resolveCompareRefsAndSources(
      getOrderedCheckedRefs(),
      compareContext,
    );
    const ok = await copyTextToClipboard(formatVersesText(resolved));
    flashButtonText(copyVersesBtn, ok ? "Copied!" : "Copy failed");
  });

  shareRefsBtn.addEventListener("click", async () => {
    const resolved = await resolveCompareRefsAndSources(
      getOrderedCheckedRefs(),
      compareContext,
    );
    const url = buildVerseListShareUrl(resolved, compareContext?.title);
    const ok = await copyTextToClipboard(url);
    flashButtonText(shareRefsBtn, ok ? "Link copied!" : "Copy failed");
  });

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  }

  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }

  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  const entries = new Map();

  function syncContentOrder() {
    let anyVisible = false;
    Array.from(sidebarList.querySelectorAll(".bp-compare-sidebar__row")).forEach(
      (row) => {
        const entry = entries.get(row.dataset.ref);
        if (!entry) return;
        if (entry.checkbox.checked) {
          anyVisible = true;
          entry.card.style.display = "";
          content.appendChild(entry.card);
        } else {
          entry.card.style.display = "none";
        }
      },
    );
    emptyMsg.style.display = anyVisible ? "none" : "";
  }

  // "The current modal's list" for copy/share purposes: the checked
  // references, in their current (possibly drag-reordered) sidebar order.
  function getOrderedCheckedRefs() {
    return Array.from(
      sidebarList.querySelectorAll(".bp-compare-sidebar__row"),
    )
      .map((row) => entries.get(row.dataset.ref))
      .filter((entry) => entry && entry.checkbox.checked)
      .map((entry) => entry.ref);
  }

  function attachDragReorder(row, handle) {
    handle.addEventListener("pointerdown", (e) => {
      if (typeof e.button === "number" && e.button !== 0) return;
      e.preventDefault();
      // Capture on the stable list container, not on `row`/`handle` — those
      // get reparented on every swap below, and reparenting the captured
      // element mid-drag causes some browsers to silently release capture,
      // which stops onUp from ever firing and leaves the row stuck floating.
      sidebarList.setPointerCapture(e.pointerId);

      row.classList.add("bp-compare-sidebar__row--dragging");
      row.style.position = "relative";
      row.style.zIndex = "5";
      // Hidden from hit-testing so elementFromPoint below finds the row
      // underneath the cursor instead of the dragged row itself.
      row.style.pointerEvents = "none";

      let lastY = e.clientY;
      let translateY = 0;

      function onMove(ev) {
        translateY += ev.clientY - lastY;
        lastY = ev.clientY;
        row.style.transform = `translateY(${translateY}px)`;

        const target = document.elementFromPoint(ev.clientX, ev.clientY);
        const overRow = target && target.closest(".bp-compare-sidebar__row");
        if (!overRow || overRow === row || !sidebarList.contains(overRow)) {
          return;
        }
        const overRect = overRow.getBoundingClientRect();
        const before = ev.clientY < overRect.top + overRect.height / 2;

        // FLIP-style compensation: measure the row's natural (untransformed)
        // position before/after the DOM move so it can keep tracking the
        // cursor smoothly instead of visually jumping.
        row.style.transform = "";
        const beforeTop = row.getBoundingClientRect().top;
        sidebarList.insertBefore(row, before ? overRow : overRow.nextSibling);
        const afterTop = row.getBoundingClientRect().top;
        translateY -= afterTop - beforeTop;
        row.style.transform = `translateY(${translateY}px)`;

        syncContentOrder();
      }
      function onUp() {
        row.classList.remove("bp-compare-sidebar__row--dragging");
        row.style.transform = "";
        row.style.position = "";
        row.style.zIndex = "";
        row.style.pointerEvents = "";
        sidebarList.removeEventListener("pointermove", onMove);
        sidebarList.removeEventListener("pointerup", onUp);
        sidebarList.removeEventListener("pointercancel", onUp);
      }
      sidebarList.addEventListener("pointermove", onMove);
      sidebarList.addEventListener("pointerup", onUp);
      sidebarList.addEventListener("pointercancel", onUp);
    });
  }

  refs.forEach((ref) => {
    const row = document.createElement("div");
    row.className = "bp-compare-sidebar__row";
    row.dataset.ref = ref;

    const handle = document.createElement("span");
    handle.className = "bp-compare-drag-handle";
    handle.innerHTML = "&#x2261;";
    handle.setAttribute("aria-label", "Drag to reorder");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    checkbox.className = "bp-compare-sidebar__checkbox";
    checkbox.setAttribute("aria-label", `Show ${ref} in comparison`);

    const label = document.createElement("span");
    label.className = "bp-compare-sidebar__label";
    label.textContent = ref;

    row.appendChild(handle);
    row.appendChild(checkbox);
    row.appendChild(label);
    sidebarList.appendChild(row);

    const card = document.createElement("div");
    card.className = "bp-compare-card";

    const cardTitle = document.createElement("div");
    cardTitle.className = "bp-compare-card__title";
    cardTitle.textContent = ref;
    card.appendChild(cardTitle);

    const cardBody = document.createElement("div");
    cardBody.className = "bp-compare-card__body";
    cardBody.textContent = "Loading…";
    card.appendChild(cardBody);

    content.appendChild(card);

    entries.set(ref, { ref, row, checkbox, card });

    checkbox.addEventListener("change", syncContentOrder);
    attachDragReorder(row, handle);

    resolveReferenceForCompare(ref).then((resolved) => {
      if (!entries.has(ref)) return;
      cardBody.innerHTML = "";
      if (!resolved) {
        cardBody.textContent = "Couldn't load this passage.";
        return;
      }
      // Preserve any trailing note the user added after the reference
      // (e.g. "Deuteronomy 8:3 (bread alone)") — ignored for lookup, but
      // still useful to show alongside the resolved, cleanly-formatted title.
      const core = extractReferenceCore(ref);
      const annotation = core ? ref.slice(ref.indexOf(core) + core.length).trim() : "";
      cardTitle.textContent = annotation
        ? `${resolved.title} ${annotation}`
        : resolved.title;
      resolved.verses.forEach((v) => {
        const verseEl = document.createElement("p");
        verseEl.className = "bp-compare-card__verse";
        const num = document.createElement("sup");
        num.textContent = v.n;
        verseEl.appendChild(num);
        verseEl.appendChild(document.createTextNode(` ${v.text}`));
        cardBody.appendChild(verseEl);
      });
    });
  });

  syncContentOrder();
  document.body.appendChild(overlay);
}

// Shared plumbing for the People/Places/Book modals — a simple scrollable
// card list with the same overlay/header/close/Escape/click-outside pattern
// as openCompareModal, plus a data-source credit line at the bottom.
//
// Tracks whichever instance of a given overlayClass is currently open so
// that opening a new one runs the previous instance's own closeModal() (and
// thus its onClose) instead of just yanking its DOM node below — otherwise
// switching directly from Places to People left the first modal's
// activePersonHighlightNames/activePlaceHighlightNames never cleared, since
// nothing ever called its onClose. Keyed by overlayClass (rather than one
// shared slot for all three modals) so Book — which owns no highlight state
// and has nothing to clean up — gets its own slot and can stay open
// alongside People/Places/Timeline, matching the "use both at once" intent
// described on .bp-info-overlay in style.css; People and Places still share
// a slot and remain mutually exclusive.
const _bpActiveModalCloseByClass = new Map();

function openInfoListModal(
  titleText,
  entries,
  renderCard,
  disclaimerText,
  creditText,
  actionBar,
  onClose,
  overlayClass = "bp-info-overlay",
) {
  const prevClose = _bpActiveModalCloseByClass.get(overlayClass);
  if (prevClose) {
    _bpActiveModalCloseByClass.delete(overlayClass);
    prevClose();
  }
  document.querySelectorAll(`.${overlayClass}`).forEach((el) => el.remove());

  const overlay = document.createElement("div");
  overlay.className = overlayClass;

  const modal = document.createElement("div");
  modal.className = "bp-info-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-info-modal__header";

  const title = document.createElement("h2");
  title.className = "bp-info-modal__title";
  title.textContent = titleText;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-info-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close");

  header.appendChild(title);
  header.appendChild(closeBtn);
  modal.appendChild(header);
  attachModalDrag(modal, header);

  if (actionBar) modal.appendChild(actionBar);

  const list = document.createElement("div");
  list.className = "bp-info-modal__list";
  modal.appendChild(list);

  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "bp-info-modal__empty";
    empty.textContent = "Nothing to show.";
    list.appendChild(empty);
  } else {
    entries.forEach((entry) => list.appendChild(renderCard(entry)));
  }

  if (disclaimerText) {
    const disclaimer = document.createElement("div");
    disclaimer.className = "bp-info-modal__disclaimer";
    disclaimer.textContent = disclaimerText;
    modal.appendChild(disclaimer);
  }

  const credit = document.createElement("div");
  credit.className = "bp-info-modal__credit";
  credit.textContent = creditText || `Data: ${BIBLE_METADATA_CREDIT}`;
  modal.appendChild(credit);

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
    if (_bpActiveModalCloseByClass.get(overlayClass) === closeModal) {
      _bpActiveModalCloseByClass.delete(overlayClass);
    }
    if (typeof onClose === "function") onClose();
  }
  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }
  // No click-outside-to-close: the overlay is pointer-events:none outside
  // the modal box (see .bp-info-overlay) so a click on the chapter/sidebar
  // behind it reaches its real target instead of closing this modal —
  // close via the ✕ button or Escape.
  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  document.body.appendChild(overlay);
  _bpActiveModalCloseByClass.set(overlayClass, closeModal);
}

function formatBirthDeathYear(year) {
  if (!Number.isInteger(year)) return null;
  return year < 0 ? `${-year} BC` : `${year} AD`;
}

// Toggles a card's truncated description to the full text (fetched lazily,
// once per session) and back. No-op if this entry was never truncated.
function attachReadMoreToggle(card, bodyEl, entry, kind) {
  if (!entry.truncated) return;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "bp-info-card__toggle";
  toggle.textContent = "Read more";
  let expanded = false;
  let fullText = null;
  toggle.addEventListener("click", async () => {
    if (expanded) {
      bodyEl.textContent = entry.description;
      toggle.textContent = "Read more";
      expanded = false;
      return;
    }
    if (fullText === null) {
      toggle.textContent = "Loading…";
      toggle.disabled = true;
      const fullMap = await getFullTextMap(kind);
      fullText = fullMap[entry.id] || entry.description;
      toggle.disabled = false;
    }
    bodyEl.textContent = fullText;
    toggle.textContent = "Show less";
    expanded = true;
  });
  card.appendChild(toggle);
}

// Chapter-scoped state for the People/Places "highlight in chapter text"
// buttons below. These are plain module-level Sets (rather than variables
// local to loadBibleChapter) because openPeopleModal/openPlacesModal are
// called from inside loadBibleChapter's closure but are themselves defined
// outside it, so they need a shared place to read/write from; cleared
// whenever the owning modal closes (see the onClose callbacks below) so a
// highlight never outlives the modal that started it. Matches only each
// entry's canonical `name` (never the uncurated alsoCalled aliases some
// people entries carry) to avoid over-matching ordinary chapter text.
const activePersonHighlightNames = new Set();
const activePlaceHighlightNames = new Set();

function triggerModalHighlightRerender() {
  if (typeof window._bpRerenderActiveHighlights === "function") {
    window._bpRerenderActiveHighlights();
  }
}

// People/Places names sometimes carry a disambiguating suffix the dataset
// uses to tell two same-named entries apart — e.g. "Antioch (Syria)" vs.
// "Antioch (Pisidia)", or "Enoch (son of Cain)" — which never appears
// literally in the chapter text. Highlighting the full name would therefore
// never match anything (collectNonOverlappingMatches does a plain substring
// search), so the highlight/search phrase strips a trailing "(...)" while
// the card title still shows the full disambiguated name.
function highlightNameFor(name) {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

// Small inline-SVG icons for action-bar buttons/links, following the same
// stroke-based convention as .bp-diagram-btn__icon. Kept as markup strings
// (rather than built node-by-node) so they can be spliced into a button's
// innerHTML alongside a separate label element — needed wherever the
// button's own text is re-rendered later (e.g. Highlight All/Clear All),
// since reassigning a shared textContent would otherwise wipe the icon too.
const HIGHLIGHTER_ICON_SVG =
  '<svg class="bp-icon-highlighter" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14">' +
  '<path d="M9.6 1.6 14.4 6.4 8.6 12.2 4.4 12.4 4.6 8.2 9.6 1.6Z"></path>' +
  '<path d="M4.6 8.2 8.6 12.2"></path>' +
  '<rect x="1.2" y="13.2" width="6" height="1.6" rx="0.6" style="fill:currentColor"></rect>' +
  "</svg>";
const MAP_PIN_ICON_SVG =
  '<svg class="bp-icon-map-pin" aria-hidden="true" viewBox="0 0 16 16" width="13" height="13">' +
  '<path d="M8 14.5s5-4.8 5-8.5a5 5 0 1 0-10 0c0 3.7 5 8.5 5 8.5Z"></path>' +
  '<circle cx="8" cy="6" r="1.7"></circle>' +
  "</svg>";

// Shown once per modal (in the action bar) rather than per card: the
// highlight buttons do a plain substring search of the chapter text, so a
// name that only partially overlaps chapter wording (or the parenthetical
// stripping above) can under-highlight.
function buildHighlightCaveatNote() {
  const note = document.createElement("span");
  note.className = "bp-info-modal__action-note";
  note.textContent = "Partial matches may not be highlighted.";
  return note;
}

// Small pill button added to a People/Places card, toggling that entry's
// name as a highlight in the chapter text. `syncFns` is a shared array (one
// per modal instance) that this button registers its own sync() into, and
// also calls in full after its own clicks — so it and the "Highlight All"
// button (below) always agree on state, regardless of which one a click
// came from.
function buildInfoCardHighlightBtn(name, activeNames, syncFns) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "bp-info-card__highlight-btn";
  function sync() {
    const isActive = activeNames.has(name);
    btn.classList.toggle("active", isActive);
    btn.textContent = isActive ? "Highlighted ✓" : "Highlight";
  }
  btn.addEventListener("click", () => {
    if (activeNames.has(name)) activeNames.delete(name);
    else activeNames.add(name);
    syncFns.forEach((s) => s());
    triggerModalHighlightRerender();
  });
  syncFns.push(sync);
  sync();
  return btn;
}

// Bible Explorer (bible-explorer.gospelgo.org) is a separate Gospel Go site
// built from the same Theographic People/Places dataset as this modal, keyed
// by the exact same disambiguated `name` strings (e.g. "Antioch (Syria)") —
// so the raw name, not the highlightNameFor-stripped version, is the correct
// &topic= value.
function buildBibleExplorerUrl(dataset, topicName) {
  if (!topicName) return null;
  const params = new URLSearchParams();
  params.set("dataset", dataset);
  params.set("topic", topicName);
  return `https://bible-explorer.gospelgo.org/?${params.toString()}`;
}

// A small pill link styled like buildInfoCardHighlightBtn's button, for
// per-card actions that navigate away (new tab) rather than toggle state.
function buildInfoCardActionLink(label, url) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "bp-info-card__highlight-btn bp-info-card__link-btn";
  link.textContent = label;
  return link;
}

// Modal action-bar button toggling every listed name at once: "Highlight
// All" when at least one is currently off, "Clear All" once every one of
// them is on — so there's always a one-click way back to none, whether
// "all" got there via this button or by hand-toggling each card.
function buildHighlightAllBtn(names, activeNames, syncFns) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "bp-info-modal__highlight-all-btn";
  btn.innerHTML = `${HIGHLIGHTER_ICON_SVG}<span class="bp-info-modal__highlight-all-label"></span>`;
  const label = btn.querySelector(".bp-info-modal__highlight-all-label");
  function allActive() {
    return names.length > 0 && names.every((n) => activeNames.has(n));
  }
  function sync() {
    label.textContent = allActive() ? "Clear All" : "Highlight All";
  }
  btn.addEventListener("click", () => {
    if (allActive()) {
      names.forEach((n) => activeNames.delete(n));
    } else {
      names.forEach((n) => activeNames.add(n));
    }
    syncFns.forEach((s) => s());
    triggerModalHighlightRerender();
  });
  syncFns.push(sync);
  sync();
  return btn;
}

// Display-order preference for the People/Places modals — persists for the
// rest of the session (not reset per chapter or on modal close) since it's
// a reading preference ("I always want these A–Z"), not chapter-scoped
// state like the highlight Sets above.
let peopleSortMode = "chapter"; // "chapter" | "alpha"
let placesSortMode = "chapter";

// Action-bar toggle between the chapter's natural (first-occurrence) order
// and A–Z. Phrased as a verb ("Sort A–Z" / "Sort by Chapter"), like
// buildHighlightAllBtn's Highlight All/Clear All, so it reads as the action
// a click performs rather than a label of the current state — a plain noun
// like "Alphabetical Order" reads backwards if skimmed as a status header
// instead of a button.
function buildSortOrderToggleBtn(currentMode, onToggle) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "bp-info-modal__sort-toggle-btn";
  btn.textContent = currentMode === "alpha" ? "Sort by Chapter" : "Sort A–Z";
  btn.addEventListener("click", onToggle);
  return btn;
}

function openPeopleModal(bookId, chapterNum, metadata) {
  const chapterKey = `${bookId}_${chapterNum}`;
  // Each entry is { id, verses } — verses are the specific verse numbers
  // within THIS chapter that mention the person (see build-bible-metadata.js),
  // already in first-occurrence order; alphabetical is an opt-in re-sort via
  // the action-bar toggle below.
  const chapterEntries = metadata.people.byChapter[chapterKey] || [];
  const bookLabel = bookNames[bookId] || bookId;
  const chapterOrderEntries = chapterEntries
    .map(
      ({ id, verses }) =>
        metadata.people.people[id] && {
          id,
          ...metadata.people.people[id],
          versesInChapter: verses,
        },
    )
    .filter(Boolean);
  const entries =
    peopleSortMode === "alpha"
      ? [...chapterOrderEntries].sort((a, b) => a.name.localeCompare(b.name))
      : chapterOrderEntries;

  const highlightSyncFns = [];
  let actionBar;
  if (entries.length) {
    actionBar = document.createElement("div");
    actionBar.className = "bp-info-modal__action-bar";
    actionBar.appendChild(
      buildHighlightAllBtn(
        entries.map((person) => highlightNameFor(person.name)),
        activePersonHighlightNames,
        highlightSyncFns,
      ),
    );
    actionBar.appendChild(buildHighlightCaveatNote());
    actionBar.appendChild(
      buildSortOrderToggleBtn(peopleSortMode, () => {
        peopleSortMode = peopleSortMode === "alpha" ? "chapter" : "alpha";
        openPeopleModal(bookId, chapterNum, metadata);
      }),
    );
  }

  openInfoListModal(`People in ${bookLabel} ${chapterNum}`, entries, (person) => {
    const card = document.createElement("div");
    card.className = "bp-info-card";

    const nameEl = document.createElement("div");
    nameEl.className = "bp-info-card__title";
    nameEl.textContent = person.alsoCalled
      ? `${person.name} (${person.alsoCalled
          .split(",")
          .map((s) => s.trim())
          .join(", ")})`
      : person.name;
    card.appendChild(nameEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "bp-info-card__actions";
    actionsEl.appendChild(
      buildInfoCardHighlightBtn(
        highlightNameFor(person.name),
        activePersonHighlightNames,
        highlightSyncFns,
      ),
    );
    const explorerUrl = buildBibleExplorerUrl("people", person.name);
    if (explorerUrl) {
      actionsEl.appendChild(buildInfoCardActionLink("Bible Explorer ↗", explorerUrl));
    }
    card.appendChild(actionsEl);

    const metaParts = [];
    if (person.gender) metaParts.push(person.gender);
    const birth = formatBirthDeathYear(person.birthYear);
    const death = formatBirthDeathYear(person.deathYear);
    if (birth || death) {
      metaParts.push([birth, death].filter(Boolean).join(" – "));
    }
    const verseCitation = formatVerseCitation(person.versesInChapter);
    if (verseCitation) metaParts.push(verseCitation);
    // Plain text, not a link like the Places card's version — there's
    // nowhere to send a reader for a person's full reference list yet (no
    // People equivalent of the Bible Places site), so this is just a sense
    // of scope, not a jumping-off point.
    const xrefLabel = otherChaptersLabel(person.chapterCount);
    if (xrefLabel) metaParts.push(xrefLabel);
    if (metaParts.length) {
      const metaEl = document.createElement("div");
      metaEl.className = "bp-info-card__meta";
      metaEl.textContent = metaParts.join(" · ");
      card.appendChild(metaEl);
    }

    if (person.description) {
      const bodyEl = document.createElement("div");
      bodyEl.className = "bp-info-card__body";
      bodyEl.textContent = person.description;
      card.appendChild(bodyEl);
      attachReadMoreToggle(card, bodyEl, person, "people");
    }

    return card;
  }, "Names and identifications are intended to give a general overview of Bible people — not an interpretation of Scripture.", undefined, actionBar, () => {
    activePersonHighlightNames.clear();
    triggerModalHighlightRerender();
  });
}

// The source dataset occasionally has two separate place records for the
// same real location (e.g. "Judea" and a "Judean" adjective-form entry)
// with identical name/coordinates/description — safe to merge for display,
// unlike people, where two entries sharing a name are usually genuinely
// different individuals and must never be collapsed.
function dedupePlaceEntries(entries) {
  const seen = new Map();
  const result = [];
  entries.forEach((place) => {
    const key = `${place.name}|${place.lat}|${place.lon}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, place);
      result.push(place);
    } else {
      const mergedVerses = Array.from(
        new Set([...(existing.versesInChapter || []), ...(place.versesInChapter || [])]),
      ).sort((a, b) => a - b);
      const winner = !existing.featureType && place.featureType ? place : existing;
      const merged = { ...winner, versesInChapter: mergedVerses };
      result[result.indexOf(existing)] = merged;
      seen.set(key, merged);
    }
  });
  return result;
}

// "v. 22" for a single verse, "vv. 22, 23" for more than one — mirrors the
// verse citations shown on this place's card in the companion Bible Places
// project, scoped to just the chapter currently open here.
function formatVerseCitation(verses) {
  if (!Array.isArray(verses) || !verses.length) return "";
  return verses.length === 1 ? `v. ${verses[0]}` : `vv. ${verses.join(", ")}`;
}

// chapterCount is the distinct chapters across the WHOLE Bible an entry is
// tagged in, including whichever chapter the modal itself is showing —
// subtract that one for how many OTHER chapters mention it. "across the
// Bible" is spelled out because "N other chapters" alone reads as if they're
// all still in the current book, which looks absurd once N is in the
// hundreds (e.g. Jerusalem).
function otherChaptersLabel(chapterCount) {
  const n = (chapterCount || 0) - 1;
  if (n <= 0) return "";
  return `Also in ${n} other chapter${n === 1 ? "" : "s"} across the Bible`;
}

function buildBiblePlacesMapUrl(bookId, chapterNum, placeIds) {
  if (!placeIds.length) return null;
  const params = new URLSearchParams();
  if (placeIds.length === 1) {
    params.set("place", placeIds[0]);
  } else {
    params.set("places", placeIds.join(","));
  }
  const osisBook = osisBookAbbr[bookId] || bookId;
  params.set("ref", `${osisBook}.${chapterNum}`);
  const backUrl = buildChapterUrl(bookId, chapterNum);
  if (backUrl) params.set("back", backUrl);
  return `https://bibleplaces.gospelgo.org/?${params.toString()}`;
}

function openPlacesModal(bookId, chapterNum, metadata) {
  const chapterKey = `${bookId}_${chapterNum}`;
  // Each entry is { id, verses } — verses are the specific verse numbers
  // within THIS chapter that mention the place (see build-bible-metadata.js),
  // already in first-occurrence order; alphabetical is an opt-in re-sort via
  // the action-bar toggle below.
  const chapterEntries = metadata.places.byChapter[chapterKey] || [];
  const bookLabel = bookNames[bookId] || bookId;
  const chapterOrderEntries = dedupePlaceEntries(
    chapterEntries
      .map(
        ({ id, verses }) =>
          metadata.places.places[id] && {
            id,
            ...metadata.places.places[id],
            versesInChapter: verses,
          },
      )
      .filter(Boolean),
  );
  const entries =
    placesSortMode === "alpha"
      ? [...chapterOrderEntries].sort((a, b) => a.name.localeCompare(b.name))
      : chapterOrderEntries;

  const highlightSyncFns = [];
  let actionBar;
  if (entries.length) {
    actionBar = document.createElement("div");
    actionBar.className = "bp-info-modal__action-bar";
    actionBar.appendChild(
      buildHighlightAllBtn(
        entries.map((place) => highlightNameFor(place.name)),
        activePlaceHighlightNames,
        highlightSyncFns,
      ),
    );
    actionBar.appendChild(buildHighlightCaveatNote());
    actionBar.appendChild(
      buildSortOrderToggleBtn(placesSortMode, () => {
        placesSortMode = placesSortMode === "alpha" ? "chapter" : "alpha";
        openPlacesModal(bookId, chapterNum, metadata);
      }),
    );

    const mapUrl = buildBiblePlacesMapUrl(
      bookId,
      chapterNum,
      entries.map((entry) => entry.id),
    );
    if (mapUrl) {
      const mapLink = document.createElement("a");
      mapLink.href = mapUrl;
      mapLink.target = "_blank";
      mapLink.rel = "noopener noreferrer";
      mapLink.className = "bp-info-modal__action-link";
      mapLink.innerHTML = `${MAP_PIN_ICON_SVG}<span>Show on map ↗</span>`;
      mapLink.addEventListener("click", (e) => {
        e.preventDefault();
        window.open(mapUrl, "_blank", "noopener,noreferrer");
      });
      actionBar.appendChild(mapLink);
    }
  }

  openInfoListModal(`Places in ${bookLabel} ${chapterNum}`, entries, (place) => {
    const card = document.createElement("div");
    card.className = "bp-info-card";

    const nameEl = document.createElement("div");
    nameEl.className = "bp-info-card__title";
    nameEl.textContent = place.name;
    card.appendChild(nameEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "bp-info-card__actions";
    actionsEl.appendChild(
      buildInfoCardHighlightBtn(
        highlightNameFor(place.name),
        activePlaceHighlightNames,
        highlightSyncFns,
      ),
    );
    const singleMapUrl = buildBiblePlacesMapUrl(bookId, chapterNum, [place.id]);
    if (singleMapUrl) {
      actionsEl.appendChild(buildInfoCardActionLink("Show on map ↗", singleMapUrl));
    }
    const explorerUrl = buildBibleExplorerUrl("places", place.name);
    if (explorerUrl) {
      actionsEl.appendChild(buildInfoCardActionLink("Bible Explorer ↗", explorerUrl));
    }
    card.appendChild(actionsEl);

    const metaParts = [place.featureType, formatVerseCitation(place.versesInChapter)].filter(
      Boolean,
    );
    // Linking out (rather than listing every reference here) avoids
    // overwhelming the card for a place like Jerusalem, mentioned in
    // hundreds of chapters.
    const xrefLabel = otherChaptersLabel(place.chapterCount);
    if (metaParts.length || xrefLabel) {
      const metaEl = document.createElement("div");
      metaEl.className = "bp-info-card__meta";
      metaEl.textContent = metaParts.join(" · ");
      if (xrefLabel) {
        const xrefUrl = buildBiblePlacesMapUrl(bookId, chapterNum, [place.id]);
        if (metaParts.length) metaEl.appendChild(document.createTextNode(" · "));
        const xrefLink = document.createElement("a");
        xrefLink.href = xrefUrl;
        xrefLink.target = "_blank";
        xrefLink.rel = "noopener noreferrer";
        xrefLink.className = "bp-info-card__xref-link";
        xrefLink.textContent = `${xrefLabel} ↗`;
        metaEl.appendChild(xrefLink);
      }
      card.appendChild(metaEl);
    }

    if (place.description) {
      const bodyEl = document.createElement("div");
      bodyEl.className = "bp-info-card__body";
      bodyEl.textContent = place.description;
      card.appendChild(bodyEl);
      attachReadMoreToggle(card, bodyEl, place, "places");
    }

    return card;
  }, "Place identifications are intended to give a general overview of Bible geography — not an interpretation of Scripture.", undefined, actionBar, () => {
    activePlaceHighlightNames.clear();
    triggerModalHighlightRerender();
  });
}

const BOOK_INFO_CREDIT =
  "Summary: Easton's Bible Dictionary (1897, public domain, via ccel.org)";

// Unlike Timeline/People/Places, every book has an entry — this modal is
// always reachable, so unlike the other three it isn't gated behind a
// "does this chapter have data" check.
function openBookModal(bookId, metadata) {
  const bookLabel = bookNames[bookId] || bookId;
  const info = metadata.bookInfo.books[bookId];
  const entries = info ? [{ id: bookId, ...info }] : [];

  openInfoListModal(bookLabel, entries, (book) => {
    const card = document.createElement("div");
    card.className = "bp-info-card";

    const metaEl = document.createElement("div");
    metaEl.className = "bp-info-card__meta";
    const authorsText = (book.authors || []).join(", ");
    metaEl.textContent = [
      book.dateWritten ? `Written: ${book.dateWritten}` : "",
      authorsText ? `Author: ${authorsText}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    card.appendChild(metaEl);

    if (book.description) {
      const bodyEl = document.createElement("div");
      bodyEl.className = "bp-info-card__body";
      bodyEl.textContent = book.description;
      card.appendChild(bodyEl);
      attachReadMoreToggle(card, bodyEl, book, "book");
    }

    return card;
  }, "This information is provided for big-picture context — not an interpretation of Scripture.", BOOK_INFO_CREDIT, undefined, undefined, "bp-book-overlay");
}

const BP_TIMELINE_ERA_LABELS = {
  ot: "Old Testament",
  gospels: "Christ in the Flesh and on the Earth",
  earlyChurch: "Early Church",
};
const BP_TIMELINE_ERA_ORDER = ["ot", "gospels", "earlyChurch"];

function formatTimelineEventYear(year) {
  if (!Number.isInteger(year)) return "";
  return year < 0 ? `${-year} BC` : `${year} AD`;
}

function openTimelineModal(bookId, chapterNum, metadata) {
  document
    .querySelectorAll(".bp-timeline-overlay")
    .forEach((el) => el.remove());

  const chapterKey = `${bookId}_${chapterNum}`;
  const chapterEntries = metadata.timeline.byChapter[chapterKey] || [];
  if (!chapterEntries.length) return;

  const uniqueEventsById = new Map();
  metadata.timeline.events.forEach((ev) => {
    if (!uniqueEventsById.has(ev.id)) uniqueEventsById.set(ev.id, ev);
  });

  const currentIds = new Set(chapterEntries.map((e) => e.id));
  const currentEvents = Array.from(currentIds)
    .map((id) => uniqueEventsById.get(id))
    .filter(Boolean)
    .sort((a, b) => a.sortKey - b.sortKey);
  if (!currentEvents.length) return;

  const currentEra = currentEvents[0].era;

  const eraSorted = Array.from(uniqueEventsById.values())
    .filter((e) => e.era === currentEra)
    .sort((a, b) => a.sortKey - b.sortKey);

  const currentIndexes = eraSorted
    .map((e, i) => (currentIds.has(e.id) ? i : -1))
    .filter((i) => i !== -1);
  const firstIdx = Math.min(...currentIndexes);
  const lastIdx = Math.max(...currentIndexes);

  const override = metadata.overrides[chapterKey] || {};

  // The current chapter's own events aren't necessarily contiguous in the
  // era's sortKey order — parallel Gospel accounts (Matthew/Mark/Luke/John)
  // interleave by chronology, so a chapter's events can have unrelated
  // events from OTHER books' chapters sorted in between them. Use
  // `currentEvents` directly for the highlighted middle (not an index-range
  // slice from first to last), so only genuinely-before/after neighbors —
  // never interleaved events from other chapters — surround it.
  let neighborhood;
  if (Array.isArray(override.before) || Array.isArray(override.after)) {
    const beforeEvents = (override.before || [])
      .map((id) => uniqueEventsById.get(id))
      .filter(Boolean);
    const afterEvents = (override.after || [])
      .map((id) => uniqueEventsById.get(id))
      .filter(Boolean);
    neighborhood = [...beforeEvents, ...currentEvents, ...afterEvents];
  } else if (
    Number.isInteger(override.beforeCount) ||
    Number.isInteger(override.afterCount)
  ) {
    const beforeCount = Number.isInteger(override.beforeCount)
      ? override.beforeCount
      : 3;
    const afterCount = Number.isInteger(override.afterCount)
      ? override.afterCount
      : 3;
    const before = eraSorted.slice(Math.max(0, firstIdx - beforeCount), firstIdx);
    const after = eraSorted.slice(lastIdx + 1, lastIdx + 1 + afterCount);
    neighborhood = [...before, ...currentEvents, ...after];
  } else {
    // Default: the entire era, auto-centered on the current chapter's
    // events once rendered — gives full context to explore (the other two
    // eras stay compact, curated landmark strips) rather than a narrow
    // fixed window.
    neighborhood = eraSorted;
  }

  const overlay = document.createElement("div");
  overlay.className = "bp-timeline-overlay";

  const modal = document.createElement("div");
  modal.className = "bp-timeline-modal";
  overlay.appendChild(modal);

  const header = document.createElement("div");
  header.className = "bp-timeline-modal__header";
  const bookLabel = bookNames[bookId] || bookId;
  const title = document.createElement("h2");
  title.className = "bp-timeline-modal__title";
  title.textContent = `Timeline — ${bookLabel} ${chapterNum}`;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bp-timeline-modal__close";
  closeBtn.innerHTML = "&#x2715;";
  closeBtn.setAttribute("aria-label", "Close timeline");
  header.appendChild(title);
  header.appendChild(closeBtn);
  modal.appendChild(header);
  attachModalDrag(modal, header);

  const body = document.createElement("div");
  body.className = "bp-timeline-modal__body";
  modal.appendChild(body);

  const detail = document.createElement("div");
  detail.className = "bp-timeline-detail";
  modal.appendChild(detail);

  const disclaimer = document.createElement("div");
  disclaimer.className = "bp-timeline-disclaimer";
  disclaimer.textContent =
    "Dates and event order are intended to give a general historical overview — not an interpretation of Scripture.";
  modal.appendChild(disclaimer);

  const credit = document.createElement("div");
  credit.className = "bp-timeline-credit";
  credit.textContent = `Data: ${BIBLE_METADATA_CREDIT}`;
  modal.appendChild(credit);

  function showDetail(ev, zoneEra) {
    detail.innerHTML = "";
    const t = document.createElement("div");
    t.className = "bp-timeline-detail__title";
    t.classList.toggle("bp-timeline-detail__title--current", currentIds.has(ev.id));
    t.textContent = ev.title;
    const meta = document.createElement("div");
    meta.className = "bp-timeline-detail__meta";
    const evBookLabel = bookNames[ev.book] || ev.book;
    const verseRef = Number.isInteger(ev.verseStart)
      ? `${evBookLabel} ${ev.chapter}:${ev.verseStart}${
          ev.verseEnd > ev.verseStart ? `-${ev.verseEnd}` : ""
        }`
      : "";
    // Landmark events are hand-curated into a zone regardless of their own
    // recorded era (e.g. Pentecost sits right at the gospels/earlyChurch
    // boundary in the source data) — label with the zone they're shown in,
    // not the raw field, so it never contradicts where it's displayed.
    meta.textContent = [
      formatTimelineEventYear(ev.year),
      BP_TIMELINE_ERA_LABELS[zoneEra || ev.era],
      verseRef,
    ]
      .filter(Boolean)
      .join(" · ");
    detail.appendChild(t);
    detail.appendChild(meta);
  }

  function makeMarker(ev, { highlighted, compact, zoneEra }) {
    const marker = document.createElement("button");
    marker.type = "button";
    marker.className = compact ? "bp-timeline-landmark" : "bp-timeline-marker";
    if (highlighted) marker.classList.add("bp-timeline-marker--current");
    const dot = document.createElement("span");
    dot.className = compact
      ? "bp-timeline-landmark__dot"
      : "bp-timeline-marker__dot";
    const label = document.createElement("span");
    label.className = compact
      ? "bp-timeline-landmark__label"
      : "bp-timeline-marker__label";
    label.textContent = ev.title;
    marker.appendChild(dot);
    marker.appendChild(label);
    marker.addEventListener("click", () => showDetail(ev, zoneEra));
    return marker;
  }

  // Mouse users have no native way to pan a horizontally-scrolling flex
  // row (only the scrollbar itself, or a wheel/trackpad gesture) — add
  // click-and-drag panning, plus vertical-wheel-scrolls-horizontally so a
  // plain mouse wheel works too. Touch already scrolls this natively via
  // the browser, so pointerType "touch"/"pen" are left alone entirely.
  function attachDragScroll(track) {
    let dragging = false;
    let capturing = false;
    let pointerId = null;
    let startX = 0;
    let startScrollLeft = 0;
    let moved = false;

    track.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse") return;
      if (typeof e.button === "number" && e.button !== 0) return;
      // Ignore mousedowns on the native scrollbar strip itself — letting
      // the browser drive that directly avoids fighting our own panning,
      // which is inverted from how dragging a scrollbar thumb works.
      const trackRect = track.getBoundingClientRect();
      if (e.clientY - trackRect.top > track.clientHeight) return;
      dragging = true;
      moved = false;
      capturing = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      startScrollLeft = track.scrollLeft;
    });
    track.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      // Defer pointer capture until an actual drag is confirmed — capturing
      // unconditionally on every mousedown retargets the eventual 'click'
      // to `track` instead of the marker button that was visually clicked,
      // silently breaking plain (non-drag) clicks on the cards.
      if (!moved && Math.abs(dx) > 4) {
        moved = true;
        track.setPointerCapture(pointerId);
        capturing = true;
        track.classList.add("bp-timeline-zone__track--dragging");
      }
      if (moved) track.scrollLeft = startScrollLeft - dx;
    });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      if (capturing) {
        track.releasePointerCapture(pointerId);
        capturing = false;
      }
      track.classList.remove("bp-timeline-zone__track--dragging");
      if (moved) {
        // A drag shouldn't also trigger the marker button's click — but
        // only suppress the click that fires (if any) as an immediate
        // byproduct of THIS release, not indefinitely: whether a mouseup
        // over a different element than mousedown produces a trailing
        // click varies by browser, so an unconditional `once` listener can
        // sit armed and silently eat the user's next unrelated click.
        const suppressClick = (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        track.addEventListener("click", suppressClick, { capture: true });
        setTimeout(() => {
          track.removeEventListener("click", suppressClick, true);
        }, 0);
      }
    }
    track.addEventListener("pointerup", endDrag);
    track.addEventListener("pointercancel", endDrag);

    track.addEventListener(
      "wheel",
      (e) => {
        if (e.deltaY === 0) return;
        e.preventDefault();
        track.scrollLeft += e.deltaY;
      },
      { passive: false },
    );
  }

  BP_TIMELINE_ERA_ORDER.forEach((era) => {
    const zone = document.createElement("div");
    zone.className = "bp-timeline-zone";

    const zoneHeader = document.createElement("div");
    zoneHeader.className = "bp-timeline-zone__header";
    zoneHeader.textContent = BP_TIMELINE_ERA_LABELS[era];
    zone.appendChild(zoneHeader);

    if (era === currentEra) {
      zone.classList.add("bp-timeline-zone--expanded");
      const hint = document.createElement("div");
      hint.className = "bp-timeline-zone__hint";
      hint.innerHTML =
        "This chapter's events are <strong>highlighted in gold</strong> below — drag, scroll, or use your mouse wheel to see what comes before and after.";
      zone.appendChild(hint);
      const track = document.createElement("div");
      track.className = "bp-timeline-zone__track";
      attachDragScroll(track);
      neighborhood.forEach((ev) => {
        track.appendChild(
          makeMarker(ev, {
            highlighted: currentIds.has(ev.id),
            compact: false,
            zoneEra: era,
          }),
        );
      });
      zone.appendChild(track);
    } else {
      zone.classList.add("bp-timeline-zone--compact");
      const landmarkIds = metadata.milestones[era] || [];
      landmarkIds.forEach((id) => {
        const ev = uniqueEventsById.get(id);
        if (!ev) return;
        zone.appendChild(
          makeMarker(ev, { highlighted: false, compact: true, zoneEra: era }),
        );
      });
    }

    body.appendChild(zone);
  });

  showDetail(currentEvents[0], currentEra);

  function closeModal() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  }
  function onKeydown(e) {
    if (e.key === "Escape") closeModal();
  }
  // No click-outside-to-close: the overlay is pointer-events:none outside
  // the modal box (see .bp-timeline-overlay) so a click on the
  // chapter/sidebar behind it reaches its real target instead of closing
  // this modal — close via the ✕ button or Escape.
  closeBtn.addEventListener("click", closeModal);
  document.addEventListener("keydown", onKeydown);

  document.body.appendChild(overlay);

  // Now that the modal is in the document, scroll the current era's track
  // so the current chapter's earliest event is centered — otherwise, with
  // the whole era in the track by default, the view opens on its leftmost
  // (earliest-in-era) events rather than "you are here".
  //
  // Center on just the first highlighted marker, not a span across all of
  // them: a chapter's own events aren't necessarily clustered together in
  // the full era list (parallel Gospel accounts interleave by chronology),
  // so spanning first-to-last could center on an unrelated stretch of the
  // timeline sitting between two widely-separated highlighted events.
  const firstHighlighted = body.querySelector(".bp-timeline-marker--current");
  if (firstHighlighted) {
    const expandedTrack = firstHighlighted.closest(".bp-timeline-zone__track");
    if (expandedTrack) {
      // Measure relative to the track itself, not offsetLeft — offsetLeft
      // is relative to the nearest *positioned* ancestor (here,
      // .bp-timeline-overlay, which is position:fixed), not the scroll
      // container. That happens to look right when the OT zone (always
      // leftmost) is the current era, since nothing precedes it, but is
      // wrong whenever a later zone (Christ in the Flesh, Early Church) is
      // current — its offsetLeft is inflated by the width of whatever
      // zone(s) come before it.
      const trackRect = expandedTrack.getBoundingClientRect();
      const markerRect = firstHighlighted.getBoundingClientRect();
      const markerContentLeft =
        markerRect.left - trackRect.left + expandedTrack.scrollLeft;
      const center = markerContentLeft + markerRect.width / 2;
      expandedTrack.scrollLeft = Math.max(0, center - expandedTrack.clientWidth / 2);
    }
  }
}

function positionIconTooltip(icon, tooltip) {
  const gap = 6;
  const viewportPadding = 8;
  const anchorRect = icon.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();

  const viewportTop = window.scrollY;
  const viewportBottom = window.scrollY + window.innerHeight;
  const viewportLeft = window.scrollX;
  const viewportRight = window.scrollX + window.innerWidth;

  // Default above the icon (the cursor sits on/near the icon while
  // hovering, so a tooltip below gets partly covered by the cursor);
  // flip below only when there isn't room above.
  let top = anchorRect.top + window.scrollY - tipRect.height - gap;
  let left = anchorRect.left + window.scrollX;

  const minTop = viewportTop + viewportPadding;
  const maxTop = viewportBottom - tipRect.height - viewportPadding;
  const minLeft = viewportLeft + viewportPadding;
  const maxLeft = viewportRight - tipRect.width - viewportPadding;

  if (top < minTop) {
    top = anchorRect.bottom + window.scrollY + gap;
    if (top > maxTop) {
      // Too tall to fit above or below (a long reference list): clamping
      // it vertically would lay it across the hovered button, so put it
      // beside the button instead — right, or left when right has no room.
      const host = icon.closest(".topic-btn") || icon;
      const hostRect = host.getBoundingClientRect();
      const rightOf = hostRect.right + window.scrollX + gap;
      const leftOf = hostRect.left + window.scrollX - tipRect.width - gap;
      if (rightOf <= maxLeft) left = rightOf;
      else if (leftOf >= minLeft) left = leftOf;
    }
  }

  top = Math.max(minTop, Math.min(top, maxTop));
  left = Math.max(minLeft, Math.min(left, maxLeft));

  tooltip.style.top = `${top}px`;
  tooltip.style.left = `${left}px`;
}

// Custom hover tooltip for the small outline/note icons. A native `title`
// attribute would float above everything unclipped, but these icons live
// inside the scrollable sidebars (overflow-y: auto), so a CSS-positioned
// tooltip anchored to the icon gets clipped at the sidebar edge. Appending
// to document.body (like the reference-menu popups) escapes that clipping.
function attachIconHoverTooltip(el, text) {
  if (!text) return;
  if (!window.matchMedia("(hover: hover)").matches) return;

  let tooltipEl = null;
  let showTimer = null;

  function hide() {
    clearTimeout(showTimer);
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  }

  function show() {
    hide();
    tooltipEl = document.createElement("div");
    tooltipEl.className = "bp-icon-tooltip-popover";
    // `text` is plain text, or a function that fills the tooltip itself.
    if (typeof text === "function") text(tooltipEl);
    else tooltipEl.textContent = text;
    document.body.appendChild(tooltipEl);
    positionIconTooltip(el, tooltipEl);
  }

  el.addEventListener("mouseenter", () => {
    clearTimeout(showTimer);
    showTimer = setTimeout(show, 150);
  });
  el.addEventListener("mouseleave", hide);
  el.addEventListener("focus", show);
  el.addEventListener("blur", hide);

  return hide;
}

function positionFloatingMenu(icon, menu) {
  // Mobile layout: render as a fixed bottom sheet instead of anchoring to the
  // icon (the .reference-menu--sheet CSS overrides the inline positioning).
  if (window.bpIsMobileMode && window.bpIsMobileMode()) {
    menu.classList.add("reference-menu--sheet");
    menu.style.top = "";
    menu.style.left = "";
    return;
  }
  const gap = 2;
  const viewportPadding = 8;
  const anchorRect = icon.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();

  const viewportTop = window.scrollY;
  const viewportBottom = window.scrollY + window.innerHeight;
  const viewportLeft = window.scrollX;
  const viewportRight = window.scrollX + window.innerWidth;

  // Preserve current behavior by default: open under the icon.
  let top = anchorRect.bottom + window.scrollY + gap;
  let left = anchorRect.left + window.scrollX;

  const wouldOverflowBottom =
    top + menuRect.height > viewportBottom - viewportPadding;
  if (wouldOverflowBottom) {
    top = anchorRect.top + window.scrollY - menuRect.height - gap;
  }

  // Clamp to viewport if content is still taller than available room.
  const minTop = viewportTop + viewportPadding;
  const maxTop = viewportBottom - menuRect.height - viewportPadding;
  top = Math.max(minTop, Math.min(top, maxTop));

  // A long list fits neither under nor over the icon, so the clamp above
  // lays it across the icon — which is the control that pins and closes it,
  // so it must stay clickable. Put the menu beside the icon instead: to the
  // right (the icons live in the left panel), or the left if that is where
  // the room is. Same 2px gap as the vertical case, so the pointer can still
  // cross from the icon onto a hover preview.
  const coversAnchor =
    top < anchorRect.bottom + window.scrollY &&
    top + menuRect.height > anchorRect.top + window.scrollY;
  if (coversAnchor) {
    const rightOf = anchorRect.right + window.scrollX + gap;
    const leftOf = anchorRect.left + window.scrollX - menuRect.width - gap;
    if (rightOf + menuRect.width <= viewportRight - viewportPadding) {
      left = rightOf;
    } else if (leftOf >= viewportLeft + viewportPadding) {
      left = leftOf;
    }
  }

  const minLeft = viewportLeft + viewportPadding;
  const maxLeft = viewportRight - menuRect.width - viewportPadding;
  left = Math.max(minLeft, Math.min(left, maxLeft));

  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
}

function openReferenceMenu(
  icon,
  references,
  links,
  onSelectReference,
  onClose,
  compareContext,
  menuHint,
  options,
) {
  // Same two states as openNoteMenu: a *preview* (options.preview — opened by
  // hovering the icon) is the real, fully clickable menu, with a hint in
  // place of Close, and goes away when the pointer leaves; *pinned* (a click
  // on the icon, or any open on a touch device) stays until Close, a click
  // elsewhere, or a second click on the icon. Returns a handle so the icon's
  // listeners can pin/close what they opened.
  const isPreview = !!(options && options.preview);

  const previewCache = new Map();

  function parseReferenceForPreview(reference) {
    const details = parseReferenceDetails(reference);
    if (!details || !details.bookId || !details.chapterNum) return null;
    return details;
  }

  async function resolveReferencePreview(reference) {
    const canonical = extractReferenceCore(reference);
    if (!canonical) return null;
    if (previewCache.has(canonical)) return previewCache.get(canonical);

    const details = parseReferenceForPreview(reference);
    if (!details) return null;

    const data = await getBibleData();
    const books = Array.isArray(data?.books) ? data.books : [];
    const book = books.find((b) => b.id === details.bookId);
    if (!book || !Array.isArray(book.chapters)) return null;

    const chapter = book.chapters.find((c) => c.number === details.chapterNum);
    if (!chapter || !Array.isArray(chapter.verses) || !chapter.verses.length)
      return null;

    const bookLabel = bookNames[details.bookId] || details.bookId;
    let title = `${bookLabel} ${details.chapterNum}`;
    let lines = [];

    if (Number.isInteger(details.verseStart) && details.verseStart > 0) {
      const verseEnd =
        Number.isInteger(details.verseEnd) &&
        details.verseEnd >= details.verseStart
          ? details.verseEnd
          : details.verseStart;
      title = `${bookLabel} ${details.chapterNum}:${details.verseStart}${verseEnd > details.verseStart ? `-${verseEnd}` : ""}`;

      lines = chapter.verses
        .filter((v) => {
          const n = parseInt(v?.n, 10);
          return (
            Number.isInteger(n) && n >= details.verseStart && n <= verseEnd
          );
        })
        .map((v) => `${v.n}. ${v.text}`);
    } else {
      lines = chapter.verses.slice(0, 2).map((v) => `${v.n}. ${v.text}`);
    }

    if (!lines.length) return null;

    const preview = {
      title,
      text: lines.join("\n"),
    };
    previewCache.set(canonical, preview);
    return preview;
  }

  function positionPreviewPopover(anchorEl, popoverEl) {
    const gap = 8;
    const viewportPadding = 8;
    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const viewportLeft = window.scrollX;
    const viewportRight = window.scrollX + window.innerWidth;
    const viewportTop = window.scrollY;
    const viewportBottom = window.scrollY + window.innerHeight;

    let left = anchorRect.right + window.scrollX + gap;
    let top = anchorRect.top + window.scrollY;

    if (left + popRect.width > viewportRight - viewportPadding) {
      left = anchorRect.left + window.scrollX - popRect.width - gap;
    }

    const minLeft = viewportLeft + viewportPadding;
    const maxLeft = viewportRight - popRect.width - viewportPadding;
    const minTop = viewportTop + viewportPadding;
    const maxTop = viewportBottom - popRect.height - viewportPadding;

    popoverEl.style.left = `${Math.max(minLeft, Math.min(left, maxLeft))}px`;
    popoverEl.style.top = `${Math.max(minTop, Math.min(top, maxTop))}px`;
  }

  let activePreviewAnchor = null;
  let activePreviewPopover = null;
  let previewPinned = false;
  let previewShowTimer = null;
  let previewHideTimer = null;
  let previewRequestToken = 0;

  function clearPreviewTimers() {
    if (previewShowTimer) {
      clearTimeout(previewShowTimer);
      previewShowTimer = null;
    }
    if (previewHideTimer) {
      clearTimeout(previewHideTimer);
      previewHideTimer = null;
    }
  }

  function removePreview(force = false) {
    if (previewPinned && !force) return;
    if (activePreviewPopover) {
      activePreviewPopover.remove();
      activePreviewPopover = null;
    }
    activePreviewAnchor = null;
    previewPinned = false;
  }

  function schedulePreviewHide() {
    clearPreviewTimers();
    previewHideTimer = setTimeout(() => {
      removePreview(false);
    }, 140);
  }

  function renderPreview(anchorEl, preview) {
    if (!preview || !anchorEl) return;
    if (!activePreviewPopover) {
      activePreviewPopover = document.createElement("div");
      activePreviewPopover.className = "reference-preview-popover";
      activePreviewPopover.style.position = "absolute";
      activePreviewPopover.style.zIndex = 1001;
      activePreviewPopover.style.background = "#fff";
      activePreviewPopover.style.border = "1px solid #ccc";
      activePreviewPopover.style.boxShadow = "0 2px 8px rgba(0,0,0,0.15)";
      activePreviewPopover.style.borderRadius = "6px";
      activePreviewPopover.style.padding = "8px 10px";
      activePreviewPopover.style.color = "#222";
      activePreviewPopover.style.minWidth = "260px";
      activePreviewPopover.style.maxWidth = "min(560px, 80vw)";
      activePreviewPopover.style.maxHeight = "50vh";
      activePreviewPopover.style.overflowY = "auto";
      activePreviewPopover.style.whiteSpace = "pre-wrap";
      activePreviewPopover.style.cursor = "default";

      activePreviewPopover.addEventListener("mouseenter", () => {
        clearPreviewTimers();
      });
      activePreviewPopover.addEventListener("mouseleave", () => {
        schedulePreviewHide();
      });
      activePreviewPopover.addEventListener("click", (e) => {
        e.stopPropagation();
        previewPinned = !previewPinned;
        // Pinning a verse pins the list it came from too.
        if (previewPinned) pin();
      });
      document.body.appendChild(activePreviewPopover);
    }

    const safeTitle = String(preview.title || "Reference");
    const safeText = String(preview.text || "");
    activePreviewPopover.innerHTML = "";

    const titleEl = document.createElement("div");
    titleEl.className = "reference-preview-popover__title";
    titleEl.textContent = safeTitle;

    const textEl = document.createElement("div");
    textEl.className = "reference-preview-popover__text";
    textEl.textContent = safeText;

    const helperEl = document.createElement("div");
    helperEl.className = "reference-preview-popover__helper";
    helperEl.textContent = "Hover preview. Click preview to pin/unpin.";

    activePreviewPopover.appendChild(titleEl);
    activePreviewPopover.appendChild(textEl);
    activePreviewPopover.appendChild(helperEl);
    activePreviewAnchor = anchorEl;
    positionPreviewPopover(anchorEl, activePreviewPopover);
  }

  function attachReferencePreviewBehavior(refItem, ref) {
    // Hover previews only make sense with a real hover pointer; on touch
    // devices tapping a reference navigates to it directly.
    if (!window.matchMedia("(hover: hover)").matches) return;
    if (!parseReferenceForPreview(ref)) return;

    refItem.addEventListener("mouseenter", () => {
      if (previewPinned) return;
      clearPreviewTimers();
      previewShowTimer = setTimeout(async () => {
        const token = ++previewRequestToken;
        try {
          const preview = await resolveReferencePreview(ref);
          if (token !== previewRequestToken || previewPinned) return;
          renderPreview(refItem, preview);
        } catch {
          // Keep hover behavior silent on preview failures.
        }
      }, 170);
    });

    refItem.addEventListener("mouseleave", () => {
      if (previewPinned) return;
      schedulePreviewHide();
    });
  }

  let pinned = false;
  let outsideHandler = null;

  function closeReferenceUi(runOnClose = true) {
    clearPreviewTimers();
    removePreview(true);
    menu.remove();
    if (outsideHandler) {
      document.removeEventListener("mousedown", outsideHandler);
      outsideHandler = null;
    }
    if (runOnClose && onClose) onClose();
  }

  const menu = document.createElement("div");
  menu.className = "reference-menu";
  menu.style.position = "absolute";
  menu.style.zIndex = 1000;
  menu.style.background = "#fff";
  menu.style.border = "1px solid #ccc";
  menu.style.boxShadow = "0 2px 8px rgba(0,0,0,0.15)";
  menu.style.padding = "6px 10px";
  menu.style.borderRadius = "6px";
  menu.style.minWidth = "180px";
  menu.style.maxWidth = "min(448px, 85vw)";
  menu.style.maxHeight = "70vh";
  menu.style.overflowY = "auto";
  menu.style.color = "#222";
  menu.style.cursor = "default";

  const compareCandidates = (references || []).filter(Boolean);

  // Title: the label/outline this list belongs to, with its own verses
  // dimmed beside it. Stays at the top while a long list scrolls, so a
  // reader coming back from several references still sees what they are
  // about.
  if (compareContext?.title) {
    const titleEl = document.createElement("div");
    titleEl.className = "reference-menu__title";
    titleEl.textContent = compareContext.title;
    if (compareContext.verseRef) {
      const refEl = document.createElement("span");
      refEl.className = "reference-menu__title-ref";
      refEl.textContent = compareContext.verseRef;
      titleEl.appendChild(refEl);
    }
    menu.appendChild(titleEl);
  }

  // Optional one-line explanation of what clicking a reference does here,
  // when it isn't the obvious "go to that verse" (Entire Book view).
  if (menuHint && compareCandidates.some(isComparableReference)) {
    const hintEl = document.createElement("div");
    hintEl.className = "reference-menu__hint reference-menu__hint--top";
    hintEl.textContent = menuHint;
    menu.appendChild(hintEl);
  }

  compareCandidates.forEach((ref) => {
    // A reference that resolves to a chapter is a real link to its URL, so
    // middle-click, Ctrl/Cmd/Shift+click and the right-click menu open it
    // in a new tab natively (the menu stays open, so several can be opened
    // in a row). A plain left click is still taken over below and
    // navigates in place. A reference that names no known book stays
    // a plain div.
    // Entries with no reference in them at all ("- examples", "REPENT:",
    // a bare "-") only organize the list: a small heading, or just a gap,
    // with nothing to click.
    if (!extractReferenceCore(ref)) {
      const heading = String(ref).trim().replace(/^-+\s*/, "");
      const groupEl = document.createElement("div");
      groupEl.className = heading
        ? "reference-menu-group"
        : "reference-menu-group reference-menu-group--gap";
      groupEl.textContent = heading;
      menu.appendChild(groupEl);
      return;
    }
    const refDetails = parseReferenceForPreview(ref);
    const refHref = refDetails
      ? buildChapterUrl(
          refDetails.bookId,
          refDetails.chapterNum,
          refDetails.verseStart,
          refDetails.verseEnd || refDetails.verseStart,
        )
      : null;
    const refItem = document.createElement(refHref ? "a" : "div");
    if (refHref) refItem.href = refHref;
    refItem.className = "reference-menu-item";
    refItem.textContent = ref;
    refItem.style.padding = "4px 0";
    refItem.style.cursor = "pointer";
    attachReferencePreviewBehavior(refItem, ref);
    refItem.addEventListener("click", (e) => {
      e.stopPropagation();
      if (
        refHref &&
        (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
      ) {
        return;
      }
      e.preventDefault();
      closeReferenceUi(false);
      onSelectReference(ref);
    });
    menu.appendChild(refItem);
  });

  const comparableCount = compareCandidates.filter(isComparableReference).length;

  if (comparableCount > 1) {
    menu.appendChild(document.createElement("hr"));
    const compareBtn = document.createElement("button");
    compareBtn.type = "button";
    compareBtn.className = "reference-menu-compare-btn";
    compareBtn.textContent = "Compare These References";
    compareBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeReferenceUi(true);
      openCompareModal(compareCandidates, compareContext);
    });
    menu.appendChild(compareBtn);

    const copyVersesBtn = document.createElement("button");
    copyVersesBtn.type = "button";
    copyVersesBtn.className = "reference-menu-compare-btn";
    copyVersesBtn.textContent = "Copy Verses";
    copyVersesBtn.title = "Copy Verse references with verse text";
    copyVersesBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const resolved = await resolveCompareRefsAndSources(
        compareCandidates,
        compareContext,
      );
      const ok = await copyTextToClipboard(formatVersesText(resolved));
      flashButtonText(copyVersesBtn, ok ? "Copied!" : "Copy failed");
    });
    menu.appendChild(copyVersesBtn);
  }

  (links || []).forEach((link) => {
    if (!link || !link.url || !link.label) return;
    const linkItem = document.createElement("a");
    linkItem.href = link.url;
    linkItem.target = "_blank";
    linkItem.rel = "noopener noreferrer";
    linkItem.className = "reference-menu-item reference-menu-item--external";
    linkItem.style.padding = "4px 0";
    linkItem.style.cursor = "pointer";
    linkItem.textContent = link.label;
    const arrow = document.createElement("span");
    arrow.className = "reference-menu-item--external-icon";
    arrow.textContent = " ↗";
    linkItem.appendChild(arrow);
    linkItem.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeReferenceUi(false);
      window.open(link.url, "_blank", "noopener,noreferrer");
    });
    menu.appendChild(linkItem);
  });

  const footer = document.createElement("div");
  menu.appendChild(footer);

  function pin() {
    if (pinned) return;
    pinned = true;
    document.querySelectorAll(".reference-menu").forEach((m) => {
      if (m !== menu) m.remove();
    });
    document.querySelectorAll(".reference-preview-popover").forEach((m) => {
      if (m !== activePreviewPopover) m.remove();
    });
    menu.classList.remove("reference-menu--preview", "reference-menu--links");

    const closeItem = document.createElement("div");
    closeItem.className = "reference-menu-item";
    closeItem.textContent = "Close";
    closeItem.style.padding = "4px 0";
    closeItem.style.cursor = "pointer";
    closeItem.style.color = "#0074d9";
    closeItem.addEventListener("click", (e) => {
      e.stopPropagation();
      closeReferenceUi(true);
    });
    footer.textContent = "";
    footer.appendChild(document.createElement("hr"));
    footer.appendChild(closeItem);

    if (!menu.isConnected) document.body.appendChild(menu);
    positionFloatingMenu(icon, menu);

    // The icon is left out on purpose: its own click handler toggles the
    // pinned menu closed, which a mousedown-close here would turn into a
    // close-then-reopen.
    setTimeout(() => {
      if (!menu.isConnected) return;
      outsideHandler = (e) => {
        const inVersePreview =
          activePreviewPopover && activePreviewPopover.contains(e.target);
        if (menu.contains(e.target) || icon.contains(e.target) || inVersePreview)
          return;
        closeReferenceUi(true);
      };
      document.addEventListener("mousedown", outsideHandler);
    }, 0);
  }

  if (isPreview) {
    menu.classList.add("reference-menu--preview", "reference-menu--links");
    const hint = document.createElement("div");
    hint.className = "reference-menu__hint";
    hint.textContent = "Click \u{1F4D6} to keep open";
    footer.appendChild(hint);
    document.body.appendChild(menu);
    positionFloatingMenu(icon, menu);
  } else {
    pin();
  }

  return {
    menu,
    pin,
    close: closeReferenceUi,
    isPinned: () => pinned,
    // True while the pointer is on a verse popover opened from this menu,
    // which sits outside the menu's own box.
    isBusy: () =>
      !!activePreviewPopover && activePreviewPopover.matches(":hover"),
  };
}

// The only markup a note supports: *italic* and **bold**. Everything is
// still inserted as text nodes (never innerHTML) — the marked spans are
// just wrapped in <em>/<strong> — so a note can't inject HTML. The
// asterisks must hug the words (`*even though*`), so a stray or spaced
// asterisk ("2 * 3 * 4") is left alone; no nesting, no escaping.
const NOTE_MARKUP_RE =
  /\*\*([^\s*](?:[^*]*[^\s*])?)\*\*|\*([^\s*](?:[^*]*[^\s*])?)\*/g;
function appendFormattedNoteText(parent, text) {
  const source = String(text || "");
  let last = 0;
  let match;
  NOTE_MARKUP_RE.lastIndex = 0;
  while ((match = NOTE_MARKUP_RE.exec(source))) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(source.slice(last, match.index)));
    }
    const styled = document.createElement(match[1] !== undefined ? "strong" : "em");
    styled.textContent = match[1] !== undefined ? match[1] : match[2];
    parent.appendChild(styled);
    last = match.index + match[0].length;
  }
  if (last < source.length) {
    parent.appendChild(document.createTextNode(source.slice(last)));
  }
}

// Two states, one element. A *preview* (options.preview — opened by hovering
// the note icon) carries a "Click to keep open" hint and goes away when the
// pointer leaves; *pinned* (a click on the icon or on the preview itself, or
// any open on a touch device) swaps the hint for Close and stays until Close,
// a click elsewhere, or a second click on the icon. Returns a small handle
// so the icon's own listeners can pin/close what they opened.
function openNoteMenu(icon, noteText, onClose, options) {
  const menu = document.createElement("div");
  menu.className = "reference-menu";
  menu.style.position = "absolute";
  menu.style.zIndex = 1000;
  menu.style.background = "#fff";
  menu.style.border = "1px solid #ccc";
  menu.style.boxShadow = "0 2px 8px rgba(0,0,0,0.15)";
  menu.style.padding = "6px 10px";
  menu.style.borderRadius = "6px";
  menu.style.minWidth = "220px";
  menu.style.maxWidth = "min(483px, 85vw)";
  menu.style.maxHeight = "70vh";
  menu.style.overflowY = "auto";
  menu.style.color = "#222";
  menu.style.cursor = "default";

  const noteItem = document.createElement("div");
  noteItem.className = "reference-menu-item";
  noteItem.style.cursor = "default";
  noteText.split("\n").forEach((line, i) => {
    const lineEl = document.createElement("div");
    lineEl.style.whiteSpace = "pre-wrap";
    if (i > 0) lineEl.style.marginTop = "0.5em";
    appendFormattedNoteText(lineEl, line);
    noteItem.appendChild(lineEl);
  });
  menu.appendChild(noteItem);

  const footer = document.createElement("div");
  menu.appendChild(footer);

  let pinned = false;
  let outsideHandler = null;

  function close(runOnClose) {
    menu.remove();
    if (outsideHandler) {
      document.removeEventListener("mousedown", outsideHandler);
      outsideHandler = null;
    }
    if (runOnClose && onClose) onClose();
  }

  function pin() {
    if (pinned) return;
    pinned = true;
    document.querySelectorAll(".reference-menu").forEach((m) => {
      if (m !== menu) m.remove();
    });
    menu.classList.remove("reference-menu--preview");

    const closeItem = document.createElement("div");
    closeItem.className = "reference-menu-item";
    closeItem.textContent = "Close";
    closeItem.style.padding = "4px 0";
    closeItem.style.cursor = "pointer";
    closeItem.style.color = "#0074d9";
    closeItem.addEventListener("click", (e) => {
      e.stopPropagation();
      close(true);
    });
    footer.textContent = "";
    footer.appendChild(document.createElement("hr"));
    footer.appendChild(closeItem);

    if (!menu.isConnected) document.body.appendChild(menu);
    positionFloatingMenu(icon, menu);

    // The icon is left out on purpose: its own click handler toggles the
    // pinned note closed, which a mousedown-close here would turn into a
    // close-then-reopen.
    setTimeout(() => {
      if (!menu.isConnected) return;
      outsideHandler = (e) => {
        if (menu.contains(e.target) || icon.contains(e.target)) return;
        close(false);
      };
      document.addEventListener("mousedown", outsideHandler);
    }, 0);
  }

  if (options && options.preview) {
    menu.classList.add("reference-menu--preview");
    const hint = document.createElement("div");
    hint.className = "reference-menu__hint";
    hint.textContent = "Click to keep open";
    footer.appendChild(hint);
    menu.addEventListener("click", () => pin());
    document.body.appendChild(menu);
    positionFloatingMenu(icon, menu);
  } else {
    pin();
  }

  return { menu, pin, close, isPinned: () => pinned };
}

// Reference/note icons share one small cluster on the trailing side of the
// button (rather than reference-before-text, note-after-text as in earlier
// versions) so they only cost one text-to-icons gap instead of two, and the
// icons themselves sit tighter together than that gap.
function getTopicBtnIcons(btn) {
  let wrap = btn.querySelector(":scope > .topic-btn__icons");
  if (!wrap) {
    wrap = document.createElement("span");
    wrap.className = "topic-btn__icons";
    btn.appendChild(wrap);
  }
  return wrap;
}

function decorateTopicButtonWithReferences(
  btn,
  label,
  references,
  links,
  onSelectReference,
  helperText,
  onClose,
  compareContext,
  menuHint,
) {
  links = resolveTopicLinks(links, references, compareContext);
  const hasRefs = Array.isArray(references) && references.length;
  const hasLinks = Array.isArray(links) && links.length;
  if (!hasRefs && !hasLinks) {
    btn.textContent = label;
    return;
  }

  btn.classList.add("topic-btn--with-reference");
  const linkIcon = document.createElement("span");
  linkIcon.className = "outline-link-icon";
  linkIcon.innerHTML = "&#x1F4D6;";
  const refsPart = hasRefs ? references.filter(Boolean).join("; ") : "";
  const linksPart = hasLinks ? links.map((l) => l.label).join("; ") : "";
  const tooltipCore = [refsPart, linksPart].filter(Boolean).join("; ");
  const tooltipText = helperText
    ? `${tooltipCore}\n${helperText}`
    : tooltipCore;
  linkIcon.setAttribute("aria-label", tooltipText);
  // The hover tooltip is a list, one entry per line, rather than the
  // "; "-joined string (kept above for aria-label): the reference itself
  // stands out, whatever was typed after it is dimmed, and grouping lines
  // ("- Grace", "REPENT:") read as small headings.
  const hideLinkTooltip = attachIconHoverTooltip(linkIcon, (tip) => {
    tip.classList.add("bp-icon-tooltip-popover--list");
    (hasRefs ? references : []).forEach((ref) => {
      if (typeof ref !== "string" || !ref.trim()) return;
      const text = ref.trim();
      const row = document.createElement("div");
      const core = extractReferenceCore(text);
      if (!core) {
        // A bare "-" is a spacer; "- examples" is a heading.
        const heading = text.replace(/^-+\s*/, "");
        row.className = heading
          ? "bp-ref-tip__group"
          : "bp-ref-tip__group bp-ref-tip__group--gap";
        row.textContent = heading;
      } else {
        row.className = "bp-ref-tip__row";
        const at = text.indexOf(core);
        const refEl = document.createElement("span");
        refEl.className = "bp-ref-tip__ref";
        refEl.textContent = text.slice(0, at + core.length);
        row.appendChild(refEl);
        const rest = text.slice(at + core.length).replace(/^\s*[-–—:]\s*/, "").trim();
        if (rest) {
          const noteEl = document.createElement("span");
          noteEl.className = "bp-ref-tip__note";
          noteEl.textContent = rest;
          row.appendChild(noteEl);
        }
      }
      tip.appendChild(row);
    });
    (hasLinks ? links : []).forEach((l) => {
      if (!l || !l.label) return;
      const row = document.createElement("div");
      row.className = "bp-ref-tip__row bp-ref-tip__link";
      row.textContent = `${l.label} ↗`;
      tip.appendChild(row);
    });
    if (helperText) {
      const help = document.createElement("div");
      help.className = "bp-ref-tip__help";
      help.textContent = helperText;
      tip.appendChild(help);
    }
  });
  linkIcon.style.cursor = "pointer";

  // Hovering opens the real menu as a preview (the tooltip above is only
  // reached in the phone layout on a hover-capable device), so the list a
  // reader sees can be moved onto and clicked. Mirrors the note icon.
  let current = null; // handle from openReferenceMenu
  let showTimer = null;
  let hideTimer = null;
  const isOpen = () => !!current && current.menu.isConnected;
  const clearTimers = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
  };
  const openMenu = (preview) =>
    openReferenceMenu(
      linkIcon,
      references,
      links,
      onSelectReference,
      onClose,
      compareContext,
      menuHint,
      { preview },
    );

  function hidePreview() {
    clearTimers();
    if (isOpen() && !current.isPinned()) {
      // Reading a verse popover beside the list: check again shortly.
      if (current.isBusy() && linkIcon.isConnected) {
        hideTimer = setTimeout(hidePreview, 200);
        return;
      }
      current.close(false);
    }
    document.removeEventListener("mousemove", orphanGuard);
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePreview, 200);
  }
  // A chapter re-render removes the icon without a mouseleave, which would
  // strand the preview on screen.
  function orphanGuard() {
    if (!isOpen() || current.isPinned()) {
      document.removeEventListener("mousemove", orphanGuard);
    } else if (!linkIcon.isConnected) {
      hidePreview();
    }
  }

  linkIcon.addEventListener("click", (e) => {
    e.stopPropagation();
    if (hideLinkTooltip) hideLinkTooltip();
    clearTimers();
    if (isOpen()) {
      if (current.isPinned()) {
        current.close(true);
        current = null;
      } else {
        current.pin();
      }
      return;
    }
    current = openMenu(false);
  });

  if (window.matchMedia("(hover: hover)").matches) {
    linkIcon.addEventListener("mouseenter", () => {
      // Phone layout shows the menu as a bottom sheet — too heavy for a hover.
      if (window.bpIsMobileMode && window.bpIsMobileMode()) return;
      if (hideLinkTooltip) hideLinkTooltip();
      clearTimers();
      if (isOpen()) return;
      showTimer = setTimeout(() => {
        if (!linkIcon.isConnected || isOpen()) return;
        current = openMenu(true);
        current.menu.addEventListener("mouseenter", () =>
          clearTimeout(hideTimer),
        );
        current.menu.addEventListener("mouseleave", () => {
          if (isOpen() && !current.isPinned()) scheduleHide();
        });
        document.addEventListener("mousemove", orphanGuard);
      }, 150);
    });
    linkIcon.addEventListener("mouseleave", () => {
      clearTimeout(showTimer);
      if (isOpen() && !current.isPinned()) scheduleHide();
    });
  }

  btn.appendChild(document.createTextNode(label));
  getTopicBtnIcons(btn).appendChild(linkIcon);
}

function decorateTopicButtonWithNote(btn, noteText, helperText, onClose) {
  let normalizedNote = "";
  if (typeof noteText === "string") {
    normalizedNote = noteText.trim();
  } else if (Array.isArray(noteText)) {
    normalizedNote = noteText
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean)
      .join("\n");
  }
  if (!normalizedNote) return;

  btn.classList.add("topic-btn--with-reference");
  const noteIcon = document.createElement("span");
  noteIcon.className = "outline-link-icon note-link-icon";
  noteIcon.innerHTML = "&#x1F4DD;";
  const noteTooltipText = helperText || "Show note";
  noteIcon.setAttribute("aria-label", noteTooltipText);
  // Only reached in the phone layout on a hover-capable device; everywhere
  // else with a hover pointer the note preview below takes its place.
  const hideNoteTooltip = attachIconHoverTooltip(noteIcon, noteTooltipText);
  noteIcon.style.cursor = "pointer";

  let current = null; // handle from openNoteMenu
  let showTimer = null;
  let hideTimer = null;
  const isOpen = () => !!current && current.menu.isConnected;
  const clearTimers = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
  };

  function hidePreview() {
    clearTimers();
    document.removeEventListener("mousemove", orphanGuard);
    if (isOpen() && !current.isPinned()) current.close(false);
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePreview, 200);
  }
  // A chapter re-render removes the icon without a mouseleave, which would
  // strand the preview on screen.
  function orphanGuard() {
    if (!isOpen() || current.isPinned()) {
      document.removeEventListener("mousemove", orphanGuard);
    } else if (!noteIcon.isConnected) {
      hidePreview();
    }
  }

  noteIcon.addEventListener("click", (e) => {
    e.stopPropagation();
    if (hideNoteTooltip) hideNoteTooltip();
    clearTimers();
    if (isOpen()) {
      if (current.isPinned()) {
        current.close(false);
        current = null;
      } else {
        current.pin();
      }
      return;
    }
    current = openNoteMenu(noteIcon, normalizedNote, onClose);
  });

  if (window.matchMedia("(hover: hover)").matches) {
    noteIcon.addEventListener("mouseenter", () => {
      // Phone layout shows notes as a bottom sheet — too heavy for a hover.
      if (window.bpIsMobileMode && window.bpIsMobileMode()) return;
      if (hideNoteTooltip) hideNoteTooltip();
      clearTimers();
      if (isOpen()) return;
      showTimer = setTimeout(() => {
        if (!noteIcon.isConnected || isOpen()) return;
        current = openNoteMenu(noteIcon, normalizedNote, onClose, {
          preview: true,
        });
        // Moving onto the preview keeps it up, so it can be clicked to pin.
        current.menu.addEventListener("mouseenter", () =>
          clearTimeout(hideTimer),
        );
        current.menu.addEventListener("mouseleave", () => {
          if (isOpen() && !current.isPinned()) scheduleHide();
        });
        document.addEventListener("mousemove", orphanGuard);
      }, 150);
    });
    noteIcon.addEventListener("mouseleave", () => {
      clearTimeout(showTimer);
      if (isOpen() && !current.isPinned()) scheduleHide();
    });
  }

  getTopicBtnIcons(btn).appendChild(noteIcon);
}

// ctx: { action:'correct'|'add', scope:'chapter'|'bookwide', bookId,
//        chapterNum, entryKind:'label'|'highlight', entry, entryIndex }
// Hidden by default, revealed on hover/focus of the whole button (see
// .suggest-link-icon in css/style.css) so it doesn't visually compete with
// the 📖/📝 icons that already exist on busy buttons.
// Optional `color` on a label/highlight entry (chapter-level or book-wide):
// tints that sidebar button's text and gives it a left edge, so a few
// entries can be set apart from the rest or tied to each other (same color
// = these belong together). Button appearance only — verse highlighting is
// untouched. Same four tag names as diagram nodes, but lighter values
// (--topic-color-* in css/style.css), since here the color is text on a dark
// button rather than a node fill. An unrecognized string is used as a raw
// CSS color, same escape hatch as DIAGRAM_NODE_COLORS.
const TOPIC_TAG_COLORS = {
  blue: "var(--topic-color-blue, #8fb4ff)",
  purple: "var(--topic-color-purple, #c3a6f0)",
  teal: "var(--topic-color-teal, #6fd0b8)",
  amber: "var(--topic-color-amber, #f0a35e)",
};

// Adds a sidebar button to its bar, honoring the entry's optional
// `"level": 2` (a sub-entry of the button before it). A run of level-2
// entries of one kind shares a .topic-subgroup wrapper, so every wrapped row
// is indented, not just the first button (the bars are wrapping flex rows).
// Stateless on purpose: it looks at the bar's last child, so anything else
// appended to the bar in between simply ends the run.
function appendTopicButton(bar, btn, entry) {
  if (!bar || !btn) return;
  if (!entry || !(Number(entry.level) >= 2)) {
    bar.appendChild(btn);
    return;
  }
  const kind = btn.classList.contains("topic-outline-btn")
    ? "outline"
    : "notes";
  let group = bar.lastElementChild;
  if (
    !group ||
    !group.classList.contains("topic-subgroup") ||
    group.dataset.kind !== kind
  ) {
    group = document.createElement("div");
    group.className = "topic-subgroup";
    group.dataset.kind = kind;
    bar.appendChild(group);
  }
  group.appendChild(btn);
}

function applyTopicButtonColor(btn, color) {
  const key = typeof color === "string" ? color.trim() : "";
  if (!btn || !key) return;
  // "glory" is not a grouping color: it is the one set-apart treatment for a
  // passage that shows the glory of Jesus — an ember glow with a slow
  // flicker, styled entirely by .topic-btn[data-color="glory"] in style.css.
  if (key.toLowerCase() === "glory") {
    btn.dataset.color = "glory";
    return;
  }
  btn.dataset.color = key;
  btn.style.setProperty(
    "--topic-tag",
    TOPIC_TAG_COLORS[key.toLowerCase()] || key,
  );
}

function decorateTopicButtonWithSuggest(btn, ctx) {
  btn.classList.add("topic-btn--with-reference");
  const icon = document.createElement("span");
  icon.className = "outline-link-icon suggest-link-icon";
  icon.innerHTML = "&#x270F;&#xFE0F;";
  const tooltipText = "Suggest a correction";
  icon.setAttribute("aria-label", tooltipText);
  const hideTooltip = attachIconHoverTooltip(icon, tooltipText);
  icon.style.cursor = "pointer";
  icon.addEventListener("click", (e) => {
    e.stopPropagation();
    if (hideTooltip) hideTooltip();
    openSuggestModal(ctx);
  });
  btn.appendChild(icon);
}

function buildVerseTextCache(verseElements) {
  const cache = new Map();
  (Array.isArray(verseElements) ? verseElements : []).forEach((el) => {
    const raw = el.getAttribute("data-original");
    if (raw === null) return;
    const text = decodeURIComponent(raw);
    cache.set(el, { text, lower: text.toLowerCase() });
  });
  return cache;
}

function resetVerseTextFromCache(verseTextCache) {
  verseTextCache.forEach((entry, el) => {
    el.innerHTML = entry.text;
  });
}

// An apostrophe is deliberately NOT a word character: that is what lets a
// whole-word "god" or "David" light up inside "God’s" / "David’s".
const WORD_CHAR_RE = /[a-z0-9]/i;

// bible.json uses only curly apostrophes and keyboards type straight ones,
// so both sides are folded to straight before matching (one char for one
// char, so match offsets still index the original text).
const CURLY_APOSTROPHE_RE = /[‘’]/g;

function collectNonOverlappingMatches(rawLowerText, phraseEntries) {
  const matches = [];
  const lowerText = rawLowerText.replace(CURLY_APOSTROPHE_RE, "'");
  phraseEntries.forEach((pe) => {
    const phrase = (pe.phrase || "").toLowerCase().replace(CURLY_APOSTROPHE_RE, "'");
    if (!phrase) return;
    let fromIdx = 0;
    while (true) {
      const idx = lowerText.indexOf(phrase, fromIdx);
      if (idx === -1) break;
      fromIdx = idx + 1;
      // Single-word Top Words buttons opt into word-boundary matching so
      // e.g. "men" doesn't also light up inside "judgment"/"requirements" —
      // other highlight sources (curated highlight/search phrases) keep the
      // existing plain-substring behavior documented in CLAUDE.md.
      if (pe.wholeWord) {
        const before = idx > 0 ? lowerText[idx - 1] : "";
        const after = lowerText[idx + phrase.length] || "";
        // A side is only checked when the phrase itself ends in a word
        // character there — so the footer's "’s" button (phrase "'s") may
        // follow a letter, but still must not run on into another one.
        if (
          (WORD_CHAR_RE.test(phrase[0]) && WORD_CHAR_RE.test(before)) ||
          (WORD_CHAR_RE.test(phrase[phrase.length - 1]) && WORD_CHAR_RE.test(after))
        ) {
          continue;
        }
      }
      matches.push({
        start: idx,
        end: idx + phrase.length,
        len: phrase.length,
        className: pe.className,
      });
    }
    // A leading or trailing space in a phrase is the "whole word on this
    // side" trick (" sing" so "blessing" stays dark). The start and end of
    // a verse are word edges too, with no space there to match — so
    // " children" also takes "Children, obey…" at the head of a verse.
    if (/^\s/.test(phrase)) {
      const head = phrase.replace(/^\s+/, "");
      if (head && lowerText.startsWith(head)) {
        matches.push({ start: 0, end: head.length, len: head.length, className: pe.className });
      }
    }
    if (/\s$/.test(phrase)) {
      const tail = phrase.replace(/\s+$/, "");
      if (tail && lowerText.endsWith(tail)) {
        matches.push({
          start: lowerText.length - tail.length,
          end: lowerText.length,
          len: tail.length,
          className: pe.className,
        });
      }
    }
  });
  matches.sort((a, b) => a.start - b.start || b.len - a.len);

  // Overlaps between two DIFFERENT-class matches are split into up to 3
  // segments (leading non-overlap, shared overlap, trailing non-overlap)
  // rather than one match winning and the other being dropped outright —
  // the leading/trailing pieces keep their own class/color, and the shared
  // middle piece carries both classes so the "<classA>.<classB>" CSS rule
  // can render it as a blend. Overlaps between two matches of the SAME
  // class just extend the existing span (no blend needed, same color).
  //
  // Done as a sweep over every match boundary, so any number of matches may
  // overlap at one spot (an emphasis phrase + a top word inside it + a typed
  // phrase on that same word). The result is always sorted and
  // non-overlapping, which renderHighlightedHtml() depends on: it splices
  // tags in by offset, and overlapping segments made it cut through a tag
  // it had just inserted, leaving raw HTML in the verse.
  if (matches.length < 2) return matches;
  const bounds = Array.from(
    new Set(matches.flatMap((m) => [m.start, m.end])),
  ).sort((a, b) => a - b);
  const merged = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i];
    const end = bounds[i + 1];
    const classes = [];
    matches.forEach((m) => {
      if (m.start <= start && m.end >= end && !classes.includes(m.className)) {
        classes.push(m.className);
      }
    });
    if (!classes.length) continue;
    const className = classes.join(" ");
    const prev = merged[merged.length - 1];
    if (prev && prev.end === start && prev.className === className) {
      prev.end = end;
    } else {
      merged.push({ start, end, className });
    }
  }
  return merged;
}

function renderHighlightedHtml(text, matches) {
  if (!matches.length) return text;
  let out = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    const cls = m.className || "search-highlight";
    out =
      out.slice(0, m.start) +
      `<span class="${cls}">` +
      out.slice(m.start, m.end) +
      "</span>" +
      out.slice(m.end);
  }
  return out;
}

function applyPhraseHighlightsFromCache(verseTextCache, phraseEntries) {
  const normalized = normalizePhraseEntries(phraseEntries);
  if (!normalized.length) {
    resetVerseTextFromCache(verseTextCache);
    return;
  }
  try {
    verseTextCache.forEach((entry, el) => {
      const verseKey = el.getAttribute("data-verse-key");
      const scoped = normalized.filter(
        (pe) => pe.scopeVerseKeys === null || (verseKey && pe.scopeVerseKeys.has(verseKey)),
      );
      if (!scoped.length) {
        el.innerHTML = entry.text;
        return;
      }
      const matches = collectNonOverlappingMatches(entry.lower, scoped);
      el.innerHTML = renderHighlightedHtml(entry.text, matches);
    });
  } catch (e) {
    console.error("[BiblePeruser] phrase highlight apply failed:", e);
  }
}

function clearBoundListener(el, eventName, propName) {
  if (!el || !el[propName]) return;
  el.removeEventListener(eventName, el[propName]);
  el[propName] = null;
}

function bindSingleListener(el, eventName, propName, handler) {
  if (!el) return;
  clearBoundListener(el, eventName, propName);
  el[propName] = handler;
  el.addEventListener(eventName, handler);
}

// Formats a verse range as the `verse=` URL param value ("2" or "2-5"), or
// null when there's no valid start verse.
function formatVerseParam(verseStart, verseEnd) {
  if (!Number.isInteger(verseStart) || verseStart < 1) return null;
  return Number.isInteger(verseEnd) && verseEnd > verseStart
    ? `${verseStart}-${verseEnd}`
    : String(verseStart);
}

// Pushes the history entry for a chapter (and optional verse range): the URL
// plus the state object the popstate handler in js/app.js reads.
function pushChapterHistory(bookId, chapterNum, verse) {
  if (!window.history || !window.history.pushState) return;
  const verseParam = verse
    ? formatVerseParam(verse.verseStart, verse.verseEnd)
    : null;
  const state = {
    bookId,
    chapterNum,
    verseStart: verseParam ? verse.verseStart : null,
    verseEnd: verseParam ? verse.verseEnd || null : null,
  };
  window.history.pushState(
    state,
    "",
    `?book=${bookId}&chapter=${chapterNum}${verseParam ? `&verse=${verseParam}` : ""}`,
  );
}

// Follows a reference — { bookId, chapterNum, verseStart?, verseEnd? } — from
// a cross-reference or a diagram node. When it points into the chapter that
// is already showing, the chapter is NOT re-rendered: only the URL and the
// highlight change. Re-rendering there is wasted work and visibly restarts
// anything that animates on load (the "glory" label's burn), pulling the eye
// away from the verse that was just asked for. Any other target loads its
// chapter and highlights once that has rendered.
function followVerseTarget(target) {
  if (!target || !target.bookId || !target.chapterNum) return;
  const verse = target.verseStart ? target : null;
  const alreadyShowing =
    verse &&
    window._currentViewMode === "chapter" &&
    window._currentBookId === target.bookId &&
    window._currentChapterNum === target.chapterNum &&
    !!document.querySelector(".bp-main .verse-text[data-verse]");
  if (alreadyShowing) {
    const verseParam = formatVerseParam(target.verseStart, target.verseEnd);
    const current = new URLSearchParams(window.location.search);
    // The same verse again adds no history entry.
    if (
      current.get("book") !== target.bookId ||
      current.get("chapter") !== String(target.chapterNum) ||
      current.get("verse") !== verseParam
    ) {
      pushChapterHistory(target.bookId, target.chapterNum, verse);
    }
    autoHighlightVerseRange(
      target.chapterNum,
      target.verseStart,
      target.verseEnd,
    );
    return;
  }
  loadBibleChapter(target.bookId, target.chapterNum, true, verse);
  if (verse) {
    setTimeout(() => {
      autoHighlightVerseRange(
        target.chapterNum,
        target.verseStart,
        target.verseEnd,
      );
    }, 500);
  }
}

// `verse` is an optional { verseStart, verseEnd } for navigations that will
// highlight a verse range (jump box, cross-reference, deep link). It's written
// into the pushed URL and history state so reload/back/forward and Copy Link
// reproduce the highlight. Plain chapter navigation passes nothing, which
// drops any earlier verse from the URL.
async function loadBibleChapter(
  bookId = "MAT",
  chapterNum = 1,
  pushState = true,
  verse = null,
) {
  setBpViewMode("chapter");
  window._currentBookId = bookId;
  window._currentChapterNum = chapterNum;
  // Safety net: normally cleared when the People/Places modal that set them
  // closes, but a chapter navigation that bypasses that close path (direct
  // URL change, etc.) shouldn't carry stray highlights into the new chapter.
  activePersonHighlightNames.clear();
  activePlaceHighlightNames.clear();
  // Push state for browser navigation only if not handling popstate
  // Update book scrollbar selection
  if (window.updateBookScrollbar) window.updateBookScrollbar(bookId);
  if (pushState) pushChapterHistory(bookId, chapterNum, verse);
  const main = document.querySelector(".bp-main");
  const aside = document.querySelector(".bp-sidebar--right");
  if (!main) return;
  main.innerHTML = '<div class="loading">Loading...</div>';
  try {
    const data = await getBibleData();
    const book = data.books.find((b) => b.id === bookId);
    if (!book) {
      main.innerHTML = `<div class="error">Book not found.</div>`;
      if (aside) {
        const _sb = aside.querySelector(".bp-sidebar__scroll-body");
        if (_sb) _sb.innerHTML = "";
        else aside.textContent = "";
      }
      return;
    }
    const chapter = book.chapters.find((c) => c.number === chapterNum);
    if (!chapter) {
      main.innerHTML = `<div class="error">Chapter not found.</div>`;
      if (aside) {
        const _sb = aside.querySelector(".bp-sidebar__scroll-body");
        if (_sb) _sb.innerHTML = "";
        else aside.textContent = "";
      }
      return;
    }
    // Book name mapping from app.js
    let bookName = bookNames[bookId] || bookId;
    // Chapter-position indicator in the header's left cell (visual only, not
    // interactive): "4 of 28" plus a thin track divided into one slot per
    // chapter, with a marker sitting in the current chapter's slot. A marker
    // (rather than a 0→N fill) so that landing mid-book doesn't read as "read
    // everything up to here". Slots are real flex children (a CSS gradient
    // divider at fractional-pixel positions antialiases unevenly), and the 1px
    // divider gap is only shown when slots are wide enough to read as slots
    // (Psalms' 150 slots on a 10em track would just alias into mush).
    // Sits on the same row as the font slider so it costs no vertical space.
    // Hidden on phone widths, where the "of N" moves into the title instead.
    // Single-chapter books (Obadiah, Philemon, 2–3 John, Jude) still get it,
    // as "1 of 1" with one full-width slot, so the header cell isn't empty.
    const chapterCount =
      Number.isInteger(book.chapterCount) && book.chapterCount > 0
        ? book.chapterCount
        : Array.isArray(book.chapters)
          ? book.chapters.length
          : 0;
    const chapterPosTrackClass =
      chapterCount <= 50
        ? "bp-chapter-pos__track bp-chapter-pos__track--ticks"
        : "bp-chapter-pos__track";
    let chapterPosSlots = "";
    for (let i = 1; i <= chapterCount; i++) {
      chapterPosSlots +=
        i === chapterNum
          ? '<span class="bp-chapter-pos__slot is-current"></span>'
          : '<span class="bp-chapter-pos__slot"></span>';
    }
    const chapterPosMarkup =
      chapterCount > 0
        ? `<div class="bp-chapter-pos" role="img" aria-label="Chapter ${chapterNum} of ${chapterCount}" title="Chapter ${chapterNum} of ${chapterCount}">
        <span class="bp-chapter-pos__label">${chapterNum} of ${chapterCount}</span>
        <span class="${chapterPosTrackClass}">${chapterPosSlots}</span>
      </div>`
        : "";
    const chapterOfMarkup =
      chapterCount > 0
        ? `<span class="bp-chapter-header__of"> of ${chapterCount}</span>`
        : "";
    // Tab title / history entries name the passage ("Matthew 5 — Bible
    // Peruser") instead of every entry reading the same.
    document.title = `${bookName} ${chapterNum} — Bible Peruser`;
    let html = `<div class="bp-chapter-header">
      <div class="bp-diagram-controls">${rsvpButtonMarkup()}${diagramButtonMarkup()}${chapterPosMarkup}</div>
      <h2>${bookName} ${chapterNum}${chapterOfMarkup}</h2>
      <div class="bp-font-controls">
        <span class="bp-font-label-sm" aria-hidden="true">A</span>
        <input type="range" class="bp-font-slider" id="bp-font-slider"
               min="1.0" max="2.0" step="0.1" value="1.0"
               aria-label="Font size">
        <span class="bp-font-label-lg" aria-hidden="true">A</span>
        <button class="bp-font-reset" id="bp-font-reset" title="Reset font size">&#8634;</button>
      </div>
    </div>`;
    // Determine column and font layout
    let columnClass = "";
    let fontClass = "";
    let charCount = 0;
    for (const verse of chapter.verses) {
      charCount += verse.text.length;
    }
    if (window.innerWidth >= 3000) {
      if (charCount <= 2000) columnClass = "center-1";
      else if (charCount <= 3500) columnClass = "center-2";
      else if (charCount <= 6500) columnClass = "center-3";
      else if (charCount <= 12000) columnClass = "center-4";
      else {
        columnClass = "hd-center-4";
        fontClass = "font-4k-psalms-119";
      }
    }
    if (window.innerWidth >= 900 && window.innerWidth < 3000) {
      if (charCount > 12000) {
        columnClass = "hd-center-3-psalms-119";
        fontClass = "font-psalms-119";
      } else if (charCount > 5600) {
        columnClass = "hd-center-3";
        fontClass = "font-msmall";
      } else if (charCount > 4200) {
        columnClass = "hd-center-3";
        fontClass = "font-xsmall";
      } else if (charCount > 2700) {
        columnClass = "hd-center-3";
        fontClass = "font-small";
      } else {
        columnClass = "hd-center-2";
        fontClass = fontClass || "font-small";
      }
    }
    html += `<div class="bible-chapter${columnClass ? " " + columnClass : ""}${fontClass ? " " + fontClass : ""}">`;
    window._chapterWords = [];
    window._chapterPossessives = 0;
    for (const verse of chapter.verses) {
      // Store original verse text in a data attribute for safe re-highlighting
      html += `<span class="verse-num" data-verse="${verse.n}" data-verse-key="${chapterNum}:${verse.n}">${verse.n}</span> <span class="verse-text" data-verse="${verse.n}" data-verse-key="${chapterNum}:${verse.n}" data-original="${encodeURIComponent(verse.text)}">${verse.text}</span><br>`;
      // Collect words for frequency analysis. The text's apostrophes are all
      // curly; they are kept inside a word so "don’t" stays one word, and a
      // trailing ’s is taken off — "God’s" counts as "god" — and tallied
      // separately for the footer's ’s button.
      verse.text.split(/[^A-Za-z'‘’]+/).forEach((raw) => {
        let w = raw.replace(/[‘’]/g, "'").replace(/^'+|'+$/g, "");
        if (/'s$/i.test(w)) {
          window._chapterPossessives++;
          w = w.slice(0, -2);
        }
        if (w) window._chapterWords.push(w);
      });
    }
    html += "</div>";
    main.innerHTML = html;
    wireRsvpButton();
    snapChapterPosTrack();
    if (!_chapterPosResizeHooked) {
      _chapterPosResizeHooked = true;
      window.addEventListener("resize", snapChapterPosTrack);
    }

    // Wire font-size slider
    (function () {
      const scale = 1.0;
      localStorage.setItem("bpFontScale", "1.0");
      document.documentElement.style.setProperty("--bp-font-scale", scale);
      const slider = document.getElementById("bp-font-slider");
      const reset = document.getElementById("bp-font-reset");
      if (slider) {
        slider.addEventListener("input", () => {
          const v = parseFloat(slider.value);
          document.documentElement.style.setProperty("--bp-font-scale", v);
          localStorage.setItem("bpFontScale", v);
        });
      }
      if (reset) {
        reset.addEventListener("click", () => {
          slider.value = "1.0";
          document.documentElement.style.setProperty("--bp-font-scale", 1.0);
          localStorage.setItem("bpFontScale", "1.0");
        });
      }
    })();

    let chapterVerseTextCache;
    // Set once collectActivePhrases()/rerenderActiveHighlights() are defined
    // below (inside the tryFetchTopicFile callback) — exposed here so the
    // Top Words footer buttons, which render outside that callback, can
    // trigger the same highlight re-render without duplicating its logic.
    let rerenderActiveHighlightsRef = null;
    try {
      chapterVerseTextCache = buildVerseTextCache(
        Array.from(document.querySelectorAll(".verse-text[data-original]")),
      );
    } catch (e) {
      console.error("[BiblePeruser] verse cache build failed:", e);
      chapterVerseTextCache = new Map();
    }

    // Load topics for current book/chapter
    let topicBar = document.getElementById("chapter-topic-bar");
    if (!topicBar) {
      const nav = document.querySelector(".bp-sidebar--left");
      if (nav) {
        topicBar = document.createElement("div");
        topicBar.id = "chapter-topic-bar";
        topicBar.style.display = "flex";
        topicBar.style.flexWrap = "wrap";
        topicBar.style.gap = "6px";
        topicBar.style.margin = "12px 0";
        nav.insertBefore(topicBar, nav.children[1] || null);
      }
    }
    if (topicBar) topicBar.innerHTML = "";
    // Try to load topics for the current book, using new predictable filename: NNN_BOOKID_BSB.json
    const topicFile = getTopicFilename(bookId);
    const topicFileCandidates = topicFile ? [topicFile] : [];

    // Clear right sidebar scroll body only (keep sticky controls intact)
    const aside = document.querySelector(".bp-sidebar--right");
    if (aside) {
      const _sb = aside.querySelector(".bp-sidebar__scroll-body");
      if (_sb) _sb.innerHTML = "";
      else aside.innerHTML = "";
    }

    function tryFetchTopicFile(files, cb) {
      if (!files.length) return cb(null);
      fetch(files[0])
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((data) => cb(data))
        .catch(() => tryFetchTopicFile(files.slice(1), cb));
    }

    tryFetchTopicFile(topicFileCandidates, (topics) => {
      if (!topics) return;
      wireDiagramButton(
        topics.chapterDiagrams && topics.chapterDiagrams[chapterNum],
        bookId,
      );
      let chapterTopics = topics.chapterTopics[chapterNum];
      let meta = null;
      // Support both new (object with meta/topics) and old (array) formats
      if (
        chapterTopics &&
        chapterTopics.meta &&
        Array.isArray(chapterTopics.topics)
      ) {
        meta = chapterTopics.meta;
        chapterTopics = chapterTopics.topics;
      } else if (!Array.isArray(chapterTopics)) {
        chapterTopics = [];
      }
      // --- Display chapter meta in legend/footer ---
      const legendElem = document.querySelector(".bp-footer__legend");
      if (legendElem && meta) {
        // Display all key-value pairs in meta
        let legendStr = "";
        const metaKeys = Object.keys(meta);
        metaKeys.forEach((key, idx) => {
          if (idx > 0) legendStr += " | ";
          legendStr += `<b>${key}:</b> ${meta[key]}`;
        });
        legendElem.innerHTML = legendStr;
      } else if (legendElem) {
        legendElem.innerHTML = "";
      }
      // Create highlight buttons in right sidebar (clear scroll body only)
      const aside = document.querySelector(".bp-sidebar--right");
      if (aside) {
        const _sb = aside.querySelector(".bp-sidebar__scroll-body");
        if (_sb) _sb.innerHTML = "";
        else aside.innerHTML = "";
      }
      // Re-insert sticky highlight toggle bar if function exists
      if (window.renderStickyHighlightToggle) {
        window.renderStickyHighlightToggle(aside);
      }

      // Typed highlight fields — see buildTypedHighlightFields().
      let typedHighlights = null;
      if (aside) {
        aside
          .querySelectorAll(
            ".bp-hl-field, .bp-study-notes-hint, .bp-outline-hint",
          )
          .forEach((el) => el.remove());

        const stickyControls = aside.querySelector(
          ".bp-sidebar-sticky-controls",
        );
        const insertField = (field) => {
          if (stickyControls) {
            stickyControls.appendChild(field);
          } else {
            aside.insertBefore(field, aside.firstChild);
          }
        };

        typedHighlights = buildTypedHighlightFields({
          isBook: false,
          insert: insertField,
          getCache: () => chapterVerseTextCache,
          onChange: () => {
            if (rerenderActiveHighlightsRef) rerenderActiveHighlightsRef();
          },
        });

        // Outline hint only ever shows on the left panel (topicBar) —
        // outline buttons never render on the right. Notes hint shows on
        // both, since study notes span both the left "label" buttons and
        // the right "highlight" buttons.
        const { notesHint } = buildOffToggleHints(false);
        insertField(notesHint);
      }

      let highlightBar = document.getElementById("chapter-highlight-bar");
      if (!highlightBar && aside) {
        highlightBar = document.createElement("div");
        highlightBar.id = "chapter-highlight-bar";
        highlightBar.style.display = "flex";
        highlightBar.style.flexWrap = "wrap";
        highlightBar.style.gap = "6px";
        highlightBar.style.margin = "12px 0";
        (aside.querySelector(".bp-sidebar__scroll-body") || aside).appendChild(
          highlightBar,
        );
      }
      if (highlightBar) highlightBar.innerHTML = "";

      function openChapterTopicReference(reference) {
        const details = parseReferenceDetails(reference);
        if (!details || !details.bookId || !details.chapterNum) return;
        followVerseTarget(details);
      }

      function pinTopicButton(btn) {
        btn.classList.add("pinned");
      }

      // LEFT: label and outline buttons (with highlight logic)
      chapterTopics.forEach((topic, topicIdx) => {
        let btn = null;
        let type = null;
        if (topic.label) {
          btn = document.createElement("button");
          btn.className = "topic-btn topic-label-btn";
          decorateTopicButtonWithReferences(
            btn,
            topic.label,
            topic.references,
            topic.links,
            openChapterTopicReference,
            "Click for more",
            undefined,
            {
              title: topic.label,
              verseRef: formatChapterVerseLabel(bookId, chapterNum, topic.verses),
              sourcePassages: buildChapterSourcePassages(bookId, chapterNum, topic.verses),
            },
          );
          decorateTopicButtonWithNote(btn, topic.note, "Show note");
          decorateTopicButtonWithSuggest(btn, {
            action: "correct",
            scope: "chapter",
            bookId,
            chapterNum,
            entryKind: "label",
            entry: topic,
            entryIndex: topicIdx,
          });
          applyTopicButtonColor(btn, topic.color);
          const emphasisPhrases = normalizePhraseList(topic.emphasis);
          // emphasis2: a second, contrasting color for the same label.
          const emphasis2Phrases = normalizePhraseList(topic.emphasis2);
          if (emphasisPhrases.length || emphasis2Phrases.length) {
            btn._emphasisPhrases = emphasisPhrases;
            btn._emphasis2Phrases = emphasis2Phrases;
            btn._emphasisScopeKeys = new Set(
              expandVerseRangeTokens(topic.verses).map((v) => `${chapterNum}:${v}`),
            );
          }
          type = "label";
        } else if (topic.outline) {
          btn = document.createElement("button");
          btn.className = "topic-btn topic-outline-btn";
          decorateTopicButtonWithReferences(
            btn,
            topic.outline,
            topic.references,
            topic.links,
            openChapterTopicReference,
            "Click for more",
            () => pinTopicButton(btn),
            {
              title: topic.outline,
              verseRef: formatChapterVerseLabel(bookId, chapterNum, topic.verses),
              sourcePassages: buildChapterSourcePassages(bookId, chapterNum, topic.verses),
            },
          );
          decorateTopicButtonWithNote(
            btn,
            topic.note,
            "Show note",
            () => pinTopicButton(btn),
          );
          type = "outline";
        }
        if (btn) {
          btn._topicEntry = topic;
          btn.onclick = () => {
            const isActive = btn.classList.contains("active");
            topicBar
              .querySelectorAll(".topic-btn")
              .forEach((b) => b.classList.remove("active"));
            document
              .querySelectorAll(".verse-highlight")
              .forEach((el) => el.classList.remove("verse-highlight"));
            if (!isActive) {
              btn.classList.add("active");
              expandVerseRangeTokens(topic.verses).forEach((v) => {
                document
                  .querySelectorAll(`.verse-num[data-verse='${v}']`)
                  .forEach((el) => el.classList.add("verse-highlight"));
                document
                  .querySelectorAll(`.verse-text[data-verse='${v}']`)
                  .forEach((el) => el.classList.add("verse-highlight"));
              });
            }
            rerenderActiveHighlights();
          };
          appendTopicButton(topicBar, btn, topic);
        }
      });
      if (topicBar) {
        topicBar.appendChild(
          buildSuggestNewLink("label", { scope: "chapter", bookId, chapterNum }),
        );
        const leftHints = buildOffToggleHints(false);
        topicBar.appendChild(leftHints.outlineHint);
        topicBar.appendChild(leftHints.notesHint);
      }
      // RIGHT: highlight buttons + typed field (supports sticky multi-select)

      function collectActivePhrases() {
        const entries = [];
        if (highlightBar) {
          highlightBar
            .querySelectorAll(".topic-highlight-btn.active")
            .forEach((activeBtn) => {
              entries.push(...highlightButtonEntries(activeBtn));
            });
        }
        if (typedHighlights) entries.push(...typedHighlights.entries());
        document.querySelectorAll(".top-word-btn.active").forEach((btn) => {
          const w = btn._topWordPhrase;
          // Each top word has its own color (--1…--5, by rank) so several can
          // be on at once and told apart; the underline marks them as top
          // words, since the colors are borrowed from the other highlights.
          if (w) {
            entries.push({
              phrase: w,
              className: `top-word-highlight top-word-highlight--${btn._topWordRank}`,
              scopeVerseKeys: null,
              wholeWord: true,
            });
          }
        });
        const activeLabelBtn = topicBar ? topicBar.querySelector(".topic-label-btn.active") : null;
        if (activeLabelBtn && Array.isArray(activeLabelBtn._emphasisPhrases)) {
          activeLabelBtn._emphasisPhrases.forEach((p) => {
            if (p) {
              entries.push({
                phrase: p,
                className: "emphasis-highlight",
                scopeVerseKeys: activeLabelBtn._emphasisScopeKeys || null,
              });
            }
          });
        }
        if (activeLabelBtn && Array.isArray(activeLabelBtn._emphasis2Phrases)) {
          activeLabelBtn._emphasis2Phrases.forEach((p) => {
            if (p) {
              entries.push({
                phrase: p,
                className: "emphasis2-highlight",
                scopeVerseKeys: activeLabelBtn._emphasisScopeKeys || null,
              });
            }
          });
        }
        // People/Places modal "highlight in text" buttons — see
        // openPeopleModal/openPlacesModal and window._bpRerenderActiveHighlights.
        activePersonHighlightNames.forEach((name) => {
          entries.push({ phrase: name, className: "search-highlight", scopeVerseKeys: null, wholeWord: true });
        });
        activePlaceHighlightNames.forEach((name) => {
          entries.push({ phrase: name, className: "search-highlight", scopeVerseKeys: null, wholeWord: true });
        });
        return normalizePhraseEntries(entries);
      }

      function rerenderActiveHighlights() {
        applyPhraseHighlightsFromCache(
          chapterVerseTextCache,
          collectActivePhrases(),
        );
      }
      rerenderActiveHighlightsRef = rerenderActiveHighlights;
      // Cross-boundary bridge for openPeopleModal/openPlacesModal, which are
      // top-level functions defined outside this closure (same pattern as
      // window.renderStickyHighlightToggle elsewhere in this file).
      window._bpRerenderActiveHighlights = rerenderActiveHighlights;

      chapterTopics.forEach((topic, topicIdx) => {
        const highlightLabel =
          typeof topic.highlight === "string" ? topic.highlight.trim() : "";
        const highlightPhrases = normalizePhraseList(topic.text);
        const highlight2Phrases = normalizePhraseList(topic.text2);
        const highlight3Phrases = normalizePhraseList(topic.text3);
        if (
          highlightLabel &&
          (highlightPhrases.length || highlight2Phrases.length || highlight3Phrases.length) &&
          highlightBar
        ) {
          const btn = document.createElement("button");
          btn.appendChild(document.createTextNode(highlightLabel));
          btn.className = "topic-btn topic-highlight-btn";
          btn._highlightPhrases = highlightPhrases;
          btn._highlight2Phrases = highlight2Phrases;
          btn._highlight3Phrases = highlight3Phrases;
          btn.onclick = () => {
            const stickyToggle = document.getElementById(
              "sticky-highlight-toggle",
            );
            const stickyMode = !!(stickyToggle && stickyToggle.checked);

            if (stickyMode) {
              btn.classList.toggle("active");
            } else {
              const wasActive = btn.classList.contains("active");
              highlightBar
                .querySelectorAll(".topic-highlight-btn")
                .forEach((b) => b.classList.remove("active"));
              if (!wasActive) btn.classList.add("active");
            }

            rerenderActiveHighlights();
          };
          decorateTopicButtonWithSuggest(btn, {
            action: "correct",
            scope: "chapter",
            bookId,
            chapterNum,
            entryKind: "highlight",
            entry: topic,
            entryIndex: topicIdx,
          });
          applyTopicButtonColor(btn, topic.color);
          appendTopicButton(highlightBar, btn, topic);
        }
      });
      if (highlightBar) {
        highlightBar.appendChild(
          buildSuggestNewLink("highlight", { scope: "chapter", bookId, chapterNum }),
        );
      }

      // Phrases typed on an earlier chapter are still in the fields — light
      // them here too, and show their counts for this chapter.
      if (typedHighlights) {
        if (typedHighlights.hasAny()) rerenderActiveHighlights();
        typedHighlights.refresh();
      }

      const stickyToggle = document.getElementById("sticky-highlight-toggle");
      if (stickyToggle) {
        clearBoundListener(
          stickyToggle,
          "change",
          "__bpBookHighlightSyncHandler",
        );
        bindSingleListener(
          stickyToggle,
          "change",
          "__bpChapterHighlightSyncHandler",
          () => {
            if (!highlightBar) return;
            if (!stickyToggle.checked) {
              const activeBtns = Array.from(
                highlightBar.querySelectorAll(".topic-highlight-btn.active"),
              );
              highlightBar
                .querySelectorAll(".topic-highlight-btn")
                .forEach((b) => b.classList.remove("active"));
              if (activeBtns.length) {
                const lastActive = activeBtns[activeBtns.length - 1];
                lastActive.classList.add("active");
              }
            }
            rerenderActiveHighlights();
          },
        );
      }

      // ── Chiasms section: bottom of the right panel, only when present ──────
      renderChiasmSection(
        aside,
        chapterTopics.filter(
          (t) =>
            typeof t.chiasm === "string" &&
            t.chiasm.trim() &&
            Array.isArray(t.parts) &&
            t.parts.length,
        ),
        (part) => {
          const els = [];
          expandVerseRangeTokens(part.verses).forEach((v) => {
            document
              .querySelectorAll(
                `.verse-num[data-verse='${v}'], .verse-text[data-verse='${v}']`,
              )
              .forEach((el) => els.push(el));
          });
          return els;
        },
      );
    }); // End tryFetchTopicFile callback
    // Update character count in footer
    const footer = document.querySelector(".bp-footer");
    if (footer) {
      // Looked up by document-wide id, not as a footer descendant — on
      // mobile, bpSyncMobileUi() may already have relocated this row into
      // the bottom drawer's sticky controls before this async callback
      // runs, so it's no longer inside `footer` at all.
      const metaBtnRow = document.getElementById("bp-meta-btn-row") || footer;
      let cc = document.getElementById("bp-char-count");
      // Compute top 5 words in chapter
      let words = (window._chapterWords || [])
        .map((w) => w.toLowerCase())
        .filter(
          (w) =>
            w &&
            ![
              "the",
              "and",
              "of",
              "to",
              "in",
              "a",
              "that",
              "is",
              "for",
              "on",
              "with",
              "as",
              "by",
              "at",
              "an",
              "be",
              "are",
              "was",
              "it",
              "from",
              "but",
              "not",
              "or",
              "this",
              "which",
              "his",
              "her",
              "their",
              "they",
              "he",
              "she",
              "you",
              "we",
              "i",
              "have",
              "has",
              "had",
              "will",
              "shall",
              "were",
              "them",
              "him",
              "our",
              "your",
              "my",
              "me",
              "so",
              "all",
              "who",
              "what",
              "when",
              "where",
              "how",
              "can",
              "do",
              "if",
              "then",
              "than",
              "these",
              "those",
              "there",
              "here",
              "out",
              "up",
              "down",
              "into",
              "upon",
              "over",
              "under",
              "again",
              "also",
              "now",
              "let",
              "may",
              "did",
              "been",
              "no",
              "yes",
              "one",
              "two",
              "three",
              "four",
              "five",
              "six",
              "seven",
              "eight",
              "nine",
              "ten",
            ].includes(w),
        );
      let freq = {};
      for (let w of words) freq[w] = (freq[w] || 0) + 1;
      let topWords = Object.entries(freq)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);
      if (cc) {
        cc.innerHTML = "";
        const countLabel = document.createElement("b");
        countLabel.textContent = "Character count:";
        cc.appendChild(countLabel);
        cc.appendChild(document.createTextNode(` ${charCount}`));
        if (topWords.length) {
          cc.appendChild(document.createTextNode(" | "));
          const topWordsLabel = document.createElement("b");
          topWordsLabel.textContent = "Top words:";
          cc.appendChild(topWordsLabel);
          cc.appendChild(document.createTextNode(" "));
          // Each word is an independent toggle: click to highlight every
          // occurrence in the chapter (reusing the same highlight pipeline
          // as the sidebar buttons, via rerenderActiveHighlightsRef — see
          // collectActivePhrases()'s .top-word-btn.active handling above),
          // click again to remove it. Not tied to sticky-highlight mode.
          const addTopWordBtn = (label, phrase, rank) => {
            const wordBtn = document.createElement("button");
            wordBtn.type = "button";
            wordBtn.className = `top-word-btn top-word-btn--${rank}`;
            wordBtn.textContent = label;
            wordBtn._topWordPhrase = phrase;
            wordBtn._topWordRank = rank;
            wordBtn.onclick = () => {
              wordBtn.classList.toggle("active");
              if (rerenderActiveHighlightsRef) rerenderActiveHighlightsRef();
            };
            cc.appendChild(wordBtn);
            return wordBtn;
          };
          topWords.forEach(([w], rankIdx) => addTopWordBtn(w, w, rankIdx + 1));
          // Possessives are not one of the five words, but when "’s" is
          // frequent enough that it would have ranked among them it gets an
          // extra button of its own, lighting every ’s in the chapter.
          const possessives = window._chapterPossessives || 0;
          if (possessives > 0 && (topWords.length < 5 || possessives >= topWords[4][1])) {
            const possBtn = addTopWordBtn("’s", "'s", 6);
            possBtn.title = "Possessives (God’s, Abraham’s…)";
            possBtn.setAttribute("aria-label", "Possessives");
          }
        }
        // No "|" before the tagline: the pipes separate the chapter's stats,
        // and this is not one of them (.bp-footer-tagline sets it apart).
        // A link to Philippians 2:9, the verse it quotes. A real href, so
        // middle-click / Ctrl+click / right-click open a tab natively; a
        // plain left click navigates in place like a cross-reference.
        const tagline = document.createElement("a");
        tagline.className = "bp-footer-tagline";
        tagline.textContent = "Jesus, name above all names!";
        tagline.href = buildChapterUrl("PHP", 2, 9) || "?book=PHP&chapter=2&verse=9";
        tagline.title = "Philippians 2:9";
        tagline.addEventListener("click", (e) => {
          if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          loadBibleChapter("PHP", 2, true, { verseStart: 9, verseEnd: null });
          setTimeout(() => autoHighlightVerseRange(2, 9, 9), 500);
        });
        cc.appendChild(tagline);
      }
      // Reset for next chapter load
      window._chapterWords = [];
      window._chapterPossessives = 0;

      // Timeline / People / Places buttons — each shown only if this
      // chapter has matching data. Buttons persist across chapter loads
      // (footer.innerHTML is never reset), so just toggle visibility.
      const metadata = await getBibleMetadata();
      const chapterKey = `${bookId}_${chapterNum}`;
      const timelineEntries = metadata.timeline.byChapter[chapterKey] || [];
      const peopleEntries = metadata.people.byChapter[chapterKey] || [];
      const placesEntries = metadata.places.byChapter[chapterKey] || [];

      function ensureMetaButton(id, label, entries, onClick) {
        let btn = document.getElementById(id);
        if (!entries.length) {
          if (btn) btn.style.display = "none";
          return;
        }
        if (!btn) {
          btn = document.createElement("button");
          btn.id = id;
          btn.type = "button";
          btn.className = "bp-meta-btn";
          metaBtnRow.appendChild(btn);
        }
        setMetaBtnContent(btn, label);
        btn.style.display = "";
        btn.onclick = onClick;
      }

      // Outline and Notes are created first (and thus always leftmost, in
      // that fixed order) so their position stays stable regardless of
      // which of the content-dependent buttons below happen to show for a
      // given chapter. Book is next — like the first two, it's
      // unconditional (every book has an entry), so it's built with
      // ensureMetaButton passing a non-empty placeholder array rather than
      // the real (always-true) condition.
      ensureOutlineToggle(metaBtnRow);
      ensureStudyNotesToggle(metaBtnRow);
      ensureMetaButton(
        "bp-book-info-btn",
        "\u{1F4D5} Book",
        [true],
        () => openBookModal(bookId, metadata),
      );
      ensureMetaButton(
        "bp-timeline-btn",
        "\u{1F4C5} Timeline",
        timelineEntries,
        () => openTimelineModal(bookId, chapterNum, metadata),
      );
      ensureMetaButton(
        "bp-people-btn",
        "\u{1F464} People",
        peopleEntries,
        () => openPeopleModal(bookId, chapterNum, metadata),
      );
      ensureMetaButton(
        "bp-places-btn",
        "\u{1F4CD} Places",
        placesEntries,
        () => openPlacesModal(bookId, chapterNum, metadata),
      );
    }
    if (typeof window !== "undefined" && window.localStorage) {
      saveLastRead(bookId, chapterNum);
    }
    // Update sticky nav buttons
    if (window.updateChapterNav) {
      window.updateChapterNav(bookId, chapterNum, book.chapterCount);
    }
    // Update chapter dropdown
    if (window.updateChapterDropdown) {
      window.updateChapterDropdown(bookId, chapterNum, book.chapterCount);
    }
  } catch (e) {
    main.innerHTML = `<div class="error">Failed to load Bible data.</div>`;
    if (aside) aside.textContent = "";
  }
}

function parseBookWideRangeToken(token) {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  let startChapter;
  let startVerse;
  let endChapter;
  let endVerse;

  const rangeMatch = trimmed.match(/^(\d+):(\d+)-(\d+):(\d+)$/);
  const sameChapterRangeMatch = trimmed.match(/^(\d+):(\d+)-(\d+)$/);
  const singleVerseMatch = trimmed.match(/^(\d+):(\d+)$/);

  if (rangeMatch) {
    startChapter = parseInt(rangeMatch[1], 10);
    startVerse = parseInt(rangeMatch[2], 10);
    endChapter = parseInt(rangeMatch[3], 10);
    endVerse = parseInt(rangeMatch[4], 10);
  } else if (sameChapterRangeMatch) {
    startChapter = parseInt(sameChapterRangeMatch[1], 10);
    startVerse = parseInt(sameChapterRangeMatch[2], 10);
    endChapter = startChapter;
    endVerse = parseInt(sameChapterRangeMatch[3], 10);
  } else if (singleVerseMatch) {
    startChapter = parseInt(singleVerseMatch[1], 10);
    startVerse = parseInt(singleVerseMatch[2], 10);
    endChapter = startChapter;
    endVerse = startVerse;
  } else {
    return null;
  }

  if ([startChapter, startVerse, endChapter, endVerse].some((n) => n < 1)) {
    return null;
  }

  const isReversed =
    startChapter > endChapter ||
    (startChapter === endChapter && startVerse > endVerse);
  if (isReversed) {
    const tempStartChapter = startChapter;
    const tempStartVerse = startVerse;
    startChapter = endChapter;
    startVerse = endVerse;
    endChapter = tempStartChapter;
    endVerse = tempStartVerse;
  }

  return {
    raw: trimmed,
    startChapter,
    startVerse,
    endChapter,
    endVerse,
  };
}

function buildBookWideLabelVerseKeys(label, chapterMaxVerseMap) {
  const tokens = Array.isArray(label?.verses) ? label.verses : [];
  const verseKeys = [];
  let firstKey = null;

  tokens.forEach((token) => {
    const parsed = parseBookWideRangeToken(token);
    if (!parsed) {
      console.warn("Skipping invalid bookWideLabels range:", token);
      return;
    }
    const { startChapter, startVerse, endChapter, endVerse, raw } = parsed;

    for (let ch = startChapter; ch <= endChapter; ch++) {
      const chapterMax = chapterMaxVerseMap[ch];
      if (!chapterMax) continue;
      const fromVerse = ch === startChapter ? startVerse : 1;
      const toVerse = ch === endChapter ? endVerse : chapterMax;
      if (fromVerse > chapterMax) continue;
      const cappedTo = Math.min(toVerse, chapterMax);
      for (let v = fromVerse; v <= cappedTo; v++) {
        const key = `${ch}:${v}`;
        if (!firstKey) firstKey = key;
        verseKeys.push(key);
      }
    }

    if (!firstKey) {
      console.warn("Range resolved to no verses in this book:", raw);
    }
  });

  return { verseKeys, firstKey };
}

async function loadBibleBook(bookId = "MAT", options = {}) {
  const { preserveOrigin = false, skipBookHistory = false } = options;
  const enteringFromChapterView = window._currentViewMode !== "entireBook";
  const chapterBeforeBookMode = window._currentChapterNum || 1;

  if (enteringFromChapterView || !preserveOrigin || !window._entireBookOrigin) {
    window._entireBookOrigin = {
      bookId: window._currentBookId || bookId,
      chapterNum: chapterBeforeBookMode,
    };
  }
  window._chapterBeforeEntireBook = window._entireBookOrigin.chapterNum;
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.setItem(
      "bpChapterBeforeEntireBook",
      String(window._entireBookOrigin.chapterNum),
    );
    window.localStorage.setItem(
      "bpEntireBookOrigin",
      JSON.stringify(window._entireBookOrigin),
    );
  }

  if (enteringFromChapterView) {
    window._bookViewHistoryStack = [];
    window._bookViewHistoryIndex = -1;
  }

  setBpViewMode("entireBook");
  window._currentBookId = bookId;

  if (!skipBookHistory) {
    const currentStack = Array.isArray(window._bookViewHistoryStack)
      ? [...window._bookViewHistoryStack]
      : [];
    let currentIndex = Number.isInteger(window._bookViewHistoryIndex)
      ? window._bookViewHistoryIndex
      : -1;
    const activeBookId = currentIndex >= 0 ? currentStack[currentIndex] : null;
    if (activeBookId !== bookId) {
      const nextStack =
        currentIndex >= 0
          ? currentStack.slice(0, currentIndex + 1)
          : currentStack;
      if (nextStack[nextStack.length - 1] !== bookId) {
        nextStack.push(bookId);
      }
      window._bookViewHistoryStack = nextStack;
      window._bookViewHistoryIndex = nextStack.length - 1;
    }
  }
  if (window.updateBookViewNavButtons) {
    window.updateBookViewNavButtons();
  }

  if (window.updateBookScrollbar) window.updateBookScrollbar(bookId);

  const main = document.querySelector(".bp-main");
  const aside = document.querySelector(".bp-sidebar--right");
  const topicBar = document.getElementById("chapter-topic-bar");
  const legendElem = document.querySelector(".bp-footer__legend");
  if (!main) return;
  main.innerHTML = '<div class="loading">Loading book...</div>';
  if (aside) {
    const _sb = aside.querySelector(".bp-sidebar__scroll-body");
    if (_sb) _sb.innerHTML = "";
    else aside.innerHTML = "";
  }
  if (legendElem) legendElem.innerHTML = "";

  try {
    const data = await getBibleData();
    const book = data.books.find((b) => b.id === bookId);
    if (!book) {
      main.innerHTML = `<div class="error">Book not found.</div>`;
      if (topicBar) topicBar.innerHTML = "";
      return;
    }

    const chapterMaxVerseMap = {};
    let charCount = 0;
    book.chapters.forEach((ch) => {
      const verses = Array.isArray(ch.verses) ? ch.verses : [];
      const maxVerse = verses.reduce((max, verse) => {
        const n = parseInt(verse?.n, 10);
        return Number.isFinite(n) ? Math.max(max, n) : max;
      }, 0);
      chapterMaxVerseMap[ch.number] = maxVerse;
      (ch.verses || []).forEach((verse) => {
        charCount += (verse.text || "").length;
      });
    });

    const bookName = bookNames[bookId] || bookId;

    // Optional layout sidecar (data/layout/, generated by
    // js/build-bible-layout.js from the USFM source): paragraph/stanza
    // starts, poetry line segments, Psalm superscriptions, Psalm 119
    // acrostic headings. Absent or unreachable → the book renders exactly
    // as it did before this file existed.
    let bookLayout = null;
    const layoutFile = getLayoutFilename(bookId);
    if (layoutFile) {
      try {
        const lr = await fetch(layoutFile);
        if (lr.ok) bookLayout = await lr.json();
      } catch (_) {
        bookLayout = null;
      }
    }
    const layoutChapters = bookLayout && bookLayout.chapters ? bookLayout.chapters : null;

    const html = [];
    html.push(`<div class="bp-book-view">`);
    // Entire Book header: title + optional diagram button share the left
    // cell; the font slider and layout toggles take the rest (chapter view
    // keeps its centered title — see .bp-chapter-header--book in style.css).
    document.title = `${bookName} (Entire Book) — Bible Peruser`;
    html.push(`<div class="bp-chapter-header bp-chapter-header--book">
      <div class="bp-diagram-controls bp-book-view__head">
        <h2 class="bp-book-view__title">${bookName} (Entire Book)</h2>
        ${rsvpButtonMarkup()}
        ${diagramButtonMarkup()}
      </div>
      <div class="bp-font-controls">
        <span class="bp-font-label-sm" aria-hidden="true">A</span>
        <input type="range" class="bp-font-slider" id="bp-font-slider"
               min="1.0" max="2.0" step="0.1" value="1.0"
               aria-label="Font size">
        <span class="bp-font-label-lg" aria-hidden="true">A</span>
        <button class="bp-font-reset" id="bp-font-reset" title="Reset font size">&#8634;</button>
        <span class="bp-layout-toggles" role="group" aria-label="Book layout">
          <span class="bp-layout-toggles__label" aria-hidden="true">Layout</span>
          <button class="bp-font-overview" id="bp-font-overview">Overview</button>
          <button class="bp-font-toggle" id="bp-book-one-col" aria-pressed="false">1 Col</button>
          <button class="bp-font-toggle" id="bp-book-flow" aria-pressed="false">Flow</button>
          <button class="bp-font-toggle" id="bp-book-lines" aria-pressed="false">Lines</button>
          <button class="bp-font-toggle" id="bp-book-hide-nums" aria-pressed="false">Hide #</button>
        </span>
      </div>
    </div>`);
    html.push(
      `<div class="bible-book bible-book--dense book-${bookId.toLowerCase()}">`,
    );
    book.chapters.forEach((chapter) => {
      const cl = layoutChapters ? layoutChapters[String(chapter.number)] || {} : null;
      html.push(
        `<h3 class="bp-book-view__chapter" data-chapter="${chapter.number}">Chapter ${chapter.number}</h3>`,
      );
      if (cl && cl.d) {
        // Psalm superscription ("A Psalm of David…") — not in bible.json at all.
        html.push(
          `<span class="bp-superscription" data-chapter="${chapter.number}">${cl.d}</span>`,
        );
      }
      const paraSet = cl && Array.isArray(cl.para) ? new Set(cl.para) : null;
      (chapter.verses || []).forEach((verse) => {
        const vn = parseInt(verse.n, 10);
        const key = `${chapter.number}:${verse.n}`;
        const common = `data-chapter="${chapter.number}" data-verse="${verse.n}" data-verse-key="${key}"`;
        let text = verse.text || "";
        // Psalm 119: bible.json glued the next stanza's acrostic letter onto
        // the end of this verse; lift it back out (rendered as a heading below).
        if (cl && cl.tails && cl.tails[verse.n] && text.endsWith(" " + cl.tails[verse.n])) {
          text = text.slice(0, text.length - cl.tails[verse.n].length - 1);
        }
        if (cl && cl.qa && cl.qa[verse.n]) {
          html.push(`<span class="bp-acrostic" ${common}>${cl.qa[verse.n]}</span>`);
        }
        if (paraSet && paraSet.has(vn)) {
          html.push(`<span class="bp-para" aria-hidden="true"></span>`);
        }
        // Poetry/list verses are split into one .verse-text span per line
        // ([offset, marker] pairs; offsets index the bible.json text, which
        // the generator verified byte-for-byte). Every span keeps the same
        // data-verse-key, and the highlight code already selects by key and
        // loops, so verse highlights, labels and search keep working.
        const lineDefs = cl && cl.lines ? cl.lines[verse.n] : null;
        const segs = Array.isArray(lineDefs) && lineDefs.length
          ? lineDefs.map(([off, m], i) => ({
              m,
              text: text.slice(off, i + 1 < lineDefs.length ? lineDefs[i + 1][0] - 1 : undefined),
            }))
          : [{ m: null, text }];
        html.push(
          `<span class="verse-num${lineDefs ? " bp-vn--line" : ""}" ${common}>${chapter.number}:${verse.n}</span> `,
        );
        segs.forEach((s, i) => {
          const segClass = lineDefs
            ? ` bp-seg bp-seg--${s.m}${i === 0 ? " bp-seg--first" : ""}`
            : "";
          html.push(
            `<span class="verse-text${segClass}" ${common} data-seg="${i}" data-original="${encodeURIComponent(s.text)}">${s.text}</span>${i < segs.length - 1 ? " " : ""}`,
          );
        });
        html.push("<br>");
      });
    });
    html.push(`</div>`);
    html.push(`</div>`);
    main.innerHTML = html.join("");
    wireRsvpButton();

    // Wire font-size slider and Overview toggle
    (function () {
      const scale = 1.0;
      localStorage.setItem("bpFontScale", "1.0");
      document.documentElement.style.setProperty("--bp-font-scale", scale);
      const slider = document.getElementById("bp-font-slider");
      const reset = document.getElementById("bp-font-reset");
      const overview = document.getElementById("bp-font-overview");
      const bookDense = main.querySelector(".bible-book.bible-book--dense");

      // Flow / Hide # layout toggles — pure CSS class flips on the dense
      // book container (see .bp-flow / .bp-hide-nums in style.css), so the
      // DOM, highlights, search, and ←/→ chapter stepping are untouched.
      // Persisted across visits like the font scale.
      const layoutToggles = [
        {
          id: "bp-book-one-col",
          cls: "bp-one-col",
          key: "bpBookOneCol",
          tip:
            "One column: a single centered column of comfortable reading width, read top to bottom in order. " +
            "Off: side-by-side columns, each running the full length of the book. Not available while Overview is on.",
        },
        {
          id: "bp-book-flow",
          cls: "bp-flow",
          key: "bpBookFlow",
          tip:
            "Flow: run the verses together as continuous text, like a letter or scroll, with small raised verse numerals and a bold number at each chapter. " +
            "With Lines on, paragraphs and poetry keep the translators' breaks; with Lines off it is one unbroken scroll.",
        },
        {
          id: "bp-book-lines",
          cls: "bp-lines",
          key: "bpBookLines",
          defaultOn: true,
          tip:
            "Lines on: the text falls into the paragraph and poetic line breaks the translators marked — the shape the first hearers caught by ear, especially the paired half-lines of Hebrew poetry. " +
            "Lines off: everything runs together, closer to how the words sat on an ancient scroll, with no breaks at all. Only applies while Flow is on.",
        },
        {
          id: "bp-book-hide-nums",
          cls: "bp-hide-nums",
          key: "bpBookHideNums",
          tip: "Hide #: remove the verse numbers for uninterrupted reading. Chapter markers stay. Works with or without Flow.",
        },
      ];
      if (overview) {
        attachIconHoverTooltip(
          overview,
          "Overview: shrink the whole book to its smallest size across many columns, to see its shape and where the highlights fall at a glance. " +
            "Zoom and 1 Col are locked while it is on.",
        );
      }
      const oneColBtn = document.getElementById("bp-book-one-col");

      // Flipping a layout class on a 2,000-verse book is a full re-layout of
      // thousands of spans and can block for the better part of a second on
      // Psalms. Paint a small "Updating layout…" pill first, then do the
      // work on a later frame so the pill is actually visible, then clear.
      let busyPill = null;
      function withBusy(fn) {
        if (!busyPill) {
          busyPill = document.createElement("div");
          busyPill.className = "bp-busy-pill";
          busyPill.setAttribute("role", "status");
          busyPill.textContent = "Updating layout…";
          document.body.appendChild(busyPill);
        }
        busyPill.classList.add("is-visible");
        main.setAttribute("aria-busy", "true");
        document.documentElement.classList.add("bp-busy");
        // A timer rather than requestAnimationFrame: rAF is paused in
        // background/unfocused tabs, which would leave the click unapplied.
        // ~40ms is enough for the pill to paint on a visible tab.
        setTimeout(() => {
          try {
            fn();
            // Force the expensive style/layout pass to happen here, while
            // the pill is on screen, instead of in the next render.
            void main.offsetHeight;
          } finally {
            busyPill.classList.remove("is-visible");
            main.removeAttribute("aria-busy");
            document.documentElement.classList.remove("bp-busy");
          }
        }, 40);
      }

      // id → { btn, set(on) } so the Read Mode preset below can drive the
      // same code path as a click (class flip + aria + persistence).
      const toggleApi = {};
      for (const t of layoutToggles) {
        const btn = document.getElementById(t.id);
        if (!btn || !bookDense) continue;
        attachIconHoverTooltip(btn, t.tip);
        const set = (on) => {
          btn.classList.toggle("active", on);
          btn.setAttribute("aria-pressed", on ? "true" : "false");
          bookDense.classList.toggle(t.cls, on);
          localStorage.setItem(t.key, on ? "1" : "0");
        };
        const stored = localStorage.getItem(t.key);
        set(stored === null ? !!t.defaultOn : stored === "1");
        toggleApi[t.id] = { btn, set };
        btn.addEventListener("click", () => {
          withBusy(() => {
            set(!btn.classList.contains("active"));
            syncLinesEnabled();
            syncReadMode();
          });
        });
      }
      // Lines only means something while Flow is on and this book has a
      // layout file; otherwise the button is parked (state preserved).
      const linesBtn = document.getElementById("bp-book-lines");
      const flowBtn = document.getElementById("bp-book-flow");
      function syncLinesEnabled() {
        if (!linesBtn) return;
        const flowOn = !!flowBtn && flowBtn.classList.contains("active");
        linesBtn.disabled = !flowOn || !layoutChapters;
        linesBtn.title = !layoutChapters ? "No layout data for this book" : "";
      }
      syncLinesEnabled();

      // ── Read Mode preset (header button, Entire Book only) ──
      // Nothing new in itself: it presses 1 Col + Flow + Hide # and zooms the
      // slider to one step below max, and lights up whenever exactly that combination is
      // in effect (however it was reached). Clicking it while lit turns the
      // three toggles off and resets zoom. The three toggles already persist
      // on their own; the only extra persisted bit is the zoom, since the
      // slider otherwise resets to 1.0 on every load.
      // Lines is deliberately NOT part of the preset: it is the reader's standing
      // sight-vs-sound preference and keeps its last value, so Read Mode lights in
      // either flavour and flipping Lines does not leave reading mode.
      const READ_MODE_IDS = ["bp-book-one-col", "bp-book-flow", "bp-book-hide-nums"];
      const readBtn = document.getElementById("bp-read-mode-btn");
      const sliderMax = slider ? parseFloat(slider.max) || 2 : 2;
      const sliderStep = slider ? parseFloat(slider.step) || 0.1 : 0.1;
      // One notch below max: max itself read as oversized in practice.
      const readZoom = Math.round((sliderMax - sliderStep) * 10) / 10;
      function setZoom(v) {
        if (!slider) return;
        slider.value = String(v);
        document.documentElement.style.setProperty("--bp-font-scale", v);
        localStorage.setItem("bpFontScale", String(v));
      }
      function readModeInEffect() {
        if (!slider || slider.disabled) return false; // Overview on
        if (!READ_MODE_IDS.every((id) => toggleApi[id] && toggleApi[id].btn.classList.contains("active"))) {
          return false;
        }
        return Math.abs(parseFloat(slider.value) - readZoom) < 0.001;
      }
      function syncReadMode() {
        const on = readModeInEffect();
        if (readBtn) {
          readBtn.classList.toggle("active", on);
          readBtn.setAttribute("aria-pressed", on ? "true" : "false");
        }
        localStorage.setItem("bpBookReadMode", on ? "1" : "0");
      }
      if (readBtn) {
        if (!readBtn.dataset.bpTipAttached) {
          readBtn.dataset.bpTipAttached = "1";
          attachIconHoverTooltip(
            readBtn,
            "Read Mode: one click sets 1 Col + Flow + Hide # and zooms the text up to a comfortable reading size, for reading the book straight through like a letter. " +
              "Lines keeps your last choice, so Read Mode works in either flavour. Click again to switch those off and reset zoom. The layout buttons on the right still work individually.",
          );
        }
        // Re-bound on every book load (the header button outlives this view).
        readBtn.onclick = () => {
          withBusy(() => {
            if (readModeInEffect()) {
              READ_MODE_IDS.forEach((id) => toggleApi[id] && toggleApi[id].set(false));
              setZoom(1.0);
            } else {
              if (overview && overview.classList.contains("active")) overview.click();
              READ_MODE_IDS.forEach((id) => toggleApi[id] && toggleApi[id].set(true));
              setZoom(readZoom);
            }
            syncLinesEnabled();
            syncReadMode();
          });
        };
      }
      // Restore the zoom half of a persisted Read Mode (toggles restore
      // themselves above), then reflect whatever state we landed in.
      if (localStorage.getItem("bpBookReadMode") === "1" && READ_MODE_IDS.every((id) => toggleApi[id] && toggleApi[id].btn.classList.contains("active"))) {
        setZoom(readZoom);
      }
      syncReadMode();

      if (slider) {
        slider.addEventListener("input", () => {
          const v = parseFloat(slider.value);
          document.documentElement.style.setProperty("--bp-font-scale", v);
          localStorage.setItem("bpFontScale", v);
          syncReadMode();
        });
      }
      if (reset) {
        reset.addEventListener("click", () => {
          if (overview) overview.classList.remove("active");
          if (bookDense) bookDense.classList.remove("bp-overview-active");
          if (slider) slider.disabled = false;
          if (oneColBtn) oneColBtn.disabled = false;
          slider.value = "1.0";
          document.documentElement.style.setProperty("--bp-font-scale", 1.0);
          localStorage.setItem("bpFontScale", "1.0");
          syncReadMode();
        });
      }
      if (overview && bookDense) {
        overview.addEventListener("click", () => {
          const isActive = overview.classList.toggle("active");
          if (isActive) {
            bookDense.classList.add("bp-overview-active");
            document.documentElement.style.setProperty("--bp-font-scale", 0.3);
            slider.disabled = true;
            // Overview is a many-column scan; a single column contradicts
            // it, so the 1 Col toggle is parked (its stored state survives
            // and applies again when Overview is switched off).
            if (oneColBtn) oneColBtn.disabled = true;
          } else {
            bookDense.classList.remove("bp-overview-active");
            const v = parseFloat(slider.value);
            document.documentElement.style.setProperty("--bp-font-scale", v);
            slider.disabled = false;
            if (oneColBtn) oneColBtn.disabled = false;
          }
          syncReadMode();
        });
      }
    })();

    const bookVerseTextCache = buildVerseTextCache(
      Array.from(main.querySelectorAll(".verse-text[data-original]")),
    );

    if (window.updateChapterNav) {
      window.updateChapterNav(bookId, 1, 1);
    }
    if (window.updateChapterDropdown) {
      window.updateChapterDropdown(bookId, 1, 1);
    }

    if (topicBar) topicBar.innerHTML = "";
    const bookWideFile = getBookWideFilename(bookId);
    const legacyTopicFile = getTopicFilename(bookId);
    if (!bookWideFile || !topicBar) return;

    let resp = await fetch(bookWideFile);
    if (!resp.ok && legacyTopicFile) {
      // Backward compatibility for older datasets that still keep book-wide data in topics.
      resp = await fetch(legacyTopicFile);
    }
    if (!resp.ok) {
      topicBar.innerHTML = `<div class="error">No book-wide labels found.</div>`;
      return;
    }

    const topicsData = await resp.json();
    window._lastLoadedBookTopics = topicsData;
    wireDiagramButton(topicsData.bookWideDiagram, bookId);
    const bookWideOutline = Array.isArray(topicsData.bookWideOutline)
      ? topicsData.bookWideOutline
      : [];
    const bookWideLabels = Array.isArray(topicsData.bookWideLabels)
      ? topicsData.bookWideLabels
      : [];
    const bookWideHighlights = Array.isArray(topicsData.bookWideHighlights)
      ? topicsData.bookWideHighlights
      : [];
    const bookWideChiasms = Array.isArray(topicsData.bookWideChiasms)
      ? topicsData.bookWideChiasms.filter(
          (t) =>
            typeof t?.chiasm === "string" &&
            t.chiasm.trim() &&
            Array.isArray(t.parts) &&
            t.parts.length,
        )
      : [];

    // ── State for active verse-range keys (from left-panel label) ────────────
    let activeRangeKeys = new Set();
    let bookTypedHighlights = null;

    // ── Unified rerender: phrase highlights + verse-range highlights ──────────
    // Phrase pass uses data-original to reset, then wraps matches in search-highlight.
    // Range pass then re-applies verse-highlight class on top without touching innerHTML.
    function collectBookPhrases() {
      const entries = [];
      if (bookHighlightBar) {
        bookHighlightBar
          .querySelectorAll(".topic-highlight-btn.active")
          .forEach((activeBtn) => {
            entries.push(...highlightButtonEntries(activeBtn));
          });
      }
      if (bookTypedHighlights) entries.push(...bookTypedHighlights.entries());
      const activeLabelBtn = topicBar ? topicBar.querySelector(".topic-label-btn.active") : null;
      if (activeLabelBtn && Array.isArray(activeLabelBtn._emphasisPhrases)) {
        activeLabelBtn._emphasisPhrases.forEach((p) => {
          if (p) {
            entries.push({
              phrase: p,
              className: "emphasis-highlight",
              scopeVerseKeys: activeLabelBtn._emphasisScopeKeys || null,
            });
          }
        });
      }
      if (activeLabelBtn && Array.isArray(activeLabelBtn._emphasis2Phrases)) {
        activeLabelBtn._emphasis2Phrases.forEach((p) => {
          if (p) {
            entries.push({
              phrase: p,
              className: "emphasis2-highlight",
              scopeVerseKeys: activeLabelBtn._emphasisScopeKeys || null,
            });
          }
        });
      }
      return normalizePhraseEntries(entries);
    }

    function reapplyBookRangeHighlights() {
      if (!activeRangeKeys.size) return;
      activeRangeKeys.forEach((vk) => {
        document
          .querySelectorAll(`[data-verse-key='${vk}']`)
          .forEach((el) => el.classList.add("verse-highlight"));
      });
    }

    function rerenderBookHighlights() {
      // 1. Reset verse text to originals
      resetVerseTextFromCache(bookVerseTextCache);
      // Remove range highlight class from all verse spans
      document
        .querySelectorAll(".bp-main .verse-highlight")
        .forEach((el) => el.classList.remove("verse-highlight"));
      // 2. Apply phrase highlights (search-highlight spans)
      applyPhraseHighlightsFromCache(bookVerseTextCache, collectBookPhrases());
      // 3. Re-apply verse range highlights on top
      reapplyBookRangeHighlights();
    }

    function activateBookWideRangeEntry(btn, entry) {
      const wasActive = btn.classList.contains("active");
      topicBar
        .querySelectorAll(".topic-btn")
        .forEach((b) => b.classList.remove("active"));
      activeRangeKeys.clear();
      if (wasActive) {
        rerenderBookHighlights();
        return;
      }

      const { verseKeys, firstKey } = buildBookWideLabelVerseKeys(
        entry,
        chapterMaxVerseMap,
      );
      verseKeys.forEach((vk) => activeRangeKeys.add(vk));
      if (!verseKeys.length) {
        rerenderBookHighlights();
        return;
      }
      btn.classList.add("active");
      rerenderBookHighlights();
      if (firstKey) {
        const first = document.querySelector(
          `.verse-text[data-verse-key='${firstKey}']`,
        );
        if (first) {
          first.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }

    function openBookWideOutlineReference(reference) {
      const targetBookId = getBookIdFromReference(reference);
      if (!targetBookId || !window.loadBibleBook) return;
      window.loadBibleBook(targetBookId, { preserveOrigin: true });
    }

    if (bookWideOutline.length) {
      bookWideOutline.forEach((outlineEntry) => {
        if (
          !outlineEntry ||
          typeof outlineEntry.outline !== "string" ||
          !Array.isArray(outlineEntry.verses)
        ) {
          return;
        }
        const btn = document.createElement("button");
        btn.className = "topic-btn topic-outline-btn topic-book-outline-btn";
        decorateTopicButtonWithReferences(
          btn,
          outlineEntry.outline,
          outlineEntry.references,
          outlineEntry.links,
          openBookWideOutlineReference,
          "Click for more",
          undefined,
          {
            title: outlineEntry.outline,
            sourcePassages: buildBookWideSourcePassages(bookId, outlineEntry.verses),
          },
          "Click a reference to open its book in Entire Book view",
        );
        decorateTopicButtonWithNote(
          btn,
          outlineEntry.note,
          "Show note",
        );
        // Same optional `color` tag as labels/highlights — used to set a
        // second, more detailed outline apart from the overview above it.
        applyTopicButtonColor(btn, outlineEntry.color);

        btn.onclick = () => {
          activateBookWideRangeEntry(btn, outlineEntry);
        };
        appendTopicButton(topicBar, btn, outlineEntry);
      });
    }

    // ── Left panel: bookWideLabels ────────────────────────────────────────────
    if (bookWideLabels.length) {
      bookWideLabels.forEach((labelEntry, labelIdx) => {
        if (
          !labelEntry ||
          !labelEntry.label ||
          !Array.isArray(labelEntry.verses)
        )
          return;
        const btn = document.createElement("button");
        btn.className = "topic-btn topic-label-btn";
        decorateTopicButtonWithReferences(
          btn,
          labelEntry.label,
          labelEntry.references,
          labelEntry.links,
          openBookWideOutlineReference,
          "Click for more",
          undefined,
          {
            title: labelEntry.label,
            sourcePassages: buildBookWideSourcePassages(bookId, labelEntry.verses),
          },
          "Click a reference to open its book in Entire Book view",
        );
        decorateTopicButtonWithNote(btn, labelEntry.note, "Show note");
        decorateTopicButtonWithSuggest(btn, {
          action: "correct",
          scope: "bookwide",
          bookId,
          chapterNum: null,
          entryKind: "label",
          entry: labelEntry,
          entryIndex: labelIdx,
        });
        applyTopicButtonColor(btn, labelEntry.color);
        if (labelEntry.emphasis || labelEntry.emphasis2) {
          const emphasisPhrases = normalizePhraseList(labelEntry.emphasis);
          const emphasis2Phrases = normalizePhraseList(labelEntry.emphasis2);
          if (emphasisPhrases.length || emphasis2Phrases.length) {
            const { verseKeys } = buildBookWideLabelVerseKeys(labelEntry, chapterMaxVerseMap);
            btn._emphasisPhrases = emphasisPhrases;
            btn._emphasis2Phrases = emphasis2Phrases;
            btn._emphasisScopeKeys = new Set(verseKeys);
          }
        }
        btn.onclick = () => {
          activateBookWideRangeEntry(btn, labelEntry);
        };
        appendTopicButton(topicBar, btn, labelEntry);
      });
    }
    if (topicBar) {
      topicBar.appendChild(
        buildSuggestNewLink("label", { scope: "bookwide", bookId, chapterNum: null }),
      );
      const leftHints = buildOffToggleHints(true);
      topicBar.appendChild(leftHints.outlineHint);
      topicBar.appendChild(leftHints.notesHint);
    }

    // ── Right panel: sticky toggle + search field + bookWideHighlights ────────
    let bookHighlightBar = null;
    if (aside) {
      // Sticky toggle (reuse existing renderer from app.js if available)
      if (window.renderStickyHighlightToggle) {
        window.renderStickyHighlightToggle(aside);
      }

      aside
        .querySelectorAll(
          ".bp-hl-field, .bp-study-notes-hint, .bp-outline-hint",
        )
        .forEach((el) => el.remove());

      // Typed highlight fields — see buildTypedHighlightFields(). Phrases
      // typed in chapter view carry over, so they are lit straight away.
      const stickyControls = aside.querySelector(".bp-sidebar-sticky-controls");
      bookTypedHighlights = buildTypedHighlightFields({
        isBook: true,
        insert: (row) => {
          if (stickyControls) stickyControls.appendChild(row);
          else aside.insertBefore(row, aside.firstChild);
        },
        getCache: () => bookVerseTextCache,
        onChange: () => rerenderBookHighlights(),
      });
      if (bookTypedHighlights.hasAny()) {
        applyPhraseHighlightsFromCache(bookVerseTextCache, collectBookPhrases());
      }
      bookTypedHighlights.refresh();
      // Outline hint only ever shows on the left panel (topicBar) — outline
      // buttons never render on the right. Notes hint shows on both.
      const { notesHint } = buildOffToggleHints(true);
      if (stickyControls) {
        stickyControls.appendChild(notesHint);
      } else {
        aside.appendChild(notesHint);
      }

      // Highlight buttons from bookWideHighlights (bar always created, even
      // with zero entries, so the "+ Suggest a new highlight" link always
      // has somewhere to live).
      {
        bookHighlightBar = document.createElement("div");
        bookHighlightBar.id = "book-highlight-bar";
        bookHighlightBar.style.cssText =
          "display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;";
        (aside.querySelector(".bp-sidebar__scroll-body") || aside).appendChild(
          bookHighlightBar,
        );

        bookWideHighlights.forEach((entry, entryIdx) => {
          const label =
            typeof entry?.highlight === "string" ? entry.highlight.trim() : "";
          const phrases = normalizePhraseList(entry?.text);
          const phrases2 = normalizePhraseList(entry?.text2);
          const phrases3 = normalizePhraseList(entry?.text3);
          if (!label || (!phrases.length && !phrases2.length && !phrases3.length)) return;
          const btn = document.createElement("button");
          btn.appendChild(document.createTextNode(label));
          btn.className = "topic-btn topic-highlight-btn";
          btn._highlightPhrases = phrases;
          btn._highlight2Phrases = phrases2;
          btn._highlight3Phrases = phrases3;
          btn.onclick = () => {
            const stickyToggle = document.getElementById(
              "sticky-highlight-toggle",
            );
            const stickyMode = !!(stickyToggle && stickyToggle.checked);
            if (stickyMode) {
              btn.classList.toggle("active");
            } else {
              const wasActive = btn.classList.contains("active");
              bookHighlightBar
                .querySelectorAll(".topic-highlight-btn")
                .forEach((b) => b.classList.remove("active"));
              if (!wasActive) btn.classList.add("active");
            }
            rerenderBookHighlights();
          };
          decorateTopicButtonWithSuggest(btn, {
            action: "correct",
            scope: "bookwide",
            bookId,
            chapterNum: null,
            entryKind: "highlight",
            entry,
            entryIndex: entryIdx,
          });
          applyTopicButtonColor(btn, entry.color);
          appendTopicButton(bookHighlightBar, btn, entry);
        });
        bookHighlightBar.appendChild(
          buildSuggestNewLink("highlight", {
            scope: "bookwide",
            bookId,
            chapterNum: null,
          }),
        );

        // Wire sticky toggle change to rerender
        const stickyToggle = document.getElementById("sticky-highlight-toggle");
        if (stickyToggle) {
          clearBoundListener(
            stickyToggle,
            "change",
            "__bpChapterHighlightSyncHandler",
          );
          bindSingleListener(
            stickyToggle,
            "change",
            "__bpBookHighlightSyncHandler",
            () => {
              if (!bookHighlightBar) return;
              if (!stickyToggle.checked) {
                const activeBtns = Array.from(
                  bookHighlightBar.querySelectorAll(
                    ".topic-highlight-btn.active",
                  ),
                );
                bookHighlightBar
                  .querySelectorAll(".topic-highlight-btn")
                  .forEach((b) => b.classList.remove("active"));
                if (activeBtns.length)
                  activeBtns[activeBtns.length - 1].classList.add("active");
              }
              rerenderBookHighlights();
            },
          );
        }
      }

      // ── Chiasms section: bottom of the right panel, only when present ──────
      renderChiasmSection(aside, bookWideChiasms, (part) => {
        const els = [];
        const { verseKeys } = buildBookWideLabelVerseKeys(
          part,
          chapterMaxVerseMap,
        );
        verseKeys.forEach((k) => {
          document
            .querySelectorAll(`[data-verse-key='${k}']`)
            .forEach((el) => els.push(el));
        });
        return els;
      });
    }

    updateFooterCharCount(charCount, "");
  } catch (e) {
    main.innerHTML = `<div class="error">Failed to load entire book.</div>`;
    if (topicBar) topicBar.innerHTML = "";
  }
}

// Helper: update main content
function updateMainContent(main, html) {
  main.innerHTML = html;
}

// Helper: update aside/sidebar
function updateAside(aside, content = "") {
  if (aside) aside.innerHTML = content;
}

// Helper: update topic bar
function updateTopicBar(topicBar, content = "") {
  if (topicBar) topicBar.innerHTML = content;
}

// Helper: update character count/footer
function updateFooterCharCount(charCount, topWordsStr) {
  const footer = document.querySelector(".bp-footer");
  if (footer) {
    let cc = document.getElementById("bp-char-count");
    if (cc) {
      cc.textContent =
        `Character count: ${charCount}` +
        (topWordsStr ? ` | ${topWordsStr}` : "");
    }
  }
}

// Helper: create a topic button
function createTopicButton(topic, topicBar, onClick) {
  const btn = document.createElement("button");
  btn.textContent = topic.label || topic.outline || topic.highlight;
  btn.className = topic.label
    ? "topic-btn topic-label-btn"
    : topic.outline
      ? "topic-btn topic-outline-btn"
      : "topic-btn topic-highlight-btn";
  btn.onclick = onClick;
  topicBar.appendChild(btn);
  return btn;
}

// Helper: create highlightBar if needed
function ensureHighlightBar(aside) {
  let highlightBar = document.getElementById("chapter-highlight-bar");
  if (!highlightBar && aside) {
    highlightBar = document.createElement("div");
    highlightBar.id = "chapter-highlight-bar";
    highlightBar.style.display = "flex";
    highlightBar.style.flexWrap = "wrap";
    highlightBar.style.gap = "6px";
    highlightBar.style.margin = "12px 0";
    (aside.querySelector(".bp-sidebar__scroll-body") || aside).appendChild(
      highlightBar,
    );
  }
  if (highlightBar) highlightBar.innerHTML = "";
  return highlightBar;
}

// Helper to get topic filename for a book
function getTopicFilename(bid) {
  const idx = bookOrder.indexOf(bid);
  if (idx === -1) return null;
  const num = (idx + 1).toString().padStart(3, "0");
  return `data/topics/${num}_${bid}_BSB.json`;
}

// data/layout/NNN_BOOK_BSB.json — generated by js/build-bible-layout.js.
function getLayoutFilename(bid) {
  const idx = bookOrder.indexOf(bid);
  if (idx === -1) return null;
  const num = (idx + 1).toString().padStart(3, "0");
  return `data/layout/${num}_${bid}_BSB.json`;
}

function getBookWideFilename(bid) {
  const idx = bookOrder.indexOf(bid);
  if (idx === -1) return null;
  const num = (idx + 1).toString().padStart(3, "0");
  return `data/bookwide/${num}_${bid}_BSB.json`;
}

// verse param format: "7" (single verse) or "7-11" (range), e.g. from
// BiblePlaces: ?book=ACT&chapter=12&verse=7-11
function parseDeepLinkVerseParam(rawVerse) {
  const trimmed = (rawVerse || "").trim();
  if (!trimmed) return { verseStart: null, verseEnd: null };
  const match = trimmed.match(/^(\d+)(?:-(\d+))?$/);
  if (!match) return { verseStart: null, verseEnd: null };
  const verseStart = parseInt(match[1], 10);
  const verseEnd = match[2] ? parseInt(match[2], 10) : null;
  if (!Number.isInteger(verseStart) || verseStart < 1) {
    return { verseStart: null, verseEnd: null };
  }
  return {
    verseStart,
    verseEnd:
      Number.isInteger(verseEnd) && verseEnd >= verseStart ? verseEnd : null,
  };
}

function parseChapterDeepLink() {
  if (typeof window === "undefined" || !window.location) return null;
  const params = new URLSearchParams(window.location.search || "");
  const rawBookParam = (params.get("book") || "").trim();
  const rawChapter = (params.get("chapter") || "").trim();
  if (!rawBookParam || !rawChapter) return null;

  // Accept the canonical 3-letter USFM id, but also any alias the jump box
  // accepts ("ACTS", "Acts", "1 John", "Psalms"), so hand-typed links from
  // other apps don't silently fall back to the last-read chapter.
  const rawBook = bookOrder.includes(rawBookParam.toUpperCase())
    ? rawBookParam.toUpperCase()
    : resolveBookAlias(rawBookParam);
  if (!rawBook) return null;

  const chapterNum = parseInt(rawChapter, 10);
  if (!Number.isInteger(chapterNum) || chapterNum < 1) return null;

  const { verseStart, verseEnd } = parseDeepLinkVerseParam(params.get("verse"));

  return { bookId: rawBook, chapterNum, verseStart, verseEnd };
}

// `verseStart`/`verseEnd` are optional; when given, the URL carries a
// `verse=` param in the same format parseDeepLinkVerseParam() reads.
function buildChapterUrl(bookId, chapterNum, verseStart = null, verseEnd = null) {
  const normalizedBook = String(bookId || "").toUpperCase();
  const normalizedChapter = parseInt(chapterNum, 10);
  if (!bookOrder.includes(normalizedBook)) return null;
  if (!Number.isInteger(normalizedChapter) || normalizedChapter < 1)
    return null;
  const verseParam = formatVerseParam(verseStart, verseEnd);
  const origin =
    typeof window !== "undefined" && window.location
      ? window.location.origin
      : "";
  const path =
    typeof window !== "undefined" && window.location
      ? window.location.pathname
      : "/";
  return `${origin}${path}?book=${normalizedBook}&chapter=${normalizedChapter}${verseParam ? `&verse=${verseParam}` : ""}`;
}

// Optionally, call on load
if (typeof window !== "undefined") {
  window.loadBibleChapter = loadBibleChapter;
  window.loadBibleBook = loadBibleBook;
  window.buildBibleChapterUrl = buildChapterUrl;
  window.bookNames = bookNames;
  window.bookOrder = bookOrder;
  window.parseBookChapterInput = parseBookChapterInput;
  window.autoHighlightVerseRange = autoHighlightVerseRange;
  // Cached bible.json for js/bp-rsvp.js (a separate module), so the Focus
  // Reader never fetches the 6 MB file a second time.
  window.bpGetBibleData = getBibleData;
  window.bookNameFor = (id) => bookNames[id] || id;
  document.addEventListener("DOMContentLoaded", () => {
    let bookId = "MAT";
    let chapterNum = 1;
    const deepLink = parseChapterDeepLink();
    if (deepLink) {
      bookId = deepLink.bookId;
      chapterNum = deepLink.chapterNum;
    } else if (window.localStorage) {
      const lastBook = localStorage.getItem("bibleLastBook");
      const lastChapter = localStorage.getItem("bibleLastChapter");
      if (lastBook && lastChapter) {
        bookId = lastBook;
        chapterNum = parseInt(lastChapter, 10) || 1;
      }
    }
    loadBibleChapter(
      bookId,
      chapterNum,
      true,
      deepLink && deepLink.verseStart ? deepLink : null,
    );
    if (deepLink && deepLink.verseStart) {
      setTimeout(() => {
        autoHighlightVerseRange(chapterNum, deepLink.verseStart, deepLink.verseEnd);
      }, 500);
    }
    // Add topic bar under chapter nav in left sidebar
    const nav = document.querySelector(".bp-sidebar--left");
    if (nav && !document.getElementById("chapter-topic-bar")) {
      const topicBar = document.createElement("div");
      topicBar.id = "chapter-topic-bar";
      topicBar.style.display = "flex";
      topicBar.style.flexWrap = "wrap";
      topicBar.style.gap = "6px";
      topicBar.style.margin = "12px 0";
      nav.insertBefore(topicBar, nav.children[1]);
    }
    maybeResumeSuggestDraft();
    initAccountWidget();
  });
}
