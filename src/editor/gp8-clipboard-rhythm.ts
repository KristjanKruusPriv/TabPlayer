import { model } from '@coderline/alphatab';
import { durationValues,rhythmTicks } from './common';
import { getScaleDiagram,setScaleDiagram } from '../harmony/scale-diagram';

function writtenTicks(duration:number,dots:number,numerator:number,denominator:number) {
  const base=3840/(duration<0?1/-duration:duration);
  return base*(2-2**-dots)*(numerator>0&&denominator>0?denominator/numerator:1);
}

// Only use values that land on Guitar Pro's 480-PPQ MIDI grid. A whole
// rest can acquire the measure length when it is alone in a voice.
const restValues=durationValues.filter(duration=>duration>=2).flatMap(duration=>[0,1,2].flatMap(dots=>
  [[-1,-1],[3,2],[5,4]].map(([tupletNumerator,tupletDenominator])=>({duration,dots,tupletNumerator,tupletDenominator,
    ticks:writtenTicks(duration,dots,tupletNumerator,tupletDenominator)}))))
  .filter(value=>Number.isInteger(value.ticks/2)).sort((a,b)=>b.ticks-a.ticks);

function spellRests(ticks:number) {
  if(!Number.isInteger(ticks/2))return undefined;
  const count=new Float64Array(ticks+1).fill(Infinity),path=new Int32Array(ticks+1).fill(-1);
  count[0]=0;
  for(let amount=2;amount<=ticks;amount+=2)for(const [index,value] of restValues.entries()){
    const previous=amount-value.ticks;
    if(previous>=0&&count[previous]+1<count[amount]){count[amount]=count[previous]+1;path[amount]=index;}
  }
  if(ticks>0&&path[ticks]===-1)return undefined;
  const result:(typeof restValues)[number][]=[];
  for(let amount=ticks;amount>0;){const value=restValues[path[amount]];result.push(value);amount-=value.ticks;}
  return result;
}

export function guitarProLeadingRests(ticks:number):model.Beat[] {
  const rests=spellRests(ticks);
  if(!rests)throw new Error('Guitar Pro cannot preserve the start of this phrase. Use Copy to keep the original rhythm within TabPlayer.');
  return rests.map(({ticks:duration,...rhythm})=>Object.assign(new model.Beat(),rhythm,{displayDuration:duration,playbackDuration:duration}));
}

const isTimedRest=(beat:model.Beat)=>beat.isRest&&!beat.isEmpty&&!beat.isFullBarRest&&beat.graceType===model.GraceType.None;
const isPlain=(beat:model.Beat)=>!beat.text&&!beat.chordId&&!beat.lyrics?.length&&!beat.automations.length&&
  !beat.fermata&&!beat.showTimer&&!beat.style&&!beat.isBarre&&!beat.hasWhammyBar&&!beat.tremoloPicking&&
  !beat.isLegatoOrigin&&!beat.isLegatoDestination&&!beat.slashed&&!beat.pop&&!beat.slap&&!beat.tap&&
  !beat.crescendo&&!beat.golpe&&!beat.wahPedal&&!beat.vibrato&&!beat.rasgueado&&!beat.fade&&!beat.brushType&&
  !beat.brushDuration&&!beat.pickStroke&&!beat.beamingMode&&!beat.invertBeamDirection&&beat.preferredBeamDirection===null&&
  beat.ottava===model.Ottavia.Regular&&beat.dynamics===model.DynamicValue.F;

/** Keep the selected edge and every following onset fixed in the native staging score. */
export function prepareGuitarProRests(score:model.Score,edge?:{bar:number;tick:number},startTick=0) {
  const voices=score.tracks.flatMap(track=>track.staves.flatMap(staff=>staff.bars.flatMap(bar=>bar.voices)));
  let id=0,steps=0;
  for(const voice of voices)for(const beat of voice.beats)id=Math.max(id,beat.id);
  for(const voice of voices){
    const bar=voice.bar;
    if(edge&&bar.index>edge.bar)continue;
    const end=edge&&bar.index===edge.bar?edge.tick:Infinity;
    const original=voice.beats,output:model.Beat[]=[];
    let tick=0,changed=false;
    for(let index=0;index<original.length;){
      const first=original[index],start=tick;
      let selected=0,drifts=false;
      const from=index,plain=isTimedRest(first)&&isPlain(first);
      do{
        const beat=original[index++],length=rhythmTicks(beat);
        if(tick<end)selected++;
        if(isTimedRest(beat)&&writtenTicks(beat.duration,beat.dots,beat.tupletNumerator,beat.tupletDenominator)!==length)drifts=true;
        tick+=length;
      }while(plain&&(bar.index!==0||tick!==startTick)&&index<original.length&&isTimedRest(original[index])&&
        isPlain(original[index])&&!getScaleDiagram(original[index]));
      if(drifts){
        const before=Math.max(0,Math.min(tick,end)-start);
        if(plain&&bar.masterBar.tripletFeel===model.TripletFeel.NoTripletFeel){
          const inside=spellRests(before),outside=spellRests(tick-start-before);
          if(inside&&outside){
            const replacement=output.length;
            let displayStart=start;
            for(const {ticks,...rhythm} of [...inside,...outside]){
              output.push(Object.assign(new model.Beat(),rhythm,{id:++id,displayStart,displayDuration:ticks,playbackDuration:ticks}));
              displayStart+=ticks;
            }
            const diagram=getScaleDiagram(first);
            if(diagram)setScaleDiagram(output[replacement],diagram);
            if(voice.index===0)steps+=inside.length-selected;
            changed=true;
            continue;
          }
        }
        if(selected)throw new Error('Guitar Pro cannot preserve the rest timing in this selection. Use Copy to keep the original rhythm within TabPlayer.');
      }
      output.push(...original.slice(from,index));
    }
    if(!changed)continue;
    const previous=original[0].previousBeat,next=original.at(-1)!.nextBeat;
    voice.beats=[];
    for(const beat of output)voice.addBeat(beat);
    for(let index=0;index<output.length;index++){
      output[index].previousBeat=output[index-1]??previous;
      output[index].nextBeat=output[index+1]??next;
    }
    if(previous)previous.nextBeat=output[0];
    if(next)next.previousBeat=output.at(-1)!;
  }
  return steps;
}
