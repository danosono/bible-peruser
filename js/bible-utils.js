// js/bible-utils.js
// Utility functions and data for Bible app

export const bookNames = {
  GEN: "Genesis",
  EXO: "Exodus",
  LEV: "Leviticus",
  NUM: "Numbers",
  DEU: "Deuteronomy",
  JOS: "Joshua",
  JDG: "Judges",
  RUT: "Ruth",
  "1SA": "1 Samuel",
  "2SA": "2 Samuel",
  "1KI": "1 Kings",
  "2KI": "2 Kings",
  "1CH": "1 Chronicles",
  "2CH": "2 Chronicles",
  EZR: "Ezra",
  NEH: "Nehemiah",
  EST: "Esther",
  JOB: "Job",
  PSA: "Psalms",
  PRO: "Proverbs",
  ECC: "Ecclesiastes",
  SNG: "Song of Solomon",
  ISA: "Isaiah",
  JER: "Jeremiah",
  LAM: "Lamentations",
  EZK: "Ezekiel",
  DAN: "Daniel",
  HOS: "Hosea",
  JOL: "Joel",
  AMO: "Amos",
  OBA: "Obadiah",
  JON: "Jonah",
  MIC: "Micah",
  NAM: "Nahum",
  HAB: "Habakkuk",
  ZEP: "Zephaniah",
  HAG: "Haggai",
  ZEC: "Zechariah",
  MAL: "Malachi",
  MAT: "Matthew",
  MRK: "Mark",
  LUK: "Luke",
  JHN: "John",
  ACT: "Acts",
  ROM: "Romans",
  "1CO": "1 Corinthians",
  "2CO": "2 Corinthians",
  GAL: "Galatians",
  EPH: "Ephesians",
  PHP: "Philippians",
  COL: "Colossians",
  "1TH": "1 Thessalonians",
  "2TH": "2 Thessalonians",
  "1TI": "1 Timothy",
  "2TI": "2 Timothy",
  TIT: "Titus",
  PHM: "Philemon",
  HEB: "Hebrews",
  JAS: "James",
  "1PE": "1 Peter",
  "2PE": "2 Peter",
  "1JN": "1 John",
  "2JN": "2 John",
  "3JN": "3 John",
  JUD: "Jude",
  REV: "Revelation",
};

export const bookOrder = [
  "GEN",
  "EXO",
  "LEV",
  "NUM",
  "DEU",
  "JOS",
  "JDG",
  "RUT",
  "1SA",
  "2SA",
  "1KI",
  "2KI",
  "1CH",
  "2CH",
  "EZR",
  "NEH",
  "EST",
  "JOB",
  "PSA",
  "PRO",
  "ECC",
  "SNG",
  "ISA",
  "JER",
  "LAM",
  "EZK",
  "DAN",
  "HOS",
  "JOL",
  "AMO",
  "OBA",
  "JON",
  "MIC",
  "NAM",
  "HAB",
  "ZEP",
  "HAG",
  "ZEC",
  "MAL",
  "MAT",
  "MRK",
  "LUK",
  "JHN",
  "ACT",
  "ROM",
  "1CO",
  "2CO",
  "GAL",
  "EPH",
  "PHP",
  "COL",
  "1TH",
  "2TH",
  "1TI",
  "2TI",
  "TIT",
  "PHM",
  "HEB",
  "JAS",
  "1PE",
  "2PE",
  "1JN",
  "2JN",
  "3JN",
  "JUD",
  "REV",
];

// This app's USFM-style 3-letter ids -> OSIS-style short book abbreviations
// (used by external tools like Bible Places that expect OSIS refs, e.g.
// "Acts.9.38"). Inverse of BOOK_ID_BY_ABBR in js/build-bible-metadata.js.
export const osisBookAbbr = {
  GEN: "Gen",
  EXO: "Exod",
  LEV: "Lev",
  NUM: "Num",
  DEU: "Deut",
  JOS: "Josh",
  JDG: "Judg",
  RUT: "Ruth",
  "1SA": "1Sam",
  "2SA": "2Sam",
  "1KI": "1Kgs",
  "2KI": "2Kgs",
  "1CH": "1Chr",
  "2CH": "2Chr",
  EZR: "Ezra",
  NEH: "Neh",
  EST: "Esth",
  JOB: "Job",
  PSA: "Ps",
  PRO: "Prov",
  ECC: "Eccl",
  SNG: "Song",
  ISA: "Isa",
  JER: "Jer",
  LAM: "Lam",
  EZK: "Ezek",
  DAN: "Dan",
  HOS: "Hos",
  JOL: "Joel",
  AMO: "Amos",
  OBA: "Obad",
  JON: "Jonah",
  MIC: "Mic",
  NAM: "Nah",
  HAB: "Hab",
  ZEP: "Zeph",
  HAG: "Hag",
  ZEC: "Zech",
  MAL: "Mal",
  MAT: "Matt",
  MRK: "Mark",
  LUK: "Luke",
  JHN: "John",
  ACT: "Acts",
  ROM: "Rom",
  "1CO": "1Cor",
  "2CO": "2Cor",
  GAL: "Gal",
  EPH: "Eph",
  PHP: "Phil",
  COL: "Col",
  "1TH": "1Thess",
  "2TH": "2Thess",
  "1TI": "1Tim",
  "2TI": "2Tim",
  TIT: "Titus",
  PHM: "Phlm",
  HEB: "Heb",
  JAS: "Jas",
  "1PE": "1Pet",
  "2PE": "2Pet",
  "1JN": "1John",
  "2JN": "2John",
  "3JN": "3John",
  JUD: "Jude",
  REV: "Rev",
};

export function normalizeBookAlias(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function buildBookAliasMap() {
  const aliasMap = new Map();
  const ordinalByNumber = {
    1: ["first", "1st"],
    2: ["second", "2nd"],
    3: ["third", "3rd"],
  };

  function addAlias(rawAlias, bookId) {
    const key = normalizeBookAlias(rawAlias);
    if (!key || aliasMap.has(key)) return;
    aliasMap.set(key, bookId);
  }

  bookOrder.forEach((id) => {
    const name = bookNames[id];
    const nameLower = name.toLowerCase();
    const normalizedName = nameLower.replace(/\s+/g, " ").trim();
    const compactName = normalizeBookAlias(normalizedName);

    addAlias(id.toLowerCase(), id);
    addAlias(normalizedName, id);
    addAlias(compactName, id);

    const short = compactName.slice(0, 3);
    if (short.length === 3) addAlias(short, id);

    const numberedMatch = id.match(/^([1-3])(.*)$/);
    if (numberedMatch) {
      const number = parseInt(numberedMatch[1], 10);
      const baseIdLetters = numberedMatch[2].toLowerCase();
      const baseName = normalizedName.replace(/^[1-3]\s+/, "").trim();
      const baseCompact = normalizeBookAlias(baseName);

      addAlias(`${number}${baseIdLetters}`, id);
      addAlias(`${number}${baseCompact}`, id);
      addAlias(`${number} ${baseName}`, id);
      addAlias(`${number}.${baseName}`, id);

      // "1cor", "2chr", "1 sam": the number plus the name's first three
      // letters, and the conventional short form where that differs
      // ("1kgs", "1thess"). No two numbered books share these.
      const baseShort = baseCompact.slice(0, 3);
      addAlias(`${number}${baseShort}`, id);
      addAlias(osisBookAbbr[id], id);

      (ordinalByNumber[number] || []).forEach((ord) => {
        addAlias(`${ord}${baseCompact}`, id);
        addAlias(`${ord} ${baseName}`, id);
        addAlias(`${ord}${baseShort}`, id);
      });
    }
  });

  // Common alternates and shorthand spellings.
  addAlias("ps", "PSA");
  addAlias("psalm", "PSA");
  addAlias("psalms", "PSA");
  addAlias("song", "SNG");
  addAlias("songs", "SNG");
  addAlias("songofsongs", "SNG");
  addAlias("songofsolomon", "SNG");
  addAlias("canticles", "SNG");
  addAlias("matt", "MAT");
  addAlias("jn", "JHN");
  addAlias("joh", "JHN");
  addAlias("phil", "PHP");
  addAlias("philip", "PHP");
  addAlias("phlm", "PHM");
  addAlias("judg", "JDG");

  return aliasMap;
}

export const bookAliasMap = buildBookAliasMap();

export function resolveBookAlias(value) {
  return bookAliasMap.get(normalizeBookAlias(value)) || null;
}

export function parseBookChapterInput(rawInput) {
  const source = String(rawInput || "")
    .trim()
    .toLowerCase();
  if (!source) return { ok: false, reason: "Enter a reference." };

  const cleaned = source.replace(/[^a-z0-9\s._:-]/g, " ");
  // book + chapter, then an optional verse ("gen37.2", "jn 3:16") and an
  // optional range end ("gen37.2-4"). Verse separator is "." or ":" only so
  // "gen 3-5" isn't misread as Gen 3:5.
  const match = cleaned.match(
    /^(.+?)[\s._:-]*(\d+)(?:\s*[.:]\s*(\d+)(?:\s*-\s*(\d+))?)?$/,
  );
  if (!match) {
    const bookToken = normalizeBookAlias(cleaned.trim());
    const bookId = bookAliasMap.get(bookToken) || null;
    if (bookId) return { ok: true, bookId, chapterNum: 1 };
    return {
      ok: false,
      reason: "Use format like mat4 or matthew 4.",
    };
  }

  const bookToken = normalizeBookAlias(match[1]);
  const chapterNum = parseInt(match[2], 10);
  const bookId = bookAliasMap.get(bookToken) || null;

  if (!bookId) return { ok: false, reason: "Unknown book name." };
  if (!Number.isInteger(chapterNum) || chapterNum < 1) {
    return { ok: false, reason: "Chapter must be 1 or greater." };
  }

  const result = { ok: true, bookId, chapterNum };
  if (match[3] !== undefined) {
    const verseStart = parseInt(match[3], 10);
    if (!Number.isInteger(verseStart) || verseStart < 1) {
      return { ok: false, reason: "Verse must be 1 or greater." };
    }
    result.verseStart = verseStart;
    const verseEnd = match[4] !== undefined ? parseInt(match[4], 10) : NaN;
    result.verseEnd =
      Number.isInteger(verseEnd) && verseEnd >= verseStart
        ? verseEnd
        : verseStart;
  }
  return result;
}

export function saveLastRead(bookId, chapterNum) {
  if (typeof window !== "undefined" && window.localStorage) {
    localStorage.setItem("bibleLastBook", bookId);
    localStorage.setItem("bibleLastChapter", chapterNum);
  }
}

export function getLastRead() {
  if (typeof window !== "undefined" && window.localStorage) {
    return {
      bookId: localStorage.getItem("bibleLastBook") || "MAT",
      chapterNum: parseInt(localStorage.getItem("bibleLastChapter"), 10) || 1,
    };
  }
  return { bookId: "MAT", chapterNum: 1 };
}
