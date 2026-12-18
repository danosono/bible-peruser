// js/app.js - Bible Peruser

// Capture debug flag immediately before any pushState can strip it.
// Also persist to sessionStorage so it survives navigation.
(function () {
  if (/[?&]debug/.test(location.search) || /[?&]debug/.test(location.href)) {
    sessionStorage.setItem("_bpDebug", "1");
  }
  if (sessionStorage.getItem("_bpDebug")) {
    var panel = document.createElement("div");
    panel.id = "bp-debug-panel";
    panel.style.cssText =
      "position:fixed;bottom:8px;left:8px;background:rgba(0,0,0,0.88);color:#0f0;" +
      "font:11px monospace;padding:8px 10px;z-index:99999;max-width:360px;" +
      "border-radius:4px;line-height:1.7;pointer-events:none;";
    var statusLine = document.createElement("div");
    panel.appendChild(statusLine);
    var closeBtn = document.createElement("div");
    closeBtn.textContent = "[x] close debug";
    closeBtn.style.cssText = "cursor:pointer;color:#f88;margin-top:4px;pointer-events:auto;";
    closeBtn.onclick = function () {
      sessionStorage.removeItem("_bpDebug");
      panel.remove();
    };
    panel.appendChild(closeBtn);
    document.body.appendChild(panel);
    function _bpUpdateStatus() {
      var bp = typeof bpGetBreakpoint === "function" ? bpGetBreakpoint() : "?";
      statusLine.textContent =
        "DPR: " + window.devicePixelRatio +
        " | " + window.innerWidth + "\xD7" + window.innerHeight +
        " | BP: " + bp;
    }
    window.addEventListener("resize", _bpUpdateStatus);
    window.onerror = function (msg, src, line) {
      var errEl = document.createElement("div");
      errEl.style.color = "#f55";
      errEl.textContent =
        "ERR " + (src ? src.split("/").pop() : "?") + ":" + line + " — " + msg;
      panel.appendChild(errEl);
      return false;
    };
    _bpUpdateStatus();
  }
}());

// Install-as-app support. Chromium (desktop + Android) fires
// beforeinstallprompt when the page is installable and not yet installed;
// it can arrive before DOMContentLoaded, so listen here. Safari and Firefox
// never fire it, so canPrompt() stays false there and the UI that offers
// installing (the About modal) simply doesn't show the offer.
// Android is left entirely to Chrome: it shows its own install banner
// there, which works well and which preventDefault() would suppress — so
// on Android the event is neither prevented nor kept.
(function () {
  var deferred = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    if (/Android/i.test(navigator.userAgent)) return;
    e.preventDefault();
    deferred = e;
    document.dispatchEvent(new Event("bp-install-change"));
  });
  window.addEventListener("appinstalled", function () {
    deferred = null;
    document.dispatchEvent(new Event("bp-install-change"));
  });
  window.bpInstall = {
    canPrompt: function () {
      return !!deferred;
    },
    // Resolves true if the user accepted. The event is single-use.
    prompt: async function () {
      if (!deferred) return false;
      var evt = deferred;
      deferred = null;
      document.dispatchEvent(new Event("bp-install-change"));
      try {
        evt.prompt();
        var choice = await evt.userChoice;
        return !!choice && choice.outcome === "accepted";
      } catch (err) {
        return false;
      }
    },
    isStandalone: function () {
      return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true
      );
    },
  };
}());

// Mobile layout is default-on below 900px. ?mobile=0 opts out for the
// session (survives pushState navigation, like the debug flag) as a debug
// escape hatch; ?mobile=1 re-enables.
(function () {
  if (/[?&]mobile=0/.test(location.search)) {
    sessionStorage.setItem("_bpMobileOff", "1");
  } else if (/[?&]mobile=1/.test(location.search)) {
    sessionStorage.removeItem("_bpMobileOff");
  }
  if (!sessionStorage.getItem("_bpMobileOff")) {
    document.documentElement.classList.add("bp-mobile");
  }
}());

function bpGetBreakpoint() {
  const w = window.innerWidth;
  if (w < 900) return "mobile";
  if (w >= 3000) return "ultrawide";
  return "hd";
}

function bpIsMobileMode() {
  return (
    window.innerWidth < 900 &&
    document.documentElement.classList.contains("bp-mobile")
  );
}
// bible-loader.js (separate module) checks this for popup positioning.
window.bpIsMobileMode = bpIsMobileMode;

let _bpLastUiMode = null;
// Moves the 66-book strip into the top drawer when the mobile layout is
// active (and back out on desktop), and re-renders the current view when the
// 899/900 boundary is crossed so the JS-chosen column/font classes match the
// new width (column classes are otherwise only computed on chapter load).
function bpSyncMobileUi() {
  const mode = bpIsMobileMode() ? "mobile" : "desktop";
  if (mode === _bpLastUiMode) return;
  const leftSidebar = document.querySelector(".bp-sidebar--left");
  const strip = document.querySelector(".bp-book-scrollbar-container");
  const layoutContainer = document.querySelector(".bp-layout-container");
  if (!leftSidebar || !strip || !layoutContainer) return;
  // Wait until the chapter nav shell has been injected: the book strip must
  // only ever be APPENDED after it, because bible-loader inserts
  // #chapter-topic-bar at nav.children[1] assuming .chapter-nav-sticky is
  // children[0].
  if (!leftSidebar.querySelector(".chapter-nav-sticky")) return;

  if (mode === "mobile") {
    leftSidebar.appendChild(strip);
  } else if (strip.parentElement !== layoutContainer) {
    layoutContainer.appendChild(strip);
  }

  // Moves the Notes/Book/Timeline/People/Places button row into the bottom
  // drawer's sticky (non-scrolling) controls on mobile — icon-only there via
  // CSS — and back into the desktop footer otherwise. Guarded independently
  // of the book-strip lookups above since it doesn't depend on them.
  const footer = document.querySelector(".bp-footer");
  const stickyControls = document.querySelector(".bp-sidebar-sticky-controls");
  const metaBtnRow = document.getElementById("bp-meta-btn-row");
  if (footer && stickyControls && metaBtnRow) {
    if (mode === "mobile") {
      stickyControls.appendChild(metaBtnRow);
    } else if (metaBtnRow.parentElement !== footer) {
      footer.appendChild(metaBtnRow);
    }
  }

  const crossed = _bpLastUiMode !== null;
  _bpLastUiMode = mode;
  if (crossed && window._currentBookId) {
    if (window._currentViewMode === "entireBook" && window.loadBibleBook) {
      window.loadBibleBook(window._currentBookId, {
        preserveOrigin: true,
        skipBookHistory: true,
      });
    } else if (window.loadBibleChapter) {
      window.loadBibleChapter(
        window._currentBookId,
        window._currentChapterNum || 1,
        false,
      );
    }
  }
}

function bpHandleBreakpoint() {
  bpSyncMobileUi();
}

let _bpResizeTimer = null;
window.addEventListener("resize", () => {
  if (_bpResizeTimer) clearTimeout(_bpResizeTimer);
  _bpResizeTimer = setTimeout(bpHandleBreakpoint, 250);
});

document.addEventListener("DOMContentLoaded", () => {
  let bpBibleDataPromise = null;

  function getBibleDataForJump() {
    if (!bpBibleDataPromise) {
      bpBibleDataPromise = fetch("data/bible.json").then((r) => {
        if (!r.ok) throw new Error("Failed to load bible.json");
        return r.json();
      });
    }
    return bpBibleDataPromise;
  }

  async function getChapterCountForBook(bookId) {
    const data = await getBibleDataForJump();
    const book = Array.isArray(data?.books)
      ? data.books.find((b) => b.id === bookId)
      : null;
    if (!book) return null;
    if (Number.isInteger(book.chapterCount) && book.chapterCount > 0) {
      return book.chapterCount;
    }
    if (Array.isArray(book.chapters)) {
      return book.chapters.length;
    }
    return null;
  }

  async function getVerseCountForChapter(bookId, chapterNum) {
    const data = await getBibleDataForJump();
    const book = Array.isArray(data?.books)
      ? data.books.find((b) => b.id === bookId)
      : null;
    const chapter = Array.isArray(book?.chapters)
      ? book.chapters.find((c) => c.number === chapterNum)
      : null;
    return Array.isArray(chapter?.verses) ? chapter.verses.length : null;
  }

  // Update the selected book button in the horizontal scrollbar
  function updateBookScrollbar(bookId) {
    const bookBar = document.getElementById("bp-book-scrollbar");
    if (!bookBar) return;
    bookBar.querySelectorAll(".bp-book-scrollbar__btn").forEach((btn) => {
      if (btn.dataset.book === bookId) {
        btn.classList.add("selected");
        // Optionally scroll into view
        btn.scrollIntoView({
          behavior: "smooth",
          inline: "center",
          block: "nearest",
        });
      } else {
        btn.classList.remove("selected");
      }
    });
  }
  // Expose updateBookScrollbar globally
  window.updateBookScrollbar = updateBookScrollbar;
  // --- Back/Forward Navigation Buttons ---
  const backBtn = document.getElementById("bp-nav-back");
  const forwardBtn = document.getElementById("bp-nav-forward");
  function updateNavButtons() {
    if (backBtn) backBtn.disabled = window.history.length <= 1;
    if (forwardBtn) forwardBtn.disabled = false;
    // Always show pointer cursor for forward
    forwardBtn.style.cursor = "pointer";
  }
  if (backBtn && forwardBtn) {
    backBtn.onclick = () => window.history.back();
    forwardBtn.onclick = () => window.history.forward();
    window.addEventListener("popstate", (e) => {
      // Only reload chapter if state exists
      if (
        e.state &&
        e.state.bookId &&
        e.state.chapterNum &&
        window.loadBibleChapter
      ) {
        window.loadBibleChapter(e.state.bookId, e.state.chapterNum, false);
        // Restore the verse highlight the entry was pushed with (jump box,
        // cross-reference, deep link) so back/forward reproduces it.
        const { chapterNum, verseStart, verseEnd } = e.state;
        if (
          Number.isInteger(verseStart) &&
          verseStart > 0 &&
          window.autoHighlightVerseRange
        ) {
          setTimeout(() => {
            window.autoHighlightVerseRange(chapterNum, verseStart, verseEnd);
          }, 500);
        }
      }
      updateNavButtons();
    });
    updateNavButtons();
  }
  bpHandleBreakpoint();

  function getCurrentChapterLink() {
    const bookId = window._currentBookId;
    const chapterNum = window._currentChapterNum;
    if (
      window.buildBibleChapterUrl &&
      typeof bookId === "string" &&
      Number.isInteger(chapterNum)
    ) {
      // Carry the verse the current URL was pushed with (if any) so a shared
      // link reproduces the highlight. Sidebar clicks never write the URL, so
      // this is only ever a verse the reader explicitly navigated to.
      let verseStart = null;
      let verseEnd = null;
      const rawVerse = new URLSearchParams(window.location.search || "").get(
        "verse",
      );
      const verseMatch = (rawVerse || "").trim().match(/^(\d+)(?:-(\d+))?$/);
      if (verseMatch) {
        verseStart = parseInt(verseMatch[1], 10);
        verseEnd = verseMatch[2] ? parseInt(verseMatch[2], 10) : null;
      }
      const builtUrl = window.buildBibleChapterUrl(
        bookId,
        chapterNum,
        verseStart,
        verseEnd,
      );
      if (builtUrl) return builtUrl;
    }
    return window.location.href;
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.left = "-9999px";
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    document.body.removeChild(temp);
  }

  function flashButtonText(button, nextText, defaultText, ms = 1500) {
    if (!button) return;
    button.textContent = nextText;
    setTimeout(() => {
      button.textContent = defaultText;
    }, ms);
  }

  function flashButtonHtml(button, nextHtml, restoreHtml, ms = 1500) {
    if (!button) return;
    button.innerHTML = nextHtml;
    setTimeout(() => {
      button.innerHTML = restoreHtml;
    }, ms);
  }

  const desktopCopyLinkBtn = document.getElementById("bp-copy-link-btn");
  if (desktopCopyLinkBtn) {
    const desktopCopyLinkIconHtml = desktopCopyLinkBtn.innerHTML;
    const desktopCopyLinkCheckHtml =
      '<svg class="bp-header__copy-link-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg>';
    desktopCopyLinkBtn.onclick = async () => {
      try {
        await copyTextToClipboard(getCurrentChapterLink());
        flashButtonHtml(desktopCopyLinkBtn, desktopCopyLinkCheckHtml, desktopCopyLinkIconHtml);
      } catch {
        flashButtonHtml(desktopCopyLinkBtn, "Copy Failed", desktopCopyLinkIconHtml, 1800);
      }
    };
  }

  // Phone layout's copy-link button, beside the Sticky Highlights checkbox in
  // the bottom drawer (the header button above is hidden there). An installed
  // app has no address bar, so this is the only way to get the page's link.
  // Delegated: the toggle bar can be rebuilt by renderStickyHighlightToggle().
  document.addEventListener("click", async (event) => {
    const btn = event.target.closest(".bp-sticky-copy-link");
    if (!btn) return;
    try {
      await copyTextToClipboard(getCurrentChapterLink());
      flashButtonText(btn, "Copied", "Copy link");
    } catch {
      flashButtonText(btn, "Copy failed", "Copy link", 1800);
    }
  });

  function openAboutModal() {
    document.querySelectorAll(".bp-about-overlay").forEach((el) => el.remove());

    const overlay = document.createElement("div");
    overlay.className = "bp-about-overlay";

    const modal = document.createElement("div");
    modal.className = "bp-about-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "About Bible Peruser");
    overlay.appendChild(modal);

    const header = document.createElement("div");
    header.className = "bp-about-modal__header";

    const title = document.createElement("h2");
    title.className = "bp-about-modal__title";
    title.textContent = "About Bible Peruser";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bp-about-modal__close";
    closeBtn.innerHTML = "&#x2715;";
    closeBtn.setAttribute("aria-label", "Close");

    const keysBtn = document.createElement("button");
    keysBtn.type = "button";
    keysBtn.className = "bp-about-modal__keys-btn";
    keysBtn.title = "Keyboard shortcuts";
    keysBtn.setAttribute("aria-label", "Keyboard shortcuts");
    keysBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="2" y="6" width="20" height="12" rx="2"></rect>' +
      '<path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"></path></svg>';
    keysBtn.addEventListener("click", () => openShortcutsModal());

    header.appendChild(title);
    header.appendChild(keysBtn);
    header.appendChild(closeBtn);
    modal.appendChild(header);
    if (typeof window.bpAttachModalDrag === "function") {
      window.bpAttachModalDrag(modal, header);
    }

    const body = document.createElement("div");
    body.className = "bp-about-modal__body";
    body.innerHTML =
      "<p>Bible Peruser puts the Biblical text front and center. Read it — everything else here is in support of that, and most of it can be hidden: the Outline and Notes switches along the bottom turn off the outline and the study notes/highlights.</p>" +
      "<p>On the left panel, the blue buttons give each chapter's outline; the buttons below them hold custom study labels/notes with verse references, links, and emphasis.</p>" +
      "<p>The right panel holds highlight controls and any chiasms present in the chapter.</p>" +
      "<p>Along the bottom: buttons to highlight the chapter's most frequent words, a Book Summary, a Timeline centered on the current chapter, and buttons to display People and Places who appear in the chapter — with links out to Gospelgo's " +
      '<a href="https://bibleplaces.gospelgo.org/" target="_blank" rel="noopener">Bible Places</a> live map and ' +
      '<a href="https://bible-explorer.gospelgo.org/" target="_blank" rel="noopener">Bible Explorer</a>, which locates verses by topic.</p>' +
      "<p>Spot something worth adding? Make a free account to suggest an edit, or your own labels and highlights — look for the ✏️ icon next to any button (on hover).</p>" +
      "<p>The box in the header takes a reference (mat4, jn 3:16) to go straight there, or any word or phrase to search the whole Bible — click a result to open that verse.</p>" +
      "<p>Switch to Entire Book (top left) to view the entire book with similar features.</p>" +
      "<p>The eye button in the chapter header opens the Focus Reader, which shows the text one word at a time at a pace you set — a reading technique known as Rapid Serial Visual Presentation (RSVP). Useful as a pacer, and for anyone who finds a page of text hard to track. Its “On page” setting marks each word in the chapter itself instead, at the same pace.</p>" +
      '<p>The Bible text is the <a href="https://bereanbible.com/" target="_blank" rel="noopener">Berean Standard Bible</a>.</p>' +
      "<p>Even the features have features — open any window here and look for more inside.</p>";
    modal.appendChild(body);

    const donateWrap = document.createElement("div");
    donateWrap.className = "bp-about-modal__donate-wrap";
    // Only where the browser says installing is possible right now (see
    // window.bpInstall) — never a dead button.
    const installBtn = document.createElement("button");
    installBtn.type = "button";
    installBtn.className =
      "bp-about-modal__donate-link bp-about-modal__install-btn";
    installBtn.textContent = "Install as an app";
    installBtn.title =
      "Opens Bible Peruser in its own window, with an icon you can pin to your taskbar or home screen";
    installBtn.addEventListener("click", () => window.bpInstall.prompt());
    const syncInstallBtn = () => {
      installBtn.hidden = !window.bpInstall.canPrompt();
    };
    syncInstallBtn();
    document.addEventListener("bp-install-change", syncInstallBtn);
    donateWrap.appendChild(installBtn);
    const donateLink = document.createElement("a");
    donateLink.className = "bp-about-modal__donate-link";
    donateLink.href = "https://gospelgo.org/donate/";
    donateLink.target = "_blank";
    donateLink.rel = "noopener";
    donateLink.textContent = "Donate";
    donateWrap.appendChild(donateLink);
    const donateNote = document.createElement("div");
    donateNote.className = "bp-about-modal__donate-note";
    donateNote.textContent = "Donations are welcome, but zero pressure.";
    donateWrap.appendChild(donateNote);
    // Browsers that can't install (Firefox, Safari) get one line saying
    // where it is possible. Not shown in Chromium: there a missing button
    // almost always means it's already installed.
    const isChromium =
      !!navigator.userAgentData || /Chrome\//.test(navigator.userAgent);
    if (!isChromium && !window.bpInstall.isStandalone()) {
      const installNote = document.createElement("div");
      installNote.className = "bp-about-modal__donate-note";
      installNote.textContent =
        "Bible Peruser can be installed as an app from Chrome or Edge.";
      donateWrap.appendChild(installNote);
    }
    modal.appendChild(donateWrap);

    function closeModal() {
      document.removeEventListener("keydown", onKeydown);
      document.removeEventListener("bp-install-change", syncInstallBtn);
      overlay.remove();
    }
    function onKeydown(e) {
      if (e.key === "Escape") closeModal();
    }
    // No click-outside-to-close: the overlay is pointer-events:none outside
    // the modal box (see .bp-about-overlay) so a click on the page behind it
    // reaches the page instead of closing this modal — close via the ✕
    // button or Escape.
    closeBtn.addEventListener("click", closeModal);
    document.addEventListener("keydown", onKeydown);

    document.body.appendChild(overlay);
  }

  // ── Keyboard shortcuts modal (opened from the About modal's keyboard
  // icon, or by pressing ? anywhere). Reuses the About modal's styling.
  // This table is the human-readable twin of bpGlobalKeydown() below —
  // keep the two in step.
  const BP_SHORTCUT_ROWS = [
    ["↑ / ↓", "Scroll the text a few lines", "Same"],
    ["PgUp / PgDn, Space", "Scroll a screen (Shift+Space scrolls up)", "Same"],
    ["Home / End", "Top / bottom of the chapter", "Top / bottom of the book"],
    ["← / →", "Previous / next chapter", "Jump to previous / next chapter heading"],
    ["+ / −", "Font size up / down", "Same"],
    ["0", "Reset font size", "Same"],
    ["?", "Show this list", "Same"],
    ["Esc", "Close any open window", "Same"],
  ];

  function openShortcutsModal() {
    document.querySelectorAll(".bp-shortcuts-overlay").forEach((el) => el.remove());

    const overlay = document.createElement("div");
    overlay.className = "bp-about-overlay bp-shortcuts-overlay";

    const modal = document.createElement("div");
    modal.className = "bp-about-modal bp-shortcuts-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Keyboard shortcuts");
    overlay.appendChild(modal);

    const header = document.createElement("div");
    header.className = "bp-about-modal__header";
    const title = document.createElement("h2");
    title.className = "bp-about-modal__title";
    title.textContent = "Keyboard shortcuts";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bp-about-modal__close";
    closeBtn.innerHTML = "&#x2715;";
    closeBtn.setAttribute("aria-label", "Close");
    header.appendChild(title);
    header.appendChild(closeBtn);
    modal.appendChild(header);
    if (typeof window.bpAttachModalDrag === "function") {
      window.bpAttachModalDrag(modal, header);
    }

    const body = document.createElement("div");
    body.className = "bp-about-modal__body";
    const table = document.createElement("table");
    table.className = "bp-shortcuts-table";
    const thead = document.createElement("thead");
    thead.innerHTML =
      "<tr><th>Key</th><th>Chapter view</th><th>Entire Book</th></tr>";
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const [keys, chapter, book] of BP_SHORTCUT_ROWS) {
      const tr = document.createElement("tr");
      const tdKey = document.createElement("td");
      tdKey.className = "bp-shortcuts-table__keys";
      // "PgUp / PgDn, Space" → one <kbd> chip per key, separators kept as text.
      keys.split(/( \/ |, )/).forEach((piece) => {
        if (piece === " / " || piece === ", ") {
          tdKey.appendChild(document.createTextNode(piece));
        } else if (piece) {
          const kbd = document.createElement("kbd");
          kbd.textContent = piece;
          tdKey.appendChild(kbd);
        }
      });
      const tdChapter = document.createElement("td");
      tdChapter.textContent = chapter;
      const tdBook = document.createElement("td");
      tdBook.textContent = book;
      if (book === "Same") tdBook.classList.add("bp-shortcuts-table__same");
      tr.append(tdKey, tdChapter, tdBook);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    body.appendChild(table);
    const note = document.createElement("p");
    note.className = "bp-shortcuts-note";
    note.textContent =
      "Shortcuts pause while you are typing in a text field or while a window like this one is open. Ctrl/Cmd combinations are left to the browser.";
    body.appendChild(note);
    modal.appendChild(body);

    function closeModal() {
      document.removeEventListener("keydown", onKeydown);
      overlay.remove();
    }
    function onKeydown(e) {
      if (e.key === "Escape") closeModal();
    }
    closeBtn.addEventListener("click", closeModal);
    document.addEventListener("keydown", onKeydown);
    document.body.appendChild(overlay);
  }
  window.bpOpenShortcutsModal = openShortcutsModal;

  // ── Global reader shortcuts ─────────────────────────────────────────────
  // Before this, arrows only did anything by accident of focus: they nudged
  // the font slider after a drag, or scrolled .bp-main once it had been
  // clicked. This handler makes them mean the same thing regardless of what
  // happens to have focus, with guards so it never steals keys from a text
  // field, the slider itself, a focused button (Space), or an open
  // modal/popup (each of which owns Escape itself).
  const BP_OPEN_POPUP_SELECTOR = [
    '[role="dialog"]',
    '[aria-modal="true"]',
    ".bp-about-overlay",
    ".bp-suggest-overlay",
    ".bp-chiasm-overlay",
    ".bp-chiasm-explainer-overlay",
    ".bp-diagram-overlay",
    ".bp-rsvp-overlay",
    ".bp-search-panel",
    ".bp-recent-panel",
    ".bp-compare-overlay",
    ".bp-timeline-overlay",
    ".bp-info-modal",
    // A hover-only note preview is not an open popup: keys keep working.
    ".reference-menu:not(.reference-menu--preview)",
    ".bp-theme-picker-popover",
  ].join(",");

  function bpKeyTargetIsEditable(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return !!el.isContentEditable;
  }

  function bpStepFontScale(delta) {
    const slider = document.getElementById("bp-font-slider");
    if (!slider || slider.disabled) return false;
    const min = parseFloat(slider.min) || 1;
    const max = parseFloat(slider.max) || 2;
    const step = parseFloat(slider.step) || 0.1;
    const cur = parseFloat(slider.value) || 1;
    const next = Math.min(max, Math.max(min, Math.round((cur + delta * step) * 10) / 10));
    if (next !== cur) {
      slider.value = String(next);
      // Reuse the slider's own "input" wiring (CSS var + localStorage).
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }

  // Entire Book mode: ← / → scroll to the nearest "Chapter N" heading below
  // (→) or above (←) the pane's top edge. Measured by on-screen position,
  // not DOM order: the dense book view flows in CSS columns, so e.g.
  // Matthew 2 and Matthew 17 can sit at the same height in adjacent
  // columns, and DOM-order stepping would hop between columns.
  function bpScrollToAdjacentBookChapter(main, dir) {
    const headings = Array.from(main.querySelectorAll(".bp-book-view__chapter"));
    if (!headings.length) return;
    const now = Date.now();
    // Measure from where the pane is *heading*, not where it is: a second
    // → tapped while the previous smooth scroll is still in flight would
    // otherwise re-pick the same heading.
    const reference =
      bpScrollTarget !== null && now - bpScrollTargetAt < 500 ? bpScrollTarget : main.scrollTop;
    const mainTop = main.getBoundingClientRect().top;
    // Headings in neighbouring columns can sit a few px apart vertically;
    // anything within roughly one heading line of the top edge counts as
    // the current row, so →/← never ping-pong between two such headings.
    const tolerance = 20;
    // Where to park the pane so a chapter's first line is fully visible. In
    // the Flow layout the heading is an inline-block numeral sitting inside
    // a taller line box (margin-top + bigger glyph), so its own box top is
    // below the top of that line — aligning to it clipped the first line at
    // large zoom. Use the higher of the heading box and the first verse's
    // first line box, then back off a fraction of a line for breathing room.
    const lineHeight = parseFloat(getComputedStyle(headings[0].parentElement).lineHeight) || 0;
    // The chapter title bar (.bp-chapter-header) is sticky inside the pane,
    // so the usable top edge is its bottom, not the pane's own top.
    const hdr = main.querySelector(".bp-chapter-header");
    const stickyBottom =
      hdr && getComputedStyle(hdr).position === "sticky"
        ? Math.max(0, hdr.getBoundingClientRect().bottom - mainTop)
        : 0;
    const gap = stickyBottom + Math.max(4, lineHeight * 0.35);
    const anchorTop = (h) => {
      let top = h.getBoundingClientRect().top;
      let sib = h.nextElementSibling;
      while (sib && !sib.classList.contains("verse-text")) sib = sib.nextElementSibling;
      const firstLine = sib && sib.getClientRects()[0];
      if (firstLine) top = Math.min(top, firstLine.top);
      return main.scrollTop + top - mainTop - gap;
    };
    let bestTop = null;
    for (const h of headings) {
      const absTop = anchorTop(h);
      const offset = absTop - reference;
      if (dir > 0 ? offset <= tolerance : offset >= -tolerance) continue;
      if (bestTop === null || (dir > 0 ? absTop < bestTop : absTop > bestTop)) bestTop = absTop;
    }
    if (bestTop === null) {
      // Nothing further in that direction: go to the very top / bottom.
      bestTop = dir > 0 ? main.scrollHeight : 0;
    }
    bpScrollTarget = bestTop;
    bpScrollTargetAt = now;
    main.scrollTo({ top: bestTop, behavior: "smooth" });
  }

  // Smooth scrollBy() calls issued while a previous smooth scroll is still
  // in flight measure from the in-flight position, so three quick ↓ taps
  // would net ~one step. Accumulate into an explicit target instead.
  let bpScrollTarget = null;
  let bpScrollTargetAt = 0;
  function bpScrollMainBy(main, delta, behavior) {
    const now = Date.now();
    const base =
      bpScrollTarget !== null && now - bpScrollTargetAt < 500 ? bpScrollTarget : main.scrollTop;
    const maxTop = Math.max(0, main.scrollHeight - main.clientHeight);
    const next = Math.min(maxTop, Math.max(0, base + delta));
    bpScrollTarget = next;
    bpScrollTargetAt = now;
    main.scrollTo({ top: next, behavior });
  }

  function bpGlobalKeydown(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const active = document.activeElement;
    if (bpKeyTargetIsEditable(active) || bpKeyTargetIsEditable(e.target)) return;
    if (document.querySelector(BP_OPEN_POPUP_SELECTOR)) return;
    const main = document.querySelector(".bp-main");
    if (!main) return;
    const inBookMode = window._currentViewMode === "entireBook";
    const activeIsControl =
      !!active &&
      active !== document.body &&
      (active.tagName === "BUTTON" ||
        active.tagName === "A" ||
        active.tagName === "SUMMARY" ||
        active.getAttribute("role") === "button");
    const lineStep = 60;
    const pageStep = Math.max(80, main.clientHeight - 48);

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        bpScrollMainBy(main, lineStep, e.repeat ? "auto" : "smooth");
        return;
      case "ArrowUp":
        e.preventDefault();
        bpScrollMainBy(main, -lineStep, e.repeat ? "auto" : "smooth");
        return;
      case "PageDown":
        e.preventDefault();
        bpScrollMainBy(main, pageStep, "smooth");
        return;
      case "PageUp":
        e.preventDefault();
        bpScrollMainBy(main, -pageStep, "smooth");
        return;
      case " ":
        // A focused button/link keeps its native Space activation.
        if (activeIsControl) return;
        e.preventDefault();
        bpScrollMainBy(main, e.shiftKey ? -pageStep : pageStep, "smooth");
        return;
      case "Home":
        e.preventDefault();
        bpScrollTarget = null;
        main.scrollTo({ top: 0, behavior: "smooth" });
        return;
      case "End":
        e.preventDefault();
        bpScrollTarget = null;
        main.scrollTo({ top: main.scrollHeight, behavior: "smooth" });
        return;
      case "ArrowLeft":
      case "ArrowRight": {
        e.preventDefault();
        // Holding the key must not blast through chapters (one history
        // entry per step) — act on the initial press only.
        if (e.repeat) return;
        const dir = e.key === "ArrowRight" ? 1 : -1;
        if (inBookMode) {
          bpScrollToAdjacentBookChapter(main, dir);
          return;
        }
        // Chapter mode: reuse the header nav buttons so disabled state and
        // URL/history behavior stay identical to clicking them.
        const btn = document.getElementById(dir > 0 ? "bp-chapter-next" : "bp-chapter-prev");
        if (btn && !btn.disabled) btn.click();
        return;
      }
      case "+":
      case "=":
        if (bpStepFontScale(1)) e.preventDefault();
        return;
      case "-":
      case "_":
        if (bpStepFontScale(-1)) e.preventDefault();
        return;
      case "0": {
        const reset = document.getElementById("bp-font-reset");
        if (reset) {
          e.preventDefault();
          reset.click();
        }
        return;
      }
      case "?":
        e.preventDefault();
        openShortcutsModal();
        return;
      default:
        return;
    }
  }
  document.addEventListener("keydown", bpGlobalKeydown);

  const aboutTrigger = document.getElementById("bp-about-trigger");
  if (aboutTrigger) {
    // A real <button>, so Enter/Space already arrive as a click.
    aboutTrigger.addEventListener("click", openAboutModal);
  }

  // Mobile overlay actions
  const copyBtn = document.getElementById("bp-copy-btn");
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await copyTextToClipboard(getCurrentChapterLink());
        flashButtonText(copyBtn, "Copied!", "Copy Address");
      } catch {
        flashButtonText(copyBtn, "Copy Failed", "Copy Address", 1800);
      }
    };
  }
  const shareBtn = document.getElementById("bp-share-btn");
  if (shareBtn) {
    shareBtn.onclick = async () => {
      const chapterUrl = getCurrentChapterLink();
      if (navigator.share) {
        try {
          await navigator.share({
            title: "Bible Peruser",
            url: chapterUrl,
          });
        } catch {
          // User cancel or share failure; keep silent.
        }
      } else {
        window.open(chapterUrl, "_blank");
      }
    };
  }
  // Set current date in header
  const dateElem = document.getElementById("current-date");
  if (dateElem) {
    const now = new Date();
    dateElem.textContent = now.toLocaleDateString();
  }

  // Book list for the scrollbar, sourced from js/bible-utils.js via the
  // window bridge bible-loader.js sets up (app.js is a classic script and
  // can't import an ES module directly).
  const books = (window.bookOrder || []).map((id) => ({
    id,
    name: (window.bookNames || {})[id] || id,
  }));
  const bookNameById = window.bookNames || {};

  // Populate book scrollbar
  const bookBar = document.getElementById("bp-book-scrollbar");
  if (bookBar) {
    bookBar.innerHTML = books
      .map(
        (b) =>
          `<button class="bp-book-scrollbar__btn" data-book="${b.id}">${b.name}</button>`,
      )
      .join("");
    // Select first by default
    bookBar.querySelector(".bp-book-scrollbar__btn").classList.add("selected");
    // Restore scroll position if available
    const scrollPos = localStorage.getItem("bookBarScroll");
    if (scrollPos) {
      bookBar.scrollLeft = parseInt(scrollPos, 10);
    }

    // Enable horizontal scrolling with mouse wheel
    bookBar.addEventListener(
      "wheel",
      function (e) {
        if (e.deltaY !== 0) {
          e.preventDefault();
          bookBar.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );
  }

  // Book button click handler
  if (bookBar) {
    bookBar.addEventListener("click", (e) => {
      if (e.target.classList.contains("bp-book-scrollbar__btn")) {
        // Remove previous selection
        bookBar
          .querySelectorAll(".bp-book-scrollbar__btn")
          .forEach((btn) => btn.classList.remove("selected"));
        e.target.classList.add("selected");
        // Load first chapter of selected book
        if (window.loadBibleChapter) {
          window.loadBibleChapter(e.target.dataset.book, 1);
        }
      }
    });
    // Save scroll position on scroll
    bookBar.addEventListener("scroll", () => {
      localStorage.setItem("bookBarScroll", bookBar.scrollLeft);
    });
  }

  const headerJumpForm = document.getElementById("bp-header-jump-form");
  const headerJumpInput = document.getElementById("bp-header-jump-input");
  let jumpErrorTimer = null;

  function clearHeaderJumpError() {
    if (!headerJumpInput) return;
    headerJumpInput.classList.remove("bp-header__jump-input--error");
    headerJumpInput.removeAttribute("title");
  }

  function setHeaderJumpError(message) {
    if (!headerJumpInput) return;
    if (jumpErrorTimer) clearTimeout(jumpErrorTimer);
    headerJumpInput.classList.add("bp-header__jump-input--error");
    headerJumpInput.title = message;
    jumpErrorTimer = setTimeout(() => {
      clearHeaderJumpError();
    }, 2200);
  }

  async function submitHeaderJump() {
    if (!headerJumpInput) return;
    const parsed = (
      window.parseBookChapterInput ||
      (() => ({ ok: false, reason: "Not ready yet." }))
    )(headerJumpInput.value);
    if (!parsed.ok) {
      // Not a reference: js/bp-search.js takes it as a whole-Bible phrase
      // search, unless it is too short or a half-typed reference ("jn 3:").
      if (window.bpBibleSearch && window.bpBibleSearch.submit(headerJumpInput.value)) {
        clearHeaderJumpError();
        return;
      }
      setHeaderJumpError(parsed.reason);
      return;
    }
    if (window.bpBibleSearch) window.bpBibleSearch.close();

    let maxChapter;
    try {
      maxChapter = await getChapterCountForBook(parsed.bookId);
    } catch {
      setHeaderJumpError("Unable to verify chapter count right now.");
      return;
    }

    if (!Number.isInteger(maxChapter) || maxChapter < 1) {
      setHeaderJumpError("Book data unavailable.");
      return;
    }

    if (parsed.chapterNum > maxChapter) {
      const bookLabel = bookNameById[parsed.bookId] || parsed.bookId;
      setHeaderJumpError(`${bookLabel} has ${maxChapter} chapters.`);
      return;
    }

    // A verse past the end of the chapter still jumps to the chapter (the
    // reader gets most of what they asked for) but flashes the field red
    // with the real verse count instead of highlighting nothing silently.
    let verseStart = parsed.verseStart || null;
    let verseEnd = parsed.verseEnd || null;
    let verseWarning = null;
    if (verseStart) {
      const maxVerse = await getVerseCountForChapter(
        parsed.bookId,
        parsed.chapterNum,
      );
      if (Number.isInteger(maxVerse) && verseStart > maxVerse) {
        const bookLabel = bookNameById[parsed.bookId] || parsed.bookId;
        verseWarning = `${bookLabel} ${parsed.chapterNum} has ${maxVerse} verses.`;
        verseStart = null;
        verseEnd = null;
      } else if (Number.isInteger(maxVerse) && verseEnd > maxVerse) {
        verseEnd = maxVerse;
      }
    }

    clearHeaderJumpError();
    headerJumpInput.value = "";
    if (verseWarning) setHeaderJumpError(verseWarning);
    if (window.loadBibleChapter) {
      window.loadBibleChapter(
        parsed.bookId,
        parsed.chapterNum,
        true,
        verseStart ? { verseStart, verseEnd } : null,
      );
    }
    if (window.updateBookScrollbar) {
      window.updateBookScrollbar(parsed.bookId);
    }
    if (verseStart && window.autoHighlightVerseRange) {
      // Same deferred pattern as following a cross-reference: give the
      // chapter (and its topic sidebar) time to render first.
      const chapterNum = parsed.chapterNum;
      setTimeout(() => {
        window.autoHighlightVerseRange(chapterNum, verseStart, verseEnd);
      }, 500);
    }
  }

  if (headerJumpInput) {
    headerJumpInput.addEventListener("input", clearHeaderJumpError);
  }
  if (headerJumpForm) {
    headerJumpForm.addEventListener("submit", (e) => {
      e.preventDefault();
      submitHeaderJump();
    });
  }

  // Navigation and sticky chapter nav
  const nav = document.querySelector(".bp-sidebar--left");
  if (nav) {
    nav.innerHTML = `
            <div class="chapter-nav-sticky" style="flex-direction:column;align-items:center;">
                <button id="entire-book-btn" style="margin-top:8px;width:90%;max-width:220px;">Entire Book</button>
          <select id="chapter-dropdown" style="margin-top:8px;padding:4px 12px;border-radius:4px;background:var(--bg-sidebar);color:var(--text-main);border:1px solid var(--accent);font-size:1em;width:90%;max-width:220px;"></select>
          <div style="display:flex;justify-content:center;align-items:center;width:100%;margin-top:8px;">
            <button id="prev-chapter-btn" disabled>&lt;CH</button>
            <button id="next-chapter-btn" disabled>CH&gt;</button>
          </div>
            </div>
            <div id="chapter-topic-bar" style="display:flex;flex-wrap:wrap;gap:6px;margin:12px 0;"></div>
        `;
  }

  function updateEntireBookButton(mode) {
    const btn = document.getElementById("entire-book-btn");
    if (!btn) return;
    btn.textContent =
      mode === "entireBook" ? "Exit Entire Book" : "Entire Book";
  }
  window.updateEntireBookButton = updateEntireBookButton;

  function setEntireBookOrigin(origin) {
    if (!origin || !origin.bookId || !origin.chapterNum) return;
    window._entireBookOrigin = {
      bookId: origin.bookId,
      chapterNum: origin.chapterNum,
    };
    window._chapterBeforeEntireBook = origin.chapterNum;
    localStorage.setItem(
      "bpChapterBeforeEntireBook",
      String(origin.chapterNum),
    );
    localStorage.setItem(
      "bpEntireBookOrigin",
      JSON.stringify(window._entireBookOrigin),
    );
  }

  function getEntireBookOrigin() {
    if (
      window._entireBookOrigin &&
      window._entireBookOrigin.bookId &&
      Number.isInteger(window._entireBookOrigin.chapterNum)
    ) {
      return window._entireBookOrigin;
    }
    const raw = localStorage.getItem("bpEntireBookOrigin");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.bookId && Number.isInteger(parsed.chapterNum)) {
        window._entireBookOrigin = parsed;
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }

  function updateBookViewNavButtons() {
    // Intentionally kept as a no-op to preserve compatibility with bible-loader hooks.
  }
  window.updateBookViewNavButtons = updateBookViewNavButtons;

  const entireBookBtn = document.getElementById("entire-book-btn");
  if (entireBookBtn) {
    entireBookBtn.onclick = () => {
      const currentBook = window._currentBookId || "MAT";
      if (window._currentViewMode === "entireBook") {
        const origin = getEntireBookOrigin();
        const targetBook = origin?.bookId || currentBook;
        const currentChapter =
          origin?.chapterNum ||
          Number.parseInt(window._chapterBeforeEntireBook, 10) ||
          window._currentChapterNum ||
          1;
        window._bookViewHistoryStack = [];
        window._bookViewHistoryIndex = -1;
        updateBookViewNavButtons();
        if (window.loadBibleChapter) {
          window.loadBibleChapter(targetBook, currentChapter, false);
        }
        return;
      }
      setEntireBookOrigin({
        bookId: currentBook,
        chapterNum: window._currentChapterNum || 1,
      });
      if (window.loadBibleBook) {
        window.loadBibleBook(currentBook);
      }
    };
  }
  updateEntireBookButton(window._currentViewMode || "chapter");

  // Populate chapter dropdown after chapter loads
  window.updateChapterDropdown = function (bookId, chapterNum, chapterCount) {
    // The sidebar dropdown and the header's "Chapter N" select are the same
    // control in two places.
    const dropdowns = [
      document.getElementById("chapter-dropdown"),
      document.getElementById("bp-header-chapter-select"),
    ];
    for (const dropdown of dropdowns) {
      if (!dropdown) continue;
      const inBookMode = window._currentViewMode === "entireBook";
      dropdown.innerHTML = "";
      for (let i = 1; i <= chapterCount; i++) {
        const opt = document.createElement("option");
        opt.value = i;
        opt.textContent = "Chapter " + i;
        if (i === chapterNum) opt.selected = true;
        dropdown.appendChild(opt);
      }
      dropdown.disabled = inBookMode;
      dropdown.onchange = function () {
        if (window._currentViewMode === "entireBook") return;
        // Hand the arrow keys back to the page shortcuts.
        dropdown.blur();
        if (window.loadBibleChapter) {
          window.loadBibleChapter(bookId, parseInt(dropdown.value, 10));
        }
      };
    }
  };
  // Listen for chapter changes to update nav buttons
  window.updateChapterNav = function (bookId, chapterNum, chapterCount) {
    const inBookMode = window._currentViewMode === "entireBook";
    // Header "Recent" list (js/bp-recent.js) — chapter view only.
    if (!inBookMode && window.bpRecent) {
      window.bpRecent.record(bookId, chapterNum);
    }
    // Sidebar chapter buttons
    const prevBtn = document.getElementById("prev-chapter-btn");
    const nextBtn = document.getElementById("next-chapter-btn");
    if (prevBtn) {
      prevBtn.disabled = inBookMode || chapterNum <= 1;
      prevBtn.onclick = prevBtn.disabled
        ? null
        : () => window.loadBibleChapter(bookId, chapterNum - 1);
    }
    if (nextBtn) {
      nextBtn.disabled = inBookMode || chapterNum >= chapterCount;
      nextBtn.onclick = nextBtn.disabled
        ? null
        : () => window.loadBibleChapter(bookId, chapterNum + 1);
    }
    // Header chapter buttons
    const headerPrevChapterBtn = document.getElementById("bp-chapter-prev");
    const headerNextChapterBtn = document.getElementById("bp-chapter-next");
    if (headerPrevChapterBtn) {
      headerPrevChapterBtn.disabled = inBookMode || chapterNum <= 1;
      headerPrevChapterBtn.onclick = headerPrevChapterBtn.disabled
        ? null
        : () => window.loadBibleChapter(bookId, chapterNum - 1);
    }
    if (headerNextChapterBtn) {
      headerNextChapterBtn.disabled = inBookMode || chapterNum >= chapterCount;
      headerNextChapterBtn.onclick = headerNextChapterBtn.disabled
        ? null
        : () => window.loadBibleChapter(bookId, chapterNum + 1);
    }
    updateEntireBookButton(window._currentViewMode || "chapter");
    updateBookViewNavButtons();
    // Keep the mobile top drawer handle labeled with the current position.
    const topHandleLabel = document.querySelector(
      "#bp-drawer-top-toggle .bp-drawer-handle__label",
    );
    if (topHandleLabel) {
      const bookLabel = bookNameById[bookId] || bookId;
      topHandleLabel.textContent = inBookMode
        ? `${bookLabel} — Book Outline`
        : `${bookLabel} ${chapterNum} — Outline`;
    }
  };

  // Placeholder: Notes/context
  function renderStickyHighlightToggle(aside) {
    if (!aside) return;
    let stickyControls = aside.querySelector(".bp-sidebar-sticky-controls");
    if (!stickyControls) {
      stickyControls = document.createElement("div");
      stickyControls.className = "bp-sidebar-sticky-controls";
      aside.prepend(stickyControls);
    } else if (aside.firstChild !== stickyControls) {
      aside.insertBefore(stickyControls, aside.firstChild);
    }

    // Only add if not already present
    if (!stickyControls.querySelector(".sticky-highlight-toggle-bar")) {
      const toggleBar = document.createElement("div");
      toggleBar.className = "sticky-highlight-toggle-bar";
      toggleBar.innerHTML = `
        <label class="sticky-highlight-toggle-label">
          <input type="checkbox" id="sticky-highlight-toggle" />
          <span>Sticky Highlights</span>
        </label>
        <button type="button" class="bp-sticky-copy-link">Copy link</button>
      `;
      stickyControls.appendChild(toggleBar);
      // Restore toggle state from localStorage
      const stickyToggle = toggleBar.querySelector("#sticky-highlight-toggle");
      if (stickyToggle) {
        const stickyState =
          localStorage.getItem("stickyHighlightMode") === "true";
        stickyToggle.checked = stickyState;
        stickyToggle.addEventListener("change", () => {
          localStorage.setItem(
            "stickyHighlightMode",
            stickyToggle.checked ? "true" : "false",
          );
        });
      }
    }
  }

  // Call this whenever you update the right sidebar content
  function ensureStickyToggleInSidebar() {
    const aside = document.querySelector(".bp-sidebar--right");
    renderStickyHighlightToggle(aside);
  }

  // Initial render
  ensureStickyToggleInSidebar();
  // Expose for other modules (e.g., bible-loader.js)
  window.renderStickyHighlightToggle = renderStickyHighlightToggle;

  // --- Mobile drawers (top: outline/nav, bottom: highlights) ---
  function bpInitMobileDrawers() {
    const app = document.querySelector(".bp-app");
    const topToggle = document.getElementById("bp-drawer-top-toggle");
    const bottomToggle = document.getElementById("bp-drawer-bottom-toggle");
    if (!app || !topToggle || !bottomToggle) return;

    function syncToggles() {
      const topOpen = app.classList.contains("bp-drawer-top-open");
      const bottomOpen = app.classList.contains("bp-drawer-bottom-open");
      topToggle.setAttribute("aria-expanded", topOpen ? "true" : "false");
      bottomToggle.setAttribute("aria-expanded", bottomOpen ? "true" : "false");
      const topChevron = topToggle.querySelector(".bp-drawer-handle__chevron");
      const bottomChevron = bottomToggle.querySelector(
        ".bp-drawer-handle__chevron",
      );
      if (topChevron) topChevron.textContent = topOpen ? "▴" : "▾";
      if (bottomChevron) {
        bottomChevron.textContent = bottomOpen ? "▾" : "▴";
      }
    }

    topToggle.onclick = () => {
      app.classList.remove("bp-drawer-bottom-open");
      app.classList.toggle("bp-drawer-top-open");
      syncToggles();
    };
    bottomToggle.onclick = () => {
      app.classList.remove("bp-drawer-top-open");
      app.classList.toggle("bp-drawer-bottom-open");
      syncToggles();
    };

    // Tapping the text area closes whichever drawer is open.
    const main = document.querySelector(".bp-main");
    if (main) {
      main.addEventListener("click", () => {
        if (
          app.classList.contains("bp-drawer-top-open") ||
          app.classList.contains("bp-drawer-bottom-open")
        ) {
          app.classList.remove("bp-drawer-top-open", "bp-drawer-bottom-open");
          syncToggles();
        }
      });
    }

    // After an outline/label tap applies its verse highlight, bring the first
    // highlighted verse into the visible region below the open drawer.
    // (Entire-book mode self-scrolls via activateBookWideRangeEntry.)
    const leftSidebar = document.querySelector(".bp-sidebar--left");
    if (leftSidebar) {
      leftSidebar.addEventListener("click", (e) => {
        if (!bpIsMobileMode()) return;
        if (window._currentViewMode === "entireBook") return;
        if (e.target.closest(".outline-link-icon, .note-link-icon")) return;
        const btn = e.target.closest(".topic-btn");
        if (!btn || !leftSidebar.contains(btn)) return;
        setTimeout(() => {
          if (!btn.classList.contains("active")) return;
          const firstHighlight = document.querySelector(
            ".bp-main .verse-highlight",
          );
          if (firstHighlight) {
            firstHighlight.scrollIntoView({
              behavior: "smooth",
              block: "center",
            });
          }
        }, 0);
      });
    }

    syncToggles();
  }
  bpInitMobileDrawers();

  // One-time tip pointing mobile users at the richer desktop experience:
  // shown once per device (localStorage), dismissible, with a Copy Link
  // action so they can send the page to themselves.
  function bpMaybeShowDesktopTip() {
    if (!bpIsMobileMode()) return;
    if (localStorage.getItem("bpDesktopTipShown")) return;
    const tip = document.createElement("div");
    tip.className = "bp-desktop-tip";
    tip.setAttribute("role", "status");
    tip.innerHTML = `
      <span class="bp-desktop-tip__text">
        Tip: on a desktop or large screen, Bible Peruser shows the outline,
        scripture, and highlights side by side.
        <span class="bp-desktop-tip__install"></span>
      </span>
      <button class="bp-desktop-tip__copy" type="button">Copy Link</button>
      <button class="bp-desktop-tip__close" type="button" aria-label="Dismiss tip">&times;</button>
    `;
    const handleTap = (e) => {
      if (e.target.closest(".bp-drawer-handle")) dismiss();
    };
    const dismiss = () => {
      localStorage.setItem("bpDesktopTipShown", "1");
      tip.remove();
      document.removeEventListener("click", handleTap);
    };
    // iOS only: no page can trigger an install there and Safari shows no
    // banner of its own, so spell out the manual steps. Android needs
    // nothing here — Chrome shows its own install banner.
    if (
      /iPhone|iPad|iPod/.test(navigator.userAgent) &&
      !window.bpInstall.isStandalone()
    ) {
      tip.querySelector(".bp-desktop-tip__install").textContent =
        "On this phone: Share → Add to Home Screen.";
    }
    // The tip floats above the drawers, so get out of the way as soon as the
    // user starts using them.
    document.addEventListener("click", handleTap);
    tip.querySelector(".bp-desktop-tip__close").onclick = dismiss;
    const copyBtn = tip.querySelector(".bp-desktop-tip__copy");
    copyBtn.onclick = async () => {
      try {
        await copyTextToClipboard(getCurrentChapterLink());
        copyBtn.textContent = "Copied!";
      } catch {
        copyBtn.textContent = "Copy failed";
      }
      setTimeout(dismiss, 1200);
    };
    document.body.appendChild(tip);
  }
  setTimeout(bpMaybeShowDesktopTip, 1500);

  // Now that the chapter nav shell exists, place the book strip for the
  // current mode (no-op on desktop widths or when opted out via ?mobile=0).
  bpHandleBreakpoint();
});
