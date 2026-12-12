import type { MatrixArea, MatrixArrangement, MatrixResult } from './matrix-job';
import { WHY, type Removal } from './matrix-removal';
import { MOST_PIECES } from './matrix-pieces';
import { STATE } from './matrix-release';
import { MEET, seamCounts, seamsSaid } from './matrix-seams';
import { outsidesSaid } from './matrix-blocks';
import { backsSaid } from './matrix-backs';

// The words of Matrix's line (docs/matrix-design.md, "The count line"): two
// blocks first, then the best found for the budget in force, what the check
// was done to, and what kind of answer it is. Plain text from a result: no
// page, so its wording is tested on its own (scripts/matrix-line.test.mjs).

/** An area of fewer points than this is a small spot in the line. (At Detail: Fine the points stand half as far
 * apart, so the same spot of surface has four times as many: see `matrixLine`.) */
export const SPOT = 3;

/** What an arrangement leaves: "1 trapped area on Nose (2.1 mm), 1 tolerated
 * area (0.2 mm), 2 small trapped spots, 5 small spots", or '' when
 * everything releases. Areas of a point or two are counted together as
 * small spots (trapped ones apart): a converted mesh leaves many, and the
 * surface still shows each. */
export function leftBy(arrangement: MatrixArrangement, length: (value: number) => string, named: (area: MatrixArea) => string | null, spot = SPOT): string {
  const list = (state: number, word: string) => {
    const areas = arrangement.areas.filter(area => area.state === state && area.points >= spot);
    if (!areas.length) return '';
    const name = areas.length === 1 ? named(areas[0]) : null, most = Math.max(...areas.map(area => area.overlap || 0));
    return `${areas.length} ${word} area${areas.length === 1 ? '' : 's'}${name ? ` on ${name}` : ''}${most > 0 ? ` (${length(most)})` : ''}`;
  };
  // (Trapped ones keep the word: the line never leaves a trap unsaid.)
  const small = arrangement.areas.filter(area => area.points < spot), trapped = small.filter(area => area.state === STATE.trapped).length;
  const spots = (count: number, kind: string) => count ? `${count} small ${kind}spot${count === 1 ? '' : 's'}` : '';
  return [list(STATE.trapped, 'trapped'), list(STATE.tolerated, 'tolerated'), list(STATE.unresolved, 'unresolved'),
    spots(trapped, 'trapped '), spots(small.length - trapped, '')].filter(Boolean).join(', ');
}

/** "1", "1 and 3", "1, 3 and 4": pieces as they are numbered on screen (from 1). */
const listed = (pieces: number[]) => { const names = pieces.map(piece => String(piece + 1)); return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; };

/** What the check of the pieces as solids of plaster found (matrix-removal.ts; docs/matrix-check-b.md), in the
 * line's last words. Without one (a rough check, or an arrangement not checked yet): not yet checked. Checked as
 * chamfered blocks (`Removal.outsides`): "Solid pieces as chamfered blocks: …", with what their outsides met; three
 * pieces or more checked with their backs (`Removal.backs`): "Solid pieces with their backs: …", likewise.
 * - "any order" only where the check itself says so;
 * - an order, and whether it can be relied on (if not, the first reason why);
 * - no order: the pieces the cast holds, those that block each other, and those that only wait behind them. */
export function solidsSaid(removal: Removal | undefined): string {
  if (!removal) return 'Surface proposal: solid pieces not yet checked';
  const found = removal;
  // What keeps the answer from being relied on, whatever the blocks say: a rough look, or surface the first check still holds.
  const why = removal.coarse ? ' (a rough look only: the points are too far apart for this wall)'
    : removal.trapped ? ` (${removal.trapped} point${removal.trapped === 1 ? '' : 's'} of the surface ${removal.trapped === 1 ? 'is' : 'are'} still trapped)` : '';
  // What could not be called: the form itself may hold a piece (the graver doubt, said first), or two pieces could
  // not be told apart at their border (a pair counted once, whichever of the two it was found from).
  const maybe = [...new Set(removal.unresolved.filter(([, by]) => by < 0).map(([piece]) => piece))].sort((a, b) => a - b);
  // (Not the pairs a seam alone keeps in doubt: those are said by their seam, below.)
  const pairs = new Set(removal.unresolved.filter(([, by, , why]) => by >= 0 && why !== WHY.draft && why !== WHY.unjudged && why !== WHY.rests && why !== WHY.wall && why !== WHY.form && why !== WHY.meet && why !== WHY.cross && why !== WHY.block).map(([piece, by]) => `${Math.min(piece, by)}:${Math.max(piece, by)}`)).size;
  // Where three pieces or more meet, by how the meeting was judged: "where pieces 1, 2 and 3 meet", each set of
  // pieces once ("… meet (in 2 places)" where the same pieces meet more than once, as round a hole).
  const met = (state: number) => {
    const places = new Map<string, number>();
    for (const [pieces, its] of removal.meetings ?? []) if (its === state) places.set(listed(pieces), (places.get(listed(pieces)) ?? 0) + 1);
    return [...places].map(([pieces, count]) => `where pieces ${pieces} meet${count > 1 ? ` (in ${count} places)` : ''}`);
  };
  // The seams that keep their two pieces from being called: those judged, with a stretch where no lean gives both
  // pieces their draft (matrix-seams.ts; the Seams tick shows where).
  const seams = (why: number, one: string, many: string) => {
    const found = (removal.flagged ?? []).filter(seam => seam[2] === why).map(([a, b]) => `${a + 1} and ${b + 1}`);
    return found.length === 1 ? `the seam between pieces ${found[0]} ${one}` : found.length ? `the seams between pieces ${found.length < 3 ? found.join(' and between ') : `${found.slice(0, -1).join(', ')}, and ${found[found.length - 1]}`} ${many}` : '';
  };
  const unsure = [[maybe.length ? `the form may hold piece${maybe.length === 1 ? '' : 's'} ${listed(maybe)}` : '',
    pairs ? `${pairs} pair${pairs === 1 ? '' : 's'} of pieces could not be told apart at their border` : ''].filter(Boolean).join(', and '),
  // What the rules from before the seams call a certain block and the seams' faces do not: kept in doubt.
  ...(removal.rests ?? []).filter(([, by]) => by >= 0).map(([piece, by]) => `piece ${piece + 1} passes piece ${by + 1} only by the seam between them`),
  seams(WHY.draft, 'has no draft', 'have no draft'), seams(WHY.wall, 'loses its draft further out', 'lose their draft further out'),
  seams(WHY.form, 'runs back into the form', 'run back into the form'),
  // Where three pieces or more meet and no one line out from the place gives every seam there its draft: said by
  // the pieces, not seam by seam. And the seams whose faces cross each other within the wall, two at a time.
  ...met(MEET.draft).map(where => `${where} there is no draft`),
  ...(removal.crossings ?? []).map(([a, b, c, d]) => a === c && b === d ? `the seam between pieces ${a + 1} and ${b + 1} crosses itself in the wall`
    : `the seams between pieces ${a + 1} and ${b + 1} and between ${c + 1} and ${d + 1} cross in the wall`),
  // (Checked as chamfered blocks, with the Wall tick: what their outsides met; or, three pieces or more, with their backs.)
  outsidesSaid(removal.outsides), backsSaid(removal.backs)].filter(Boolean).join('; ');
  // The seams that could not be judged do not touch the answer: their pairs were judged as before there were
  // seams (by the nearer surface). Said after it, apart, so that it is known what the answer rests on there.
  // (And the meetings of three pieces or more that could not be judged, by their pieces: their seams are among those.)
  const unmet = met(MEET.unjudged);
  const unjudged = (removal.flagged ?? []).filter(seam => seam[2] === WHY.unjudged).length;
  const rest = `${unjudged ? ` · ${unjudged} seam${unjudged === 1 ? '' : 's'} not judged (checked the old way there)` : ''}${unmet.length ? ` · not judged ${unmet.join(', and ')}` : ''}`;
  // (Checked as the chamfered blocks of a two-block mould, with the Wall tick: said so, so that the words are known
  // to be the blocks' and not the check's alone.)
  const words = answered(found);
  return `${removal.outsides ? words.replace(/^Solid pieces:/, 'Solid pieces as chamfered blocks:') : removal.backs ? words.replace(/^Solid pieces:/, 'Solid pieces with their backs:') : words}${rest}`;
  function answered(removal: Removal): string {
  if (removal.anyOrder) return 'Solid pieces: they come off in any order';
  if (removal.order) {
    const free = !removal.blocks.length && !unsure, order = free ? 'nothing found in the way' : `they come off in the order ${removal.order.map(piece => piece + 1).join(', ')}`;
    if (removal.sure) return `Solid pieces: ${order}${unsure ? `; ${unsure}, and the order holds either way` : ''}`;
    return `Solid pieces: ${order}, not certain${why || (unsure ? ` (${unsure})` : '')}`;
  }
  const held = [...new Set(removal.blocks.filter(([, by]) => by < 0).map(([piece]) => piece))].sort((a, b) => a - b), ring = removal.stuck.filter(piece => !held.includes(piece));
  // (One piece stuck that the form does not hold waits on stuck pieces that wait, through others, on it: said by what it waits on.)
  const on = ring.length === 1 ? [...new Set(removal.blocks.filter(([piece, by]) => piece === ring[0] && by >= 0 && removal.stuck.includes(by)).map(([, by]) => by))].sort((a, b) => a - b) : [];
  const parts = [
    held.length ? `the form itself holds piece${held.length === 1 ? '' : 's'} ${listed(held)}` : '',
    ring.length > 1 ? `pieces ${listed(ring)} block each other` : ring.length ? `piece ${listed(ring)} waits on ${on.length ? `piece${on.length === 1 ? '' : 's'} ${listed(on)}` : 'them'}` : '',
    removal.behind.length ? `${listed(removal.behind)} wait${removal.behind.length === 1 ? 's' : ''} behind` : ''].filter(Boolean);
  return `Solid pieces: no order found: ${parts.join('; ') || 'pieces are in each other\'s way'}${why}`;
  }
}

/** The line for a result: `shown` the arrangement on screen, `budget` the
 * most pieces the user allows (null: the fewest found), `units` the scene's
 * ('units' for none), `named` the shape an area lies on, `stale` while a
 * newer check is wanted or running. `seams`: the Seams tick is on (the Matrix bar), and the line counts them:
 * the pairs of pieces that share a border, and the stretches of border where no lean of the seam gives both
 * pieces their draft; until a fine check has worked them out, it says so. */
export function matrixLine(result: MatrixResult, shown: MatrixArrangement, budget: number | null, units: string,
  named: (area: MatrixArea) => string | null, stale: boolean, seams = false, asBlocks?: Removal): string {
  const length = (value: number) => `${Number(value.toPrecision(2))}${units === 'units' ? '' : ` ${units}`}`;
  const halves = result.arrangements[0], parts: string[] = [];
  // (A small spot is the same patch of surface at either Detail.)
  const spot = result.detail === 'fine' ? SPOT * 4 : SPOT;
  // (The arrangement shown first is free of traps, unless paint that asks too much of its pull is held in it.)
  const free = result.fewest !== null && !result.arrangements[result.byBudget[result.fewest]]?.counts.trapped;
  parts.push(`Two blocks: ${leftBy(halves, length, named, spot) || 'everything releases'}`);
  if (shown === halves && budget !== null) {
    // (Held to the two blocks: no need to say what they leave twice.)
    parts.push(`Within ${budget}: the two blocks${halves.counts.trapped && free ? `; none trapped at ${result.fewest}` : ''}`);
  } else if (shown !== halves) {
    const rest = leftBy(shown, length, named, spot), pieces = `${shown.pieces} pieces`;
    const answer = shown.counts.trapped ? `${pieces}, ${rest}` : `${pieces}, nothing trapped${rest ? `, ${rest}` : ''}`;
    if (budget === null) parts.push(result.fewest !== null ? `Best found: ${answer}` : `Best found within ${MOST_PIECES}: ${answer}`);
    else parts.push(`Best found within ${budget}: ${answer}${shown.counts.trapped && free ? `; none trapped at ${result.fewest}` : ''}`);
  }
  parts.push(`checked to ${length(result.tolerance)} at ${length(result.spacing)} spacing${result.rough ? ', rough' : ''}`);
  // (While two pieces are shown as chamfered blocks, the blocks' own answer: the exploded view follows it too.)
  parts.push(solidsSaid(asBlocks ?? shown.removal));
  // (From a lighter mesh, the borders themselves are only roughly where they will be: said.)
  if (seams) parts.push(shown.seams ? `${seamsSaid(seamCounts(shown.seams))}${result.rough ? ', not certain' : ''}` : 'seams not yet worked out');
  return `${parts.join(' · ')}${stale ? ' · updating…' : ''}`;
}

/** The line while one piece is singled out: what it is, its size seen along
 * its pull, how deep the draw is, its lowest draft (and how much of it is
 * at low draft) and what it holds back. */
export function pieceLine(result: MatrixResult, shown: MatrixArrangement, piece: number, units: string, stale: boolean, locked = false, role = shown.roles[piece], follows = false, seams = false): string {
  const length = (value: number) => `${Number(value.toPrecision(2))}${units === 'units' ? '' : ` ${units}`}`;
  const shape = shown.shapes[piece];
  const whose = role === 0 || role === 1 ? ', one of the two blocks' : role >= 2 ? (follows ? ', your piece, its pull following your paint' : ', your pull') : '';
  const share = (value: number) => { const percent = Math.round(value * 100); return percent < 1 ? 'under 1%' : `${percent}%`; };
  const parts = [`Piece ${piece + 1} of ${shown.pieces}${whose}${locked ? ', locked' : ''}`,
    `${Number(shape.across[0].toPrecision(2))} × ${length(shape.across[1])} seen along its pull, ${length(shape.depth)} deep`];
  // (Nearly every piece comes down to no draft at its own edge: how much of it is under three degrees says more.)
  if (Number.isFinite(shape.draft)) parts.push(`lowest draft ${Math.round(shape.draft)}°${shape.low > 0 ? `, ${share(shape.low)} of it under 3°` : ''}`);
  parts.push(shape.held === 0 ? 'all of it releases' : shape.held === 1 ? 'none of it releases' : `${share(shape.held)} of it does not release`);
  if (result.rough) parts.push('rough');
  // (With the Seams tick on: this piece's own seams, the ones shown while it is out.)
  if (seams) parts.push(shown.seams ? `${seamsSaid(seamCounts(shown.seams, piece), true)}${result.rough ? ', not certain' : ''}` : 'seams not yet worked out');
  return `${parts.join(' · ')}${stale ? ' · updating…' : ''}`;
}
