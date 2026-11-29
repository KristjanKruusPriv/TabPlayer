import { model } from '@coderline/alphatab';
import { getMessage,getResolvedLanguage } from '../i18n';
import type { MessageKey } from '../i18n/types';
import { detachNote } from './links';
import { beatAtInteriorTick,rhythmTicks } from './common';
import { detachedCopy,rangeCutsBrush,rangeCutsRasgueado,rangeCutsSoundingBeat,rangeCutsStaccato,rangeCutsTremolo,splitRangeEdges } from './clipboard-subdivide';
import { deleteLyricTokens,insertLyricGap,tokenizeLyrics } from './lyrics';
import { getLyricsSource,copyLyricsSources,setLyricsSource } from './lyrics-source';
import { getNoteAudio } from './note-audio';
import { resolveSelectionBeats,resolveSelectionNotes,validateMusicSelection } from './range-selection';
import type { BeatRange,MusicSelection,RangeCommand,VoiceAddress } from './range-types';

/** A refusal worded in the interface language. */
export const cutRefusal=(key:MessageKey)=>new Error(getMessage(getResolvedLanguage(),key));

const sameLane=(a:VoiceAddress,b:VoiceAddress)=>a.track===b.track&&a.staff===b.staff&&a.voice===b.voice;
/** The lane the player shaped a range on: the one named, if the range has it, otherwise its first. Every other lane is erased by attack, as an erase always did. */
export function anchorLane(range:BeatRange,anchor?:VoiceAddress):VoiceAddress {return (anchor&&range.lanes.find(lane=>sameLane(lane,anchor)))||range.lanes[0];}

/** A beat that takes a syllable of a lyric line, with where it sits in its bar. */
interface SyllableBeat {beat:model.Beat;bar:number;start:number;end:number}
/** The beats that take a syllable of a lyric line starting at `startBar`, in order: every beat with notes in the track's first staff and voice from that bar on, tied or not. */
function syllableBeats(track:model.Track,startBar:number):SyllableBeat[] {
  const result:SyllableBeat[]=[];
  track.staves[0].bars.slice(startBar).forEach((bar,offset)=>{
    let tick=0;
    for(const beat of bar.voices[0]?.beats??[]){const start=tick;tick+=rhythmTicks(beat);if(!beat.isEmpty&&!beat.isRest)result.push({beat,bar:startBar+offset,start,end:tick});}
  });
  return result;
}

/**
 * How many pieces each note of a lyric line has after a cut: the original beat that kept its attack plus the tied pieces the split made, or only the pieces left of a note whose
 * attack was cut, or none. A piece belongs to the beat before the cut whose time it lies in.
 */
export function lyricPieceCounts(before:SyllableBeat[],after:SyllableBeat[]):number[] {
  const own=new Map(before.map((item,index)=>[item.beat,index])),counts=before.map(()=>0);
  let search=0;
  for(const item of after) {
    let origin=own.get(item.beat);
    if(origin===undefined){
      while(search<before.length-1&&(before[search].bar<item.bar||before[search].bar===item.bar&&before[search].end<=item.start))search++;
      const candidate=before[search];
      origin=candidate&&candidate.bar===item.bar&&candidate.start<=item.start&&item.start<candidate.end?search:-1;
    }
    if(origin>=0)counts[origin]++;
  }
  return counts;
}

function prepareLyricsForSplitting(track:model.Track):()=>number {
  const source=getLyricsSource(track);
  const lines=(source?.value.lines??[]).map((line,index)=>({line,index})).filter(item=>item.line.text.length>0);
  if(!source||!lines.length)return ()=>0;
  const before=lines.map(({line})=>syllableBeats(track,line.startBar));
  return ()=>{
    // Each lyric line hands one syllable to each note-bearing beat in turn from its own start bar, so every tied piece the cut adds (a head or a tail written as several tied beats) would push each later
    // syllable on by a beat, and a note cut away whole would pull them back. The rule: a note's syllable stays on the piece that keeps its attack, or on the first piece left of it when the attack was cut;
    // every other piece of that note gets a blank token written into the line, in the same edit; a note with no piece left loses its syllable (the token is taken out of the line, where a plain erase of a whole
    // beat would move it onto a later note and every syllable after it one note earlier). Hidden lines get the same, for when they are shown.
    const next=source.value.lines.map(line=>({...line}));let changed=false,lost=0;
    lines.forEach(({line,index},order)=>{
      const counts=lyricPieceCounts(before[order],syllableBeats(track,line.startBar)),words=tokenizeLyrics(line.text),tokenCount=words.length;
      const removed=counts.flatMap((count,note)=>count===0&&note<tokenCount?[note]:[]);
      let text=deleteLyricTokens(line.text,removed);
      lost+=removed.filter(note=>words[note]!=='').length;
      if(text===null)throw cutRefusal('editor.cut_refusal_lyrics');
      // Blanks go after the note's token, before the next one: from the last note back, so earlier indices stay as counted.
      for(let note=counts.length-1;note>=0;note--) {
        for(let extra=1;extra<counts[note];extra++) {
          const gapped=insertLyricGap(text,note+1-removed.filter(gone=>gone<note+1).length);
          if(gapped===null)throw cutRefusal('editor.cut_refusal_lyrics');
          text=gapped;
        }
      }
      if(text!==line.text){next[index].text=text;changed=true;}
    });
    if(changed)setLyricsSource(track,{visible:source.value.visible,lines:next},source.managed);
    return lost;
  };
}

function perform(score:model.Score,selection:Extract<MusicSelection,{kind:'range'}>,splitAllVoices:boolean,preserveTremolo:boolean,preserveStaccato:boolean,preserveDeadSlap:boolean,preserveRasgueado:boolean,preserveBrush:boolean):number {
  const {range}=selection,lanes=splitAllVoices?range.lanes:range.lanes.slice(0,1);
  const finishLyrics=lanes.filter(lane=>lane.staff===0&&lane.voice===0).map(lane=>prepareLyricsForSplitting(score.tracks[lane.track]));
  const splitWhammy=new Set<model.Beat>();
  splitRangeEdges(score,{...range,lanes},true,undefined,splitWhammy,preserveTremolo,preserveStaccato,{preserveDeadSlap,preserveRasgueado,preserveBrush});
  for(const note of resolveSelectionNotes(score,selection)){
    const beat=note.beat;detachNote(note);beat.removeNote(note);beat.notes.forEach((member,index)=>member.index=index);beat.isEmpty=false;
    if(preserveTremolo&&beat.isRest)beat.tremoloPicking=undefined;
    if(preserveRasgueado&&beat.isRest)beat.rasgueado=model.Rasgueado.None;
    if((preserveRasgueado||preserveBrush)&&beat.isRest){beat.brushType=model.BrushType.None;beat.brushDuration=0;}
  }
  if(preserveDeadSlap)for(const beat of resolveSelectionBeats(score,selection))beat.deadSlapped=false;
  for(const beat of splitWhammy)if(beat.isRest){
    beat.whammyBarPoints=null;beat.minWhammyPoint=null;beat.maxWhammyPoint=null;
    beat.whammyBarType=model.WhammyType.None;beat.isContinuedWhammy=false;
  }
  return finishLyrics.reduce((lost,finish)=>lost+finish(),0);
}

/** How many lyric words a cut of this range would take out of the lyrics (words of notes cut away whole), read from a detached copy; 0 when it would not run. For the notice after the gesture, never part of the edit. */
export function cutLyricWordsLost(score:model.Score,selection:MusicSelection,splitAllVoices=false):number {
  if(selection.kind!=='range')return 0;
  try{const probe=detachedCopy(score);copyLyricsSources(score,probe);return perform(probe,selection,splitAllVoices,true,true,true,true,true);}catch{return 0;}
}

/**
 * Cut a range whose edge may fall inside a held beat of its first lane: that beat is split at the edge into pieces of exact written length,
 * then the notes of every beat attacked inside the range, in every lane, are removed as an erase removes them (links to them severed, the beats stay as rests).
 * The parts outside the range keep their notes. Cuts saved without the flag only split the first lane.
 */
export function applyCutSelection(score:model.Score,selection:MusicSelection,splitAllVoices=false,preserveTremolo=true,preserveStaccato=true,preserveDeadSlap=true,preserveRasgueado=true,preserveBrush=true):void {
  if(selection.kind!=='range')throw cutRefusal('editor.cut_refusal_range');
  validateMusicSelection(score,selection);
  const probe=detachedCopy(score);copyLyricsSources(score,probe);perform(probe,selection,splitAllVoices,preserveTremolo,preserveStaccato,preserveDeadSlap,preserveRasgueado,preserveBrush);
  perform(score,selection,splitAllVoices,preserveTremolo,preserveStaccato,preserveDeadSlap,preserveRasgueado,preserveBrush);
}

/** Split at supported written edges, preserving lyric placement. Transpose also needs the original attacks of split trills for fingering. */
export function splitNoteEditRange(score:model.Score,selection:Extract<MusicSelection,{kind:'range'}>,edge:'start'|'end'|'both',editing?:'transpose'|'sustain'):Set<number> {
  validateMusicSelection(score,selection);
  const {range}=selection,transpose=editing==='transpose',splitWhammy=transpose?new Set<model.Beat>():undefined;
  const trillHeads=new Set<number>();
  const edges=edge==='both'?[range.start,range.end]:[range[edge]];
  for(const lane of range.lanes)for(const point of edges){
    const staff=score.tracks[lane.track].staves[lane.staff],voice=staff.bars[point.bar].voices[lane.voice];
    const beat=beatAtInteriorTick(voice,point.tick)?.beat;
    if(!beat?.notes.length)continue;
    if(staff.isPercussion||!transpose&&(beat.isTremolo||beat.hasWhammyBar||beat.brushType!==model.BrushType.None)||beat.hasRasgueado||
      beat.fade!==model.FadeType.None||beat.graceGroup||beat.previousBeat?.graceType===model.GraceType.BendGrace||
      beat.voice.bar.masterBar.tripletFeel!==model.TripletFeel.NoTripletFeel||beat.notes.some(note=>
        note.isDead||!transpose&&(note.isTrill||note.hasBend)||note.isContinuedBend||(editing!=='sustain'&&(note.isPalmMute||note.isLetRing))||note.isStaccato||
        note.isHammerPullOrigin||note.hammerPullOrigin||note.slideInType!==model.SlideInType.None||note.slideOutType!==model.SlideOutType.None||
        note.ornament!==model.NoteOrnament.None||note.durationPercent!==1||getNoteAudio(note)))throw cutRefusal('editor.range_edge_whole_beats_only');
    if(transpose)for(const note of beat.notes)if(note.isTrill)trillHeads.add(note.id);
  }
  const finishLyrics=range.lanes.filter(lane=>lane.staff===0&&lane.voice===0).map(lane=>prepareLyricsForSplitting(score.tracks[lane.track]));
  const pieces=splitRangeEdges(score,{...range,start:edges[0],end:edges.at(-1)!},true,undefined,splitWhammy,transpose,false,{preserveBrush:transpose?'transpose':false});
  for(const id of trillHeads)pieces.add(id);
  for(const finish of finishLyrics)finish();
  return pieces;
}

export function noteEditCommandFor<T extends Extract<RangeCommand,{type:'transposeSelection'|'moveSelectionStrings'|'refingerSelection'|'setSelectionSustain'|'setSelectionTies'|'tieSelectionToEarlierPitch'}>>(score:model.Score,command:T):T {
  return command.selection.kind==='range'&&rangeCutsSoundingBeat(score,command.selection.range)?{...command,exactRange:true}:command;
}

export function cutCommandFor(score:model.Score,selection:MusicSelection,anchor?:VoiceAddress):Extract<RangeCommand,{type:'cutSelection'|'eraseSelection'}> {
  if(selection.kind==='range'){
    const lane=anchorLane(selection.range,anchor);
    const deadSlap=resolveSelectionBeats(score,selection,true).some(beat=>beat.deadSlapped);
    const rasgueado=rangeCutsRasgueado(score,selection.range);
    const brush=rangeCutsBrush(score,selection.range);
    if(deadSlap||rasgueado||brush||rangeCutsSoundingBeat(score,selection.range,selection.range.lanes.filter(other=>other!==lane))){
      return {type:'cutSelection',selection,splitAllVoices:true,...rangeCutsTremolo(score,selection.range)?{preserveTremolo:true}:{},
        ...rangeCutsStaccato(score,selection.range)?{preserveStaccato:true}:{},...deadSlap?{preserveDeadSlap:true}:{},...rasgueado?{preserveRasgueado:true}:{},...brush?{preserveBrush:true}:{}};
    }
  }else if(selection.kind==='bars'&&resolveSelectionBeats(score,selection).some(beat=>beat.deadSlapped)){
    return {type:'cutSelection',selection,preserveDeadSlap:true};
  }
  return eraseCommandFor(score,selection,anchor);
}

/**
 * The edit that removes a selection's notes. A range with an edge inside a note of its anchor lane (the lane the player shaped it on, `anchor`, else the first)
 * is the splitting cut, with that lane first; everything else is the plain erase, exactly as it always was, whatever the other lanes hold (older builds read it).
 */
export function eraseCommandFor(score:model.Score,selection:MusicSelection,anchor?:VoiceAddress):{type:'eraseSelection'|'cutSelection';selection:MusicSelection} {
  if(selection.kind!=='range')return {type:'eraseSelection',selection};
  const lane=anchorLane(selection.range,anchor);
  if(!rangeCutsSoundingBeat(score,selection.range,[lane]))return {type:'eraseSelection',selection};
  return {type:'cutSelection',selection:{kind:'range',range:{...selection.range,lanes:[lane,...selection.range.lanes.filter(other=>!sameLane(other,lane))]}},
    ...rangeCutsTremolo(score,selection.range,[lane])?{preserveTremolo:true}:{},
    ...rangeCutsStaccato(score,selection.range,[lane])?{preserveStaccato:true}:{},
    ...rangeCutsRasgueado(score,selection.range,[lane])?{preserveRasgueado:true}:{}};
}

/** A whole-note edit needs the range edges to align with the notes in every selected voice. */
const wholeBeatEdits=new Set<string>(['transposeSelection','moveSelectionStrings','refingerSelection','setSelectionSustain','setSelectionTies','tieSelectionToEarlierPitch']);
export function acceptsOnlyWholeBeats(score:model.Score,command:{type:string;selection?:MusicSelection;exactRange?:true}):boolean {
  if(!wholeBeatEdits.has(command.type)||command.selection?.kind!=='range')return false;
  if(command.exactRange===true&&['transposeSelection','moveSelectionStrings','refingerSelection','setSelectionSustain','setSelectionTies','tieSelectionToEarlierPitch'].includes(command.type))return false;
  return rangeCutsSoundingBeat(score,command.selection.range);
}
