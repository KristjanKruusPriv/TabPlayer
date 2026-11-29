import type { model } from '@coderline/alphatab';
import { DRUM_TAB_LINES } from './drum-tab';
import type { EngravingProjection } from './projection';

/** Step through drawn hits at the same time position, including hits written in another voice. */
export function stepDrumTabNote(projection:EngravingProjection,beat:model.Beat,from:model.Note|undefined,direction:'up'|'down'):model.Note|undefined {
  const tabString=(source:model.Note)=>{
    const pair=projection.notes.get(source.id);
    return pair?.tab?.string??(pair&&!pair.rendered.isPercussion?pair.rendered.string:undefined);
  };
  const up=direction==='up',here=(from&&tabString(from))??(up?0:DRUM_TAB_LINES+1);
  let closest=Infinity,result=from;
  for(const voice of beat.voice.bar.voices)for(const other of voice.beats){
    if(other!==beat&&(beat.graceType!==0||other.graceType!==0||other.displayStart!==beat.displayStart))continue;
    for(const note of other.notes){
      const line=tabString(note);
      if(line===undefined)continue;
      // alphaTab numbers the drawn strings from bottom to top.
      const distance=up?line-here:here-line;
      if(distance>0&&distance<closest){closest=distance;result=note;}
    }
  }
  return result;
}
