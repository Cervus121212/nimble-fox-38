// Nonogram solver — original implementation written for make.fun
// nonogram-solver-01-run-20261202.
//
// Approach:
//   1. Exact line solving: for every row/column, a forward/backward DP over
//      the clue's blocks finds the cells every consistent placement agrees
//      on. Propagated to a fixed point over dirty rows/columns only.
//   2. Search: when propagation stalls, branch on the line with the fewest
//      unknown cells and enumerate that line's consistent placements
//      (capped); each placement is tried in turn with full propagation.
//      If a line has too many placements to enumerate, fall back to
//      branching on a single cell of that line.
//   3. Probing at the root: every unknown cell of the most constrained
//      line is tried both ways with propagation; a value that contradicts
//      is ruled out. This cracks most random puzzles before deep search.
//   4. Determinism: the search budget is counted in line solves, never in
//      wall-clock time, so two runs on the same set write identical bytes.
//      If the budget runs out, the partial grid is answered (unknowns as
//      empty) so the instance is still answered in the stated format.
//
// Node 22 runs this file directly (plain JavaScript, no dependencies).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budget: counted in line solves. Split per puzzle; see solvePuzzle.
const WORK_PER_PUZZLE = 250000;
const ENUM_CAP = 256; // max placements enumerated for one branch line

// ---------------------------------------------------------------------------
// Line analysis. A line is an Int8Array of length L holding UNKNOWN/FILLED/
// EMPTY, plus its clue (array of block lengths). All scratch lives in one
// reusable object so the hot path allocates nothing.
// ---------------------------------------------------------------------------
class LineWork {
  constructor(maxL, maxK) {
    this.fwd = new Uint8Array((maxK + 1) * (maxL + 1));
    this.bwd = new Uint8Array((maxK + 1) * (maxL + 2));
    this.cnt = new Float64Array((maxK + 1) * (maxL + 1));
    this.prefE = new Int32Array(maxL + 1);
    this.prefF = new Int32Array(maxL + 1);
    this.canEmpty = new Uint8Array(maxL);
    this.fillMark = new Int32Array(maxL + 1);
    this.out = new Int8Array(maxL);
  }
}

// Fill fwd/bwd feasibility tables for (line, clue). Returns false when no
// placement of the clue fits the known cells at all.
function lineTables(lw, line, clue) {
  const L = line.length;
  const k = clue.length;
  const { fwd, bwd, prefE, prefF } = lw;
  for (let i = 0; i < L; i++) {
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => prefE[b] - prefE[a] === 0;
  const noFilled = (a, b) => prefF[b] - prefF[a] === 0;
  const W1 = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  // fwd[j][0] = 0 for j >= 1 (blocks cannot fit in zero cells); the loop
  // below only writes i >= 1, so set the column explicitly — the scratch
  // is reused across calls and must never carry stale values.
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  // bwd[j][L] = 0 for j < k (blocks remain but no cells left); the loop
  // below only writes i <= L-1, so set the column explicitly.
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  return true;
}

// Solve one line exactly: write every cell all consistent placements agree
// on into `out` (UNKNOWN where placements disagree). Returns false on a
// contradiction. `out` starts as a copy of `line` for known cells.
function solveLine(lw, line, clue, out) {
  const L = line.length;
  const k = clue.length;
  if (!lineTables(lw, line, clue)) return false;
  const { fwd, bwd, prefE, canEmpty, fillMark } = lw;
  const W1 = L + 1;
  const W2 = L + 2;
  canEmpty.fill(0, 0, L);
  fillMark.fill(0, 0, L + 1);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (prefE[s + len] - prefE[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (line[c] !== UNKNOWN) {
      out[c] = line[c];
      continue;
    }
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count the consistent placements of a line, capped at `cap` (returns a
// value > cap when there are more). Uses the same recurrence as the
// feasibility table, but summing.
function countPlacements(lw, line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const { prefE, prefF, cnt } = lw;
  for (let i = 0; i < L; i++) {
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  for (let i = 0; i <= L; i++) cnt[i] = prefF[i] === 0 ? 1 : 0;
  // cnt[j][0] = 0 for j >= 1; the loop below only writes i >= 1.
  for (let j = 1; j <= k; j++) cnt[j * W1] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let n = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && prefE[i] - prefE[s] === 0) {
        let add = 0;
        if (j === 1) add = cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) add = cnt[prev + s - 1];
        n += add;
      }
      cnt[base + i] = n > cap ? cap + 1 : n;
    }
  }
  return cnt[k * W1 + L];
}

// Enumerate the consistent placements of a line (each a list of block
// starts), at most `cap` of them; returns null when there are more.
function enumPlacements(lw, line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  if (!lineTables(lw, line, clue)) return [];
  const { fwd, bwd, prefE, prefF } = lw;
  const W1 = L + 1;
  const W2 = L + 2;
  const out = [];
  const starts = new Int32Array(k);
  const rec = (j, from) => {
    if (out.length > cap) return;
    if (j === k) {
      out.push(Array.from(starts));
      return;
    }
    const len = clue[j];
    for (let s = from; s + len <= L; s++) {
      if (prefE[s + len] - prefE[s] !== 0) continue;
      // No filled cell may sit in the gap before this block: every filled
      // cell must be covered by some block.
      if (prefF[s] - prefF[from] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      starts[j] = s;
      rec(j + 1, e + 1);
      if (out.length > cap) return;
    }
  };
  rec(0, 0);
  return out.length > cap ? null : out;
}

// ---------------------------------------------------------------------------
// Puzzle-level propagation and search.
// ---------------------------------------------------------------------------
class Solver {
  constructor(puzzle) {
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.rows = puzzle.rows;
    this.cols = puzzle.cols;
    const maxL = Math.max(this.W, this.H);
    let maxK = 0;
    for (const c of [...this.rows, ...this.cols]) if (c.length > maxK) maxK = c.length;
    this.lw = new LineWork(maxL, maxK);
    this.work = 0; // line solves spent
    this.budget = WORK_PER_PUZZLE;
    this.probeDepth = 2; // probing only at the first few search levels
    this.exhausted = false;
    this.lineBuf = new Int8Array(maxL);
    this.lineOut = new Int8Array(maxL);
  }

  // Propagate `grid` to a fixed point, starting from the dirty lines given
  // (all lines when omitted). Returns 'solved' | 'stuck' | 'contradiction'.
  propagate(grid, dirtyRows, dirtyCols) {
    const { W, H, lw } = this;
    const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
    const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.lineBuf[x] = grid[y * W + x];
          if (this.lineBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) { this.exhausted = true; return 'stuck'; }
        const line = this.lineBuf.subarray(0, W);
        if (!solveLine(lw, line, this.rows[y], this.lineOut.subarray(0, W))) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.lineOut[x] !== line[x]) {
            grid[y * W + x] = this.lineOut[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.lineBuf[y] = grid[y * W + x];
          if (this.lineBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.work > this.budget) { this.exhausted = true; return 'stuck'; }
        const line = this.lineBuf.subarray(0, H);
        if (!solveLine(lw, line, this.cols[x], this.lineOut.subarray(0, H))) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.lineOut[y] !== line[y]) {
            grid[y * W + x] = this.lineOut[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid) {
    const { W, H } = this;
    const same = (cells, clue) => {
      const got = [];
      let run = 0;
      for (const c of cells) {
        if (c === FILLED) run++;
        else if (run > 0) { got.push(run); run = 0; }
      }
      if (run > 0) got.push(run);
      return got.length === clue.length && got.every((v, i) => v === clue[i]);
    };
    for (let y = 0; y < H; y++) if (!same(grid.subarray(y * W, (y + 1) * W), this.rows[y])) return false;
    for (let x = 0; x < W; x++) {
      const col = new Int8Array(H);
      for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
      if (!same(col, this.cols[x])) return false;
    }
    return true;
  }

  // The line with the fewest unknown cells (rows and columns considered).
  // Returns {isRow, idx, unknowns}.
  pickLine(grid) {
    const { W, H } = this;
    let best = null;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = x; }
      if (n > 0 && (!best || n < best.unknowns)) best = { isRow: true, idx: y, unknowns: n, first };
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y; }
      if (n > 0 && (!best || n < best.unknowns)) best = { isRow: false, idx: x, unknowns: n, first };
    }
    return best;
  }

  // Read one line of `grid` into a fresh array.
  readLine(grid, isRow, idx) {
    const { W, H } = this;
    if (isRow) return Int8Array.from(grid.subarray(idx * W, (idx + 1) * W));
    const out = new Int8Array(H);
    for (let y = 0; y < H; y++) out[y] = grid[y * W + idx];
    return out;
  }

  // Apply one placement (list of block starts) to a line of `grid`.
  applyPlacement(grid, isRow, idx, clue, starts) {
    const { W, H } = this;
    const L = isRow ? W : H;
    const line = new Int8Array(L).fill(EMPTY);
    for (let j = 0; j < clue.length; j++) {
      for (let c = starts[j]; c < starts[j] + clue[j]; c++) line[c] = FILLED;
    }
    if (isRow) for (let x = 0; x < W; x++) grid[idx * W + x] = line[x];
    else for (let y = 0; y < H; y++) grid[y * W + idx] = line[y];
  }

  // Trial: copy `grid`, set one cell, propagate from that cell's lines.
  // Returns the propagated copy and its status.
  trial(grid, cell, value) {
    const { W, H } = this;
    const g = grid.slice();
    g[cell] = value;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const st = this.propagate(g, dr, dc);
    return { grid: g, status: st };
  }

  // Probe every unknown cell, in order, both ways: a value that
  // contradicts in a trial is ruled out, and the cells both trials agree
  // on are settled. Passes repeat until one moves nothing. `cap` bounds
  // the extra work this call may spend, and a pass that settles almost
  // nothing on a mostly-unknown grid ends probing early: on such grids
  // single-cell trials cannot move anything and deeper probing is waste.
  // Returns 'solved' | 'stuck' | 'contradiction'. Mutates `grid`.
  probeAll(grid, cap) {
    const startWork = this.work;
    let r = this.propagate(grid);
    if (r !== 'stuck') return r;
    for (let moved = true; moved; ) {
      moved = false;
      let settled = 0;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.work - startWork > cap) return 'stuck';
        const a = this.trial(grid, cell, FILLED);
        if (this.exhausted) return 'stuck';
        if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
        const b = this.trial(grid, cell, EMPTY);
        if (this.exhausted) return 'stuck';
        if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            const st = this.propagate(grid);
            if (st !== 'stuck') return st;
          }
        }
        if (changed) { moved = true; settled++; }
      }
      // A pass that settled almost nothing on a huge unknown set means
      // probing is futile here; stop instead of re-trying every cell.
      let unknown = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
      if (moved && settled < Math.max(2, unknown / 500)) return 'stuck';
    }
    return 'stuck';
  }

  // Probe the unknown cells of one line: a value that contradicts in a
  // trial is ruled out. Returns 'solved' with the solved grid, or 'stuck'.
  // Mutates `grid` with whatever probing settles.
  probeLine(grid, isRow, idx) {
    const { W } = this;
    const line = this.readLine(grid, isRow, idx);
    const clue = isRow ? this.rows[idx] : this.cols[idx];
    for (let c = 0; c < line.length; c++) {
      if (line[c] !== UNKNOWN) continue;
      const cell = isRow ? idx * W + c : c * W + idx;
      if (grid[cell] !== UNKNOWN) continue;
      const a = this.trial(grid, cell, FILLED);
      if (this.exhausted) return 'stuck';
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const b = this.trial(grid, cell, EMPTY);
      if (this.exhausted) return 'stuck';
      if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        const st = this.propagate(grid);
        if (st !== 'stuck') return st;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        const st = this.propagate(grid);
        if (st !== 'stuck') return st;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const st = this.propagate(grid);
          if (st !== 'stuck') return st;
        }
      }
    }
    return 'stuck';
  }

  // Depth-first search from a propagated-but-stuck grid. `depth` gates
  // probing: only the first few levels probe, deeper levels branch only.
  dfs(grid, depth) {
    if (this.exhausted) return null;
    const st = this.propagate(grid);
    if (this.exhausted) return null;
    if (st === 'solved') return grid;
    if (st === 'contradiction') return null;
    const pick = this.pickLine(grid);
    if (!pick) return null;
    if (depth === 0) {
      // One full probing pass at the root: on medium puzzles it collapses
      // the grid; on the largest it settles almost nothing and stops
      // early (see probeAll), so the cost stays bounded.
      const pr = this.probeAll(grid, 150000);
      if (this.exhausted) return null;
      if (pr === 'solved') return grid;
      if (pr === 'contradiction') return null;
      const st2 = this.propagate(grid);
      if (this.exhausted) return null;
      if (st2 === 'solved') return grid;
      if (st2 === 'contradiction') return null;
    }
    const pick2 = this.pickLine(grid);
    if (!pick2) return null;
    const line = this.readLine(grid, pick2.isRow, pick2.idx);
    const clue = pick2.isRow ? this.rows[pick2.idx] : this.cols[pick2.idx];
    const placements = enumPlacements(this.lw, line, clue, ENUM_CAP);
    if (placements && placements.length > 0) {
      for (const starts of placements) {
        const g = grid.slice();
        this.applyPlacement(g, pick2.isRow, pick2.idx, clue, starts);
        const r = this.dfs(g, depth + 1);
        if (r) return r;
        if (this.exhausted) return null;
      }
      return null;
    }
    // Too many placements: branch on one cell of the line instead.
    const cell = pick2.isRow ? pick2.idx * this.W + pick2.first : pick2.first * this.W + pick2.idx;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const r = this.dfs(g, depth + 1);
      if (r) return r;
      if (this.exhausted) return null;
    }
    return null;
  }

  solve() {
    const grid = new Int8Array(this.W * this.H);
    const found = this.dfs(grid, 0);
    return { grid: found ?? grid, solved: found !== null, work: this.work, exhausted: this.exhausted };
  }
}

// ---------------------------------------------------------------------------
// Driver: read every instance under /input, solve, write /output/<id>/.
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function runDriver() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const DEBUG = process.env.NONO_DEBUG === '1';
  for (const id of readdirSync(I).sort()) {
    const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    const solver = new Solver(puzzle);
    // Bigger puzzles get more work: scale the budget with the cell count.
    solver.budget = Math.max(WORK_PER_PUZZLE, Math.floor((puzzle.width * puzzle.height) / 16));
    if (process.env.NONO_BUDGET) solver.budget = Number(process.env.NONO_BUDGET);
    if (process.env.NONO_PROBE_DEPTH) solver.probeDepth = Number(process.env.NONO_PROBE_DEPTH);
    const { grid, solved, work, exhausted } = solver.solve();
    if (DEBUG) console.error(`${id} ${puzzle.width}x${puzzle.height} solved=${solved} work=${work} exhausted=${exhausted}`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

// Only run as a program (not when imported by a test harness).
if (process.argv[1] && process.argv[1].endsWith('main.ts')) runDriver();

// Test-only exports (harmless under Node's type stripping).
export { solveLine, LineWork, lineTables, countPlacements, enumPlacements, Solver, UNKNOWN, FILLED, EMPTY };
