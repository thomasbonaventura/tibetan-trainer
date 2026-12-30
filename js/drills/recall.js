import {
  createSession, orderedCandidates, recallWindow, canAdvance, advanceWindow,
  moreGroundAhead, graduatedIn, GRADUATED_BOX, GRADUATE_RATIO,
} from '../session.js';
import { romanizationLine } from '../entry-view.js';
import { createHistory, navRow } from './card-history.js';

const DRILL_TYPE = 'recall';

export function createRecallDrill(ctx) {
  const session = createSession(DRILL_TYPE);
  const history = createHistory();
  // The window ran dry and the "nothing due" panel is showing. Tracked so that
  // returning to the mode re-checks the queue instead of redrawing the last
  // card the learner already graded.
  let nothingDue = false;
  // Set when the window moved, so the next card can say so once.
  let advanceNote = null;
  // Words whose mnemonic offer was waved away in this sitting. A plain "Skip"
  // is "not now", not "never" — without this the chooser would reappear every
  // time the word came round again in the same session.
  const declinedThisSession = new Set();

  function candidates() {
    return orderedCandidates(ctx.data, ctx.getActiveSet());
  }

  // Redraw rather than advance. session.next() moves the relearning queue on,
  // so calling it from render() would quietly reshuffle the session every time
  // the learner switched tabs.
  function render() {
    const all = orderedCandidates(ctx.data, ctx.getActiveSet());

    if (all.length === 0) {
      history.clear();
      ctx.container.innerHTML = '<div class="empty-state">No entries available with the current filters.</div>';
      ctx.setDueCount(0);
      return;
    }

    const state = nothingDue ? null : history.viewing();
    if (state && ctx.data.entriesById.has(state.entryId)) {
      renderCard(ctx.data.entriesById.get(state.entryId), state);
      return;
    }
    next();
  }

  // Slide the window on while it is consolidated. A loop, not a single step,
  // so returning after a long break — or after the one-off migration from the
  // old ever-growing rotation — walks forward to wherever the learner actually
  // is instead of advancing one block per session.
  function autoAdvance(ordered) {
    let moved = 0;
    while (canAdvance(ordered, ctx.settings, ctx.store, DRILL_TYPE) && moved < 200) {
      advanceWindow(ordered, ctx.settings);
      moved += 1;
    }
    if (moved > 0) {
      ctx.persistSettings();
      const win = recallWindow(ordered, ctx.settings);
      const fresh = win.filter(id => ctx.store.get(id, DRILL_TYPE).box === 0).length;
      advanceNote = fresh > 0
        ? `Rotation moved on — ${fresh} new word${fresh === 1 ? '' : 's'} in play`
        : 'Rotation moved on';
    }
    return moved;
  }

  function next() {
    const activeSet = ctx.getActiveSet();
    const ordered = orderedCandidates(ctx.data, activeSet);
    if (ordered.length === 0) { render(); return; }

    autoAdvance(ordered);

    const pick = session.next(ctx.data, activeSet, ctx.store, ctx.settings);
    ctx.setDueCount(pick.due.length + session.relearnCount());

    if (pick.id === null) {
      nothingDue = true;
      renderNothingDue(pick, ordered);
      return;
    }
    nothingDue = false;

    const entry = ctx.data.entriesById.get(pick.id);
    const seen = ctx.store.get(pick.id, DRILL_TYPE).seen;

    history.push({
      entryId: pick.id,
      direction: Math.random() < 0.5 ? 'ti-en' : 'en-ti',
      revealed: false,
      answered: false,
      relearn: pick.reason === 'relearn',
      reason: pick.reason,
      // Captured before grading, which is what makes "offer a mnemonic the
      // first time this word comes up" possible at all — a moment later `seen`
      // is 1 and the first encounter is indistinguishable from any other.
      firstEncounter: seen === 0,
      mnemonicPhase: null,
      mnemonicShowAll: false,
      learned: pick.learned.length,
      windowLen: pick.window.length,
      windowStart: ctx.settings.recallWindowStart,
      total: ordered.length,
      note: advanceNote,
    });
    advanceNote = null;
    renderCard(entry, history.viewing());
  }

  function redraw() {
    const state = history.viewing();
    renderCard(ctx.data.entriesById.get(state.entryId), state);
  }

  // Offer a hook for any word that has candidates and no pick yet — NOT only on
  // a word's very first encounter. Gating on `seen === 0` meant the chooser
  // could never fire for anyone with existing progress, which is everyone who
  // was already using the app: their words had all been seen long before
  // mnemonics existed. "First time" that matters is the first time since there
  // was a hook to choose.
  function offersMnemonic(entry) {
    return Array.isArray(entry.mnemonics) && entry.mnemonics.length >= 2
      && !ctx.mnemonics.settled(entry.id)
      && !declinedThisSession.has(entry.id);
  }

  // Nothing is due: either everything has been pushed to a future date, or the
  // window is consolidated but not yet consolidated *enough* to slide on its
  // own. Both need an honest explanation and a way forward.
  function renderNothingDue(pick, ordered) {
    const container = ctx.container;
    container.innerHTML = '';

    const card = document.createElement('div');
    card.className = 'card';

    const h = document.createElement('div');
    h.className = 'english-prompt';
    h.textContent = 'Nothing due right now';
    card.appendChild(h);

    const sub = document.createElement('div');
    sub.className = 'romanization';
    const from = ctx.settings.recallWindowStart + 1;
    const to = Math.min(ordered.length, ctx.settings.recallWindowStart + pick.window.length);
    sub.textContent = `${pick.learned.length} of ${pick.window.length} learned in this block ` +
      `(words ${from}–${to} of ${ordered.length}). The rest come back on their review dates.`;
    card.appendChild(sub);
    container.appendChild(card);

    const needed = Math.ceil(pick.window.length * GRADUATE_RATIO);
    if (moreGroundAhead(ordered, ctx.settings)) {
      const short = Math.max(0, needed - pick.learned.length);
      const note = document.createElement('div');
      note.className = 'empty-state';
      note.style.padding = '14px 0 4px';
      note.textContent = short > 0
        ? `The block moves on by itself once ${needed} of ${pick.window.length} are learned — ` +
          `${short} to go. You can also move on now.`
        : 'The block is ready to move on.';
      container.appendChild(note);

      const step = ctx.settings.recallStep;
      const add = document.createElement('button');
      add.className = 'big-btn primary';
      add.textContent = `Move on now (+${step} new word${step === 1 ? '' : 's'})`;
      add.addEventListener('click', () => {
        advanceWindow(ordered, ctx.settings);
        ctx.persistSettings();
        advanceNote = 'Rotation moved on';
        next();
      });
      container.appendChild(add);
    } else {
      const note = document.createElement('div');
      note.className = 'empty-state';
      note.textContent = 'Every word matching your filters has been through the rotation.';
      container.appendChild(note);
    }
  }

  // The first time a word comes up, offer a sound-alike hook for it. The
  // candidates are shipped in the data (tools/mnemonics.json) because the app
  // has no server and could not generate them at runtime.
  function renderMnemonicChooser(entry, state) {
    const container = ctx.container;
    container.innerHTML = '';

    const card = document.createElement('div');
    card.className = 'card';

    const tib = document.createElement('div');
    tib.className = 'tibetan medium';
    tib.textContent = entry.tibetan;
    card.appendChild(tib);
    card.appendChild(romanizationLine(entry));

    const eng = document.createElement('div');
    eng.className = 'english-reveal';
    eng.textContent = entry.english;
    card.appendChild(eng);
    container.appendChild(card);

    const caption = document.createElement('div');
    caption.className = 'empty-state';
    caption.style.margin = '0 0 12px';
    caption.style.padding = '0';
    caption.textContent = state.firstEncounter
      ? 'First time for this word — pick a memory hook'
      : 'No memory hook yet — pick one';
    container.appendChild(caption);

    const shown = state.mnemonicShowAll ? entry.mnemonics.slice(0, 4) : entry.mnemonics.slice(0, 2);
    const list = document.createElement('div');
    list.className = 'options';
    for (const text of shown) {
      const btn = document.createElement('button');
      btn.className = 'option-btn mnemonic-option';
      btn.textContent = text;
      btn.addEventListener('click', () => {
        ctx.mnemonics.choose(entry.id, text);
        history.update({ mnemonicPhase: 'done' });
        next();
      });
      list.appendChild(btn);
    }
    container.appendChild(list);

    const row = document.createElement('div');
    row.className = 'card-nav';

    if (!state.mnemonicShowAll && entry.mnemonics.length > 2) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'nav-btn';
      more.textContent = 'Show two more';
      more.addEventListener('click', () => {
        history.update({ mnemonicShowAll: true });
        redraw();
      });
      row.appendChild(more);
    }

    const none = document.createElement('button');
    none.type = 'button';
    none.className = 'nav-btn';
    // Only a real rejection once all four have been seen; before that it is
    // just "not now", and the word should be offered again later.
    none.textContent = state.mnemonicShowAll ? 'None of these' : 'Skip';
    none.addEventListener('click', () => {
      // Only a refusal once all four have been seen; otherwise just "not now".
      if (state.mnemonicShowAll) ctx.mnemonics.reject(entry.id);
      else declinedThisSession.add(entry.id);
      history.update({ mnemonicPhase: 'done' });
      next();
    });
    row.appendChild(none);

    container.appendChild(row);
  }

  function renderCard(entry, state) {
    if (state.mnemonicPhase === 'choose') {
      renderMnemonicChooser(entry, state);
      return;
    }

    const container = ctx.container;
    container.innerHTML = '';
    const direction = state.direction;

    if (state.note) {
      const note = document.createElement('div');
      note.className = 'rotation-note';
      note.textContent = state.note;
      container.appendChild(note);
    }

    const card = document.createElement('div');
    card.className = 'card flip-card';

    if (state.relearn) {
      const again = document.createElement('div');
      again.className = 'again-flag';
      again.textContent = 'again';
      card.appendChild(again);
    }

    const front = document.createElement('div');
    if (direction === 'ti-en') {
      front.className = 'tibetan';
      front.textContent = entry.tibetan;
    } else {
      front.className = 'english-prompt';
      front.textContent = entry.english;
    }
    card.appendChild(front);
    container.appendChild(card);

    const progress = document.createElement('div');
    progress.className = 'cohort-progress';
    const from = state.windowStart + 1;
    progress.textContent =
      `${state.learned}/${state.windowLen} learned · words ${from}–${from + state.windowLen - 1} of ${state.total}`;
    container.appendChild(progress);

    let revealed = false;

    const revealBtn = document.createElement('button');
    revealBtn.className = 'big-btn primary';
    revealBtn.textContent = 'Show answer';
    revealBtn.style.marginTop = '16px';
    container.appendChild(revealBtn);

    if (!state.revealed) {
      const nav = navRow(history, redraw);
      if (nav) container.appendChild(nav);
    }

    function doReveal() {
      if (revealed) return;
      revealed = true;
      history.update({ revealed: true });

      const back = document.createElement('div');
      back.className = 'flip-back';

      if (direction === 'ti-en') {
        const eng = document.createElement('div');
        eng.className = 'english-prompt';
        eng.textContent = entry.english;
        back.appendChild(eng);
      } else {
        const tib = document.createElement('div');
        tib.className = 'tibetan medium';
        tib.textContent = entry.tibetan;
        back.appendChild(tib);
      }
      // Always on the answer side, in both directions — see meta.cardGuidance.
      back.appendChild(romanizationLine(entry));

      // The hook the learner picked for this word, if any. Answer side only:
      // on the prompt it would simply give the word away.
      const hook = ctx.mnemonics.chosen(entry.id);
      if (hook) {
        const m = document.createElement('div');
        m.className = 'mnemonic-line';
        m.textContent = hook;
        back.appendChild(m);
      }

      // The sentence the word was actually met in. 45 entries have none.
      if (entry.example) {
        const ex = document.createElement('div');
        ex.className = 'example-block';

        const label = document.createElement('div');
        label.className = 'detail-label';
        label.textContent = 'In context';
        ex.appendChild(label);

        const tib = document.createElement('div');
        tib.className = 'cloze-sentence example-sentence';
        tib.textContent = entry.example.tibetan;
        ex.appendChild(tib);

        if (entry.example.english) {
          const eng = document.createElement('div');
          eng.className = 'english-reveal';
          eng.textContent = entry.example.english;
          ex.appendChild(eng);
        }

        // Which text the sentence comes from. The data does not record a source
        // per example, so this is the entry's own source — the text it is
        // numbered under, and the one its example was written from.
        const sourceName = ctx.data.sourceNames[entry.sourceCode];
        if (sourceName) {
          const from2 = document.createElement('div');
          from2.className = 'example-source';
          from2.textContent = sourceName;
          ex.appendChild(from2);
        }
        back.appendChild(ex);
      }

      if (entry.notes) {
        const notes = document.createElement('div');
        notes.className = 'empty-state';
        notes.style.textAlign = 'left';
        notes.style.padding = '10px 0 0';
        notes.textContent = entry.notes;
        back.appendChild(notes);
      }

      card.appendChild(back);
      revealBtn.remove();

      // An already-graded card — one being looked at again — shows its solution
      // and nothing to grade. Re-answering it would score the same word twice.
      if (state.answered) {
        const row = document.createElement('div');
        row.className = 'action-row sticky-actions';
        const fwd = document.createElement('button');
        fwd.className = 'big-btn primary';
        fwd.textContent = history.atLive() ? 'Next' : 'Next →';
        fwd.addEventListener('click', () => {
          if (history.atLive()) next();
          else { history.forward(); redraw(); }
        });
        row.appendChild(fwd);
        container.appendChild(row);
      } else {
        const row = document.createElement('div');
        row.className = 'action-row sticky-actions';
        const bad = document.createElement('button');
        bad.className = 'big-btn bad';
        bad.textContent = '✗ Didn’t know';
        const good = document.createElement('button');
        good.className = 'big-btn good';
        good.textContent = '✓ Knew it';
        const grade = (knewIt) => {
          history.update({ answered: true });
          session.answer(entry.id, knewIt, ctx.store, state.windowLen);
          if (offersMnemonic(entry)) {
            history.update({ mnemonicPhase: 'choose' });
            redraw();
          } else {
            next();
          }
        };
        bad.addEventListener('click', () => grade(false));
        good.addEventListener('click', () => grade(true));
        row.append(bad, good);
        container.appendChild(row);
      }

      const nav = navRow(history, redraw);
      if (nav) container.appendChild(nav);
    }

    revealBtn.addEventListener('click', doReveal);
    if (state.revealed) doReveal();
  }

  return { render, candidates };
}
