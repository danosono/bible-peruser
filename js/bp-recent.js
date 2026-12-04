// js/bp-recent.js — "Recent" list in the header, between the back/forward
// arrows.
//
// Not a copy of browser history (a page cannot read that, and the browser
// already shows it on a right-click of its own Back button). This is a short
// list of passages recently visited, kept in localStorage, so it survives
// closing the tab and is there in the installed app, which has no browser
// Back button at all. Its main use: getting back to where you were after
// following a trail of cross-references.
//
// Deliberately independent of history: choosing an entry is an ordinary new
// navigation (loadBibleChapter), so there is no index to keep in step with
// back/forward. The only hook into the rest of the app is one call to
// window.bpRecent.record() from updateChapterNav() in app.js.
import { bookNames } from "./bible-utils.js";

const STORAGE_KEY = "bpRecentPassages";
const MAX_ENTRIES = 12;

const btn = document.getElementById("bp-recent-btn");

function readList() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e) => e && typeof e.b === "string" && bookNames[e.b] && Number.isInteger(e.c) && e.c > 0,
    );
  } catch (_) {
    return [];
  }
}

function writeList(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_ENTRIES)));
  } catch (_) {
    /* storage unavailable: the list just does not persist */
  }
}

// Newest first, one entry per chapter. Reading straight through a book
// (chapter N → N±1) moves the newest entry along instead of adding one per
// chapter, so a reading session does not push everything else off the list.
function record(bookId, chapterNum) {
  if (!bookNames[bookId] || !Number.isInteger(chapterNum)) return;
  let list = readList();
  const top = list[0];
  if (top && top.b === bookId && top.c === chapterNum) return;
  if (top && top.b === bookId && Math.abs(top.c - chapterNum) === 1) list.shift();
  list = list.filter((e) => !(e.b === bookId && e.c === chapterNum));
  list.unshift({ b: bookId, c: chapterNum });
  writeList(list);
}

// ── Panel ─────────────────────────────────────────────────────────────────
let panel = null;

function isOpen() {
  return !!(panel && panel.isConnected);
}

function closePanel(refocus = false) {
  if (!isOpen()) return;
  panel.remove();
  panel = null;
  btn.setAttribute("aria-expanded", "false");
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  document.removeEventListener("keydown", onKeydown, true);
  window.removeEventListener("resize", onResize);
  if (refocus) btn.focus({ preventScroll: true });
}

function onResize() {
  closePanel();
}

function onOutsidePointer(e) {
  if (panel.contains(e.target) || btn.contains(e.target)) return;
  closePanel();
}

function items() {
  return Array.from(panel.querySelectorAll(".bp-recent__item, .bp-recent__clear"));
}

function onKeydown(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closePanel(true);
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const els = items();
  if (!els.length) return;
  e.preventDefault();
  const idx = els.indexOf(document.activeElement);
  const next =
    e.key === "ArrowDown"
      ? els[Math.min(els.length - 1, idx + 1)]
      : idx <= 0
        ? btn
        : els[idx - 1];
  next.focus({ preventScroll: true });
}

function openPanel() {
  const currentBook = window._currentBookId;
  const currentChapter = window._currentChapterNum;
  const list = readList().filter((e) => !(e.b === currentBook && e.c === currentChapter));

  panel = document.createElement("div");
  panel.className = "bp-recent-panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "Recently visited passages");

  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "bp-recent__empty";
    empty.textContent = "Other passages you visit will be listed here.";
    panel.appendChild(empty);
  } else {
    for (const entry of list) {
      // A real link, so middle-click / Ctrl+click open a new tab natively.
      const a = document.createElement("a");
      a.className = "bp-recent__item";
      a.href = window.buildBibleChapterUrl
        ? window.buildBibleChapterUrl(entry.b, entry.c)
        : `?book=${entry.b}&chapter=${entry.c}`;
      a.textContent = `${bookNames[entry.b]} ${entry.c}`;
      a.addEventListener("click", (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        if (!window.loadBibleChapter) return;
        e.preventDefault();
        closePanel();
        window.loadBibleChapter(entry.b, entry.c);
      });
      panel.appendChild(a);
    }
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "bp-recent__clear";
    clear.textContent = "Clear list";
    clear.addEventListener("click", () => {
      writeList([]);
      // Keep the chapter being read as the newest entry.
      if (currentBook && Number.isInteger(currentChapter)) record(currentBook, currentChapter);
      closePanel(true);
    });
    panel.appendChild(clear);
  }

  document.body.appendChild(panel);
  const r = btn.getBoundingClientRect();
  const margin = 8;
  const width = panel.offsetWidth;
  let left = r.left + r.width / 2 - width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - margin - width));
  const top = r.bottom + 8;
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
  panel.style.maxHeight = `${Math.max(120, Math.round(window.innerHeight - top - margin))}px`;

  btn.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", onOutsidePointer, true);
  document.addEventListener("keydown", onKeydown, true);
  window.addEventListener("resize", onResize);
}

if (btn) {
  btn.addEventListener("click", () => {
    if (isOpen()) closePanel();
    else openPanel();
  });
}

window.bpRecent = { record };
