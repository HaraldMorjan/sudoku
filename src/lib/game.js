// Sudoku game controller: state, rendering, input, hints, timer, persistence.
import {
  generatePuzzle,
  findHint,
  candidates,
  gradePuzzle,
  PEERS,
  UNITS_OF,
  ROWS,
  COLS,
  BOXES,
  DIFFICULTY_LABELS,
} from "./sudoku.js";

const STORAGE_KEY = "sudoku-state";
const BEST_KEY = "sudoku-best";

// Scoring
const BASE_CORRECT = 10; // points per correct cell, before streak multiplier
const PENALTY = 25; // points lost on a wrong placement
const UNIT_BONUS = 150; // points for completing a row / column / box
const MAX_MULT = 5;

const $ = (id) => document.getElementById(id);

let S = null;
let best = 0;
let undoStack = [];
let redoStack = [];
let currentHint = null;
let cellEls = [];
let timerId = null;

const emptyAwarded = () => ({
  rows: new Array(9).fill(false),
  cols: new Array(9).fill(false),
  boxes: new Array(9).fill(false),
});

function multiplier(streak) {
  return Math.min(MAX_MULT, 1 + Math.floor(streak / 3));
}

// --- persistence -----------------------------------------------------------
function save() {
  if (!S) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
  } catch (e) {
    /* ignore quota errors */
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.values) || data.values.length !== 81)
      return null;
    return data;
  } catch (e) {
    return null;
  }
}

// --- helpers ---------------------------------------------------------------
function gridForHint() {
  // Treat incorrect entries as empty so hints always follow the true solution.
  return S.values.map((v, i) => (v && v === S.solution[i] ? v : 0));
}

function fmtTime(sec) {
  const s = sec % 60;
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  const mm = h ? String(m).padStart(2, "0") : m;
  return (h ? `${h}:` : "") + `${mm}:${String(s).padStart(2, "0")}`;
}

function snapshot() {
  return {
    values: S.values.slice(),
    notes: S.notes.map((a) => a.slice()),
    mistakes: S.mistakes,
    score: S.score,
    streak: S.streak,
    awarded: {
      rows: S.awarded.rows.slice(),
      cols: S.awarded.cols.slice(),
      boxes: S.awarded.boxes.slice(),
    },
  };
}

function restoreSnapshot(snap) {
  S.values = snap.values;
  S.notes = snap.notes;
  S.mistakes = snap.mistakes;
  S.score = snap.score;
  S.streak = snap.streak;
  S.awarded = snap.awarded;
}

function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
}

// --- rendering -------------------------------------------------------------
function render() {
  const sel = S.selected;
  const selVal = sel != null ? S.values[sel] : 0;
  // Peer (row/col/box) highlighting is a learning aid — only in learning mode.
  const peerSet = sel != null && S.learnMode ? new Set(PEERS[sel]) : null;
  const hintUnitSet = new Set();
  if (currentHint) {
    for (const unit of currentHint.units || []) for (const i of unit) hintUnitSet.add(i);
  }

  for (let i = 0; i < 81; i++) {
    const el = cellEls[i];
    const v = S.values[i];
    let cls = "cell";
    if (S.fixed[i]) cls += " fixed";

    if (v) {
      el.innerHTML = `<span class="value">${v}</span>`;
      if (!S.fixed[i] && cellConflict(i)) cls += " wrong";
    } else if (S.notes[i].length) {
      const set = new Set(S.notes[i]);
      let html = '<div class="notes">';
      for (let d = 1; d <= 9; d++) html += `<span>${set.has(d) ? d : ""}</span>`;
      html += "</div>";
      el.innerHTML = html;
    } else {
      el.innerHTML = '<span class="value"></span>';
    }

    if (sel != null) {
      if (i === sel) cls += " selected";
      else if (peerSet && peerSet.has(i)) cls += " peer";
      if (S.learnMode && selVal && v === selVal && i !== sel) cls += " same";
    }

    if (currentHint) {
      if (hintUnitSet.has(i)) cls += " hint-unit";
      if (i === currentHint.idx) cls += " hint-cell";
    }

    // keep transient pop class if present
    if (el.dataset.pop === "1") cls += " pop";
    el.className = cls;
  }

  renderPad();
  renderStatus();
  renderScore();
}

function renderPad() {
  const counts = new Array(10).fill(0);
  for (let i = 0; i < 81; i++) if (S.values[i]) counts[S.values[i]]++;
  document.querySelectorAll(".num").forEach((btn) => {
    const n = Number(btn.dataset.num);
    btn.classList.toggle("done", 9 - counts[n] <= 0);
  });
}

function renderStatus() {
  $("mistakes").textContent = S.mistakes;
  $("timer").textContent = fmtTime(S.elapsed);
  const label = DIFFICULTY_LABELS[S.difficulty] || "Medium";
  $("difficulty").textContent = label;
  const dot = $("diff-dot");
  dot.style.background = {
    easy: "var(--good)",
    medium: "var(--accent)",
    hard: "var(--hint)",
    expert: "var(--wrong)",
  }[S.difficulty] || "var(--accent)";
  $("undo").disabled = undoStack.length === 0;
  $("redo").disabled = redoStack.length === 0;
}

function popCell(i) {
  const el = cellEls[i];
  el.dataset.pop = "1";
  el.classList.add("pop");
  setTimeout(() => {
    el.dataset.pop = "0";
    el.classList.remove("pop");
  }, 200);
}

function flashUnits(i) {
  // Flash a row/col/box that just got fully filled with no conflicts.
  const units = [ROWS[Math.floor(i / 9)], COLS[i % 9], BOXES[boxOf(i)]];
  for (const unit of units) {
    if (unitComplete(unit)) {
      unit.forEach((c) => {
        const el = cellEls[c];
        el.classList.remove("flash");
        void el.offsetWidth;
        el.classList.add("flash");
      });
    }
  }
}

function boxOf(i) {
  return Math.floor(Math.floor(i / 9) / 3) * 3 + Math.floor((i % 9) / 3);
}

// A cell is "wrong" only when its digit clashes with the SAME digit already in
// its row, column, or box — i.e. a rule the player can actually see. We never
// flag a cell as wrong just because it disagrees with the hidden solution.
function cellConflict(i) {
  const v = S.values[i];
  if (!v) return false;
  for (const p of PEERS[i]) if (S.values[p] === v) return true;
  return false;
}

// --- scoring ----------------------------------------------------------------
// A unit counts as complete when every cell is filled with the digits 1-9 and
// none repeat (a valid, finished row/column/box).
function unitComplete(unit) {
  const seen = new Set();
  for (const c of unit) {
    const v = S.values[c];
    if (!v || seen.has(v)) return false;
    seen.add(v);
  }
  return true;
}

function floatGain(i, text, cls, offsetY = 0) {
  const wrap = $("board-wrap");
  const cell = cellEls[i];
  if (!wrap || !cell) return;
  const wr = wrap.getBoundingClientRect();
  const cr = cell.getBoundingClientRect();
  const el = document.createElement("div");
  el.className = "gain " + cls;
  el.textContent = text;
  el.style.left = cr.left - wr.left + cr.width / 2 + "px";
  el.style.top = cr.top - wr.top + offsetY + "px";
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 950);
}

function pulseScore() {
  const el = $("score");
  el.classList.remove("bump");
  void el.offsetWidth;
  el.classList.add("bump");
}

function bumpBest() {
  if (S.score > best) {
    best = S.score;
    try {
      localStorage.setItem(BEST_KEY, String(best));
    } catch (e) {
      /* ignore */
    }
  }
}

function scoreCorrect(i) {
  S.streak++;
  const gained = BASE_CORRECT * multiplier(S.streak);
  S.score += gained;
  floatGain(i, "+" + gained, "plus");

  // Bonuses for completing the row / column / box this cell belongs to.
  const r = Math.floor(i / 9);
  const c = i % 9;
  const b = boxOf(i);
  let bonus = 0;
  let label = [];
  if (!S.awarded.rows[r] && unitComplete(ROWS[r])) {
    S.awarded.rows[r] = true;
    bonus += UNIT_BONUS;
    label.push("row");
  }
  if (!S.awarded.cols[c] && unitComplete(COLS[c])) {
    S.awarded.cols[c] = true;
    bonus += UNIT_BONUS;
    label.push("column");
  }
  if (!S.awarded.boxes[b] && unitComplete(BOXES[b])) {
    S.awarded.boxes[b] = true;
    bonus += UNIT_BONUS;
    label.push("box");
  }
  if (bonus > 0) {
    S.score += bonus;
    floatGain(i, `+${bonus} ${label.join(" + ")}!`, "bonus", -26);
  }
  bumpBest();
  pulseScore();
}

function scoreWrong(i) {
  S.streak = 0;
  S.score = Math.max(0, S.score - PENALTY);
  floatGain(i, "-" + PENALTY, "minus");
  pulseScore();
}

function renderScore() {
  $("score").textContent = S.score;
  const mult = multiplier(S.streak);
  const streakEl = $("streak");
  streakEl.textContent = S.streak > 0 ? `🔥 ${S.streak} · x${mult}` : "x1";
  streakEl.classList.toggle("hot", mult >= 3);
  $("best").textContent = Math.max(best, S.score);
}

// --- core actions ----------------------------------------------------------
function selectCell(i) {
  S.selected = i;
  render();
}

function inputDigit(d) {
  const i = S.selected;
  if (i == null || S.solved || S.fixed[i]) return;
  clearHint();

  if (S.notesMode && S.values[i] === 0) {
    pushHistory();
    const idx = S.notes[i].indexOf(d);
    if (idx >= 0) S.notes[i].splice(idx, 1);
    else S.notes[i].push(d);
    render();
    save();
    return;
  }

  if (S.values[i] === d) return; // no-op
  pushHistory();
  S.values[i] = d;
  S.notes[i] = [];
  const conflict = cellConflict(i);
  if (conflict) {
    S.mistakes++;
    scoreWrong(i);
  } else {
    // auto-clean this candidate from peer notes
    for (const p of PEERS[i]) {
      const k = S.notes[p].indexOf(d);
      if (k >= 0) S.notes[p].splice(k, 1);
    }
    scoreCorrect(i);
  }
  popCell(i);
  render();
  if (!conflict) flashUnits(i);
  save();
  checkWin();
}

function eraseCell() {
  const i = S.selected;
  if (i == null || S.solved || S.fixed[i]) return;
  if (S.values[i] === 0 && S.notes[i].length === 0) return;
  pushHistory();
  S.values[i] = 0;
  S.notes[i] = [];
  clearHint();
  render();
  save();
}

function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restoreSnapshot(undoStack.pop());
  clearHint();
  render();
  save();
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restoreSnapshot(redoStack.pop());
  clearHint();
  render();
  save();
}

// --- hints -----------------------------------------------------------------
function showHint() {
  if (S.solved) return;
  const grid = gridForHint();
  let hint = findHint(grid);

  if (!hint) {
    // Fallback: reveal the empty cell with the fewest candidates.
    let best = -1;
    let bestCount = 99;
    for (let i = 0; i < 81; i++) {
      if (grid[i] === 0) {
        const n = candidates(grid, i).length;
        if (n < bestCount) {
          bestCount = n;
          best = i;
        }
      }
    }
    if (best === -1) return;
    hint = {
      type: "Next step",
      idx: best,
      digit: S.solution[best],
      units: [UNITS_OF[best][2]],
      explanation: `No simple single here — but ${rcLabel(best)} works out to ${S.solution[best]}. Try filling candidates (Auto-notes) to spot the logic.`,
    };
  }

  currentHint = hint;
  S.hintsUsed++;
  S.selected = hint.idx;
  $("hint-title").textContent = hint.type;
  $("hint-text").textContent = hint.explanation;
  $("hint-banner").classList.add("show");
  render();
  save();
}

function rcLabel(i) {
  return `R${Math.floor(i / 9) + 1}C${(i % 9) + 1}`;
}

function applyHint() {
  if (!currentHint) return;
  const { idx, digit } = currentHint;
  S.selected = idx;
  // place without counting a mistake (it's the correct digit)
  pushHistory();
  S.values[idx] = digit;
  S.notes[idx] = [];
  for (const p of PEERS[idx]) {
    const k = S.notes[p].indexOf(digit);
    if (k >= 0) S.notes[p].splice(k, 1);
  }
  scoreCorrect(idx);
  popCell(idx);
  clearHint();
  render();
  flashUnits(idx);
  save();
  checkWin();
}

function clearHint() {
  currentHint = null;
  $("hint-banner").classList.remove("show");
}

function checkBoard() {
  let wrong = 0;
  let empty = 0;
  for (let i = 0; i < 81; i++) {
    if (S.values[i] === 0) empty++;
    else if (S.values[i] !== S.solution[i]) wrong++;
  }
  $("hint-title").textContent = "Check";
  if (wrong > 0) {
    $("hint-text").textContent = `${wrong} cell${wrong > 1 ? "s don't" : " doesn't"} match the solution.`;
  } else if (empty > 0) {
    $("hint-text").textContent = `Looking good — no mistakes yet, ${empty} cell${empty > 1 ? "s" : ""} to go.`;
  } else {
    $("hint-text").textContent = "Everything checks out!";
  }
  currentHint = null;
  $("hint-banner").classList.add("show");
}

// --- win -------------------------------------------------------------------
function checkWin() {
  for (let i = 0; i < 81; i++) if (S.values[i] === 0) return;
  for (let i = 0; i < 81; i++) if (cellConflict(i)) return;
  S.solved = true;
  stopTimer();
  save();
  bumpBest();
  $("win-time").textContent = fmtTime(S.elapsed);
  $("win-mistakes").textContent = S.mistakes;
  $("win-hints").textContent = S.hintsUsed;
  $("win-score").textContent = S.score;
  $("win-best").textContent = best;
  $("win-sub").textContent =
    S.mistakes === 0 && S.hintsUsed === 0
      ? "Flawless — no mistakes, no hints. 🏆"
      : "Nicely done.";
  $("win-overlay").classList.add("show");
  confetti();
}

function confetti() {
  const wrap = $("confetti");
  wrap.innerHTML = "";
  wrap.classList.remove("hidden");
  const colors = ["#43a047", "#66bb6a", "#2e7d32", "#a5d6a7", "#f59e0b", "#26a69a"];
  for (let i = 0; i < 130; i++) {
    const p = document.createElement("i");
    p.style.left = Math.random() * 100 + "vw";
    p.style.background = colors[(Math.random() * colors.length) | 0];
    p.style.animationDuration = 2 + Math.random() * 2.5 + "s";
    p.style.animationDelay = Math.random() * 0.8 + "s";
    p.style.transform = `rotate(${Math.random() * 360}deg)`;
    wrap.appendChild(p);
  }
  setTimeout(() => wrap.classList.add("hidden"), 4500);
}

// --- timer -----------------------------------------------------------------
function startTimer() {
  stopTimer();
  timerId = setInterval(() => {
    if (!S.paused && !S.solved) {
      S.elapsed++;
      $("timer").textContent = fmtTime(S.elapsed);
      if (S.elapsed % 5 === 0) save();
    }
  }, 1000);
}
function stopTimer() {
  if (timerId) clearInterval(timerId);
  timerId = null;
}

function togglePause() {
  if (S.solved) return;
  S.paused = !S.paused;
  $("board-wrap").classList.toggle("paused", S.paused);
  $("pause").classList.toggle("active", S.paused);
  save();
}

// --- new game --------------------------------------------------------------
function newGame(difficulty) {
  const newBtn = $("new-game");
  const prev = newBtn.textContent;
  const keepLearn = S ? S.learnMode : false;
  newBtn.textContent = "Generating…";
  // Defer so the label paints before the (brief) synchronous generation.
  setTimeout(() => {
    const { puzzle, solution } = generatePuzzle(difficulty);
    S = {
      puzzle,
      solution,
      fixed: puzzle.map((v) => v !== 0),
      values: puzzle.slice(),
      notes: Array.from({ length: 81 }, () => []),
      selected: null,
      notesMode: false,
      learnMode: keepLearn,
      difficulty,
      mistakes: 0,
      hintsUsed: 0,
      score: 0,
      streak: 0,
      awarded: emptyAwarded(),
      elapsed: 0,
      paused: false,
      solved: false,
    };
    undoStack = [];
    redoStack = [];
    clearHint();
    $("board-wrap").classList.remove("paused");
    $("pause").classList.remove("active");
    $("notes").classList.remove("active");
    $("notes").setAttribute("aria-checked", "false");
    $("notes-state").textContent = "Off";
    newBtn.textContent = prev;
    render();
    startTimer();
    save();
  }, 30);
}

// --- input wiring ----------------------------------------------------------
function move(dr, dc) {
  let i = S.selected == null ? 0 : S.selected;
  let r = Math.floor(i / 9) + dr;
  let c = (i % 9) + dc;
  r = Math.max(0, Math.min(8, r));
  c = Math.max(0, Math.min(8, c));
  selectCell(r * 9 + c);
}

function onKey(e) {
  if (!S) return;
  const k = e.key;
  if (k >= "1" && k <= "9") {
    inputDigit(Number(k));
    e.preventDefault();
  } else if (k === "Backspace" || k === "Delete" || k === "0") {
    eraseCell();
    e.preventDefault();
  } else if (k === "ArrowUp") {
    move(-1, 0);
    e.preventDefault();
  } else if (k === "ArrowDown") {
    move(1, 0);
    e.preventDefault();
  } else if (k === "ArrowLeft") {
    move(0, -1);
    e.preventDefault();
  } else if (k === "ArrowRight") {
    move(0, 1);
    e.preventDefault();
  } else if (k === "n" || k === "N") {
    toggleNotes();
  } else if (k === "l" || k === "L") {
    toggleLearn();
  } else if (k === "h" || k === "H") {
    showHint();
  } else if (k === "p" || k === "P" || k === " ") {
    togglePause();
    e.preventDefault();
  } else if ((e.ctrlKey || e.metaKey) && (k === "z" || k === "Z")) {
    if (e.shiftKey) redo();
    else undo();
    e.preventDefault();
  } else if ((e.ctrlKey || e.metaKey) && (k === "y" || k === "Y")) {
    redo();
    e.preventDefault();
  }
}

function toggleNotes() {
  S.notesMode = !S.notesMode;
  const btn = $("notes");
  btn.classList.toggle("active", S.notesMode);
  btn.setAttribute("aria-checked", String(S.notesMode));
  $("notes-state").textContent = S.notesMode ? "On" : "Off";
  save();
}

function toggleLearn() {
  S.learnMode = !S.learnMode;
  const btn = $("learn");
  btn.classList.toggle("active", S.learnMode);
  btn.setAttribute("aria-checked", String(S.learnMode));
  $("learn-state").textContent = S.learnMode ? "On" : "Off";
  render();
  save();
}

function toggleTheme() {
  const dark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("sudoku-theme", dark ? "dark" : "light");
}

// --- init ------------------------------------------------------------------
export function initGame() {
  cellEls = Array.from(document.querySelectorAll(".cell"));
  best = Number(localStorage.getItem(BEST_KEY)) || 0;
  $("best").textContent = best;

  // Board clicks
  $("board").addEventListener("click", (e) => {
    const cell = e.target.closest(".cell");
    if (!cell) return;
    selectCell(Number(cell.dataset.i));
  });

  // Number pad
  document.querySelectorAll(".num").forEach((btn) => {
    btn.addEventListener("click", () => inputDigit(Number(btn.dataset.num)));
  });

  // Actions
  $("undo").addEventListener("click", undo);
  $("redo").addEventListener("click", redo);
  $("erase").addEventListener("click", eraseCell);
  $("notes").addEventListener("click", toggleNotes);
  $("learn").addEventListener("click", toggleLearn);
  $("hint").addEventListener("click", showHint);
  $("pause").addEventListener("click", togglePause);
  $("check").addEventListener("click", checkBoard);
  $("hint-apply").addEventListener("click", applyHint);
  $("hint-dismiss").addEventListener("click", clearHint);
  $("theme-btn").addEventListener("click", toggleTheme);

  // New game modal
  $("new-game").addEventListener("click", () =>
    $("new-overlay").classList.add("show"),
  );
  document.querySelectorAll(".diff-opt").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("new-overlay").classList.remove("show");
      newGame(btn.dataset.diff);
    });
  });
  $("win-new").addEventListener("click", () => {
    $("win-overlay").classList.remove("show");
    $("new-overlay").classList.add("show");
  });
  // Close overlays on backdrop click
  document.querySelectorAll(".overlay").forEach((ov) => {
    ov.addEventListener("click", (e) => {
      if (e.target === ov && ov.id === "new-overlay" && S) ov.classList.remove("show");
    });
  });

  document.addEventListener("keydown", onKey);

  // Restore or start fresh
  const saved = load();
  if (saved && !saved.solved) {
    S = saved;
    if (!Array.isArray(S.notes)) S.notes = Array.from({ length: 81 }, () => []);
    if (typeof S.score !== "number") S.score = 0;
    if (typeof S.streak !== "number") S.streak = 0;
    if (!S.awarded || !Array.isArray(S.awarded.rows)) S.awarded = emptyAwarded();
    undoStack = [];
    redoStack = [];
    if (S.paused) {
      $("board-wrap").classList.add("paused");
      $("pause").classList.add("active");
    }
    if (S.notesMode) {
      $("notes").classList.add("active");
      $("notes").setAttribute("aria-checked", "true");
      $("notes-state").textContent = "On";
    }
    if (S.learnMode) {
      $("learn").classList.add("active");
      $("learn").setAttribute("aria-checked", "true");
      $("learn-state").textContent = "On";
    }
    render();
    startTimer();
  } else {
    render0();
    $("new-overlay").classList.add("show");
  }
}

// Render an empty placeholder board before the first game is chosen.
function render0() {
  cellEls.forEach((el) => {
    el.className = "cell";
    el.innerHTML = '<span class="value"></span>';
  });
}
