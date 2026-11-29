import { midi,model,Settings } from '@coderline/alphatab';
import '../tremolo-guard';
import { scoreFromJson } from '../model-clone';
import { copyGpInterchangeSource,gpTrillPulseTicks } from '../interchange/gp';
import { checkCurve } from '../interchange/curves';
import { beatAtInteriorTick,restBeats,writtenTremoloPulse,type Straddle } from './common';
import { fixedTremoloInterval,setFixedTremoloInterval } from './fixed-tremolo';
import { captureNoteLinks,restoreNoteLinks } from './links';
import { getNoteAudio,setNoteAudio } from './note-audio';
import type { BeatRange,MusicPoint,VoiceAddress } from './range-types';
import { getMessage,getResolvedLanguage } from '../i18n';
import type { MessageKey } from '../i18n/types';

/** A refusal worded in the interface language; the English text is what the tests and the first catalog hold. */
const refusal=(key:MessageKey,params?:Record<string,string|number>)=>new Error(getMessage(getResolvedLanguage(),key,params));

/** A sustained beat can be cut into at most this many written pieces per side. */
const MAX_PIECES_PER_SIDE=4;

function cutPoints(range:BeatRange):MusicPoint[] {return [range.start,range.end];}

/** True when a range edge falls strictly inside a beat of one of its lanes that holds notes: the only case where Cut must split a beat. */
export function rangeCutsSoundingBeat(score:model.Score,range:BeatRange,lanes:readonly VoiceAddress[]=range.lanes):boolean {
  for(const lane of lanes)for(const point of cutPoints(range)){
    const voice=score.tracks[lane.track]?.staves[lane.staff]?.bars[point.bar]?.voices[lane.voice];
    if(voice&&beatAtInteriorTick(voice,point.tick)?.beat.notes.length)return true;
  }
  return false;
}
function rangeCutsTechnique(score:model.Score,range:BeatRange,lanes:readonly VoiceAddress[],matches:(beat:model.Beat)=>boolean):boolean {
  for(const lane of lanes)for(const point of cutPoints(range)){
    const voice=score.tracks[lane.track]?.staves[lane.staff]?.bars[point.bar]?.voices[lane.voice];
    const beat=voice&&beatAtInteriorTick(voice,point.tick)?.beat;
    if(beat?.notes.length&&matches(beat))return true;
  }
  return false;
}
export function rangeCutsTremolo(score:model.Score,range:BeatRange,lanes=range.lanes):boolean {
  return rangeCutsTechnique(score,range,lanes,beat=>beat.isTremolo);
}
export function rangeCutsStaccato(score:model.Score,range:BeatRange,lanes=range.lanes):boolean {
  return rangeCutsTechnique(score,range,lanes,beat=>beat.notes.some(note=>note.isStaccato));
}
export function rangeCutsRasgueado(score:model.Score,range:BeatRange,lanes=range.lanes):boolean {
  return rangeCutsTechnique(score,range,lanes,beat=>beat.hasRasgueado);
}
export function rangeCutsBrush(score:model.Score,range:BeatRange,lanes=range.lanes):boolean {
  return rangeCutsTechnique(score,range,lanes,beat=>beat.brushType!==model.BrushType.None&&!beat.hasRasgueado&&beat.brushDuration>0);
}
/** True when a range edge falls strictly inside a beat of one of its lanes. */
export function rangeCutsBeat(score:model.Score,range:BeatRange):boolean {
  for(const lane of range.lanes)for(const point of cutPoints(range)){
    const voice=score.tracks[lane.track]?.staves[lane.staff]?.bars[point.bar]?.voices[lane.voice];
    if(voice&&beatAtInteriorTick(voice,point.tick))return true;
  }
  return false;
}

/**
 * Note fields that describe how the note sounds for its whole length; every piece carries them.
 * Everything else on a note is an attack mark and stays on the first piece, is split as a straight bend,
 * is refused when it cannot be split,
 * or moves with the outgoing link to the last piece (slide out, hammer or pull, tie, slur).
 * Fields not listed (ids, indices, link pointers, derived getters, `style`) are bookkeeping.
 */
const noteFields=['string','fret','octave','tone','percussionArticulation','harmonicType','harmonicValue','accidentalMode','dynamics','isPalmMute','isLetRing','vibrato','isGhost','durationPercent'] as const;
/** Beat fields that last the whole beat: dynamics, vibrato, octave sign, hairpin, tremolo picking, slash notation, wah pedal. */
const beatFields=['dynamics','vibrato','ottava','crescendo','slashed','wahPedal'] as const;
function curveKeepsWrittenTime(note:model.Note,allowStaccato=false) {
  return !note.isTieDestination&&!note.tieDestination&&!note.isHammerPullOrigin&&!note.hammerPullOrigin&&
    note.slideInType===model.SlideInType.None&&note.slideOutType===model.SlideOutType.None&&!note.slideOrigin&&
    !note.isPalmMute&&(allowStaccato||!note.isStaccato)&&!note.isLetRing&&note.ornament===model.NoteOrnament.None&&note.durationPercent===1&&!getNoteAudio(note);
}
function staccatoRelease(beat:model.Beat,length:number):number {
  if(beat.graceType!==model.GraceType.None||beat.previousBeat?.graceType===model.GraceType.BendGrace||beat.isTremolo||beat.hasWhammyBar||
    beat.brushType!==model.BrushType.None||beat.hasRasgueado||beat.deadSlapped||beat.vibrato!==model.VibratoType.None||
    beat.voice.bar.masterBar.tripletFeel!==model.TripletFeel.NoTripletFeel||beat.notes.some(note=>note.isStaccato&&
      (!curveKeepsWrittenTime(note,true)||note.isPercussion||note.isDead||note.isTrill||note.hasBend||note.tieOrigin||
      note.hammerPullDestination||note.slideTarget||note.slurOrigin||note.slurDestination||note.isSlurDestination||note.vibrato!==model.VibratoType.None)))
    throw refusal('editor.cut_refusal_staccato');
  return Math.floor(length/2);
}
function deadNoteKeepsAttack(note:model.Note,headTicks:number) {
  const {beat}=note,bar=beat.voice.bar.masterBar,score=bar.score;
  if(note.isPercussion||!note.isStringed||note.hasBend||note.vibrato!==model.VibratoType.None||
    note.isTieDestination||note.tieOrigin||note.tieDestination||note.isHammerPullOrigin||note.hammerPullOrigin||note.hammerPullDestination||
    note.slideInType!==model.SlideInType.None||note.slideOutType!==model.SlideOutType.None||note.slideOrigin||note.slideTarget||
    note.slurOrigin||note.slurDestination||note.isSlurDestination||note.ornament!==model.NoteOrnament.None||getNoteAudio(note)||
    beat.graceType!==model.GraceType.None||beat.previousBeat?.graceType===model.GraceType.BendGrace||beat.brushType!==model.BrushType.None||
    beat.hasRasgueado||beat.isTremolo||beat.hasWhammyBar||beat.deadSlapped||bar.tripletFeel!==model.TripletFeel.NoTripletFeel)return false;
  const tempos=score.masterBars.flatMap(master=>master.tempoAutomations.map(change=>change.value));
  // alphaTab 1.8.4 limits a dead-note attack to the smaller of the beat length and floor(BPM / 2).
  // A repeat or a copied phrase may change the tempo in force, so allow room for every tempo in the score.
  return headTicks>=Math.floor(Math.max(score.tempo,...tempos)/2);
}
function canSplitTrill(note:model.Note,elapsed:readonly number[]) {
  const {beat}=note,staff=beat.voice.bar.staff;
  const pulse=gpTrillPulseTicks(note.trillSpeed);
  return pulse>0&&note.isStringed&&!note.isDead&&!note.isHarmonic&&staff.transpositionPitch===0&&
    Number.isInteger(note.trillFret)&&note.trillFret>=0&&note.trillFret<=127&&note.trillValue<=127&&curveKeepsWrittenTime(note)&&
    !note.hasBend&&!note.tieOrigin&&!note.hammerPullDestination&&!note.slideTarget&&!note.slurOrigin&&!note.slurDestination&&!note.isSlurDestination&&
    note.vibrato===model.VibratoType.None&&beat.graceType===model.GraceType.None&&beat.previousBeat?.graceType!==model.GraceType.BendGrace&&
    beat.brushType===model.BrushType.None&&!beat.hasRasgueado&&!beat.isTremolo&&!beat.hasWhammyBar&&!beat.deadSlapped&&
    beat.vibrato===model.VibratoType.None&&beat.voice.bar.masterBar.tripletFeel===model.TripletFeel.NoTripletFeel&&
    elapsed.slice(1,-1).every(tick=>tick%pulse===0);
}
function tremoloPulse(beat:model.Beat,length:number) {
  const {marks,style}=beat.tremoloPicking!;
  if(!Number.isInteger(marks)||marks<1||marks>model.TremoloPickingEffect.maxMarks||style!==model.TremoloPickingStyle.Default||beat.duration<=0||
    beat.overrideDisplayDuration!==undefined||beat.graceType!==model.GraceType.None||
    beat.previousBeat?.graceType===model.GraceType.BendGrace||beat.brushType!==model.BrushType.None||beat.hasRasgueado||
    beat.hasWhammyBar||beat.deadSlapped||beat.fade!==model.FadeType.None||beat.voice.bar.masterBar.tripletFeel!==model.TripletFeel.NoTripletFeel||
    beat.notes.some(note=>!note.isStringed||note.isDead||note.isTrill||note.hasBend||note.tieOrigin||note.slideTarget||
      note.hammerPullDestination||note.slurOrigin||note.slurDestination||note.isSlurDestination||
      note.accentuated!==model.AccentuationType.None||!curveKeepsWrittenTime(note)))return 0;
  return fixedTremoloInterval(beat)??writtenTremoloPulse(beat.duration,marks,length);
}
function hasWholeWrittenCurve(points:model.BendPoint[]) {
  return points[0]?.offset===0&&points.at(-1)?.offset===60&&points.every((p,index)=>Number.isFinite(p.value)&&Number.isFinite(p.offset)&&
    (index===0||p.offset>points[index-1].offset||p.offset===points[index-1].offset&&p.value===points[index-1].value));
}
function hasWrittenCurve(points:model.BendPoint[],direction:1|-1,turns:boolean) {
  if(points.length<(turns?3:2)||points.length>(turns?4:2)||!hasWholeWrittenCurve(points))return false;
  if(!turns)return true;
  const middle=points.slice(1,-1);
  return middle.every(p=>p.offset>0&&p.offset<60&&p.value===middle[0].value)&&
    direction*middle[0].value>Math.max(direction*points[0].value,direction*points.at(-1)!.value);
}
function canSplitCustomCurve(points:model.BendPoint[],type:number,style:model.BendStyle,whammy:boolean) {
  if(style!==model.BendStyle.Default||!hasWholeWrittenCurve(points))return false;
  try{checkCurve(whammy,{type,style,points});return true;}catch{return false;}
}

function cropWrittenCurve(points:model.BendPoint[],start:number,end:number):model.BendPoint[] {
  const valueAt=(offset:number)=>{
    const after=points.findIndex(p=>p.offset>=offset);
    const right=points[after]??points.at(-1)!;
    if(after<=0||right.offset===offset)return right.value;
    const left=points[after-1];
    return left.value+(right.value-left.value)*(offset-left.offset)/(right.offset-left.offset);
  };
  return [new model.BendPoint(0,valueAt(start)),
    ...points.filter(p=>p.offset>start&&p.offset<end).map(p=>new model.BendPoint((p.offset-start)*60/(end-start),p.value)),
    new model.BendPoint(60,valueAt(end))];
}
function refuseUnsplittable(beat:model.Beat,splitBends:Set<model.Note>,splitWhammy?:Set<model.Beat>) {
  const plainTiming=beat.graceType===model.GraceType.None&&beat.brushType===model.BrushType.None&&!beat.hasRasgueado&&!beat.isTremolo;
  if(beat.hasWhammyBar&&!splitWhammy?.has(beat)){
    const points=beat.whammyBarPoints!;
    const dip=beat.whammyBarType===model.WhammyType.Dip;
    const predive=beat.whammyBarType===model.WhammyType.Predive||beat.whammyBarType===model.WhammyType.PrediveDive;
    const origin=points[0]?.value,next=points[1]?.value,direction=next<origin?-1:1;
    const writtenCurve=beat.whammyBarType===model.WhammyType.Custom?canSplitCustomCurve(points,beat.whammyBarType,beat.whammyStyle,true):
      (dip||predive&&origin!==0||beat.whammyBarType===model.WhammyType.Dive&&origin===0&&next!==0)&&hasWrittenCurve(points,direction,dip);
    if(!splitWhammy||!writtenCurve||beat.whammyStyle!==model.BendStyle.Default||
      beat.isContinuedWhammy||beat.previousBeat?.hasWhammyBar||
      !plainTiming||beat.deadSlapped||beat.vibrato!==model.VibratoType.None||!beat.notes.length||
      beat.notes.some(note=>!curveKeepsWrittenTime(note)||note.hasBend))throw refusal('editor.cut_refusal_whammy');
  }
  for(const note of beat.notes){
    if(note.bendType!==model.BendType.None||note.bendPoints?.length||note.isContinuedBend||note.bendOrigin){
      const points=note.bendPoints;
      const release=note.bendType===model.BendType.BendRelease;
      // Trim to Fit calls without the clipboard's curve tracking and retains its recorded fallback.
      const prebend=splitWhammy&&note.isStringed&&(note.bendType===model.BendType.Prebend||
        note.bendType===model.BendType.PrebendBend||note.bendType===model.BendType.PrebendRelease);
      const writtenCurve=points&&(splitWhammy&&note.isStringed&&note.bendType===model.BendType.Custom?
        canSplitCustomCurve(points,note.bendType,note.bendStyle,false):
        (release||prebend||note.bendType===model.BendType.Bend)&&hasWrittenCurve(points,1,release)&&
        (prebend?points[0].value>0&&points[1].value>=0:points[0].value===0&&points[1].value>0));
      // Default curves use the whole written note. Other effects can change that time base.
      if(!splitBends.has(note)&&(!writtenCurve||note.bendStyle!==model.BendStyle.Default||
        note.bendOrigin||note.isContinuedBend||
        !plainTiming||!curveKeepsWrittenTime(note)))throw refusal('editor.cut_refusal_bend');
    }
  }
}
/** Written length of a detached piece, computed the way `rhythmTicks` does for a placed beat. */
function writtenTicks(piece:model.Beat) {
  if(piece.overrideDisplayDuration!==undefined)return piece.overrideDisplayDuration;
  const base=Math.trunc(3840/(piece.duration<0?1/-piece.duration:piece.duration));let ticks=base;for(let dot=1;dot<=piece.dots;dot++)ticks+=Math.trunc(base/2**dot);
  return piece.tupletNumerator>0&&piece.tupletDenominator>0?Math.trunc(ticks*piece.tupletDenominator/piece.tupletNumerator):ticks;
}
/** Plain, dotted and double-dotted values from whole notes to sixty-fourths. */
const written=[1,2,4,8,16,32,64].flatMap(duration=>{
  const base=3840/duration;
  return [base,base*1.5,base*1.75].map((ticks,dots)=>({duration,dots,ticks}));
}).sort((a,b)=>b.ticks-a.ticks);
/** The fewest written values that add up to `ticks` exactly, longest first, or null. */
function decompose(ticks:number,choices:typeof written,endings?:typeof written):Array<{duration:number;dots:number}>|null {
  if(!Number.isInteger(ticks)||ticks<=0)return null;
  const best=new Array<number>(ticks+1).fill(-1),count=new Array<number>(ticks+1).fill(Infinity);count[0]=0;
  for(let amount=1;amount<=ticks;amount++){
    const values=amount===ticks&&endings?endings:choices;
    for(let index=0;index<values.length;index++){
      const previous=amount-values[index].ticks;
      if(previous>=0&&count[previous]+1<count[amount]){count[amount]=count[previous]+1;best[amount]=index;}
    }
  }
  if(best[ticks]<0)return null;
  const end=endings?.[best[ticks]],result=[];
  for(let amount=ticks-(end?.ticks??0);amount>0;amount-=choices[best[amount]].ticks)result.push(choices[best[amount]]);
  result.sort((a,b)=>b.ticks-a.ticks);
  if(end)result.push(end);
  return result;
}
/** Exact written pieces for `ticks`; a tuplet beat keeps its ratio so its pieces stay inside the group. */
function pieces(beat:model.Beat,ticks:number,total:number,pulse:number,fixedTail:boolean,extraRests:boolean):model.Beat[] {
  const refuse=()=>refusal('editor.cut_refusal_length',{ticks,total});
  const tuplet=beat.tupletNumerator>0&&beat.tupletDenominator>0,nominal=tuplet?ticks*beat.tupletNumerator/beat.tupletDenominator:ticks;
  // Preserve the spelling of previously successful cuts when replaying them.
  const maxDots=pulse?Math.min(beat.dots,2):1;
  const lengthOf=(value:(typeof written)[number])=>tuplet?Math.trunc(value.ticks*beat.tupletDenominator/beat.tupletNumerator):value.ticks;
  let values:ReturnType<typeof decompose>;
  if(fixedTail){
    const lengths=written.map(value=>({...value,ticks:lengthOf(value)})),remainder=ticks%pulse;
    // Only the final fragment may end between attacks. Every earlier fragment ends on a pulse.
    values=decompose(ticks,lengths.filter(value=>value.ticks%pulse===0),
      remainder?lengths.filter(value=>value.ticks%pulse===remainder):undefined);
  }else{
    const choices=written.filter(value=>{
      if(value.dots>maxDots)return false;
      if(!pulse)return true;
      const length=lengthOf(value),marks=Math.log2(length/pulse);
      return marks===0||Number.isInteger(marks)&&marks>0&&marks<=model.TremoloPickingEffect.maxMarks&&
        writtenTremoloPulse(value.duration,marks,length)===pulse;
    });
    values=decompose(nominal,choices)??(!pulse?decompose(nominal,written):null);
  }
  let result:model.Beat[];
  if(values){
    result=values.map(value=>Object.assign(new model.Beat(),{duration:value.duration,dots:value.dots,isEmpty:false,...tuplet?{tupletNumerator:beat.tupletNumerator,tupletDenominator:beat.tupletDenominator}:{}}));
  }else if(extraRests){
    // The clipboard clone can use the same exact rest lengths as paste padding.
    try{result=restBeats(ticks);}catch{throw refuse();}
  }else throw pulse?refusal('editor.cut_refusal_tremolo'):refuse();
  if(result.length>MAX_PIECES_PER_SIDE)throw refusal('editor.cut_refusal_pieces',{ticks,total,max:MAX_PIECES_PER_SIDE});
  if(result.reduce((acc,piece)=>acc+writtenTicks(piece),0)!==ticks)throw refuse();
  return result;
}

function rasgueadoPieces({beat,start,length}:Straddle,edges:readonly MusicPoint[]) {
  const refuse=()=>refusal('editor.cut_refusal_rasgueado');
  const {staff,masterBar}=beat.voice.bar;
  if(staff.isPercussion||beat.isTremolo||beat.hasWhammyBar||beat.deadSlapped||beat.fade!==model.FadeType.None||
    beat.graceType!==model.GraceType.None||beat.previousBeat?.graceType===model.GraceType.BendGrace||
    beat.vibrato!==model.VibratoType.None||masterBar.tripletFeel!==model.TripletFeel.NoTripletFeel||
    beat.fermata||[...(masterBar.fermata?.keys()??[])].some(tick=>tick>=start&&tick<start+length)||
    beat.notes.some(note=>!note.isStringed||note.isDead||note.isTrill||note.hasBend||note.tieOrigin||note.slurOrigin||note.slurDestination||
      note.isSlurDestination||note.hammerPullDestination||note.slideTarget||note.vibrato!==model.VibratoType.None||!curveKeepsWrittenTime(note)))throw refuse();

  // Share the stroke order and weights used by alphaTab's pinned MIDI generator.
  const playback=midi.MidiFileGenerator as unknown as {
    _rasgueadoDirections:ReadonlyMap<model.Rasgueado,readonly model.BrushType[]>;
    _rasgueadoDurations:ReadonlyMap<model.Rasgueado,readonly number[]>;
  };
  const weights=playback._rasgueadoDurations.get(beat.rasgueado),directions=playback._rasgueadoDirections.get(beat.rasgueado);
  if(!weights?.length||directions?.length!==weights.length)throw refuse();
  const total=weights.reduce((sum,weight)=>sum+weight,0),boundaries=[0];
  const durations=weights.map(weight=>length*weight/total);
  for(const ticks of durations)boundaries.push(boundaries.at(-1)!+ticks);
  if(durations.some(ticks=>!Number.isInteger(ticks)||ticks<=0)||edges.some(point=>point.bar===beat.voice.bar.index&&
    point.tick>start&&point.tick<start+length&&!boundaries.includes(point.tick-start)))throw refuse();

  const rhythms=beat.hasTuplet?[beat]:[beat,...[3,5].map(ratio=>Object.assign(new model.Beat(),{tupletNumerator:ratio,tupletDenominator:ratio-1}))];
  for(const rhythm of rhythms){
    const brushes=new Map<number,{type:model.BrushType;duration:number}>(),sequence:model.Beat[]=[];
    try{
      for(const [index,ticks] of durations.entries()){
        // The brush spans one quarter of this stroke, as in the MIDI generator.
        brushes.set(sequence.length,{type:directions[index],duration:Math.floor(ticks/4)});
        sequence.push(...pieces(rhythm,ticks,length,0,false,false));
      }
      return {brushes,sequence};
    }catch{continue;}
  }
  throw refuse();
}

function brushAttacks(beat:model.Beat):Map<model.Note,number>|null {
  if(beat.brushType===model.BrushType.None||beat.hasRasgueado||beat.brushDuration<=0)return null;
  const notes=beat.notes.filter(note=>!note.isTieDestination&&note.string>0&&note.string<=beat.voice.bar.staff.tuning.length);
  const down=beat.brushType===model.BrushType.BrushDown||beat.brushType===model.BrushType.ArpeggioDown;
  const step=beat.brushDuration/(notes.length-1)|0;
  if(step<=0||notes.length<2)return null;
  notes.sort((a,b)=>down?a.string-b.string:b.string-a.string);
  const strings=[...new Set(notes.map(note=>note.string))];
  return new Map(notes.map(note=>[note,strings.indexOf(note.string)*step]));
}

type BrushAction='copy'|'cut'|'transpose';
function brushPieces({beat,start,length}:Straddle,attacks:ReadonlyMap<model.Note,number>,edges:readonly MusicPoint[],action:BrushAction) {
  const refuse=()=>refusal('editor.cut_refusal_brush');
  const {staff,masterBar}=beat.voice.bar;
  if(staff.isPercussion||beat.isTremolo||beat.hasWhammyBar||beat.deadSlapped||beat.fade!==model.FadeType.None||
    beat.graceType!==model.GraceType.None||beat.previousBeat?.graceType===model.GraceType.BendGrace||
    beat.vibrato!==model.VibratoType.None||masterBar.tripletFeel!==model.TripletFeel.NoTripletFeel||beat.fermata||
    [...(masterBar.fermata?.keys()??[])].some(tick=>tick>=start&&tick<start+length)||
    attacks.size!==beat.notes.length||new Set(attacks.values()).size!==attacks.size||
    beat.notes.some(note=>!curveKeepsWrittenTime(note)||note.isDead||note.isTrill||note.hasBend||note.tieOrigin||note.slurOrigin||
      note.slurDestination||note.isSlurDestination||note.hammerPullDestination||note.slideTarget||note.vibrato!==model.VibratoType.None))throw refuse();

  const [first,last]=edges,bar=beat.voice.bar.index;
  const from=first.bar===bar?Math.max(0,first.tick-start):0;
  const to=last.bar===bar?Math.min(length,last.tick-start):length;
  const writtenAttacks=new Map<model.Note,number>();
  for(const [note,offset] of attacks){
    if(offset>=length)throw refuse();
    // A copied sustain starts at the new entrance. An attack in a cut span
    // is removed, but its continuation can still resume after the cut.
    if(action==='copy'&&offset>=to)continue;
    let written=offset;
    if(action==='copy')written=Math.max(from,offset);
    if(action==='cut'&&offset>=from&&offset<to)written=from;
    writtenAttacks.set(note,written);
  }
  const boundaries=[...new Set([0,length,from,to,...writtenAttacks.values()])].sort((a,b)=>a-b);
  const rhythms=beat.hasTuplet?[beat]:[beat,...[3,5].map(ratio=>Object.assign(new model.Beat(),{tupletNumerator:ratio,tupletDenominator:ratio-1}))];
  for(const rhythm of rhythms){
    try{return {attacks:writtenAttacks,sequence:boundaries.slice(1).flatMap((end,index)=>pieces(rhythm,end-boundaries[index],length,0,false,false))};}
    catch{continue;}
  }
  throw refuse();
}

/**
 * Cut the beat at `tick` into tied pieces of exact written lengths, in place on a detached working copy.
 * The first piece is the original beat and keeps every beat property. Techniques on notes stay on it, except
 * that outgoing ties, slurs, slides and hammer or pull links leave from the final piece, where the sound ends.
 */
function splitBeat(found:Straddle,tick:number,ids:{beat:number;note:number;pieces:Set<number>;splitBends:Set<model.Note>;splitWhammy?:Set<model.Beat>;tails?:Map<model.Beat,model.Beat>;tremoloEdges?:MusicPoint[];rasgueadoEdges?:MusicPoint[];brush?:{edges:MusicPoint[];action:BrushAction};preserveStaccato:boolean;clipboardCopy:boolean;preserveDeadSlap:boolean}) {
  const {beat,start,length}=found,voice=beat.voice;refuseUnsplittable(beat,ids.splitBends,ids.splitWhammy);
  const rasgueado=ids.rasgueadoEdges&&beat.hasRasgueado&&beat.notes.length?rasgueadoPieces(found,ids.rasgueadoEdges):null;
  const tremolo=beat.notes.length&&ids.tremoloEdges&&beat.isTremolo?beat.tremoloPicking:undefined;
  const pulse=tremolo?tremoloPulse(beat,length):0;
  if(tremolo&&(!Number.isInteger(pulse)||pulse<=0||ids.tremoloEdges?.some(point=>point.bar===voice.bar.index&&
    point.tick>start&&point.tick<start+length&&(point.tick-start)%pulse!==0)))throw refusal('editor.cut_refusal_tremolo');
  const fixedTail=!!(tremolo&&fixedTremoloInterval(beat)&&length%pulse);
  const head=tick-start,tail=length-head;
  // A dead slap sounds once for a sixty-fourth. Its note carriers must stay on that attack.
  const deadSlap=ids.preserveDeadSlap&&beat.deadSlapped;
  if(deadSlap&&head<3840/model.Duration.SixtyFourth)throw refusal('editor.cut_refusal_dead');
  const straight=!beat.dots&&!beat.hasTuplet&&!beat.isFullBarRest&&beat.duration>=model.Duration.Whole&&
    beat.overrideDisplayDuration===undefined&&voice.bar.masterBar.tripletFeel===model.TripletFeel.NoTripletFeel&&
    !beat.isTremolo;
  const triplets=straight&&beat.duration<=model.Duration.ThirtySecond&&(head*3===length||tail*3===length);
  const quintuplets=straight&&beat.duration<=model.Duration.Sixteenth&&length%5===0&&head%(length/5)===0;
  // A straight note split on the grid can be written as a group with the same total length.
  const rhythm=triplets||quintuplets?Object.assign(new model.Beat(),{
    tupletNumerator:triplets?3:5,tupletDenominator:triplets?2:4,
  }):beat;
  // Only use written pieces whose marks can keep the same picking pulse.
  const release=ids.preserveStaccato&&beat.notes.some(note=>note.isStaccato)?staccatoRelease(beat,length):null;
  const splits=release===null||release===head?[head]:[Math.min(head,release),Math.max(head,release)];
  const boundaries=[0,...splits,length];
  const extraRests=ids.clipboardCopy&&beat.isRest&&!rhythm.hasTuplet&&voice.bar.masterBar.tripletFeel===model.TripletFeel.NoTripletFeel;
  const attacks=ids.brush?brushAttacks(beat):null;
  const lastAttack=attacks?Math.max(...attacks.values()):0;
  const selectionStart=ids.brush?.edges[0];
  // Refingering the transposed head can change the string order of an intact brush.
  const transposeHead=attacks&&ids.brush?.action==='transpose'&&selectionStart&&
    (voice.bar.index>selectionStart.bar||voice.bar.index===selectionStart.bar&&start>=selectionStart.tick);
  const ordinary=transposeHead||lastAttack>=head?null:rasgueado?.sequence??boundaries.slice(1).flatMap((end,index)=>pieces(rhythm,end-boundaries[index],length,pulse,fixedTail,extraRests));
  const brush=ids.brush&&attacks&&(!ordinary||lastAttack>=writtenTicks(ordinary[0]))?brushPieces(found,attacks,ids.brush.edges,ids.brush.action):null;
  const sequence=brush?.sequence??ordinary!;
  const elapsed=[0];for(const piece of sequence)elapsed.push(elapsed.at(-1)!+writtenTicks(piece));
  if(beat.notes.some(note=>note.isTrill&&!canSplitTrill(note,elapsed)))throw refusal('editor.cut_refusal_trill');
  if(beat.notes.some(note=>note.isDead&&!deadNoteKeepsAttack(note,writtenTicks(sequence[0]))))throw refusal('editor.cut_refusal_dead');
  const first=sequence[0];beat.duration=first.duration;beat.dots=first.dots;beat.tupletNumerator=first.tupletNumerator;beat.tupletDenominator=first.tupletDenominator;
  beat.overrideDisplayDuration=first.overrideDisplayDuration;
  if(!beat.tupletNumerator||beat.tupletNumerator<=0){beat.tupletNumerator=-1;beat.tupletDenominator=-1;}
  const chain:model.Beat[]=[beat];
  for(const piece of sequence.slice(1)){
    const next=new model.Beat();next.id=++ids.beat;next.duration=piece.duration;next.dots=piece.dots;next.tupletNumerator=piece.tupletNumerator;next.tupletDenominator=piece.tupletDenominator;next.isEmpty=false;for(const key of beatFields)Object.assign(next,{[key]:beat[key]});if(beat.tremoloPicking)next.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),beat.tremoloPicking);
    next.overrideDisplayDuration=piece.overrideDisplayDuration;
    chain.push(next);ids.tails?.set(next,ids.tails.get(beat)??beat);
  }
  if(rasgueado){
    beat.rasgueado=model.Rasgueado.None;
    for(const [index,brush] of rasgueado.brushes){
      chain[index].brushType=brush.type;
      chain[index].brushDuration=brush.type===model.BrushType.None?0:brush.duration;
    }
  }
  const origins=brush?[...brush.attacks.keys()]:beat.notes;
  if(brush){
    beat.brushType=model.BrushType.None;beat.brushDuration=0;
    for(const origin of [...beat.notes]){
      const offset=brush.attacks.get(origin);
      if(offset===0)continue;
      beat.removeNote(origin);
      if(offset!==undefined)chain[elapsed.indexOf(offset)].addNote(origin);
    }
    beat.notes.forEach((note,index)=>note.index=index);
  }
  if(tremolo)for(const piece of chain){
    const length=writtenTicks(piece),marks=Math.log2(length/pulse);
    const keepFixed=fixedTail&&marks!==0&&(!Number.isInteger(marks)||marks<1||marks>model.TremoloPickingEffect.maxMarks||
      writtenTremoloPulse(piece.duration,marks,length)!==pulse);
    piece.tremoloPicking=marks?Object.assign(new model.TremoloPickingEffect(),{marks:keepFixed?tremolo.marks:marks,style:tremolo.style}):undefined;
    if(keepFixed)setFixedTremoloInterval(piece,pulse);
  }
  const curve=(points:model.BendPoint[],index:number)=>cropWrittenCurve(points,elapsed[index]*60/length,elapsed[index+1]*60/length);
  if(beat.hasWhammyBar){
    const points=beat.whammyBarPoints!,custom=beat.whammyBarType===model.WhammyType.Custom;
    for(const [index,piece] of chain.entries()){
      const cropped=curve(points,index);
      piece.whammyBarPoints=null;piece.minWhammyPoint=null;piece.maxWhammyPoint=null;
      const from=cropped[0].value,to=cropped.at(-1)!.value;
      piece.whammyBarType=custom&&cropped.length>2?model.WhammyType.Custom:cropped.length>2?model.WhammyType.Dip:from===to?model.WhammyType.Hold:
        from===0?model.WhammyType.Dive:model.WhammyType.PrediveDive;
      for(const point of cropped)piece.addWhammyBarPoint(point);
      ids.splitWhammy!.add(piece);
    }
  }
  const last=chain[chain.length-1];
  for(const origin of origins){
    if(origin.isDead||deadSlap)continue;
    const stop=origin.isStaccato?release:null;
    if(stop!==null)origin.isStaccato=false;
    const bend=origin.bendPoints,notes=[origin];
    const outgoing={tie:origin.tieDestination,slur:origin.slurDestination,slide:origin.slideTarget,slideOut:origin.slideOutType,hammer:origin.hammerPullDestination,hammerOrigin:origin.isHammerPullOrigin};
    let previous=origin;
    const attackIndex=brush?chain.indexOf(origin.beat):0;
    for(const [offset,piece] of chain.slice(attackIndex+1).entries()){
      const index=attackIndex+offset;
      if(stop!==null&&elapsed[index+1]>=stop)break;
      const note=new model.Note();note.id=++ids.note;for(const key of noteFields)Object.assign(note,{[key]:origin[key]});
      piece.addNote(note);ids.pieces.add(note.id);notes.push(note);
      if(origin.isTrill){
        const pulse=gpTrillPulseTicks(origin.trillSpeed);
        note.trillSpeed=origin.trillSpeed;note.trillValue=origin.trillValue;
        if(elapsed[index+1]%(pulse*2)===pulse){
          note.fret=origin.trillFret;note.trillValue=origin.fret+origin.stringTuning;
          note.accidentalMode=model.NoteAccidentalMode.Default;
        }
        continue;
      }
      if(tremolo)continue;
      if(rasgueado?.brushes.has(index+1)){
        note.accentuated=origin.accentuated;
        previous=note;
        continue;
      }
      // Per-note audio (length, start shift, velocity) lives in a side table keyed by note. A piece starting a copied tail keeps
      // the length and velocity; the start shift belongs to the original attack. Pieces still tied on get theirs cleared on copy.
      const audio=getNoteAudio(origin);if(audio)setNoteAudio(note,{length:audio.length,offset:0,velocity:audio.velocity});
      note.tieOrigin=previous;previous.tieDestination=note;note.isTieDestination=true;previous=note;
    }
    if(bend?.length){
      const custom=origin.bendType===model.BendType.Custom;
      for(const [index,note] of notes.entries()){
        const cropped=curve(bend,index);
        note.bendPoints=null;note.maxBendPoint=null;
        const from=cropped[0].value,to=cropped.at(-1)!.value;
        note.bendType=custom&&cropped.length>2?model.BendType.Custom:cropped.length>2?model.BendType.BendRelease:from===to?model.BendType.Prebend:
          from>to?model.BendType.PrebendRelease:from===0?model.BendType.Bend:model.BendType.PrebendBend;
        // GPIF and alphaTab represent a sharp bend turn with two identical middle points.
        if(note.bendType===model.BendType.BendRelease&&cropped.length===3){
          const point=cropped[1];cropped.splice(1,0,new model.BendPoint(point.offset,point.value));
        }
        for(const point of cropped)note.addBendPoint(point);
        ids.splitBends.add(note);
      }
    }
    if(previous!==origin){
      const tail=previous;
      // The original outgoing tie now leaves from the tail; the chain tie from the origin was installed above.
      if(outgoing.tie){tail.tieDestination=outgoing.tie;outgoing.tie.tieOrigin=tail;}
      if(outgoing.slur){origin.slurDestination=null;tail.slurDestination=outgoing.slur;outgoing.slur.slurOrigin=tail;}
      if(outgoing.slide||outgoing.slideOut!==model.SlideOutType.None){origin.slideTarget=null;origin.slideOutType=model.SlideOutType.None;tail.slideOutType=outgoing.slideOut;if(outgoing.slide){tail.slideTarget=outgoing.slide;outgoing.slide.slideOrigin=tail;}}
      if(outgoing.hammer||outgoing.hammerOrigin){origin.hammerPullDestination=null;origin.isHammerPullOrigin=false;tail.isHammerPullOrigin=outgoing.hammerOrigin;if(outgoing.hammer){tail.hammerPullDestination=outgoing.hammer;outgoing.hammer.hammerPullOrigin=tail;}}
    }
  }
  const index=voice.beats.indexOf(beat),following=beat.nextBeat;
  voice.beats.splice(index,1,...chain);
  voice.beats.forEach((item,position)=>{item.index=position;item.voice=voice;});
  chain.forEach((item,position)=>{item.previousBeat=position===0?beat.previousBeat:chain[position-1];item.nextBeat=position===chain.length-1?following:chain[position+1];});
  if(following)following.previousBeat=last;
}

/** A copy of the score that can be changed without touching the original: notes, links and the interchange source are carried over. */
export function detachedCopy(score:model.Score):model.Score {
  const work=scoreFromJson(model.JsonConverter.scoreToJson(score),new Settings());restoreNoteLinks(work,captureNoteLinks(score));copyGpInterchangeSource(score,work);return work;
}

/**
 * A detached copy of `score` whose beats are cut at both range edges, so the copied phrase holds exactly the
 * selected time. Returns `score` itself when no lane has a beat that an edge falls inside.
 */
export function subdivideRange(score:model.Score,range:BeatRange):{score:model.Score;pieces:Set<number>} {
  if(!rangeCutsBeat(score,range))return {score,pieces:new Set()};
  const work=detachedCopy(score);
  return {score:work,pieces:splitRangeEdges(work,range,false,undefined,new Set(),true,true,{clipboardCopy:true})};
}

/**
 * Cuts, in place, every beat that a range edge falls strictly inside, into tied pieces of exact written length.
 * `soundingOnly` leaves rests alone (a rest cut in two sounds the same as one rest). Returns the ids of the notes it made.
 * Throws, before touching that beat, when it cannot be cut exactly.
 */
export function splitRangeEdges(score:model.Score,range:BeatRange,soundingOnly:boolean,tails?:Map<model.Beat,model.Beat>,splitWhammy?:Set<model.Beat>,preserveTremolo=false,preserveStaccato=false,{clipboardCopy=false,preserveDeadSlap=clipboardCopy,preserveRasgueado=clipboardCopy,preserveBrush=clipboardCopy}:{clipboardCopy?:boolean;preserveDeadSlap?:boolean;preserveRasgueado?:boolean;preserveBrush?:boolean|'transpose'}={}):Set<number> {
  const points=cutPoints(range),action:BrushAction=preserveBrush==='transpose'?'transpose':clipboardCopy?'copy':'cut';
  const ids={beat:0,note:0,pieces:new Set<number>(),splitBends:new Set<model.Note>(),splitWhammy,tails,tremoloEdges:preserveTremolo?points:undefined,
    rasgueadoEdges:preserveRasgueado?points:undefined,brush:preserveBrush?{edges:points,action}:undefined,preserveStaccato,clipboardCopy,preserveDeadSlap};
  for(const track of score.tracks)for(const staff of track.staves)for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats){ids.beat=Math.max(ids.beat,beat.id);for(const note of beat.notes)ids.note=Math.max(ids.note,note.id);}
  for(const lane of range.lanes)for(const point of points){
    const voice=score.tracks[lane.track].staves[lane.staff].bars[point.bar].voices[lane.voice],found=beatAtInteriorTick(voice,point.tick);
    if(found&&(!soundingOnly||found.beat.notes.length||preserveDeadSlap&&found.beat.deadSlapped))splitBeat(found,point.tick,ids);
  }
  return ids.pieces;
}
