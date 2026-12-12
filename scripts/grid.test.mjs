import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
const { gridGeometry } = await load('grid');

test('nonintegral grid extents keep intersections on actual snap spacing and preserve origin', () => {
  const geometry = gridGeometry(20,.3,0xffffff,0x444444), positions=geometry.getAttribute('position');
  let origin=false;
  for(let i=0;i<positions.count;i+=4){
    const value=positions.getX(i);assert(Math.abs(value/.3-Math.round(value/.3))<1e-5);
    if(value===0)origin=true;
    assert(Math.abs(positions.getZ(i))<=10);
  }
  assert(origin);assert.equal(geometry.getAttribute('color').count,positions.count);
});
test('a grid smaller than one cell keeps a finite pair of axes rather than growing its extent', () => {
  const p=gridGeometry(.1,100,0xffffff,0x444444).getAttribute('position');
  assert.equal(p.count,4);assert([...p.array].every(value=>Number.isFinite(value)&&Math.abs(value)<=.05000001));
});
test('a grid a whole number of cells across keeps its outer lines, whatever the decimals', () => {
  for (const [size, spacing] of [[.6, .1], [1.4, .1], [.6, .05], [1.4, .05], [20, .5], [20, .3], [7, .7]]) {
    const lines = gridGeometry(size, spacing, 0xffffff, 0x444444).getAttribute('position').count / 4;
    const cells = Math.floor(size / 2 / spacing + 1e-6);
    assert.equal(lines, 2 * cells + 1, `${size} across, a line every ${spacing}`);
  }
});
