// Sudoku engine: generation (with guaranteed-unique solutions), solving,
// difficulty grading, and human-style technique hints.

export const SIZE = 9;
export const CELLS = 81;

export const boxIndex = (r, c) => Math.floor(r / 3) * 3 + Math.floor(c / 3);
export const rowOf = (idx) => Math.floor(idx / 9);
export const colOf = (idx) => idx % 9;

// Precompute units (rows, cols, boxes) and per-cell peers for fast lookups.
const ROWS = Array.from({ length: SIZE }, () => []);
const COLS = Array.from({ length: SIZE }, () => []);
const BOXES = Array.from({ length: SIZE }, () => []);

for (let idx = 0; idx < CELLS; idx++) {
  const r = rowOf(idx);
  const c = colOf(idx);
  ROWS[r].push(idx);
  COLS[c].push(idx);
  BOXES[boxIndex(r, c)].push(idx);
}

const PEERS = [];
const UNITS_OF = [];
for (let idx = 0; idx < CELLS; idx++) {
  const r = rowOf(idx);
  const c = colOf(idx);
  const b = boxIndex(r, c);
  UNITS_OF.push([ROWS[r], COLS[c], BOXES[b]]);
  const set = new Set([...ROWS[r], ...COLS[c], ...BOXES[b]]);
  set.delete(idx);
  PEERS.push([...set]);
}

export { ROWS, COLS, BOXES, PEERS, UNITS_OF };

export const ALL_UNITS = [...ROWS, ...COLS, ...BOXES];

export function rc(idx) {
  return `R${rowOf(idx) + 1}C${colOf(idx) + 1}`;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Valid candidate digits for an empty cell.
export function candidates(grid, idx) {
  if (grid[idx] !== 0) return [];
  const used = new Set();
  for (const p of PEERS[idx]) if (grid[p]) used.add(grid[p]);
  const res = [];
  for (let d = 1; d <= 9; d++) if (!used.has(d)) res.push(d);
  return res;
}

export function isValidPlacement(grid, idx, d) {
  for (const p of PEERS[idx]) if (grid[p] === d) return false;
  return true;
}

// Find the empty cell with the fewest candidates (minimum-remaining-values).
function findMRV(grid) {
  let best = -1;
  let bestCands = null;
  let bestCount = 10;
  for (let i = 0; i < CELLS; i++) {
    if (grid[i] === 0) {
      const c = candidates(grid, i);
      if (c.length < bestCount) {
        bestCount = c.length;
        best = i;
        bestCands = c;
        if (bestCount <= 1) break;
      }
    }
  }
  return best === -1 ? null : { idx: best, cands: bestCands };
}

// Solve in place, returning the first solution found (or null).
export function solve(grid) {
  const g = grid.slice();
  const rec = () => {
    const e = findMRV(g);
    if (!e) return true;
    if (e.cands.length === 0) return false;
    for (const d of e.cands) {
      g[e.idx] = d;
      if (rec()) return true;
      g[e.idx] = 0;
    }
    return false;
  };
  return rec() ? g : null;
}

// Count solutions, stopping early once `limit` is reached.
export function countSolutions(grid, limit = 2) {
  const g = grid.slice();
  let count = 0;
  const rec = () => {
    const e = findMRV(g);
    if (!e) {
      count++;
      return count >= limit;
    }
    if (e.cands.length === 0) return false;
    for (const d of e.cands) {
      g[e.idx] = d;
      if (rec()) {
        g[e.idx] = 0;
        return true;
      }
      g[e.idx] = 0;
    }
    return false;
  };
  rec();
  return count;
}

// Build a random, fully solved grid.
export function generateSolved() {
  const g = new Array(CELLS).fill(0);
  const rec = () => {
    const e = findMRV(g);
    if (!e) return true;
    for (const d of shuffle(e.cands.slice())) {
      g[e.idx] = d;
      if (rec()) return true;
      g[e.idx] = 0;
    }
    return false;
  };
  rec();
  return g;
}

const DIFFICULTY = {
  easy: { givens: 44 },
  medium: { givens: 36 },
  hard: { givens: 30 },
  expert: { givens: 26 },
};

export const DIFFICULTY_LABELS = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
  expert: "Expert",
};

// Generate a puzzle with a unique solution by carving cells from a full grid in
// symmetric pairs, never breaking uniqueness.
export function generatePuzzle(difficulty = "medium") {
  const solution = generateSolved();
  const puzzle = solution.slice();
  const target = (DIFFICULTY[difficulty] || DIFFICULTY.medium).givens;

  let givens = CELLS;
  for (const pos of shuffle([...Array(CELLS).keys()])) {
    if (givens <= target) break;
    const sym = CELLS - 1 - pos;
    const cells = pos === sym ? [pos] : [pos, sym];
    if (cells.every((c) => puzzle[c] === 0)) continue;

    const backup = cells.map((c) => puzzle[c]);
    const removed = cells.filter((c) => puzzle[c] !== 0).length;
    cells.forEach((c) => (puzzle[c] = 0));

    if (countSolutions(puzzle, 2) !== 1) {
      cells.forEach((c, i) => (puzzle[c] = backup[i]));
    } else {
      givens -= removed;
    }
  }

  return {
    puzzle,
    solution,
    difficulty,
    givens: puzzle.filter((v) => v !== 0).length,
  };
}

// --- Human-style hint engine ------------------------------------------------
// Returns the easiest logical next step, with the technique name, the cell to
// fill, the digit, and the unit(s) that justify it (for highlighting).
export function findHint(grid) {
  // 1) Naked single — a cell with exactly one possible digit.
  for (let i = 0; i < CELLS; i++) {
    if (grid[i] === 0) {
      const c = candidates(grid, i);
      if (c.length === 1) {
        return {
          type: "Naked single",
          idx: i,
          digit: c[0],
          cells: [i],
          units: UNITS_OF[i],
          explanation: `${rc(i)} can only be ${c[0]} — every other digit already appears in its row, column, or box.`,
        };
      }
    }
  }

  // 2) Hidden single — a digit that fits only one cell within a unit.
  const unitKinds = [
    { name: "row", units: ROWS },
    { name: "column", units: COLS },
    { name: "box", units: BOXES },
  ];
  for (const { name, units } of unitKinds) {
    for (const unit of units) {
      for (let d = 1; d <= 9; d++) {
        if (unit.some((i) => grid[i] === d)) continue;
        const spots = unit.filter(
          (i) => grid[i] === 0 && candidates(grid, i).includes(d),
        );
        if (spots.length === 1) {
          return {
            type: "Hidden single",
            idx: spots[0],
            digit: d,
            cells: [spots[0]],
            units: [unit],
            explanation: `${d} can only go in ${rc(spots[0])} within this ${name} — it's blocked from every other empty cell there.`,
          };
        }
      }
    }
  }

  return null;
}

// Rough difficulty grade based on how far human techniques get you. Used for
// the "technique meter" shown after generating a puzzle.
export function gradePuzzle(puzzle) {
  const g = puzzle.slice();
  let usedHidden = false;
  let guard = 0;
  while (g.includes(0) && guard++ < CELLS) {
    const hint = findHint(g);
    if (!hint) break;
    if (hint.type === "Hidden single") usedHidden = true;
    g[hint.idx] = hint.digit;
  }
  const solvedByLogic = !g.includes(0);
  if (!solvedByLogic) return "Tough — needs advanced tactics";
  return usedHidden ? "Solvable with singles & scanning" : "Solvable with naked singles";
}
