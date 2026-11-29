import type { model } from '@coderline/alphatab';
import type { MessageKey } from '../i18n/types';
import type { BeatRange,MusicPoint } from './range-types';
import { selectionMeasureTicks } from './range-selection';

/** The length of one written duration, with its dots, in ticks. */
export function gridTicks(duration:number,dots:number):number {
  const base=3840/(duration<0?1/-duration:duration);let ticks=base;for(let dot=1;dot<=dots;dot++)ticks+=base/2**dot;
  return Math.max(1,Math.round(ticks));
}

export type EdgeMove={range:BeatRange}|{refusal:MessageKey};

/** Move one edge in written time, keeping the other edge fixed and the range nonempty. */
export function moveRangeEdge(score:model.Score,range:BeatRange,grid:number,steps:number,edge:'start'|'end'='end'):EdgeMove {
  const bars=score.masterBars,last=bars.length-1;
  const lengths=bars.map((_,bar)=>selectionMeasureTicks(score,bar,range.lanes)),starts:number[]=[];lengths.reduce((sum,length,index)=>{starts[index]=sum;return sum+length;},0);
  const absolute=(point:MusicPoint)=>starts[point.bar]+point.tick,total=starts[last]+lengths[last];
  const target=Math.max(0,Math.min(total,absolute(range[edge])+steps*grid));
  if(edge==='start'?target>=absolute(range.end):target<=absolute(range.start))return {range};
  let bar=0;while(bar<last&&target>=starts[bar+1])bar++;
  for(let crossed=Math.min(bar,range[edge].bar);crossed<=Math.max(bar,range[edge].bar);crossed++){
    if(range.lanes.some(lane=>!score.tracks[lane.track]?.staves[lane.staff]?.bars[crossed]?.voices[lane.voice]))return {refusal:'editor.range_edge_missing_voice'};
  }
  return {range:{...range,[edge]:{bar,tick:target-starts[bar]}}};
}

const beatNumber=(score:model.Score,point:MusicPoint)=>{
  const unit=3840/(score.masterBars[point.bar]?.timeSignatureDenominator||4),value=point.tick/unit+1;
  return String(Math.round(value*100)/100);
};
/** A range in the words a player counts in: measure and beat, with a fraction where the edge falls between beats. */
export function rangeExtent(score:model.Score,range:BeatRange):{startBar:number;startBeat:string;endBar:number;endBeat:string} {
  return {startBar:range.start.bar+1,startBeat:beatNumber(score,range.start),endBar:range.end.bar+1,endBeat:beatNumber(score,range.end)};
}
