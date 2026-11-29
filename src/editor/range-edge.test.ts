import { expect,it } from 'vitest';
import { model } from '@coderline/alphatab';
import { music } from './fixtures';
import { gridTicks,moveRangeEdge } from './range-edge';
import { fractionWithinBeat,resolveSelectionBeats,validateMusicSelection } from './range-selection';
import { eraseCommandFor } from './range-cut';
import type { BeatRange } from './range-types';

const lanes=[{track:0,staff:0,voice:0}];
const range=(start:[number,number],end:[number,number]):BeatRange=>({start:{bar:start[0],tick:start[1]},end:{bar:end[0],tick:end[1]},lanes});
const moved=(result:ReturnType<typeof moveRangeEdge>)=>{if('refusal'in result)throw new Error(result.refusal);return result.range;};

it('the grid is the written length with its dots',()=>{
  expect([gridTicks(4,0),gridTicks(8,0),gridTicks(4,1),gridTicks(2,0),gridTicks(16,2)]).toEqual([960,480,1440,1920,420]);
});
it('moves the end by one grid step, into the middle of a beat, and back',()=>{
  const score=music(),one=moved(moveRangeEdge(score,range([0,0],[0,960]),480,1));
  expect(one.end).toEqual({bar:0,tick:1440});validateMusicSelection(score,{kind:'range',range:one});
  const beats=score.tracks[0].staves[0].bars[0].voices[0].beats;
  expect(fractionWithinBeat(beats[1],one.end)).toBe(.5);
  expect(moved(moveRangeEdge(score,one,480,-1)).end).toEqual({bar:0,tick:960});
  expect(fractionWithinBeat(beats[0],{bar:0,tick:960})).toBeUndefined();
});
it('moves the start inside a held beat while keeping the end fixed, even when both edges lie in the same beat',()=>{
  const score=music(),beat=score.tracks[0].staves[0].bars[0].voices[0].beats[0];
  const selected=moved(moveRangeEdge(score,range([0,0],[0,720]),240,1,'start'));
  expect(selected.start).toEqual({bar:0,tick:240});expect(selected.end).toEqual({bar:0,tick:720});
  expect(fractionWithinBeat(beat,selected.start)).toBe(.25);expect(fractionWithinBeat(beat,selected.end)).toBe(.75);
  expect(resolveSelectionBeats(score,{kind:'range',range:selected},true)).toEqual([beat]);
  expect(resolveSelectionBeats(score,{kind:'range',range:selected})).toEqual([]);
  expect(moved(moveRangeEdge(score,selected,480,1,'start'))).toEqual(selected);
  expect(moved(moveRangeEdge(score,selected,480,-1,'start')).start).toEqual({bar:0,tick:0});
  expect(moved(moveRangeEdge(score,range([1,0],[1,960]),480,-1,'start')).start).toEqual({bar:0,tick:3360});
});
it('crossing a barline writes the bar end as the next bar start, and the score end stops the move',()=>{
  const score=music();
  expect(moved(moveRangeEdge(score,range([0,0],[0,2880]),960,1)).end).toEqual({bar:1,tick:0});
  expect(moved(moveRangeEdge(score,range([0,0],[0,3840]),480,1)).end).toEqual({bar:1,tick:480});
  const edge=moved(moveRangeEdge(score,range([0,0],[3,2880]),960,5)).end;expect(edge).toEqual({bar:3,tick:3840});
  expect(moved(moveRangeEdge(score,range([0,0],[3,3840]),960,1)).end).toEqual({bar:3,tick:3840});
});
it('never reaches the range start: a move that would is not made',()=>{
  const score=music(),same=range([0,960],[0,1440]);
  expect(moved(moveRangeEdge(score,same,480,-1))).toEqual(same);
  expect(moved(moveRangeEdge(score,same,960,-1))).toEqual(same);
});
it('moves into and across a free-time bar using the selected voice’s written length',()=>{
  const score=music();score.masterBars[1].isFreeTime=true;
  score.tracks[0].staves[0].bars[1].voices[0].beats.splice(2);
  expect(moved(moveRangeEdge(score,range([0,0],[0,3840]),480,1)).end).toEqual({bar:1,tick:480});
  expect(moved(moveRangeEdge(score,range([0,0],[2,0]),480,-1)).end).toEqual({bar:1,tick:1440});
  expect(moved(moveRangeEdge(score,range([0,0],[1,1800]),480,1)).end).toEqual({bar:2,tick:360});
});
it('keeps the range in available voices when moving an edge past a missing voice',()=>{
  const score=music();
  score.tracks[0].staves[0].bars[0].addVoice(new model.Voice());
  const selected={...range([0,0],[0,3840]),lanes:[{track:0,staff:0,voice:1}]};
  expect(moveRangeEdge(score,selected,480,1)).toEqual({refusal:'editor.range_edge_missing_voice'});
});
it('erasing a range that ends inside a sounding beat is the splitting cut, a whole-beat range stays an erase',()=>{
  const score=music();
  expect(eraseCommandFor(score,{kind:'range',range:range([0,0],[0,1440])}).type).toBe('cutSelection');
  expect(eraseCommandFor(score,{kind:'range',range:range([0,0],[0,960])}).type).toBe('eraseSelection');
  expect(eraseCommandFor(score,{kind:'bars',tracks:[0],firstBar:0,lastBar:0}).type).toBe('eraseSelection');
});
import { rangeExtent } from './range-edge';
it('names a range by measure and beat, with a fraction between beats',()=>{
  const score=music();
  expect(rangeExtent(score,range([0,0],[1,1440]))).toEqual({startBar:1,startBeat:'1',endBar:2,endBeat:'2.5'});
  expect(rangeExtent(score,range([0,480],[0,2880]))).toEqual({startBar:1,startBeat:'1.5',endBar:1,endBeat:'4'});
});
