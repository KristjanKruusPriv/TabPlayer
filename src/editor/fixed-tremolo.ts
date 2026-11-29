import { model,type Settings } from '@coderline/alphatab';

const key='tabplayerfixedtremolo';
type FixedEffect=model.TremoloPickingEffect&{[key]?:number};
const valid=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value%2===0;
let used=false;

/** A native Guitar Pro picking interval in 960-PPQ ticks, independent of the written note value. */
export function fixedTremoloInterval(beat:model.Beat):number|undefined {
  return (beat.tremoloPicking as FixedEffect|undefined)?.[key];
}

export function setFixedTremoloInterval(beat:model.Beat,ticks:number):void {
  if(!beat.tremoloPicking||!valid(ticks))return;
  (beat.tremoloPicking as FixedEffect)[key]=ticks;
  used=true;
}

const field=(value:unknown,name:string):unknown=>value instanceof Map?value.get(name):
  value&&typeof value==='object'?(value as Record<string,unknown>)[name]:undefined;
const item=(value:unknown,name:string,index:number):unknown=>{
  const items=field(value,name);return Array.isArray(items)?items[index]:undefined;
};
function eachEffect(score:model.Score,wire:unknown,visit:(beat:model.Beat,value:unknown)=>void) {
  for(const track of score.tracks)for(const staff of track.staves){
    const staffWire=item(item(wire,'tracks',track.index),'staves',staff.index);
    for(const bar of staff.bars)for(const voice of bar.voices){
      const voiceWire=item(item(staffWire,'bars',bar.index),'voices',voice.index);
      for(const beat of voice.beats)if(beat.tremoloPicking)visit(beat,field(item(voiceWire,'beats',beat.index),'tremolopicking'));
    }
  }
}

// The interval travels with the picking effect in clipboard and playback-worker snapshots.
const converter=model.JsonConverter as unknown as {
  scoreToJsObject(score:model.Score):unknown;jsObjectToScore(value:unknown,settings?:Settings):model.Score;
};
const toObject=converter.scoreToJsObject.bind(converter),toScore=converter.jsObjectToScore.bind(converter);
converter.scoreToJsObject=score=>{
  const wire=toObject(score);
  if(!used)return wire;
  eachEffect(score,wire,(beat,value)=>{
    const interval=fixedTremoloInterval(beat);
    if(interval===undefined)return;
    if(value instanceof Map)value.set(key,interval);
    else if(value&&typeof value==='object')(value as Record<string,unknown>)[key]=interval;
  });
  return wire;
};
converter.jsObjectToScore=(wire,settings)=>{
  const score=toScore(wire,settings);
  eachEffect(score,wire,(beat,value)=>{
    const interval=field(value,key);
    if(valid(interval))setFixedTremoloInterval(beat,interval);
  });
  return score;
};
