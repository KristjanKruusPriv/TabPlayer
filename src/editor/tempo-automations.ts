import {model} from '@coderline/alphatab';
import type {RatioTempoPoint} from './tempo-types';
import {validateRatioTempoPoints} from './tempo-types';
import {buildTempo,quarterUnit,tempoUnitOf,type TempoUnit} from './tempo-unit';

/** The effective tempo at the opening of each written bar. */
export function scoreBarTempos(score:model.Score):number[] {
  let tempo=score.tempo;
  return score.masterBars.map(master=>{
    let start=tempo,latest=-1;
    for(const change of master.tempoAutomations){
      if(change.ratioPosition===0)start=change.value;
      if(change.ratioPosition>=latest){latest=change.ratioPosition;tempo=change.value;}
    }
    return start;
  });
}

export function nativeRampTempo(start:number,end:number,fraction:number):number {
  // Build 18 ramps BPM over elapsed time, so BPM squared is linear in score ticks.
  return start===end?start:Math.hypot(start*Math.sqrt(1-fraction),end*Math.sqrt(fraction));
}

/** The written tempo just before a bar starts, including any active progression into that boundary. */
export function tempoBeforeBar(score:model.Score,bar:number,nativeRamp=true):model.Automation {
  let elapsed=0;
  for(let index=bar-1;index>=0;index--){
    const master=score.masterBars[index],duration=master.calculateDuration();
    const previous=[...master.tempoAutomations].sort((a,b)=>a.ratioPosition-b.ratioPosition).at(-1);
    if(!previous){elapsed+=duration;continue;}
    elapsed+=(1-previous.ratioPosition)*duration;
    if(!previous.isLinear||elapsed<=0)return previous;
    let remaining=0;
    for(const following of score.masterBars.slice(bar)){
      const duration=following.calculateDuration();
      const [next]=[...following.tempoAutomations].sort((a,b)=>a.ratioPosition-b.ratioPosition);
      if(next){
        remaining+=next.ratioPosition*duration;
        const value=nativeRamp?nativeRampTempo(previous.value,next.value,elapsed/(elapsed+remaining))
          :previous.value+(next.value-previous.value)*elapsed/(elapsed+remaining);
        return Object.assign(new model.Automation(),previous,{value});
      }
      remaining+=duration;
    }
    return previous;
  }
  return buildTempo(false,0,score.tempo);
}

/** GP8 keeps one tempo per position. Finish the ramp a native tick before the reset. */
export function tempoRampEndBeforeReset(bars:readonly model.MasterBar[],tail:model.Automation,end:number,nativeRamp=true) {
  const nativeTick=2; // Guitar Pro's 480 PPQ uses two editor ticks.
  const lastDuration=bars.at(-1)!.calculateDuration();
  const rampDuration=bars.reduce((ticks,bar)=>ticks+bar.calculateDuration(),0)-tail.ratioPosition*bars[0].calculateDuration();
  if(lastDuration<=nativeTick||rampDuration<=nativeTick)return null;
  const value=nativeRamp?nativeRampTempo(tail.value,end,1-nativeTick/rampDuration)
    :end+(tail.value-end)*nativeTick/rampDuration;
  return buildTempo(false,1-nativeTick/lastDuration,value,quarterUnit,false);
}

export function applyTempoAutomations(score:model.Score,points:readonly RatioTempoPoint[]):void {
  validateRatioTempoPoints(points);
  const arrays=score.masterBars.map(()=>[] as model.Automation[]);
  for(const point of points) {
    if(!score.masterBars[point.bar])throw new Error('Score tempo refers to a missing bar.');
    arrays[point.bar].push(buildTempo(point.linear,point.ratio,point.bpm,(point.unit??quarterUnit) as TempoUnit));
  }
  const same=score.masterBars.every((bar,index)=>bar.tempoAutomations.length===arrays[index].length&&bar.tempoAutomations.every((old,position)=>{
    const next=arrays[index][position];
    return old.type===next.type&&old.value===next.value&&old.ratioPosition===next.ratioPosition&&old.isLinear===next.isLinear&&old.isVisible===next.isVisible&&(old.text??'')===next.text&&old.syncPointValue===undefined&&tempoUnitOf(old)===tempoUnitOf(next);
  }));
  if(!same)score.masterBars.forEach((bar,index)=>{bar.tempoAutomations=arrays[index];});
}
