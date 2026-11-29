import { model, type Settings } from '@coderline/alphatab';
import { repairPedalPresses } from './editor/sustain-pedal';
// Installs the per-string capo hooks the JSON conversion below relies on.
import './editor/partial-capo';
import './editor/banjo-drone';
import './editor/note-audio';
import './editor/cautionary';
import './editor/tempo-unit';

type CurvePoint={offset:number;value:number};
type NoteJson={id:number;dynamics:number;bendtype?:number;bendstyle?:number;bendpoints?:CurvePoint[]};
type BeatJson={id:number;notes:NoteJson[];whammybartype?:number;whammystyle?:number;whammybarpoints?:CurvePoint[]};
type VoiceJson={beats:BeatJson[]};
type BarJson={voices:VoiceJson[]};
type StaffJson={bars:BarJson[];stringtuning?:{name?:string}};
type TrackJson={staves:StaffJson[]};

/** AlphaTab can replace a short custom curve with a straight line through its endpoints. */
function lostCurvePoints(written:CurvePoint[]|undefined,read:model.BendPoint[]|null) {
  if(!written||written.length<=2||read?.length!==2||written[0].offset!==0||written.at(-1)?.offset!==60)return;
  const [first,last]=read;
  if(written.some(p=>(p.value-first.value)*(last.offset-first.offset)!==(last.value-first.value)*(p.offset-first.offset)))return written;
}

/** Public Beat.finish assigns beat dynamics to every note, even on JSON replay, and Tuning.finish names an unnamed known tuning. */
export function scoreFromJson(json:ReturnType<typeof model.JsonConverter.scoreToJson>,settings:Settings):model.Score {
  const source=JSON.parse(json) as {tracks:TrackJson[]};
  const beats=source.tracks.flatMap(t=>t.staves.flatMap(s=>s.bars.flatMap(b=>b.voices.flatMap(v=>v.beats))));
  const notes=new Map(beats.flatMap(b=>(b.notes??[]).map(n=>[n.id,n] as const)));
  const whammy=new Map(beats.filter(b=>b.whammybartype===model.WhammyType.Custom&&
    (b.whammystyle??model.BendStyle.Default)===model.BendStyle.Default).map(b=>[b.id,b.whammybarpoints] as const));
  const score=model.JsonConverter.jsObjectToScore(source,settings);
  for(const track of score.tracks)for(const staff of track.staves)for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats){
    const originalWhammy=lostCurvePoints(whammy.get(beat.id),beat.whammyBarPoints);
    if(originalWhammy){
      beat.whammyBarType=model.WhammyType.Custom;beat.whammyBarPoints=null;beat.minWhammyPoint=null;beat.maxWhammyPoint=null;
      for(const p of originalWhammy)beat.addWhammyBarPoint(new model.BendPoint(p.offset,p.value));
    }
    for(const note of beat.notes){
      const written=notes.get(note.id);
      if(written?.dynamics!==undefined)note.dynamics=written.dynamics;
      if(written?.bendtype!==model.BendType.Custom||(written.bendstyle??model.BendStyle.Default)!==model.BendStyle.Default)continue;
      const originalBend=lostCurvePoints(written.bendpoints,note.bendPoints);
      if(originalBend){
        note.bendType=model.BendType.Custom;note.bendPoints=null;note.maxBendPoint=null;
        for(const p of originalBend)note.addBendPoint(new model.BendPoint(p.offset,p.value));
      }
    }
  }
  // Keep each staff's own tuning name, including an explicitly cleared one.
  score.tracks.forEach((track,t)=>track.staves.forEach((staff,s)=>{const name=source.tracks[t]?.staves[s]?.stringtuning?.name;if(typeof name==='string')staff.stringTuning.name=name;}));
  repairPedalPresses(score);
  return score;
}
