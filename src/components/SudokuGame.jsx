import { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  generatePuzzle,
  findHint,
  candidates,
  PEERS,
  UNITS_OF,
  ROWS,
  COLS,
  BOXES,
  DIFFICULTY_LABELS,
} from "../lib/sudoku.js";

const STORAGE_KEY = "sudoku-state";
const BEST_KEY = "sudoku-best";
const BASE_CORRECT = 10;
const PENALTY = 25;
const UNIT_BONUS = 150;
const MAX_MULT = 5;

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const DIFFS = [
  { id: "easy", label: "Easy", clues: "~44 clues" },
  { id: "medium", label: "Medium", clues: "~36 clues" },
  { id: "hard", label: "Hard", clues: "~30 clues" },
  { id: "expert", label: "Expert", clues: "~26 clues" },
];
const DIFF_DOT = {
  easy: "var(--good)",
  medium: "var(--accent)",
  hard: "var(--hint)",
  expert: "var(--wrong)",
};

const emptyAwarded = () => ({
  rows: new Array(9).fill(false),
  cols: new Array(9).fill(false),
  boxes: new Array(9).fill(false),
});

const BLANK = {
  puzzle: new Array(81).fill(0),
  solution: new Array(81).fill(0),
  fixed: new Array(81).fill(false),
  values: new Array(81).fill(0),
  notes: Array.from({ length: 81 }, () => []),
  selected: null,
  notesMode: false,
  learnMode: false,
  difficulty: "medium",
  mistakes: 0,
  hintsUsed: 0,
  score: 0,
  streak: 0,
  awarded: emptyAwarded(),
  elapsed: 0,
  paused: false,
  solved: false,
};

const multiplier = (streak) => Math.min(MAX_MULT, 1 + Math.floor(streak / 3));
const boxOf = (i) =>
  Math.floor(Math.floor(i / 9) / 3) * 3 + Math.floor((i % 9) / 3);

function fmtTime(sec) {
  const s = sec % 60;
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  const mm = h ? String(m).padStart(2, "0") : m;
  return (h ? `${h}:` : "") + `${mm}:${String(s).padStart(2, "0")}`;
}

// A cell is wrong only when its digit duplicates a peer's digit (a visible rule
// conflict) — never just because it disagrees with the hidden solution.
function cellConflict(values, i) {
  const v = values[i];
  if (!v) return false;
  for (const p of PEERS[i]) if (values[p] === v) return true;
  return false;
}

function unitComplete(values, unit) {
  const seen = new Set();
  for (const c of unit) {
    const v = values[c];
    if (!v || seen.has(v)) return false;
    seen.add(v);
  }
  return true;
}

function isWin(values) {
  for (let i = 0; i < 81; i++) if (values[i] === 0) return false;
  for (let i = 0; i < 81; i++) if (cellConflict(values, i)) return false;
  return true;
}

function cloneState(s) {
  return {
    ...s,
    values: s.values.slice(),
    notes: s.notes.map((a) => a.slice()),
    awarded: {
      rows: s.awarded.rows.slice(),
      cols: s.awarded.cols.slice(),
      boxes: s.awarded.boxes.slice(),
    },
  };
}

function snapshot(s) {
  return {
    values: s.values.slice(),
    notes: s.notes.map((a) => a.slice()),
    mistakes: s.mistakes,
    score: s.score,
    streak: s.streak,
    awarded: {
      rows: s.awarded.rows.slice(),
      cols: s.awarded.cols.slice(),
      boxes: s.awarded.boxes.slice(),
    },
  };
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.values) || data.values.length !== 81)
      return null;
    if (!Array.isArray(data.notes))
      data.notes = Array.from({ length: 81 }, () => []);
    if (typeof data.score !== "number") data.score = 0;
    if (typeof data.streak !== "number") data.streak = 0;
    if (!data.awarded || !Array.isArray(data.awarded.rows))
      data.awarded = emptyAwarded();
    return data;
  } catch (e) {
    return null;
  }
}

export default function SudokuGame() {
  const [S, setS] = useState(null);
  const [best, setBest] = useState(0);
  const [hint, setHint] = useState(null);
  const [banner, setBanner] = useState(null);
  const [modal, setModal] = useState(null); // 'new' | 'win' | null
  const [gains, setGains] = useState([]);
  const [confetti, setConfetti] = useState([]);

  const stateRef = useRef(null);
  const undoRef = useRef([]);
  const redoRef = useRef([]);
  const cellRefs = useRef([]);
  const scoreRef = useRef(null);
  const pendingFx = useRef([]);
  const gainId = useRef(0);

  // Persist on every state change.
  useEffect(() => {
    if (S) {
      stateRef.current = S;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(S));
      } catch (e) {
        /* ignore */
      }
    }
  }, [S]);

  useEffect(() => {
    if (best > 0) localStorage.setItem(BEST_KEY, String(best));
  }, [best]);

  // Load saved game / best on mount.
  useEffect(() => {
    setBest(Number(localStorage.getItem(BEST_KEY)) || 0);
    const saved = loadSaved();
    if (saved && !saved.solved) {
      stateRef.current = saved;
      setS(saved);
    } else {
      setModal("new");
    }
  }, []);

  // Timer.
  useEffect(() => {
    const id = setInterval(() => {
      setS((prev) =>
        !prev || prev.paused || prev.solved
          ? prev
          : { ...prev, elapsed: prev.elapsed + 1 },
      );
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // Flush transient animations after each render.
  useLayoutEffect(() => {
    const fx = pendingFx.current;
    pendingFx.current = [];
    for (const e of fx) {
      if (e.type === "pop") animate(cellRefs.current[e.idx], "pop", 220);
      else if (e.type === "flash")
        e.cells.forEach((c) => animate(cellRefs.current[c], "flash", 650));
      else if (e.type === "bump") animate(scoreRef.current, "bump", 320);
    }
  });

  function animate(el, cls, ms) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => el && el.classList.remove(cls), ms);
  }

  function commit(next) {
    stateRef.current = next;
    setS(next);
    setBest((b) => Math.max(b, next.score));
  }

  function addGain(idx, text, cls, offset = 0) {
    const id = ++gainId.current;
    setGains((g) => [...g, { id, idx, text, cls, offset }]);
    setTimeout(() => setGains((g) => g.filter((x) => x.id !== id)), 950);
  }

  function pushHistory(base) {
    undoRef.current.push(snapshot(base));
    if (undoRef.current.length > 200) undoRef.current.shift();
    redoRef.current = [];
  }

  function scoreCorrect(next, i) {
    next.streak++;
    const gained = BASE_CORRECT * multiplier(next.streak);
    next.score += gained;
    addGain(i, "+" + gained, "plus");
    const r = Math.floor(i / 9);
    const c = i % 9;
    const b = boxOf(i);
    let bonus = 0;
    const label = [];
    if (!next.awarded.rows[r] && unitComplete(next.values, ROWS[r])) {
      next.awarded.rows[r] = true;
      bonus += UNIT_BONUS;
      label.push("row");
    }
    if (!next.awarded.cols[c] && unitComplete(next.values, COLS[c])) {
      next.awarded.cols[c] = true;
      bonus += UNIT_BONUS;
      label.push("column");
    }
    if (!next.awarded.boxes[b] && unitComplete(next.values, BOXES[b])) {
      next.awarded.boxes[b] = true;
      bonus += UNIT_BONUS;
      label.push("box");
    }
    if (bonus > 0) {
      next.score += bonus;
      addGain(i, `+${bonus} ${label.join(" + ")}!`, "bonus", -26);
    }
    pendingFx.current.push({ type: "bump" });
  }

  function scoreWrong(next, i) {
    next.streak = 0;
    next.score = Math.max(0, next.score - PENALTY);
    addGain(i, "-" + PENALTY, "minus");
    pendingFx.current.push({ type: "bump" });
  }

  function flashCompleted(next, i) {
    for (const unit of [ROWS[Math.floor(i / 9)], COLS[i % 9], BOXES[boxOf(i)]])
      if (unitComplete(next.values, unit))
        pendingFx.current.push({ type: "flash", cells: unit });
  }

  function finishMove(next) {
    if (isWin(next.values)) next.solved = true;
    commit(next);
    if (next.solved) {
      setModal("win");
      fireConfetti();
    }
  }

  // --- actions -------------------------------------------------------------
  function selectCell(i) {
    const base = stateRef.current;
    if (!base) return;
    commit({ ...base, selected: i });
  }

  function inputDigit(d) {
    const base = stateRef.current;
    if (!base || base.solved) return;
    const i = base.selected;
    if (i == null || base.fixed[i]) return;

    if (base.notesMode && base.values[i] === 0) {
      pushHistory(base);
      const next = cloneState(base);
      const arr = next.notes[i];
      const k = arr.indexOf(d);
      if (k >= 0) arr.splice(k, 1);
      else arr.push(d);
      setHint(null);
      setBanner(null);
      commit(next);
      return;
    }

    if (base.values[i] === d) return;
    pushHistory(base);
    const next = cloneState(base);
    next.values[i] = d;
    next.notes[i] = [];
    setHint(null);
    setBanner(null);
    const conflict = cellConflict(next.values, i);
    if (conflict) {
      next.mistakes++;
      scoreWrong(next, i);
    } else {
      for (const p of PEERS[i]) {
        const k = next.notes[p].indexOf(d);
        if (k >= 0) next.notes[p].splice(k, 1);
      }
      scoreCorrect(next, i);
    }
    pendingFx.current.push({ type: "pop", idx: i });
    if (!conflict) flashCompleted(next, i);
    finishMove(next);
  }

  function eraseCell() {
    const base = stateRef.current;
    if (!base || base.solved) return;
    const i = base.selected;
    if (i == null || base.fixed[i]) return;
    if (base.values[i] === 0 && base.notes[i].length === 0) return;
    pushHistory(base);
    const next = cloneState(base);
    next.values[i] = 0;
    next.notes[i] = [];
    setHint(null);
    setBanner(null);
    commit(next);
  }

  function undo() {
    const base = stateRef.current;
    if (!undoRef.current.length) return;
    redoRef.current.push(snapshot(base));
    const snap = undoRef.current.pop();
    setHint(null);
    setBanner(null);
    commit({ ...base, ...snap });
  }

  function redo() {
    const base = stateRef.current;
    if (!redoRef.current.length) return;
    undoRef.current.push(snapshot(base));
    const snap = redoRef.current.pop();
    setHint(null);
    setBanner(null);
    commit({ ...base, ...snap });
  }

  function toggleNotes() {
    const base = stateRef.current;
    if (!base) return;
    commit({ ...base, notesMode: !base.notesMode });
  }

  function toggleLearn() {
    const base = stateRef.current;
    if (!base) return;
    commit({ ...base, learnMode: !base.learnMode });
  }

  function togglePause() {
    const base = stateRef.current;
    if (!base || base.solved) return;
    commit({ ...base, paused: !base.paused });
  }

  function showHint() {
    const base = stateRef.current;
    if (!base || base.solved) return;
    const grid = base.values.map((v, i) =>
      v && v === base.solution[i] ? v : 0,
    );
    let h = findHint(grid);
    if (!h) {
      let bi = -1;
      let bc = 99;
      for (let i = 0; i < 81; i++) {
        if (grid[i] === 0) {
          const n = candidates(grid, i).length;
          if (n < bc) {
            bc = n;
            bi = i;
          }
        }
      }
      if (bi === -1) return;
      h = {
        type: "Next step",
        idx: bi,
        digit: base.solution[bi],
        units: [UNITS_OF[bi][2]],
        explanation: `No simple single here — but R${Math.floor(bi / 9) + 1}C${(bi % 9) + 1} works out to ${base.solution[bi]}.`,
      };
    }
    setHint(h);
    setBanner({ title: h.type, text: h.explanation, isHint: true });
    commit({ ...base, selected: h.idx, hintsUsed: base.hintsUsed + 1 });
  }

  function applyHint() {
    const base = stateRef.current;
    if (!hint || !base) return;
    const { idx, digit } = hint;
    pushHistory(base);
    const next = cloneState(base);
    next.selected = idx;
    next.values[idx] = digit;
    next.notes[idx] = [];
    for (const p of PEERS[idx]) {
      const k = next.notes[p].indexOf(digit);
      if (k >= 0) next.notes[p].splice(k, 1);
    }
    const conflict = cellConflict(next.values, idx);
    if (conflict) {
      next.mistakes++;
      scoreWrong(next, idx);
    } else {
      scoreCorrect(next, idx);
    }
    pendingFx.current.push({ type: "pop", idx });
    if (!conflict) flashCompleted(next, idx);
    setHint(null);
    setBanner(null);
    finishMove(next);
  }

  function checkBoard() {
    const base = stateRef.current;
    if (!base) return;
    let wrong = 0;
    let empty = 0;
    for (let i = 0; i < 81; i++) {
      if (base.values[i] === 0) empty++;
      else if (base.values[i] !== base.solution[i]) wrong++;
    }
    setHint(null);
    if (wrong > 0)
      setBanner({
        title: "Check",
        text: `${wrong} cell${wrong > 1 ? "s don't" : " doesn't"} match the solution.`,
      });
    else if (empty > 0)
      setBanner({
        title: "Check",
        text: `Looking good — no mistakes yet, ${empty} cell${empty > 1 ? "s" : ""} to go.`,
      });
    else setBanner({ title: "Check", text: "Everything checks out!" });
  }

  function newGame(difficulty) {
    const { puzzle, solution } = generatePuzzle(difficulty);
    const keepLearn = stateRef.current ? stateRef.current.learnMode : false;
    const next = {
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
    undoRef.current = [];
    redoRef.current = [];
    setHint(null);
    setBanner(null);
    setModal(null);
    stateRef.current = next;
    setS(next);
  }

  function toggleTheme() {
    const dark = document.documentElement.classList.toggle("dark");
    localStorage.setItem("sudoku-theme", dark ? "dark" : "light");
  }

  function fireConfetti() {
    const colors = [
      "#43a047",
      "#66bb6a",
      "#2e7d32",
      "#a5d6a7",
      "#f59e0b",
      "#26a69a",
    ];
    const pieces = Array.from({ length: 130 }, (_, i) => ({
      id: i,
      left: Math.random() * 100,
      bg: colors[(Math.random() * colors.length) | 0],
      dur: 2 + Math.random() * 2.5,
      delay: Math.random() * 0.8,
      rot: Math.random() * 360,
    }));
    setConfetti(pieces);
    setTimeout(() => setConfetti([]), 4500);
  }

  // --- keyboard ------------------------------------------------------------
  const api = {
    inputDigit,
    eraseCell,
    toggleNotes,
    toggleLearn,
    showHint,
    undo,
    redo,
    togglePause,
    selectCell,
  };
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    const onKey = (e) => {
      const a = apiRef.current;
      const s = stateRef.current;
      const k = e.key;
      if (k >= "1" && k <= "9") {
        a.inputDigit(Number(k));
        e.preventDefault();
      } else if (k === "Backspace" || k === "Delete" || k === "0") {
        a.eraseCell();
        e.preventDefault();
      } else if (k.startsWith("Arrow") && s) {
        const i = s.selected == null ? 0 : s.selected;
        let r = Math.floor(i / 9);
        let c = i % 9;
        if (k === "ArrowUp") r = Math.max(0, r - 1);
        else if (k === "ArrowDown") r = Math.min(8, r + 1);
        else if (k === "ArrowLeft") c = Math.max(0, c - 1);
        else if (k === "ArrowRight") c = Math.min(8, c + 1);
        a.selectCell(r * 9 + c);
        e.preventDefault();
      } else if (k === "n" || k === "N") a.toggleNotes();
      else if (k === "l" || k === "L") a.toggleLearn();
      else if (k === "h" || k === "H") a.showHint();
      else if (k === "p" || k === "P" || k === " ") {
        a.togglePause();
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && (k === "z" || k === "Z")) {
        e.shiftKey ? a.redo() : a.undo();
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && (k === "y" || k === "Y")) {
        a.redo();
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // --- render --------------------------------------------------------------
  const view = S || BLANK;
  const sel = view.selected;
  const selVal = sel != null ? view.values[sel] : 0;
  const peerSet = sel != null && view.learnMode ? new Set(PEERS[sel]) : null;
  const hintUnits = hint
    ? new Set([].concat(...(hint.units || [])))
    : null;

  const counts = new Array(10).fill(0);
  for (let i = 0; i < 81; i++) if (view.values[i]) counts[view.values[i]]++;

  const mult = multiplier(view.streak);

  function cellClass(i) {
    let cls = "cell";
    if (view.fixed[i]) cls += " fixed";
    const v = view.values[i];
    if (v && !view.fixed[i] && cellConflict(view.values, i)) cls += " wrong";
    if (sel != null) {
      if (i === sel) cls += " selected";
      else if (peerSet && peerSet.has(i)) cls += " peer";
      if (view.learnMode && selVal && v === selVal && i !== sel) cls += " same";
    }
    if (hint) {
      if (hintUnits && hintUnits.has(i)) cls += " hint-unit";
      if (i === hint.idx) cls += " hint-cell";
    }
    return cls;
  }

  return (
    <main className="app">
      <section className="hero">
        <div className="hero-stats">
          <div className="hstat">
            <span className="hstat-label">Difficulty</span>
            <span className="hstat-val">
              <span
                className="dot"
                style={{ background: DIFF_DOT[view.difficulty] }}
              />
              {DIFFICULTY_LABELS[view.difficulty] || "Medium"}
            </span>
          </div>
          <div className="hstat">
            <span className="hstat-label">Mistakes</span>
            <span className="hstat-val">{view.mistakes}</span>
          </div>
          <div className="hstat">
            <span className="hstat-label">Time</span>
            <span className="hstat-val">{fmtTime(view.elapsed)}</span>
          </div>
        </div>
        <div className="hero-right">
          <div className="hero-score">
            <div className="score-block">
              <span className="score-label">Score</span>
              <span className="score-value" ref={scoreRef}>
                {view.score}
              </span>
            </div>
            <div className="streak-block">
              <span className={"streak" + (mult >= 3 ? " hot" : "")}>
                {view.streak > 0 ? `🔥 ${view.streak} · x${mult}` : "x1"}
              </span>
              <span className="best-label">
                Best <b>{Math.max(best, view.score)}</b>
              </span>
            </div>
          </div>
          <button
            className="icon-btn"
            type="button"
            aria-label="Toggle theme"
            onClick={toggleTheme}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4" />
            </svg>
          </button>
        </div>
      </section>

      <div className="layout">
        <div className="board-col">
          <div className={"board-wrap" + (view.paused ? " paused" : "")}>
            <div className="board" role="grid" aria-label="Sudoku board">
              {Array.from({ length: 81 }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  className={cellClass(i)}
                  role="gridcell"
                  data-row={Math.floor(i / 9)}
                  data-col={i % 9}
                  ref={(el) => (cellRefs.current[i] = el)}
                  onClick={() => selectCell(i)}
                >
                  {view.values[i] ? (
                    <span className="value">{view.values[i]}</span>
                  ) : view.notes[i].length ? (
                    <div className="notes">
                      {DIGITS.map((d) => (
                        <span key={d}>
                          {view.notes[i].includes(d) ? d : ""}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="value"></span>
                  )}
                  {gains
                    .filter((g) => g.idx === i)
                    .map((g) => (
                      <span
                        key={g.id}
                        className={"gain " + g.cls}
                        style={{ left: "50%", top: (g.offset || 0) + "px" }}
                      >
                        {g.text}
                      </span>
                    ))}
                </button>
              ))}
            </div>
            <div className="veil">Paused</div>
          </div>

          {banner && (
            <div className="hint-banner show">
              <div className="h-icon">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z" />
                </svg>
              </div>
              <div className="h-body">
                <div className="h-title">{banner.title}</div>
                <div>{banner.text}</div>
                <div className="h-actions">
                  {banner.isHint && (
                    <button
                      className="action"
                      style={{
                        flexDirection: "row",
                        gap: ".4rem",
                        padding: ".4rem .7rem",
                      }}
                      onClick={applyHint}
                    >
                      Place it
                    </button>
                  )}
                  <button
                    className="action"
                    style={{
                      flexDirection: "row",
                      gap: ".4rem",
                      padding: ".4rem .7rem",
                    }}
                    onClick={() => {
                      setHint(null);
                      setBanner(null);
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <aside className="side-col">
          <div className="pad">
            {DIGITS.map((n) => (
              <button
                key={n}
                type="button"
                className={"num" + (9 - counts[n] <= 0 ? " done" : "")}
                onClick={() => inputDigit(n)}
              >
                {n}
              </button>
            ))}
          </div>

          <div className="actions">
            <button
              className="action"
              type="button"
              title="Undo (Ctrl+Z)"
              disabled={undoRef.current.length === 0}
              onClick={undo}
            >
              <Icon path="M3 7v6h6 M3 13a9 9 0 1 0 3-7.7L3 8" />
              Undo
            </button>
            <button
              className="action"
              type="button"
              title="Erase (Backspace)"
              onClick={eraseCell}
            >
              <Icon path="M7 21h10 M5 13l6-6 7 7-5 5H8z" />
              Erase
            </button>
            <button
              className={"action toggle" + (view.notesMode ? " active" : "")}
              type="button"
              role="switch"
              aria-checked={view.notesMode}
              title="Pencil-mark candidates (N)"
              onClick={toggleNotes}
            >
              <Icon path="M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
              Notes <span className="badge">{view.notesMode ? "On" : "Off"}</span>
            </button>
            <button
              className="action"
              type="button"
              title="Reveal the next logical step (H)"
              onClick={showHint}
            >
              <Icon path="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z" />
              Hint
            </button>
          </div>

          <div className="actions">
            <button
              className="action"
              type="button"
              title="Redo (Ctrl+Y)"
              disabled={redoRef.current.length === 0}
              onClick={redo}
            >
              <Icon path="M21 7v6h-6 M21 13a9 9 0 1 1-3-7.7L21 8" />
              Redo
            </button>
            <button
              className="action"
              type="button"
              title="Check for mistakes"
              onClick={checkBoard}
            >
              <Icon path="M9 11l3 3 8-8 M21 12a9 9 0 1 1-6.2-8.6" />
              Check
            </button>
            <button
              className={"action toggle" + (view.learnMode ? " active" : "")}
              type="button"
              role="switch"
              aria-checked={view.learnMode}
              title="Highlight matching numbers & row/column/box (L)"
              onClick={toggleLearn}
            >
              <Icon path="M22 10 12 5 2 10l10 5 10-5z M6 12v5c0 1 2.7 2.5 6 2.5s6-1.5 6-2.5v-5" />
              Assist <span className="badge">{view.learnMode ? "On" : "Off"}</span>
            </button>
            <button
              className={"action toggle" + (view.paused ? " active" : "")}
              type="button"
              title="Pause the timer (Space)"
              onClick={togglePause}
            >
              <Icon path="M8 5v14M16 5v14" />
              Pause
            </button>
          </div>

          <div className="primary-row">
            <button
              className="btn"
              type="button"
              onClick={() => setModal("new")}
            >
              New Game
            </button>
          </div>
        </aside>
      </div>

      {modal === "new" && (
        <div
          className="overlay show"
          onClick={(e) => {
            if (e.target === e.currentTarget && S) setModal(null);
          }}
        >
          <div className="modal">
            <h2>New game</h2>
            <p>
              Pick a difficulty. Every puzzle is generated fresh with a
              guaranteed unique solution.
            </p>
            <div className="diff-grid">
              {DIFFS.map((d) => (
                <button
                  key={d.id}
                  className="diff-opt"
                  onClick={() => newGame(d.id)}
                >
                  <span>{d.label}</span>
                  <small>{d.clues}</small>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {modal === "win" && (
        <div className="overlay win show">
          <div className="modal">
            <div className="big">Solved! 🎉</div>
            <div className="win-score">
              Score <b>{view.score}</b> &middot; Best <b>{best}</b>
            </div>
            <p>
              {view.mistakes === 0 && view.hintsUsed === 0
                ? "Flawless — no mistakes, no hints. 🏆"
                : "Nicely done."}
            </p>
            <div className="win-stats">
              <div className="win-stat">
                <b>{fmtTime(view.elapsed)}</b>
                <span>Time</span>
              </div>
              <div className="win-stat">
                <b>{view.mistakes}</b>
                <span>Mistakes</span>
              </div>
              <div className="win-stat">
                <b>{view.hintsUsed}</b>
                <span>Hints</span>
              </div>
            </div>
            <button className="btn" type="button" onClick={() => setModal("new")}>
              Play again
            </button>
          </div>
        </div>
      )}

      <div className={"confetti" + (confetti.length ? "" : " hidden")}>
        {confetti.map((p) => (
          <i
            key={p.id}
            style={{
              left: p.left + "vw",
              background: p.bg,
              animationDuration: p.dur + "s",
              animationDelay: p.delay + "s",
              transform: `rotate(${p.rot}deg)`,
            }}
          />
        ))}
      </div>
    </main>
  );
}

function Icon({ path }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {path.split(" M").map((seg, idx) => (
        <path key={idx} d={(idx === 0 ? "" : "M") + seg} />
      ))}
    </svg>
  );
}
