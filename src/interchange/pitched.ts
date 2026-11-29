import { model,Settings } from '@coderline/alphatab';
import { allNotes,captureNoteLinks,restoreNoteLinks } from '../editor/links';
import { drawnSpelling,letters,letterSemitone } from '../editor/notation-entry';
import { scoreFromJson } from '../model-clone';
import { gpifPlacement } from './curves';

const needsNormalization=(staff:model.Staff)=>!staff.isPercussion&&staff.tuning.length===0&&staff.transpositionPitch!==0;

/** GPIF stores display transposition but reimports pitched Octave/Tone literally.
 * Stringed and percussion transposition remain outside this conversion. */
export function preparePitchedGpScore(score:model.Score,settings:Settings):model.Score {
  if(!score.tracks.some(track=>track.staves.some(needsNormalization)))return score;
  const pitches=new Map(allNotes(score).filter(note=>needsNormalization(note.beat.voice.bar.staff)&&note.isPiano).map(note=>[note.id,{base:note.calculateRealValue(true,false),alternate:note.isTrill?note.trillValue-note.beat.voice.bar.staff.transpositionPitch:undefined}]));
  const copy=scoreFromJson(model.JsonConverter.scoreToJson(score),settings);
  if(score.backingTrack?.rawAudioFile){
    copy.backingTrack??=new model.BackingTrack();copy.backingTrack.rawAudioFile=score.backingTrack.rawAudioFile.slice();
  }
  restoreNoteLinks(copy,captureNoteLinks(score));
  for(const note of allNotes(copy)){
    const pitch=pitches.get(note.id);if(pitch===undefined)continue;
    note.octave=Math.floor(pitch.base/12);note.tone=pitch.base-note.octave*12;
    if(pitch.alternate!==undefined)note.trillValue=pitch.alternate;
  }
  for(const track of copy.tracks)for(const staff of track.staves)if(needsNormalization(staff))staff.transpositionPitch=0;
  return copy;
}

const gpAccidentals=['bb','b','','#','x'];
const gpPitchNames=['ConcertPitch','TransposedPitch'] as const;
type GpPitch={step:string;accidental:string;octave:number};
type GpSpelling={concert:GpPitch;written:GpPitch;mode:model.NoteAccidentalMode;key:model.KeySignature};
const gpSpellings=new WeakMap<model.Score,Map<number,GpSpelling>>();
const pitchNode=(note:Element,name:typeof gpPitchNames[number])=>note.querySelector(`:scope > Properties > Property[name="${name}"] > Pitch`);
const pitchFields=(pitch:Element)=>[pitch.querySelector('Step')!,pitch.querySelector('Accidental')!,pitch.querySelector('Octave')!] as const;
const pitchValue=({step,accidental,octave}:GpPitch)=>octave*12+letterSemitone[letters.indexOf(step)]+gpAccidentals.indexOf(accidental)-2;

function readPitch(node:Element|null):GpPitch|undefined {
  const step=node?.querySelector('Step')?.textContent,accidental=node?.querySelector('Accidental')?.textContent??'';
  const octave=node?.querySelector('Octave')?.textContent?.trim();
  if(step&&letters.includes(step)&&gpAccidentals.includes(accidental)&&octave&&/^-?\d+$/.test(octave))return {step,accidental,octave:Number(octave)};
}

export function gpifConcertPitch(note:Element|undefined):number|undefined {
  const concert=note&&readPitch(pitchNode(note,'ConcertPitch'));
  return concert&&pitchValue(concert);
}

/** GP8 can give a pitched note a dummy string and the no-fret sentinel when it saves a piano part. */
export function restoreGpifNotationPitches(doc:Document,staves:readonly Element[]):boolean {
  const byId=(section:string,element:string)=>new Map([...doc.querySelectorAll(`GPIF > ${section} > ${element}`)].map(node=>[node.getAttribute('id'),node]));
  const refs=(node:Element|undefined,name:string)=>(node?.querySelector(`:scope > ${name}`)?.textContent??'').trim().split(/\s+/).filter(id=>id&&id!=='-1');
  const bars=byId('Bars','Bar'),voices=byId('Voices','Voice'),beats=byId('Beats','Beat'),notes=byId('Notes','Note');
  const placed=staves.map(()=>new Set<Element>());
  for(const master of doc.querySelectorAll('GPIF > MasterBars > MasterBar')){
    const ids=(master.querySelector(':scope > Bars')?.textContent??'').trim().split(/\s+/);
    if(ids.length!==staves.length)return false;
    ids.forEach((id,staff)=>{
      for(const voice of refs(bars.get(id),'Voices'))for(const beat of refs(voices.get(voice),'Beats')){
        for(const note of refs(beats.get(beat),'Notes')){
          const node=notes.get(note);if(node)placed[staff].add(node);
        }
      }
    });
  }
  const candidatePitch=new Map<Element,number>();
  const property=(note:Element,name:string)=>note.querySelector(`:scope > Properties > Property[name="${name}"]`);
  for(const node of notes.values()){
    if(property(node,'Fret')?.querySelector('Fret')?.textContent?.trim()!=='-2147483648'||!property(node,'String'))continue;
    const midi=property(node,'Midi')?.querySelector('Number')?.textContent?.trim();
    const concert=gpifConcertPitch(node),articulation=node.querySelector(':scope > InstrumentArticulation');
    if(!midi||!/^\d+$/.test(midi)||Number(midi)>127||concert!==Number(midi)||
      articulation&&articulation.textContent?.trim()!=='0')continue;
    candidatePitch.set(node,Number(midi));
  }
  const eligible=staves.map((staff,index)=>{
    const tuning=staff.querySelector(':scope > Properties > Property[name="Tuning"] > Pitches');
    if(!tuning?.textContent?.trim()||!/^(?:0\s+)*0$/.test(tuning.textContent.trim())||!placed[index].size||
      ![...placed[index]].every(note=>candidatePitch.has(note)))return null;
    return tuning;
  });
  const sharedOutside=new Set(placed.flatMap((notes,index)=>eligible[index]?[]:[...notes]));
  // Normalize only complete notation staves. Shared note definitions cannot be altered for a different staff.
  const affected=eligible.flatMap((tuning,index)=>tuning?[{tuning,notes:placed[index]}]:[]);
  if(affected.some(({notes})=>[...notes].some(note=>sharedOutside.has(note))))return false;
  for(const {tuning} of affected)tuning.textContent='';
  for(const note of new Set(affected.flatMap(staff=>[...staff.notes]))){
    const pitch=candidatePitch.get(note)!;
    for(const name of ['String','Fret','Octave','Tone'])property(note,name)?.remove();
    note.querySelector(':scope > InstrumentArticulation')?.remove();
    const properties=note.querySelector(':scope > Properties')!;
    for(const [name,tag,value] of [['Octave','Number',Math.floor(pitch/12)],['Tone','Step',pitch%12]] as const){
      const field=doc.createElement('Property'),number=doc.createElement(tag);
      field.setAttribute('name',name);number.textContent=String(value);field.append(number);properties.append(field);
    }
  }
  return affected.length>0;
}

/** The model keeps one accidental, while GP can spell each view independently. */
export function readGpTransposingSpellings(score:model.Score,doc:Document):void {
  const staves=score.tracks.flatMap(track=>track.staves);
  const where=gpifPlacement(doc),spellings=new Map<number,GpSpelling>();
  for(const node of doc.querySelectorAll('GPIF > Notes > Note')){
    const at=where(node.getAttribute('id'),true);
    if(!at)continue;
    const staff=staves[at.staff];
    if(!staff||staff.isPercussion||staff.displayTranspositionPitch%12===0)continue;
    const bar=staff.bars[at.bar],note=bar?.voices[at.voice]?.beats[at.beat]?.notes[at.note];
    if(!note)continue;
    const concert=readPitch(pitchNode(node,'ConcertPitch')),written=readPitch(pitchNode(node,'TransposedPitch'));
    if(concert&&written&&pitchValue(concert)===note.realValueWithoutHarmonic&&pitchValue(written)===note.displayValueWithoutBend){
      spellings.set(note.id,{concert,written,mode:note.accidentalMode,key:bar.keySignature});
    }
  }
  if(spellings.size)gpSpellings.set(score,spellings);
}

export function copyGpTransposingSpellings(source:model.Score,destination:model.Score):void {
  const spellings=gpSpellings.get(source);
  if(spellings)gpSpellings.set(destination,spellings);
}

/** The GP writer applies the written accidental to both pitches. In a transposing
 * part that sign can change the concert pitch, which Guitar Pro uses on reopen. */
export function repairGpifTransposingPitches(node:Element,note:model.Note):void {
  const bar=note.beat.voice.bar,original=gpSpellings.get(bar.staff.track.score)?.get(note.id);
  const concert=note.realValueWithoutHarmonic,written=note.displayValueWithoutBend;
  const unchanged=original&&original.mode===note.accidentalMode&&original.key===bar.keySignature&&
    pitchValue(original.concert)===concert&&pitchValue(original.written)===written;
  for(const [name,value,mode,spelling] of [
    ['ConcertPitch',concert,model.NoteAccidentalMode.Default,unchanged?original.concert:undefined],
    ['TransposedPitch',written,note.accidentalMode,unchanged?original.written:undefined],
  ] as const){
    const pitch=pitchNode(node,name);
    if(!pitch)continue;
    const [step,accidental,octave]=pitchFields(pitch);
    if(spelling){
      step.textContent=spelling.step;accidental.textContent=spelling.accidental;octave.textContent=String(spelling.octave);
      continue;
    }
    const encoded=readPitch(pitch);
    if(encoded&&pitchValue(encoded)===value)continue;
    const drawn=drawnSpelling(bar.keySignature,value,mode);
    const gpOctave=drawn.octave+1;
    step.textContent=letters[drawn.letter];
    accidental.textContent=gpAccidentals[value-gpOctave*12-letterSemitone[drawn.letter]+2];
    octave.textContent=String(gpOctave);
  }
}
