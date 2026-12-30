// Within-session scheduling for the recall drill.
//
// The Leitner store in storage.js handles the *across-day* schedule (which box
// a word is in, what date it is next due). It has no concept of "later in this
// session", nor of which words are currently being worked on. This module adds
// the three things that were missing:
//
//   1. A relearning queue. Answer "didn't know" and the word is re-served after
//      a few intervening cards, the way Anki's "again" step behaves.
//   2. A sliding window. Only the words in the window are introduced, so you
//      consolidate a small set instead of being fed all 558 at random. It grows
//      from 10 to 15, then slides forward 5 at a time as words consolidate.
//   3. Review priority. Words the window has already passed over are NOT
//      finished with — they come back when the Leitner schedule says so, and
//      they are served BEFORE any new word. Without this a sliding window is a
//      memory leak: everything you learned would drop out of sight for good.
//
// Priority 3 is what makes irregular study safe. Come back after three weeks
// and you clear the backlog of things you once knew before meeting anything new.

// How many other cards must pass before a missed word comes back. Small enough
// that you still remember being shown it, large enough not to be a giveaway.
const RELEARN_GAP = 3;

// A word is "learned" once it has survived into box 3, i.e. answered correctly
// often enough that its next review is days out rather than today.
export const GRADUATED_BOX = 3;

// How much of the window must be learned before it slides. Deliberately short
// of 1.0: with an all-or-nothing rule a single stubborn word stalls every other
// word behind it indefinitely. At 0.8 the stragglers simply ride along into the
// next window, where they keep coming up until they stick.
export const GRADUATE_RATIO = 0.8;

// FNV-1a over the entry id, then a MurmurHash3 fmix32 avalanche. The avalanche
// is not optional: ids sharing a long prefix ("NEC-020" … "NEC-025") come out of
// plain FNV with correlated values and sort into a clump, which put eight
// Nectar entries in the first ten. fmix32 decorrelates them.
//
// tools/rotation_order.py reimplements this. If it changes here, change it
// there, or the mnemonics get written for the wrong words.
function hashId(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}

// Candidates in a shuffled order that mixes all sources, so a rotation holds a
// spread of easy and hard words rather than the first N of the grammar slides.
//
// The order must be *stable*, not reshuffled per render: the window is defined
// as a slice of this list, so a fresh shuffle each time would swap words in and
// out constantly and nothing would ever consolidate. Hashing the permanent
// entry.id gives a fixed order with no state to persist, and it survives a data
// re-export — new entries simply interleave.
export function orderedCandidates(data, activeSet) {
  return data.entries
    .filter(e => activeSet.has(e.id))
    .map(e => e.id)
    .sort((a, b) => hashId(a) - hashId(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The words currently being worked on: ordered[start … start+size). */
export function recallWindow(ordered, settings) {
  if (ordered.length === 0) return [];
  const size = Math.max(1, settings.recallWindowSize);
  const start = Math.max(0, Math.min(settings.recallWindowStart, Math.max(0, ordered.length - 1)));
  return ordered.slice(start, start + size);
}

export function graduatedIn(windowIds, store, drillType) {
  return windowIds.filter(id => store.get(id, drillType).box >= GRADUATED_BOX);
}

/** Is the window consolidated enough to move on, and is there anywhere to go? */
export function canAdvance(ordered, settings, store, drillType) {
  const win = recallWindow(ordered, settings);
  if (win.length === 0) return false;
  const ratio = graduatedIn(win, store, drillType).length / win.length;
  if (ratio < GRADUATE_RATIO) return false;
  return moreGroundAhead(ordered, settings);
}

export function moreGroundAhead(ordered, settings) {
  const covered = settings.recallWindowStart + settings.recallWindowSize;
  if (covered < ordered.length) return true;
  // Still room to grow into words already inside reach but not yet included.
  return settings.recallWindowSize < settings.recallWindowMax
    && settings.recallWindowStart + settings.recallWindowSize < ordered.length;
}

/**
 * Move the window on. Grows 10 → 15 first (adding words without dropping any),
 * and only then starts sliding, so the first advance keeps all ten originals
 * alongside the five new ones. Mutates `settings`; the caller persists.
 */
export function advanceWindow(ordered, settings) {
  const step = Math.max(1, settings.recallStep);
  if (settings.recallWindowSize < settings.recallWindowMax) {
    settings.recallWindowSize = Math.min(settings.recallWindowMax,
                                         settings.recallWindowSize + step);
  } else {
    const maxStart = Math.max(0, ordered.length - settings.recallWindowSize);
    settings.recallWindowStart = Math.min(maxStart, settings.recallWindowStart + step);
  }
}

export function createSession(drillType) {
  // [{ id, dueAt }] — dueAt is a card position, not a date.
  let relearn = [];
  let position = 0;
  let lastId = null;
  // Words already answered in this sitting. Needed to tell a genuine review
  // from a same-day repeat: box 1 has a zero-day interval, so a word answered
  // correctly a moment ago is "due today" exactly like a word scheduled for
  // today. Without this distinction the review rule outranks new vocabulary
  // with words you just did, and the window never fills.
  const seenThisSession = new Set();

  /**
   * @returns {{ id, reason: 'relearn'|'review'|'new'|null,
   *             window: string[], due: string[], learned: string[],
   *             backlog: number }}
   *   id is null when nothing is due — the caller shows the "nothing due" state
   *   rather than serving a card.
   */
  function next(data, activeSet, store, settings) {
    const ordered = orderedCandidates(data, activeSet);
    const win = recallWindow(ordered, settings);
    const inWindow = new Set(win);

    // Drop relearn entries that are no longer reachable (filters changed, or the
    // window slid past them).
    relearn = relearn.filter(r => inWindow.has(r.id) || store.get(r.id, drillType).box >= 1);

    // Everything seen at least once and due, wherever it sits — including words
    // the window has long since passed. Split by whether it has already come up
    // in this sitting, because the two deserve very different priority.
    const dueSeen = ordered.filter(id => {
      const rec = store.get(id, drillType);
      return rec.box >= 1 && store.isDue(id, drillType);
    });
    const reviews = dueSeen.filter(id => !seenThisSession.has(id));
    const repeats = dueSeen.filter(id => seenThisSession.has(id));
    // New ground, only from inside the window.
    const fresh = win.filter(id => store.get(id, drillType).box === 0);

    const learned = graduatedIn(win, store, drillType);
    const base = {
      window: win,
      due: [...reviews, ...fresh, ...repeats],
      learned,
      backlog: reviews.filter(id => !inWindow.has(id)).length,
    };

    // 1. A missed word that has waited its gap outranks everything else.
    const ready = relearn.filter(r => r.dueAt <= position);
    if (ready.length > 0) {
      const pick = ready[0];
      relearn = relearn.filter(r => r !== pick);
      position += 1;
      lastId = pick.id;
      return { id: pick.id, reason: 'relearn', ...base };
    }

    // 2. Reviews before new words. Most overdue first, so a long absence is
    //    worked off oldest-first rather than at random.
    if (reviews.length > 0) {
      const pool = reviews.length > 1 ? reviews.filter(id => id !== lastId) : reviews;
      const candidates = pool.length > 0 ? pool : reviews;
      let oldest = null;
      for (const id of candidates) {
        const d = store.get(id, drillType).due;
        if (oldest === null || d < oldest) oldest = d;
      }
      const tied = candidates.filter(id => store.get(id, drillType).due === oldest);
      const id = tied[Math.floor(Math.random() * tied.length)];
      position += 1;
      lastId = id;
      return { id, reason: 'review', ...base };
    }

    // 3. Then a new word from the window, in rotation order so the window fills
    //    predictably rather than jumping about.
    if (fresh.length > 0) {
      const id = fresh[0];
      position += 1;
      lastId = id;
      return { id, reason: 'new', ...base };
    }

    // 4. Finally, cycle the words already done today. This is the "drill the
    //    block" phase: the ten are all introduced, none is overdue, and now you
    //    go round them until they stick. Least-practised first so the cycle is
    //    even, and never the card just shown.
    if (repeats.length > 0) {
      const pool = repeats.length > 1 ? repeats.filter(id => id !== lastId) : repeats;
      const candidates = pool.length > 0 ? pool : repeats;
      let fewest = Infinity;
      for (const id of candidates) fewest = Math.min(fewest, store.get(id, drillType).seen);
      const tied = candidates.filter(id => store.get(id, drillType).seen === fewest);
      const id = tied[Math.floor(Math.random() * tied.length)];
      position += 1;
      lastId = id;
      return { id, reason: 'repeat', ...base };
    }

    return { id: null, reason: null, ...base };
  }

  function answer(id, wasCorrect, store, windowLength) {
    store.answer(id, drillType, wasCorrect);
    seenThisSession.add(id);
    if (wasCorrect) return;
    // Re-queue. With a tiny window there aren't RELEARN_GAP other cards to show,
    // so shrink the gap rather than stalling.
    const gap = Math.max(1, Math.min(RELEARN_GAP, (windowLength || 1) - 1));
    relearn = relearn.filter(r => r.id !== id);
    relearn.push({ id, dueAt: position + gap });
  }

  function relearnCount() {
    return relearn.length;
  }

  return { next, answer, relearnCount };
}
