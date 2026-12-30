// localStorage-backed progress (Leitner boxes, keyed by entry.id) and filters.
// Progress survives re-importing an updated data file because it never keys
// on array position — only on the permanent entry.id.

const PROGRESS_KEY = 'tibtrainer.progress.v1';
const FILTERS_KEY = 'tibtrainer.filters.v1';
const SETTINGS_KEY = 'tibtrainer.settings.v1';

// Days until next review, indexed by box (1-5). Box 0 = never seen.
const BOX_INTERVALS = [0, 0, 1, 3, 7, 14];

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export class ProgressStore {
  constructor() {
    this.data = load(PROGRESS_KEY, {});
  }

  _record(entryId, drillType) {
    if (!this.data[entryId]) this.data[entryId] = {};
    if (!this.data[entryId][drillType]) {
      this.data[entryId][drillType] = { box: 0, due: todayStr(), seen: 0, correct: 0 };
    }
    return this.data[entryId][drillType];
  }

  get(entryId, drillType) {
    return this.data[entryId]?.[drillType] || { box: 0, due: todayStr(), seen: 0, correct: 0 };
  }

  isDue(entryId, drillType) {
    const rec = this.get(entryId, drillType);
    return rec.box === 0 || rec.due <= todayStr();
  }

  answer(entryId, drillType, wasCorrect) {
    const rec = this._record(entryId, drillType);
    rec.seen += 1;
    if (wasCorrect) {
      rec.correct += 1;
      rec.box = Math.min(rec.box + 1, 5);
    } else {
      rec.box = 1;
    }
    rec.due = addDays(todayStr(), BOX_INTERVALS[rec.box]);
    save(PROGRESS_KEY, this.data);
  }

  // Sort key for queue ordering: never-seen and overdue first.
  priority(entryId, drillType) {
    const rec = this.get(entryId, drillType);
    if (rec.box === 0) return -1; // new cards float to the front, but shuffled in by caller
    const daysOverdue = (new Date(todayStr()) - new Date(rec.due)) / 86400000;
    return -daysOverdue; // more overdue = more negative = earlier
  }

  stats(entryId, drillType) {
    return this.get(entryId, drillType);
  }

  /** Wipe one drill's history, leaving the other drills untouched. */
  resetDrill(drillType) {
    let cleared = 0;
    for (const entryId of Object.keys(this.data)) {
      if (this.data[entryId][drillType]) {
        delete this.data[entryId][drillType];
        cleared += 1;
      }
      if (Object.keys(this.data[entryId]).length === 0) delete this.data[entryId];
    }
    save(PROGRESS_KEY, this.data);
    return cleared;
  }

  /** How many words this drill has any history for. */
  countFor(drillType) {
    return Object.values(this.data).filter(rec => rec[drillType]).length;
  }
}

export function loadFilters(defaults) {
  return load(FILTERS_KEY, defaults);
}

export function saveFilters(filters) {
  save(FILTERS_KEY, filters);
}

// Recall session shape — a sliding window over the stable rotation order.
//
//   recallWindowStart  index of the first word in rotation; the only piece of
//                      "where am I up to" that has to persist. Because the
//                      order is deterministic and progress is keyed on entry.id,
//                      this one number is what lets you stop for three weeks and
//                      resume exactly where you left off.
//   recallWindowSize   how many words are in play. Grows from 10 to 15 on the
//                      first advance, then stays put while the window slides.
//   recallStep         how many drop off the back and join at the front.
export const DEFAULT_SETTINGS = {
  recallWindowStart: 0,
  recallWindowSize: 10,
  recallWindowMax: 15,
  recallStep: 5,
};

export function loadSettings() {
  const stored = load(SETTINGS_KEY, {});
  const settings = { ...DEFAULT_SETTINGS, ...stored };

  // Migration from the pre-window shape, where `recallCohortSize` was a window
  // anchored at 0 that only ever grew. Carry the number over but cap it: any
  // words beyond the cap are not lost, they simply become reviews, which the
  // new scheduler serves ahead of new vocabulary anyway.
  if (stored.recallCohortSize && !stored.recallWindowSize) {
    settings.recallWindowSize = Math.min(stored.recallCohortSize, settings.recallWindowMax);
  }
  if (stored.recallExpandStep && !stored.recallStep) {
    settings.recallStep = stored.recallExpandStep;
  }
  delete settings.recallCohortSize;
  delete settings.recallExpandStep;
  return settings;
}

export function saveSettings(settings) {
  save(SETTINGS_KEY, settings);
}

// Chosen mnemonics, keyed on entry.id. Kept beside progress rather than in the
// data file: a pick is personal and immediate, and the app has to work offline.
// Settings offers an export so picks can be folded back into tools/mnemonics.json
// and shared — see tools/add_mnemonics.py --picks.
const MNEMONICS_KEY = 'tibtrainer.mnemonics.v1';

export class MnemonicStore {
  constructor() {
    this.data = load(MNEMONICS_KEY, {});
  }

  chosen(entryId) {
    return this.data[entryId]?.chosen || null;
  }

  // True once the learner has said none of the four suggestions work, so the
  // chooser stops asking. The export lists these for regeneration.
  rejected(entryId) {
    return this.data[entryId]?.rejected === true;
  }

  settled(entryId) {
    return Boolean(this.chosen(entryId)) || this.rejected(entryId);
  }

  choose(entryId, text) {
    this.data[entryId] = { chosen: text };
    save(MNEMONICS_KEY, this.data);
  }

  reject(entryId) {
    this.data[entryId] = { rejected: true };
    save(MNEMONICS_KEY, this.data);
  }

  counts() {
    const ids = Object.keys(this.data);
    return {
      chosen: ids.filter(id => this.data[id].chosen).length,
      rejected: ids.filter(id => this.data[id].rejected).length,
    };
  }

  // Shape accepted by tools/add_mnemonics.py: ids map to the chosen text, and
  // the underscore key is skipped by the merge, carrying the "these four were
  // no good" list along for regeneration.
  exportPicks() {
    const out = {};
    const rejected = [];
    for (const [id, rec] of Object.entries(this.data)) {
      if (rec.chosen) out[id] = rec.chosen;
      if (rec.rejected) rejected.push(id);
    }
    return { _rejected: rejected, ...out };
  }
}

export { todayStr };
