// --- src/utils/syncExportRN.js ---
// Tailored for RN-style page JSON:
//   - Text lives under flow -> nodes (e.g., { name: "ul", items: [...] })
//   - List items: { text, classNames?, nest? } with optional nested UL in item.nest
//   - Paragraphs: { name: "p", text }
//   - Also supports nested node.flow and node.children

// ------------------------
// Normalization utilities
// ------------------------

/**
 * Normalize text for robust matching:
 * - Lowercase
 * - Decode common HTML entities (&lt; &gt; &amp; &quot; &apos;)
 * - Strip HTML tags: <...>
 * - Remove punctuation (unicode-aware) except whitespace
 * - Collapse whitespace
 */
const normalize = (s) =>
  (s || "")
    .toLowerCase()
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]*>/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Tokenize normalized string into word tokens */
const tokenize = (s) => normalize(s).split(" ").filter(Boolean);

// ------------------------
// RN schema traversal
// ------------------------

/**
 * Collects all text blocks (paragraphs & list items) from an RN-like schema.
 * Returns array of descriptors:
 *   {
 *     kind: 'p'|'li',
 *     getText: () => string,
 *     getClassNames: () => string[]|undefined,
 *     ensureClass: (cls: string) => void
 *   }
 */
export function collectBlocksRN(projectRoot) {
  const blocks = [];

  const ensureClass = (obj, cls) => {
    if (!obj.classNames) obj.classNames = [];
    if (!obj.classNames.includes(cls)) obj.classNames.push(cls);
  };

  const visitNode = (node) => {
    if (!node || typeof node !== "object") return;

    const nm = String(node.name || "").toLowerCase();

    // Paragraphs
    if (nm === "p" && typeof node.text === "string") {
      blocks.push({
        kind: "p",
        getText: () => node.text,
        getClassNames: () => node.classNames,
        ensureClass: (cls) => ensureClass(node, cls),
      });
    }

    // UL -> items[]
    if (nm === "ul" && Array.isArray(node.items)) {
      node.items.forEach((item) => {
        if (item && typeof item === "object" && typeof item.text === "string") {
          blocks.push({
            kind: "li",
            getText: () => item.text,
            getClassNames: () => item.classNames,
            ensureClass: (cls) => ensureClass(item, cls),
          });

          // Nested list: item.nest is another node (often { name: "ul", items: [...] })
          if (item.nest && typeof item.nest === "object") {
            visitNode(item.nest);
          }
        }
      });
    }

    // Nested flows (e.g., container nodes with flow arrays)
    if (Array.isArray(node.flow)) {
      node.flow.forEach(visitNode);
    }

    // Fallback for other trees
    if (Array.isArray(node.children)) {
      node.children.forEach(visitNode);
    }
  };

  if (projectRoot && Array.isArray(projectRoot.flow)) {
    projectRoot.flow.forEach(visitNode);
  } else {
    // Some pages might not use "flow" at the top level
    visitNode(projectRoot);
  }

  return blocks;
}

// ------------------------
// Matching: updated to honor start phrase ("the process")
// ------------------------

/**
 * Find the start time for a block's text using word-level transcript.
 *
 * Updated logic:
 *  1) STRICT START-PHRASE MATCH: Try first 4 -> 3 -> 2 tokens as an exact contiguous phrase
 *     (includes short words like "the") and return the time of the FIRST token.
 *  2) ANCHOR FROM START: Try anchors of 3 -> 2 -> 1 tokens from the beginning.
 *  3) LOOSE FALLBACK: Try any single token from left-to-right (including short words).
 *
 * `usedWordIdx` ensures we don't reuse the same starting word across blocks.
 */
export function findTimeForText(blockText, words, usedWordIdx = new Set()) {
  const tokens = tokenize(blockText);
  if (tokens.length === 0) return null;
  if (!Array.isArray(words) || words.length === 0) return null;

  // Precompute normalized transcript words
  const normWords = words.map((w) => ({
    ...w,
    n: normalize(w.text),
  }));

  // --- 1) STRICT START-PHRASE MATCH (prefers "the process" over just "process")
  const startPhraseLens = [4, 3, 2];
  for (const k of startPhraseLens) {
    if (tokens.length < k) continue;
    const phrase = tokens.slice(0, k); // e.g., ["the","process"]

    // Slide window across transcript
    for (let i = 0; i <= normWords.length - k; i++) {
      if (usedWordIdx.has(i)) continue; // don't reuse a previously matched start
      let ok = true;
      for (let j = 0; j < k; j++) {
        if (normWords[i + j].n !== phrase[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        usedWordIdx.add(i);
        const t = normWords[i].start;
        return typeof t === "number" ? t : null;
      }
    }
  }

  // --- 2) ANCHOR FROM START (3 -> 2 -> 1)
  const anchorLens = [3, 2, 1];
  for (const k of anchorLens) {
    const anchor = tokens.slice(0, k);
    if (anchor.length === 0) continue;

    for (let i = 0; i < normWords.length; i++) {
      if (usedWordIdx.has(i)) continue;
      let ok = true;
      for (let j = 0; j < k; j++) {
        if (i + j >= normWords.length) {
          ok = false;
          break;
        }
        if (normWords[i + j].n !== anchor[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        usedWordIdx.add(i);
        const t = normWords[i].start;
        return typeof t === "number" ? t : null;
      }
    }
  }

  // --- 3) LOOSE FALLBACK (single-token, including short words)
  for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
    const tkn = tokens[tIdx];
    const i = normWords.findIndex((w, idx) => !usedWordIdx.has(idx) && w.n === tkn);
    if (i !== -1) {
      usedWordIdx.add(i);
      const t = normWords[i].start;
      return typeof t === "number" ? t : null;
    }
  }

  return null;
}

// ------------------------
// Build export payload with modes
// ------------------------

/** Safe deep clone for plain objects */
function deepClone(obj) {
  if (typeof structuredClone === "function") return structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

/** Extract first sync index (e.g., "sync12" -> 12) from classNames */
function classToSyncIndex(classNames = []) {
  for (const c of classNames || []) {
    const m = /^sync(\d+)$/.exec(c);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

/** Read existing audio.sync times into a map: { idx: time } */
function readExistingSyncMap(proj) {
  const map = {};
  const sync = proj?.audio?.sync || {};
  for (const [k, v] of Object.entries(sync)) {
    const m = /^sync(\d+)$/.exec(k);
    if (!m) continue;
    const idx = parseInt(m[1], 10);
    const t = Array.isArray(v) && typeof v[0] === "number" ? v[0] : null;
    if (t != null) map[idx] = t;
  }
  return map;
}

/**
 * Build final page JSON with selectable mode:
 *
 *  - mode = 'preserve'
 *      Keep existing audio.sync times for any block that already has a syncN (if numbers preserved).
 *      No recompute; missing ones fallback to previous timestamp to keep map continuous.
 *
 *  - mode = 'hybrid'
 *      Use existing times where available; recompute only for missing/unspecified ones.
 *
 *  - mode = 'recalculate'  (default)
 *      Recompute all times from transcript using the updated matcher.
 *
 * Options:
 *  - audioFile?: string              // override audio.file in export
 *  - startIndex?: number             // first sync number (default 1)
 *  - preserveExistingNumbers?: bool  // keep existing sync indices on items (default false)
 *  - mode?: 'preserve' | 'hybrid' | 'recalculate'  (default 'recalculate')
 *  - rounding?: number               // decimal places for timestamps (default 1)
 */
export function buildExportPayloadRN(
  projectJson,
  words,
  options = {}
) {
  const {
    audioFile,
    startIndex = 1,
    preserveExistingNumbers = false,
    mode = "recalculate",
    rounding = 1,
  } = options;

  const roundTo = (x) => {
    const f = Math.pow(10, rounding);
    return Math.round((Number(x) || 0) * f) / f;
  };

  const proj = deepClone(projectJson);
  const blocks = collectBlocksRN(proj);
  const usedIdx = new Set();

  // 1) Decide sync index for each block
  const indices = [];
  let nextIdx = startIndex;

  if (preserveExistingNumbers) {
    const usedNumbers = new Set();
    blocks.forEach((b) => {
      const existing = classToSyncIndex(b.getClassNames && b.getClassNames());
      if (existing != null) usedNumbers.add(existing);
    });

    blocks.forEach((b) => {
      const existing = classToSyncIndex(b.getClassNames && b.getClassNames());
      if (existing != null) {
        indices.push(existing);
      } else {
        while (usedNumbers.has(nextIdx)) nextIdx++;
        indices.push(nextIdx);
        usedNumbers.add(nextIdx);
        nextIdx++;
      }
    });
  } else {
    for (let i = 0; i < blocks.length; i++) {
      indices.push(startIndex + i);
    }
  }

  // 2) Existing sync map (if any)
  const existingSyncTimes = readExistingSyncMap(proj); // { idx: time }

  // 3) Build new sync map + ensure classes on blocks
  const sync = {};
  let lastTime = 0;

  blocks.forEach((block, i) => {
    const idx = indices[i];
    const syncKey = `sync${idx}`;
    const text = block.getText ? block.getText() : "";

    let time = null;

    if (mode === "preserve") {
      // keep only existing times; otherwise reuse previous time
      if (existingSyncTimes[idx] != null) {
        time = existingSyncTimes[idx];
      } else {
        time = lastTime;
      }
    } else if (mode === "hybrid") {
      // prefer existing; otherwise recompute
      if (existingSyncTimes[idx] != null) {
        time = existingSyncTimes[idx];
      } else {
        const t = findTimeForText(text, words, usedIdx);
        time = t != null ? t : lastTime;
      }
    } else {
      // 'recalculate' — always recompute
      const t = findTimeForText(text, words, usedIdx);
      time = t != null ? t : lastTime;
    }

    const tRounded = roundTo(Math.max(0, time || 0));
    sync[syncKey] = [tRounded];

    // ensure class present on the block
    block.ensureClass(syncKey);

    lastTime = tRounded;
  });

  // 4) Update audio + sync
  if (!proj.audio) proj.audio = {};
  if (audioFile) proj.audio.file = audioFile;
  if (!proj.audio.file) proj.audio.file = "";
  proj.audio.sync = sync;

  return proj;
}

// ------------------------
// Browser download helper
// ------------------------

/** Trigger browser download of an object as JSON */
export function downloadJSON(obj, filename = "synced-content.json") {
  const data = JSON.stringify(obj, null, 2);
  const blob = new Blob([data], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}