import { midi,model } from '@coderline/alphatab';
import '../tremolo-guard';

/**
 * Key switches for EuroBass 3 (Kontakt), written into an exported MIDI file.
 *
 * What the instrument needs, as measured on EuroBass 3 on 2026-12-27 (docs/validation/2026-12-27-midi-key-switches.md):
 * - its keys lie one octave above the sounding pitch;
 * - a key switch works only while it is held, and must stand before the note it is for;
 * - a slide is two notes: the slide key goes down after the first note and is let go after the second, and the pitch starts to move at the
 *   second note-on, so that note stands early by the time the slide takes;
 * - a key that overlaps itself cuts its second note.
 */
export const KEY_SWITCH_LAYOUTS=['eurobass','djinnbass'] as const;
export type KeySwitchLayout=typeof KEY_SWITCH_LAYOUTS[number];
type Technique='up'|'down'|'dead'|'slap'|'deadSlap'|'pop'|'deadPop'|'harmonic'|'legato'|'tap'|'mute'|'muteUp'|'muteDown';
type Layout={/** By string, the lowest first. */strings:readonly number[];slide:number}&Record<Technique,number>;
const COMMON={pop:6,deadPop:7,harmonic:8,legato:9,tap:10,slide:11,mute:17,muteUp:18,muteDown:19};
export const KEY_SWITCHES:Record<KeySwitchLayout,Layout>={
  /** The keys a freshly loaded EuroBass 3 has. */
  eurobass:{...COMMON,strings:[127,126,125,124,123],up:1,down:2,dead:3,slap:4,deadSlap:5},
  /** EuroBass 3 with its keys set as in DjinnBass projects. */
  djinnbass:{...COMMON,strings:[5,4,3,2,1],up:14,down:15,dead:12,slap:16,deadSlap:20},
};
const OCTAVE=12,KEY_VELOCITY=100;
// Times in milliseconds.
const LEAD=4,SLIDE_KEY_DELAY=10,SLIDE_KEY_HOLD=6,GAP=2,CHORD_WINDOW=8,MIN_BEFORE_SLIDE=40,SLIDE_IN_DELAY=8,LEGATO_REACH=300,HOLD_REACH=2000;
/** How long EuroBass slides over so many frets, for the velocities `SLIDE_VELOCITY` leaves. */
const SLIDE_TIMES:ReadonlyArray<readonly [frets:number,ms:number]>=[[1,55],[2,80],[5,130],[7,150],[12,210]];
/** A softer second note slides much more slowly, and a very soft one can stop on the way. */
const SLIDE_VELOCITY=64;
/** How far a slide in from nowhere or out to nowhere goes: alphaTab's own distance, which playback uses. */
const OPEN_SLIDE_SEMITONES=3;

/** A bass by its strings: four to six of them, the highest no higher than E3. Its program and name do not matter. */
export function isBassTrack(track:model.Track):boolean {
  return track.staves.length>0&&track.staves.every(staff=>!staff.isPercussion&&staff.isStringed&&staff.tuning.length>=4&&staff.tuning.length<=6&&Math.max(...staff.tuning)<=52);
}

/** The note an attack was generated for, and which attack of that note it is (a trill, ornament or tremolo makes several). */
export type AttackSource={note:model.Note;nth:number;/** The target of a legato slide, which is not attacked in an ordinary export. */slideTarget:boolean};
/**
 * Makes the generator play the tracks for a sampled bass: a legato slide's target is attacked, slides write no pitch bend, and a palm mute keeps
 * its written length. `begin` is told which note the attacks that follow belong to, and gets null when that note is done.
 */
export function playForKeySwitches(generator:midi.MidiFileGenerator,tracks:ReadonlySet<number>,begin:(note:model.Note|null,slideTarget:boolean)=>void) {
  type Duration={noteOnly:number;untilTieOrSlideEnd:number;letRingEnd:number};
  const hooked=generator as unknown as {_generateNote(note:model.Note,...rest:unknown[]):void;_getNoteDuration(note:model.Note,...rest:unknown[]):Duration};
  const generate=hooked._generateNote.bind(generator),duration=hooked._getNoteDuration.bind(generator);
  const applies=(note:model.Note)=>tracks.has(note.beat.voice.bar.staff.track.index);
  hooked._getNoteDuration=(note,...rest)=>{
    if(!applies(note))return duration(note,...rest);
    const {slideOutType,isPalmMute,isLetRing}=note;
    note.slideOutType=model.SlideOutType.None;
    if(isPalmMute&&!note.isDead){note.isPalmMute=false;note.isLetRing=false;}
    try{return duration(note,...rest);}finally{Object.assign(note,{slideOutType,isPalmMute,isLetRing});}
  };
  hooked._generateNote=(note,...rest)=>{
    if(!applies(note)){generate(note,...rest);return;}
    const {slideInType,slideOutType,slideOrigin}=note,originType=slideOrigin?.slideOutType;
    note.slideInType=model.SlideInType.None;note.slideOutType=model.SlideOutType.None;
    if(slideOrigin)slideOrigin.slideOutType=model.SlideOutType.None;
    begin(note,originType===model.SlideOutType.Legato);
    try{generate(note,...rest);}finally{
      begin(null,false);Object.assign(note,{slideInType,slideOutType});
      if(slideOrigin)slideOrigin.slideOutType=originType!;
    }
  };
}

/** A note of the exported file at its final ticks and sounding key. `source` is missing for a slap of all dead strings. */
export interface PlayedNote { on:number;off:number;key:number;velocity:number;source?:AttackSource }
export interface KeyEvent { tick:number;on:boolean;key:number;velocity:number }
type Stroke={on:number;off:number;key:number;velocity:number;/** 1 is the lowest; 0 is unknown. */string:number;technique:Technique|null;slideFrom?:Stroke};
type Span={key:number;from:number;to:number};

function techniqueOf(note:model.Note,nth:number):Technique|null {
  const {beat}=note,up=beat.pickStroke===model.PickStroke.Up,down=beat.pickStroke===model.PickStroke.Down;
  if(note.isDead)return beat.slap?'deadSlap':beat.pop?'deadPop':'dead';
  if(nth>0&&(note.isTrill||note.ornament!==model.NoteOrnament.None))return 'legato';
  if(beat.slap)return 'slap';
  if(beat.pop)return 'pop';
  if(note.isPalmMute)return up?'muteUp':down?'muteDown':'mute';
  if(note.harmonicType===model.HarmonicType.Natural)return 'harmonic';
  if(beat.tap||note.isLeftHandTapped)return 'tap';
  return up?'up':down?'down':null;
}
/** The note whose attack sounds for this one: the first of its ties. */
function attacked(note:model.Note):model.Note { let first=note;while(first.isTieDestination&&first.tieOrigin)first=first.tieOrigin;return first; }
function slideTime(frets:number):number {
  const distance=Math.abs(frets),next=SLIDE_TIMES.findIndex(([n])=>n>=distance);
  if(next<0)return SLIDE_TIMES.at(-1)![1];
  if(next===0)return SLIDE_TIMES[0][1];
  const [a,x]=SLIDE_TIMES[next-1],[b,y]=SLIDE_TIMES[next];
  return x+(y-x)*(distance-a)/(b-a);
}

/** The notes and key switches of one bass track, in the order they must be written. `ticks` turns milliseconds at a tick into ticks. */
export function keySwitchEvents(notes:readonly PlayedNote[],layout:KeySwitchLayout,ticks:(ms:number,tick:number)=>number,end:number):KeyEvent[] {
  const keys=KEY_SWITCHES[layout],span=(ms:number,tick:number)=>Math.max(1,Math.round(ticks(ms,tick)));
  const strokes=strokesOf([...notes].sort((a,b)=>a.on-b.on||a.key-b.key),span);
  endStrokes(strokes,span);

  const chords:Stroke[][]=[];
  for(const stroke of strokes){
    const chord=chords.at(-1);
    if(chord&&stroke.on-chord[0].on<span(CHORD_WINDOW,chord[0].on)&&!chord.some(other=>other.string===stroke.string&&other.string>0||other===stroke.slideFrom)){
      if(!chord.some(other=>other.key===stroke.key))chord.push(stroke);
    }else chords.push([stroke]);
  }
  // A string key holds for every note that starts under it, so the notes of a chord start a few ticks apart, each with its own.
  for(const chord of chords)if(chord.length>1){const start=chord[0].on;chord.forEach((stroke,index)=>{stroke.on=start+4*index+1;stroke.off=Math.max(stroke.off,stroke.on+1);});}

  const starts=chords.map((chord,index)=>Math.max(index?chords[index-1].at(-1)!.on+1:0,chord[0].on-(chord.length>1?1:0)-span(LEAD,chord[0].on)));
  const strings:Span[]=[],techniques:Span[]=[];
  let heldString:Span|null=null,heldTechnique:Span|null=null;
  const hold=(held:Span|null,list:Span[],key:number|undefined,index:number,last:Stroke):Span|null=>{
    if(key===undefined)return null;
    const from=starts[index],off=Math.max(...chords[index].map(stroke=>stroke.off)),to=Math.max(last.on+1,Math.min(off,(starts[index+1]??Infinity)-1));
    // The key stays down while the notes that follow want the same one.
    if(held&&held.key===key&&from-held.to<span(HOLD_REACH,held.to)){held.to=to;return held;}
    const next={key,from,to};list.push(next);return next;
  };
  chords.forEach((chord,index)=>{
    const last=chord.at(-1)!,technique=chord[0].technique;
    heldTechnique=hold(heldTechnique,techniques,technique?keys[technique]:undefined,index,last);
    if(chord.length===1)heldString=hold(heldString,strings,keys.strings[chord[0].string-1],index,last);
    else{
      heldString=null;
      for(const stroke of chord){const key=keys.strings[stroke.string-1];if(key!==undefined)strings.push({key,from:stroke.on-1,to:stroke.on+1});}
    }
  });

  const slides:(Span&{reached:number})[]=[];
  const played=new Set(chords.flat());
  for(const stroke of played){
    const origin=stroke.slideFrom;if(!origin||!played.has(origin)||stroke.on<=origin.on)continue;
    const from=origin.on+Math.max(1,Math.min(span(SLIDE_KEY_DELAY,origin.on),Math.floor((stroke.on-origin.on)/4))),previous=slides.at(-1);
    const next={key:keys.slide,from,to:stroke.on+span(SLIDE_KEY_HOLD,stroke.on),reached:stroke.on};
    if(previous&&from<=previous.to){
      // Let go between two slides in a row; slides that run together share the key.
      if(from>previous.reached+1)previous.to=from-1;
      else{previous.to=Math.max(previous.to,next.to);previous.reached=Math.max(previous.reached,next.reached);continue;}
    }
    slides.push(next);
  }

  // At one tick: let go, then key switches, then notes, then the slide key, which must follow the note it starts from.
  const events:(KeyEvent&{order:number})[]=[];
  const press=(key:number,from:number,to:number,velocity:number,order:number)=>{
    const start=Math.max(0,Math.min(from,end-1)),stop=Math.max(start+1,Math.min(to,end));
    events.push({tick:start,on:true,key,velocity,order},{tick:stop,on:false,key,velocity:0,order:0});
  };
  for(const {key,from,to} of [...strings,...techniques])press(key,from,to,KEY_VELOCITY,1);
  for(const stroke of played)press(stroke.key,stroke.on,stroke.off,stroke.velocity,2);
  for(const {key,from,to} of slides)press(key,from,to,KEY_VELOCITY,3);
  return events.sort((a,b)=>a.tick-b.tick||a.order-b.order).map(({order:_,...event})=>event);
}

/** Every note as the instrument has to play it: slides as pairs of notes, hammered notes marked, keys an octave up. */
function strokesOf(notes:readonly PlayedNote[],span:(ms:number,tick:number)=>number):Stroke[] {
  const strokes:Stroke[]=[],latest=new Map<number,{note:model.Note;stroke:Stroke}>();
  for(const {on,off,key,velocity,source} of notes){
    if(!source){strokes.push({on,off,key:key+OCTAVE,velocity,string:0,technique:'deadSlap'});continue;}
    const {note,nth}=source,string=note.isStringed?note.string:0;
    // A natural harmonic is played where it is fingered, which is not where it sounds.
    const played=key+(note.harmonicType===model.HarmonicType.Natural?note.calculateRealValue(true,false)-note.calculateRealValue(true,true):0)+OCTAVE;
    const stroke:Stroke={on,off,key:played,velocity,string,technique:techniqueOf(note,nth)};
    const before=latest.get(string),first=nth===0;
    // The note before it on the string, if it was played: the start of an exported range has none.
    const reaches=(origin:model.Note|null)=>first&&origin&&before&&before.note===attacked(origin)&&before.stroke.on<on?before.stroke:null;
    const slid=reaches(note.slideOrigin),frets=slid?stroke.key-slid.key:0,slideType=note.slideOrigin?.slideOutType;
    if(slid&&frets&&!note.isDead&&(slideType===model.SlideOutType.Legato||slideType===model.SlideOutType.Shift)){
      const room=on-slid.on,early=Math.max(slid.on+Math.max(1,Math.min(span(MIN_BEFORE_SLIDE,slid.on),Math.floor(room/2))),on-span(slideTime(frets),on));
      if(slideType===model.SlideOutType.Legato)Object.assign(stroke,{on:Math.min(on,early),velocity:Math.max(velocity,SLIDE_VELOCITY),technique:null,slideFrom:slid});
      // A shift slide arrives, then its target is picked.
      else if(early<on-1)strokes.push({on:early,off:on-1,key:stroke.key,velocity:Math.max(velocity,SLIDE_VELOCITY),string,technique:null,slideFrom:slid});
    }else if(first&&note.slideInType!==model.SlideInType.None&&!note.isDead){
      const from=note.slideInType===model.SlideInType.IntoFromAbove?OPEN_SLIDE_SEMITONES:-Math.min(OPEN_SLIDE_SEMITONES,note.fret),delay=span(SLIDE_IN_DELAY,on);
      if(from&&off-on>2*delay){
        const start:Stroke={...stroke,off:on+delay,key:stroke.key+from};strokes.push(start);
        Object.assign(stroke,{on:on+delay,velocity:Math.max(velocity,SLIDE_VELOCITY),technique:null,slideFrom:start});
      }
    }else if(stroke.technique===null||stroke.technique==='up'||stroke.technique==='down'){
      if(reaches(note.hammerPullOrigin))stroke.technique='legato';
    }
    strokes.push(stroke);latest.set(string,{note,stroke});
    if(first&&!note.isDead&&(note.slideOutType===model.SlideOutType.OutDown||note.slideOutType===model.SlideOutType.OutUp)){
      const to=note.slideOutType===model.SlideOutType.OutUp?OPEN_SLIDE_SEMITONES:-Math.min(OPEN_SLIDE_SEMITONES,note.fret);
      const start=Math.max(stroke.on+Math.max(1,Math.min(span(MIN_BEFORE_SLIDE,stroke.on),Math.floor((off-stroke.on)/2))),off-span(slideTime(to),off));
      if(to&&start<off)strokes.push({on:start,off,key:stroke.key+to,velocity:Math.max(velocity,SLIDE_VELOCITY),string,technique:null,slideFrom:stroke});
    }
  }
  return strokes.sort((a,b)=>a.on-b.on||a.key-b.key);
}

/** Ends each note where the next on its string begins (a joined one, exactly there), and before its own key sounds again on another string. */
function endStrokes(strokes:Stroke[],span:(ms:number,tick:number)=>number) {
  const onString=new Map<number,Stroke>(),onKey=new Map<number,Stroke>();
  for(let index=strokes.length-1;index>=0;index--){
    const stroke=strokes[index],next=stroke.string>0?onString.get(stroke.string):undefined,again=onKey.get(stroke.key);
    const joined=next&&(next.slideFrom===stroke||next.technique==='legato'&&next.on-stroke.off<span(LEGATO_REACH,stroke.off));
    if(joined)stroke.off=next.on;
    else if(next&&next.on>stroke.on)stroke.off=Math.min(stroke.off,next.on-span(GAP,next.on));
    if(again&&again.on>stroke.on&&!(joined&&again===next))stroke.off=Math.min(stroke.off,again.on-span(GAP,again.on));
    stroke.off=Math.max(stroke.off,stroke.on+1);
    onString.set(stroke.string,stroke);onKey.set(stroke.key,stroke);
  }
}
