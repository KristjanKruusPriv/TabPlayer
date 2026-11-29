import { Settings,model } from '@coderline/alphatab';
import { exportGpInterchange,gpClipboardPlaceholders,loadInterchangeScore,recoverGpClipboardPitches,restoreGpClipboardEffects,stageGpClipboardSounds } from '../interchange/gp';
import { isGpSoundAutomation } from '../interchange/automation';
import { getScaleDiagram } from '../harmony/scale-diagram';
import { compactClipScoreJson,makeMusicClip,scoreFromMusicClip } from './clipboard-source';
import { directionProblem } from './clipboard-structure';
import type { ClipboardExit,GuitarProTempo,MusicClip } from './clipboard-types';
import { buildScore } from '../engine';
import { blankProject } from '../project';
import { preparePasteMusic } from './clipboard-paste';
import { convertClipboardBeat } from './clipboard-conversion';
import { planFingering } from './fingering';
import { restBeats,rhythmTicks } from './common';
import { allNotes,detachNote } from './links';
import { getPartialCapo,partialLift,setPartialCapo } from './partial-capo';
import { resolvePercussionArticulation } from './percussion-catalog';
import { scoreBarTempos,tempoBeforeBar,tempoRampEndBeforeReset } from './tempo-automations';
import { buildTempo,isTempoUnit,quarterUnit,tempoUnitOf } from './tempo-unit';
import { guitarProLeadingRests,prepareGuitarProRests } from './gp8-clipboard-rhythm';

const writtenLength=(beats:readonly model.Beat[])=>beats.reduce((tick,beat)=>tick+rhythmTicks(beat),0);
const writtenEnd=(beat:model.Beat)=>writtenLength(beat.voice.beats.slice(0,beat.index+1));
function beatEndingAt(voice:model.Voice|undefined,end:number) {
  let tick=0;
  const beat=voice?.beats.find(item=>{tick+=rhythmTicks(item);return tick>=end;});
  return tick===end?beat:undefined;
}

/** GP keeps an outgoing link on Copy when its next same-string note is beyond the selection. */
function addExitMarkers(score:model.Score,last:model.Beat,exits:{exit:ClipboardExit;source:model.Note}[]) {
  if(!exits.length)return;
  const bar=last.voice.bar,end=writtenEnd(last);
  let id=allNotes(score).reduce((max,note)=>Math.max(max,note.id),0);
  for(const {exit,source} of exits){
    const sourceVoice=source.beat.voice,voiceIndex=sourceVoice.index,voice=bar.voices[voiceIndex];
    // The link can start before a selected rest. Preserve its distance from the right edge.
    let originBar=bar,originEnd=end-writtenLength(sourceVoice.bar.voices[0].beats)+writtenEnd(source.beat);
    while(originEnd<=0&&originBar.index>0){
      originBar=bar.staff.bars[originBar.index-1];originEnd+=originBar.masterBar.calculateDuration(false);
    }
    const tail=beatEndingAt(voice,end),origin=originEnd>0?beatEndingAt(originBar.voices[voiceIndex],originEnd):undefined;
    const note=origin?.notes.find(note=>note.string===source.string&&note.realValue===source.realValue);
    if(!tail||!note)continue;
    const endOfBar=end>=bar.masterBar.calculateDuration(false);
    const after=endOfBar?bar.staff.bars[bar.index+1].voices[voiceIndex]:voice;
    if(!after.beats.length)for(const rest of restBeats(after.bar.masterBar.calculateDuration(false)))after.addBeat(rest);
    const marker=after.beats[endOfBar?0:tail.index+1];
    let next=marker.notes.find(note=>note.string===source.string);
    if(!next){
      next=Object.assign(new model.Note(),{id:++id,string:note.string,fret:note.fret<24?note.fret+1:note.fret-1});
      marker.isEmpty=false;marker.addNote(next);
    }
    if(exit.kind==='slide'){
      note.slideTarget=next;note.slideOutType=exit.slideOutType!;next.slideOrigin=note;
    }else{
      note.isHammerPullOrigin=true;note.hammerPullDestination=next;next.hammerPullOrigin=note;
    }
  }
}

function nativeCurve(points:model.BendPoint[]|null,kind:'bend'|'whammy',canSimplify:boolean):model.BendPoint[]|null {
  // The two middle GPIF offsets share one value.
  if(!points||points.length<4||points.length===4&&points[1].value===points[2].value)return points;
  if(canSimplify&&points[0].offset===0&&points.at(-1)!.offset===60){
    const kept:model.BendPoint[]=[];
    for(const point of points){
      while(kept.length>=2){
        const a=kept[kept.length-2],b=kept[kept.length-1];
        if(a.offset>=b.offset||b.offset>=point.offset||
          (b.value-a.value)*(point.offset-b.offset)!==(point.value-b.value)*(b.offset-a.offset))break;
        kept.pop();
      }
      kept.push(point);
    }
    const first=kept[0].value,middle=kept[1].value,last=kept.at(-1)!.value;
    const turn=middle>Math.max(first,last)||kind==='whammy'&&middle<Math.min(first,last);
    // Guitar Pro saves cent values to six decimal places.
    if((kept.length===2||turn&&(kept.length===3||kept.length===4&&middle===kept[2].value))&&kept.every(point=>{
      const cents=point.value*25;
      return Number(cents.toFixed(6))===cents;
    }))return kept;
  }
  throw new Error(`Guitar Pro cannot preserve the ${kind} curve in this selection. Use Copy to keep the original curve within TabPlayer.`);
}

export function guitarProSourceTempo(score:model.Score,firstBar:number,lastBar:number) {
  const opening=score.masterBars[firstBar].tempoAutomations.find(event=>event.ratioPosition===0);
  const initial=opening??tempoBeforeBar(score,firstBar);
  return {initial,end:tempoBeforeBar(score,lastBar+1)};
}

/** GP8 Acoustic Piano uses hidden guitar and bass fingerings for sounding pitch. */
function stagePianoFingerings(staff:model.Staff):void {
  if(staff.isPercussion||staff.tuning.length||staff.transpositionPitch||staff.displayTranspositionPitch)return;
  const beats=staff.bars.flatMap(bar=>bar.voices.flatMap(voice=>voice.beats)).filter(beat=>beat.notes.length);
  if(!beats.length||beats.some(beat=>beat.notes.some(note=>!note.isPiano)))return;
  const standard=model.Tuning.getDefaultTuningFor(staff.index===0?6:5)!;
  const carrier=new model.Staff();
  carrier.stringTuning.tunings=[...standard.tunings];
  const placements=new Map<model.Note,{string:number;fret:number}>();
  try{
    for(const beat of beats){
      const requests=beat.notes.map(note=>({note,pitch:note.realValue,preferredString:null,fixedString:null,
        trillValue:note.isTrill?note.trillValue:undefined}));
      for(const {note,string,fret} of planFingering(carrier,requests,24))placements.set(note,{string,fret});
    }
  }catch(error){
    if(!(error instanceof Error&&error.message.startsWith('No playable fingering')))throw error;
    // GP8's native piano permits shared hidden strings and signed frets.
    placements.clear();
    for(const beat of beats)for(const note of beat.notes){
      if(note.isHarmonic)return;
      const pitch=note.realValue,lowest=note.isTrill?Math.min(pitch,note.trillValue):pitch;
      const playableIndex=standard.tunings.findIndex(open=>open<=lowest);
      const index=playableIndex<0?standard.tunings.length-1:playableIndex;
      placements.set(note,{string:standard.tunings.length-index,fret:pitch-standard.tunings[index]});
    }
  }
  if([...placements].some(([note,{string}])=>{
    const origin=note.tieOrigin;
    return origin&&(placements.get(origin)?.string!==string||
      origin.beat.notes.some(other=>other!==origin&&placements.get(other)?.string===string)||
      note.beat.notes.some(other=>other!==note&&placements.get(other)?.string===string));
  }))return;
  staff.stringTuning.tunings=carrier.tuning;
  staff.stringTuning.name=standard.name;
  for(const [note,placement] of placements)Object.assign(note,placement);
}

/** The native helper selects only the written beats, leaving GP8's end-of-bar padding behind. */
export function guitarProCopyScore(clip:MusicClip,special?:{sections:boolean;sounds?:{source:model.Score;tracks:readonly number[];firstBar:number};tempo?:{initial:model.Automation;end:model.Automation;destination:GuitarProTempo}}) {
  let score=scoreFromMusicClip(clip);
  if(special){
    if(clip.mode!=='multiTrack'||clip.kind!=='bars')throw new Error('Copy whole measures for Guitar Pro Special Paste.');
    for(const master of score.masterBars){
      if(!special.sections)master.section=null;
      if(!special.tempo)master.tempoAutomations=[];
    }
    if(special.tempo){
      const {initial,end,destination:{bpm,unit,linear,visible,hasPrefix}}=special.tempo;
      if(!Number.isFinite(bpm)||bpm<=0||!isTempoUnit(unit))throw new Error('Guitar Pro did not provide a valid destination tempo.');
      const first=score.masterBars[0],last=score.masterBars.at(-1)!;
      if(!first.tempoAutomations.some(event=>event.ratioPosition===0)){
        first.tempoAutomations.unshift(Object.assign(new model.Automation(),initial,{ratioPosition:0}));
      }
      // Guitar Pro moves a final bar-end event to the first original beat after insertion.
      last.tempoAutomations=last.tempoAutomations.filter(event=>event.ratioPosition!==1);
      const restore=buildTempo(linear,1,bpm,unit,visible);
      const tailBar=score.masterBars.filter(master=>master.tempoAutomations.length).at(-1);
      const tail=[...(tailBar?.tempoAutomations??[])].sort((a,b)=>a.ratioPosition-b.ratioPosition).at(-1);
      if(tailBar&&tail?.isLinear&&Math.abs(end.value-restore.value)>1e-9){
        if(Math.abs(end.value-tail.value)<=1e-9){
          tail.isLinear=false;
        }else{
          const endpoint=tempoRampEndBeforeReset(score.masterBars.slice(tailBar.index),tail,end.value);
          if(!endpoint)throw new Error('Guitar Pro needs a separate tick for the tempo reset. Include the ramp’s ending mark or turn off Source tempo.');
          last.tempoAutomations.push(endpoint);
        }
      }
      last.tempoAutomations.push(restore);
      const opening=first.tempoAutomations.filter(event=>event.ratioPosition===0).at(-1)!;
      if(hasPrefix&&Math.abs(opening.value-restore.value)>1e-9){
        // GP8 retains separate sub-tick positions. The hidden point finishes the receiving ramp
        // at the join, and the first source tempo takes effect on the same native tick.
        let sourceStart=1/(64*first.calculateDuration()); // 1/128 of a native 480-PPQ tick.
        for(const event of first.tempoAutomations){
          if(event.ratioPosition>0)sourceStart=Math.min(sourceStart,event.ratioPosition/2);
        }
        for(const event of first.tempoAutomations){
          if(event.ratioPosition===0)event.ratioPosition=sourceStart;
        }
        first.tempoAutomations.unshift(buildTempo(false,0,bpm,unit,false));
      }
    }
  }
  let beats=0,startBeat=0;
  if(clip.kind==='phrase'){
    const staff=score.tracks[0].staves[0];
    let padded=false;
    let beatId=0;
    for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats)beatId=Math.max(beatId,beat.id);
    for(const bar of staff.bars){
      const lengths=bar.voices.map(voice=>writtenLength(voice.beats));
      const gap=Math.max(...lengths)-lengths[0];
      if(gap>0){
        // The first voice provides the selection edge for the temporary score.
        for(const rest of restBeats(gap)){
          rest.id=++beatId;
          bar.voices[0].addBeat(rest);
        }
        padded=true;
      }
      beats+=bar.voices[0].beats.length;
    }
    const stagedClip=padded?{...clip,scoreJson:compactClipScoreJson(model.JsonConverter.scoreToJson(score))}:clip;
    // Build the same complete score as Paste into a new document followed by Export GP.
    // A partial clipboard score on its own is not a standalone GP8 document.
    const written=staff.bars.flatMap(bar=>bar.voices[0].beats.map(beat=>rhythmTicks(beat)));
    const sourceNotes=new Map((clip.exits?.length?allNotes(score):[]).map(note=>[note.id,note]));
    const exits=(clip.exits??[]).map(exit=>({exit,source:sourceNotes.get(exit.from)!}));
    const voiceCount=staff.bars[0].voices.length;
    const firstBar=staff.bars[0];
    const overfullFreeTime=staff.bars.length===1&&firstBar.masterBar.isFreeTime&&
      writtenLength(firstBar.voices[0].beats)>firstBar.masterBar.calculateDuration(false);
    // Keep a partial first measure at its original position so the next full measure can follow it immediately.
    const startTick=staff.bars.length>1
      ?Math.max(0,firstBar.masterBar.calculateDuration(false)-writtenLength(firstBar.voices[0].beats)):0;
    const leadingRests=startTick?guitarProLeadingRests(startTick):[];
    const project=blankProject();
    if(project.base.kind==='blank')project.base.measureCount=Math.max(project.base.measureCount,score.masterBars.length+(exits.length?1:0));
    const carrier=buildScore(project),track=score.tracks[0];
    const blankBars=carrier.tracks[0].staves[0].bars;
    staff.bars=[];
    for(const bar of blankBars)staff.addBar(bar);
    carrier.tracks=[];carrier.addTrack(track);
    for(const master of carrier.masterBars){
      const meter=score.masterBars[Math.min(master.index,score.masterBars.length-1)];
      master.timeSignatureNumerator=meter.timeSignatureNumerator;
      master.timeSignatureDenominator=meter.timeSignatureDenominator;
      if(master.index===0&&overfullFreeTime)master.isFreeTime=true;
      const voice=staff.bars[master.index].voices[0];
      while(staff.bars[master.index].voices.length<voiceCount)staff.bars[master.index].addVoice(new model.Voice());
      voice.beats=[];
      if(master.index===0&&leadingRests.length){
        for(const rest of leadingRests)voice.addBeat(rest);
        for(const lane of staff.bars[0].voices.slice(1))for(const rest of guitarProLeadingRests(startTick))lane.addBeat(rest);
        continue;
      }
      if(leadingRests.length){
        for(const lane of staff.bars[master.index].voices.slice(1))lane.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
      }
      for(let beat=0;beat<master.timeSignatureNumerator;beat++){
        const rest=new model.Beat();rest.duration=master.timeSignatureDenominator;voice.addBeat(rest);
      }
    }
    score=preparePasteMusic(carrier,{type:'pasteMusic',clip:stagedClip,options:{
      target:{track:0,staff:0,voice:0,bar:0,beat:leadingRests.length},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
      count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false},
    }},{preserveExitFingerings:true}).score;
    const prepared=score.tracks[0].staves[0].bars.flatMap(bar=>bar.voices[0].beats).slice(leadingRests.length);
    if(written.some((duration,index)=>!prepared[index]||rhythmTicks(prepared[index])!==duration)){
      throw new Error('The temporary Guitar Pro score cannot preserve this phrase rhythm.');
    }
    const tail=prepared[beats-1];
    addExitMarkers(score,tail,exits);
    const edge={bar:tail.voice.bar.index,tick:writtenEnd(tail)};
    beats+=prepareGuitarProRests(score,edge,startTick);
    if(voiceCount>1){
      // Shift+Right in Guitar Pro’s multivoice view visits each distinct onset.
      beats=0;
      for(const bar of score.tracks[0].staves[0].bars.slice(0,edge.bar+1)){
        const end=bar.index===edge.bar?edge.tick:bar.masterBar.calculateDuration(false);
        const onsets=new Set<number>();
        for(const voice of bar.voices){
          let tick=0;
          for(const beat of voice.beats){
            if(tick>=end)break;
            const length=rhythmTicks(beat);
            if(length>0)onsets.add(tick);
            tick+=length;
          }
        }
        const skipped=bar.index===0?[...onsets].filter(tick=>tick<startTick).length:0;
        startBeat+=skipped;
        beats+=onsets.size-skipped;
      }
    }else startBeat=leadingRests.length;
  }else prepareGuitarProRests(score);
  for(const track of score.tracks)for(const staff of track.staves){
    // GP8 build 18 ordinary Paste keeps the receiver's sound, and opening
    // synthetic mid-track Sound definitions can terminate that build.
    const initial=track.staves[0]?.bars[0]?.voices[0]?.beats[0];
    for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats){
      // Guitar Pro reads a DeadSlapped beat with note references as a pitched beat.
      if(beat.deadSlapped){for(const note of beat.notes)detachNote(note);beat.notes=[];}
      beat.whammyBarPoints=nativeCurve(beat.whammyBarPoints,'whammy',beat.whammyBarType===model.WhammyType.Custom&&beat.whammyStyle===model.BendStyle.Default);
      for(const note of beat.notes)note.bendPoints=nativeCurve(note.bendPoints,'bend',note.bendType===model.BendType.Custom&&note.bendStyle===model.BendStyle.Default);
      beat.automations=beat.automations.filter(change=>!isGpSoundAutomation(change)||beat===initial&&change.ratioPosition===0);
    }
    // Stage the sounding tuning because GP8 copies the unlifted partial-capo pitch.
    const partial=getPartialCapo(staff);
    if(!partial||partial.fret<=staff.capo)continue;
    staff.stringTuning.tunings=staff.tuning.map((pitch,index)=>pitch+partialLift(staff,staff.tuning.length-index,partial));
    setPartialCapo(staff,null);
  }
  for(const track of score.tracks){
    if(track.playbackInfo.program!==0||track.playbackInfo.bank!==0||track.staves.length>2)continue;
    for(const staff of track.staves)stagePianoFingerings(staff);
  }
  let bytes=exportGpInterchange(score,new Settings(),true);
  if(special?.sounds){
    const {source,tracks,firstBar}=special.sounds;
    bytes=stageGpClipboardSounds(bytes,source,tracks,firstBar,score.masterBars.length);
  }
  return {bytes,beats,startBeat,allTracks:clip.mode==='multiTrack'||score.tracks.length>1||score.tracks[0].staves.length>1};
}

/** GP8 can write a negative fret on the temporary guitar to preserve a lower source pitch. */
function fitTemporaryTuning(staff:model.Staff,beats:model.Beat[]):void {
  const offsets=staff.tuning.map(()=>0);
  for(const beat of beats)for(const note of beat.notes){
    if(note.isStringed&&note.fret<0){
      const index=offsets.length-note.string;
      offsets[index]=Math.max(offsets[index],-note.fret);
    }
  }
  if(!offsets.some(offset=>offset>0))return;
  if(beats.some(b=>b.hasChord||b.isBarre||getScaleDiagram(b)))throw new Error('The Guitar Pro helper cannot preserve this fretboard diagram or barre across tunings.');
  const notes=beats.flatMap(b=>b.notes).filter(n=>offsets[offsets.length-n.string]>0);
  const pitches=notes.map(n=>[n.realValue,n.realValueWithoutHarmonic]);
  staff.stringTuning.tunings=staff.tuning.map((pitch,index)=>pitch-offsets[index]);
  for(const [i,note] of notes.entries()){
    note.fret+=offsets[offsets.length-note.string];
    if(note.realValue!==pitches[i][0]||note.realValueWithoutHarmonic!==pitches[i][1]){
      throw new Error('The Guitar Pro helper cannot preserve this note’s sounding pitch across tunings.');
    }
  }
}

const percussionBoundary=[54,56,58,60,62,64,66,68];
const legacyVoiceMarkerTitle='TabPlayer phrase voice markers';
const voiceMarkerTitle='TabPlayer phrase low voice markers';
// GP8 takes the lower voices into account when choosing the pasted fingering.
const voiceMarkerFrets=[1,2,3];
function boundaryNote(staff:model.Staff,index:number,position=staff.track.index+staff.index) {
  if(staff.isPercussion){
    const key=percussionBoundary[index],table=staff.track.percussionArticulations;
    if(!table.length)return {percussionArticulation:key};
    const id=table.findIndex(articulation=>articulation.outputMidiNumber===key);
    // Some kits omit these sounds. Use an existing articulation rather than extend the native kit.
    return {percussionArticulation:id>=0?id:index%table.length};
  }
  const strings=staff.tuning.length,even=position%2===0;
  if(!strings){
    const pitch=(even?60:48)+index;
    return {octave:Math.floor(pitch/12),tone:pitch%12};
  }
  return even?{string:strings,fret:15+index}:{string:1,fret:8+index};
}

function addVoiceMarkers(bar:model.Bar,strings:number) {
  for(const fret of voiceMarkerFrets){
    const voice=new model.Voice(),marker=new model.Beat(),rest=new model.Beat(),last=new model.Beat();
    marker.duration=last.duration=model.Duration.Eighth;
    rest.duration=model.Duration.Half;rest.dots=1;
    for(let string=1;string<=strings;string++)marker.addNote(Object.assign(new model.Note(),{string,fret}));
    voice.addBeat(marker);voice.addBeat(rest);voice.addBeat(last);bar.addVoice(voice);
  }
}

function pasteTemplate(staffGroups:readonly model.Staff[][],tempo?:number,phrase=false,key=model.KeySignature.C):Uint8Array {
  const scratch=new model.Score();
  const opening=new model.MasterBar();
  if(tempo!==undefined)opening.tempoAutomations=[model.Automation.buildTempoAutomation(false,0,tempo,2)];
  scratch.addMasterBar(opening);
  for(const lanes of staffGroups){
    const existing=lanes[0].track;
    const track=new model.Track();
    track.name=existing.name;track.shortName=existing.shortName;
    track.playbackInfo.program=existing.playbackInfo.program;
    track.playbackInfo.primaryChannel=existing.playbackInfo.primaryChannel;
    track.playbackInfo.secondaryChannel=existing.playbackInfo.secondaryChannel;
    track.percussionArticulations=existing.percussionArticulations.slice();
    scratch.addTrack(track);
    for(const lane of lanes){
      const staff=new model.Staff();
      staff.isPercussion=lane.isPercussion;
      staff.stringTuning.tunings=[...lane.tuning];staff.capo=lane.capo;
      staff.showTablature=lane.showTablature&&lane.tuning.length>0;
      staff.transpositionPitch=lane.tuning.length?lane.transpositionPitch:0;
      staff.displayTranspositionPitch=lane.displayTranspositionPitch;
      track.addStaff(staff);
      const bar=new model.Bar(),voice=new model.Voice();
      bar.clef=lane.bars[0].clef;bar.keySignature=key;
      staff.addBar(bar);bar.addVoice(voice);
      for(let index=0;index<8;index++){
        const beat=new model.Beat();beat.duration=model.Duration.Eighth;
        const note=Object.assign(new model.Note(),boundaryNote(staff,index));
        beat.addNote(note);voice.addBeat(beat);
        if(phrase&&index===0&&!staff.isPercussion)for(let string=1;string<staff.tuning.length;string++){
          beat.addNote(Object.assign(new model.Note(),{string,fret:15}));
        }
      }
      if(phrase&&!staff.isPercussion&&staff.tuning.length){
        scratch.title=voiceMarkerTitle;
        addVoiceMarkers(bar,staff.tuning.length);
      }
    }
  }
  const settings=new Settings();scratch.finish(settings);return exportGpInterchange(scratch,settings);
}

/** GP8 requires a temporary score with the destination's track and staff counts for All-Track Paste. */
export function guitarProAllTrackTemplate(destination:model.Score,bar=0,tracks=destination.tracks.map(track=>track.index)):Uint8Array {
  // GP keeps the temporary score's tempo when pasting complete bars.
  return pasteTemplate(tracks.map(index=>destination.tracks[index].staves),scoreBarTempos(destination)[bar]);
}

/** Retry a track-count refusal using known layouts. An accepted capture still needs validation. */
export async function captureGuitarProAllTracks(destination:model.Score,bar:number,read:(template:Uint8Array)=>Promise<Uint8Array>,
  options?:{singleTrack?:boolean;shown?:number[]}) {
  const tracks=options?.singleTrack?[0]:destination.tracks.map(track=>track.index);
  const capture=async(indices:number[])=>{
    const bytes=await read(guitarProAllTrackTemplate(destination,bar,indices));
    return bytes.length?{bytes,tracks:indices}:null;
  };
  const full=await capture(tracks);
  if(full)return full;

  const shown=options?.shown;
  if(shown?.length&&shown.length<tracks.length){
    const visible=await capture(shown);
    if(visible)return visible;
  }
  for(let count=tracks.length-1;count>0;count--){
    if(shown?.length===count&&shown.every((index,i)=>index===tracks[i]))continue;
    const leading=await capture(tracks.slice(0,count));
    if(leading)return leading;
  }
  return null;
}

/** Build a scratch score with the saved source's layout and the destination's opening tempo. */
export function guitarProSourceLayoutTemplate(bytes:Uint8Array,destination:model.Score,bar:number) {
  const layout=loadInterchangeScore(bytes,new Settings());
  return {layout,template:pasteTemplate(layout.tracks.map(track=>track.staves),scoreBarTempos(destination)[bar])};
}

/** Match the staff layout so Guitar Pro can keep the original strings, pitches or drum hits. */
export function guitarProStaffPhraseTemplate(staff:model.Staff,key?:model.KeySignature):Uint8Array {
  return pasteTemplate([[staff]],undefined,true,key);
}

function matchesBoundary(beat:model.Beat,staff:model.Staff,index:number,position:number):boolean {
  if(beat.notes.length!==1||beat.playbackDuration!==480)return false;
  const expected=boundaryNote(staff,index,position),note=beat.notes[0];
  if(expected.percussionArticulation!==undefined){
    const output=resolvePercussionArticulation(staff.track,expected.percussionArticulation)?.outputMidiNumber;
    return output!==undefined&&note.isPercussion&&resolvePercussionArticulation(note.beat.voice.bar.staff.track,note.percussionArticulation)?.outputMidiNumber===output;
  }
  return 'string'in expected?note.string===expected.string&&note.fret===expected.fret:
    note.octave===expected.octave&&note.tone===expected.tone;
}

/** A note on each string lets GP retain outgoing slides and hammer-ons in its saved phrase. */
function matchesBoundaryChord(beat:model.Beat,strings:number,fret=15) {
  return beat.playbackDuration===480&&beat.notes.length===strings&&
    beat.notes.every(note=>note.fret===fret&&note.string>=1&&note.string<=strings)&&
    new Set(beat.notes.map(note=>note.string)).size===strings;
}

/** Strip the scratch chord and the padding after it, keeping any link from a copied note to the marker's note object. */
function removeVoiceMarkers(staff:model.Staff,strings:number,frets:readonly number[]) {
  for(const [offset,fret] of frets.entries()){
    const lane=staff.bars.flatMap(bar=>bar.voices[offset+1]?.beats??[]);
    const marker=lane.filter(beat=>beat.notes.length).at(-1);
    if(!marker||!matchesBoundaryChord(marker,strings,fret))throw new Error('Guitar Pro did not preserve a temporary voice marker.');
    for(const beat of lane.slice(lane.indexOf(marker))){beat.notes=[];beat.isEmpty=true;}
  }
}

function matchingGuitarProSourceStart(capture:model.Score,source:model.Score,barCount:number) {
  if(!allNotes(capture).some(note=>note.beat.voice.bar.index<barCount))return;
  const barSignature=(score:model.Score,index:number)=>{
    const bar=score.masterBars[index];
    const notation=score.tracks.map(track=>track.staves.map(staff=>staff.bars[index].voices.flatMap(voice=>{
      const beats=voice.beats.filter(beat=>!beat.isEmpty).map(beat=>{
        const pitches=beat.notes.map(note=>note.isPercussion
          ?resolvePercussionArticulation(track,note.percussionArticulation)?.outputMidiNumber??-1
          :note.realValue).sort((a,b)=>a-b);
        return [rhythmTicks(beat),beat.graceType,pitches];
      });
      return beats.length?[[voice.index,beats]]:[];
    })));
    return JSON.stringify([bar.timeSignatureNumerator,bar.timeSignatureDenominator,notation]);
  };
  const selected=capture.masterBars.slice(0,barCount).map(bar=>barSignature(capture,bar.index));
  const written=source.masterBars.map(bar=>barSignature(source,bar.index));
  let start=-1;
  for(let bar=0;bar+barCount<=written.length;bar++){
    if(!selected.every((signature,index)=>signature===written[bar+index]))continue;
    if(start>=0)return;
    start=bar;
  }
  return start<0?undefined:start;
}

/** Restore omitted ramp boundaries from the matching saved source. */
function recoverGuitarProSourceTempo(capture:model.Score,source:model.Score,barCount:number,start:number) {
  const first=capture.masterBars[0],opening=first.tempoAutomations.find(point=>point.ratioPosition===0);
  const defaultOpening=!opening||opening.value===120&&!opening.isLinear&&tempoUnitOf(opening)===quarterUnit&&!opening.text&&opening.isVisible;
  const sourceOpening=source.masterBars[start].tempoAutomations.find(point=>point.ratioPosition===0);
  const pointData=(point:model.Automation)=>[point.ratioPosition,point.value,point.isLinear,tempoUnitOf(point)];
  if(sourceOpening){
    if(!opening||JSON.stringify(pointData(sourceOpening))!==JSON.stringify(pointData(opening)))return;
  }else if(start===0||!defaultOpening)return;
  // An inherited opening may be replaced only when all later captured points agree with the saved score.
  const tempoPoints=(score:model.Score,from:number)=>score.masterBars.slice(from,from+barCount).flatMap((bar,index)=>
    bar.tempoAutomations.filter(point=>index>0||point.ratioPosition>0).map(point=>
      [index,...pointData(point)]));
  if(JSON.stringify(tempoPoints(source,start))!==JSON.stringify(tempoPoints(capture,0)))return;
  const initial=sourceOpening?opening!:Object.assign(new model.Automation(),tempoBeforeBar(source,start),{ratioPosition:0});
  const bars=capture.masterBars.slice(0,barCount),tailBar=bars.filter(bar=>bar.tempoAutomations.length).at(-1)??first;
  const lastCaptured=[...tailBar.tempoAutomations].sort((a,b)=>a.ratioPosition-b.ratioPosition).at(-1);
  const tail=lastCaptured&&lastCaptured!==opening?lastCaptured:initial;
  if(tail.isLinear){
    const end=tempoBeforeBar(source,start+barCount).value;
    if(Math.abs(end-tail.value)<=1e-9)tail.isLinear=false;
    else{
      const endpoint=tempoRampEndBeforeReset(bars.slice(tailBar.index),tail,end);
      if(!endpoint)return;
      bars.at(-1)!.tempoAutomations.push(endpoint);
    }
  }
  if(!sourceOpening)first.tempoAutomations=[initial,...first.tempoAutomations.filter(point=>point!==opening)];
}

export function readGuitarProAllTracks(bytes:Uint8Array,destination:model.Score,tracks=destination.tracks.map(track=>track.index),options?:{retainSourcePartialCapos?:boolean;preserveGpSounds?:boolean;recoverSourceTempo?:boolean;recoverSourceDirections?:boolean}):MusicClip {
  const settings=new Settings(),score=loadInterchangeScore(bytes,settings,true,true,true,false),boundary=score.masterBars.length-1;
  if(boundary<1||score.tracks.length!==tracks.length)throw new Error('Guitar Pro did not insert complete bars across the destination tracks.');
  restoreGpClipboardEffects(score,settings);
  const pitched=new Set<model.Staff>();
  for(const track of score.tracks){
    const target=destination.tracks[tracks[track.index]];
    if(track.staves.length!==target.staves.length)throw new Error('The Guitar Pro track has a different staff layout.');
    for(const staff of track.staves){
      const lane=target.staves[staff.index];
      if(lane.isPercussion!==staff.isPercussion)throw new Error('The Guitar Pro track has a different percussion layout.');
      if(!lane.isPercussion&&!lane.tuning.length)pitched.add(staff);
    }
  }
  recoverGpClipboardPitches(score,pitched,settings,boundary);
  for(const track of score.tracks){
    for(const staff of track.staves){
      const target=destination.tracks[tracks[track.index]].staves[staff.index];
      const marked=staff.bars[boundary],beats=marked?.voices[0]?.beats;
      if(staff.bars.length!==boundary+1||beats?.length!==8||beats.some((beat,index)=>!matchesBoundary(beat,target,index,track.index+staff.index))||
        marked.voices.slice(1).some(v=>v.beats.some(b=>!b.isEmpty))){
        throw new Error('Guitar Pro did not preserve the temporary score boundary on every staff.');
      }
      if(!staff.isPercussion)fitTemporaryTuning(staff,staff.bars.flatMap(bar=>bar.voices.flatMap(voice=>voice.beats)));
      const capo=options?.retainSourcePartialCapos?getPartialCapo(target):null;
      if(capo){
        // The native scratch has no partial capo. Refinger its copied pitches against the saved layout.
        for(const bar of staff.bars.slice(0,boundary))for(const voice of bar.voices)for(const beat of voice.beats){
          if(beat.hasChord||beat.isBarre||getScaleDiagram(beat))throw new Error('The Guitar Pro helper cannot preserve this fretboard diagram or barre across capos.');
          convertClipboardBeat(beat,staff,target);
        }
        staff.stringTuning.tunings=[...target.tuning];
        setPartialCapo(staff,capo);
      }
    }
  }
  const captured=score.masterBars.slice(0,boundary);
  const recoverDirections=options?.recoverSourceDirections&&destination.masterBars.some(bar=>bar.directions?.size)&&
    !captured.some(bar=>bar.directions?.size);
  if(options?.recoverSourceTempo||recoverDirections){
    const start=matchingGuitarProSourceStart(score,destination,boundary);
    if(start!==undefined){
      if(options?.recoverSourceTempo)recoverGuitarProSourceTempo(score,destination,boundary,start);
      if(recoverDirections){
        const written=destination.masterBars.slice(start,start+boundary);
        if(!directionProblem(written))for(const [index,bar] of written.entries()){
          if(bar.directions?.size)captured[index].directions=new Set(bar.directions);
        }
      }
    }
  }
  return makeMusicClip(score,{kind:'bars',tracks:score.tracks.map(track=>track.index),firstBar:0,lastBar:boundary-1},'multiTrack',{preserveGpSounds:options?.preserveGpSounds});
}

/** GP8 inserts its internal selection before the temporary score's eight marker beats. */
function readStaffCapture(bytes:Uint8Array,phraseStaff?:model.Staff,destinationTempo?:number) {
  const settings=new Settings(),score=loadInterchangeScore(bytes,settings,true,true,true,false);
  const staff=score.tracks[0]?.staves[0];
  if(score.tracks.length!==1||score.tracks[0].staves.length!==1||!staff) {
    throw new Error('The Guitar Pro phrase must come from one staff.');
  }
  restoreGpClipboardEffects(score,settings);
  if(phraseStaff&&!phraseStaff.isPercussion&&!phraseStaff.tuning.length)recoverGpClipboardPitches(score,new Set([staff]),settings);
  const beats=staff.bars.flatMap(bar=>bar.voices[0]?.beats??[]);
  const boundary=beats.slice(-8);
  const strings=phraseStaff?(phraseStaff.isPercussion?0:phraseStaff.tuning.length):6;
  const markerFrets=score.title===voiceMarkerTitle?voiceMarkerFrets:score.title===legacyVoiceMarkerTitle?[19,20,21]:null;
  const hasVoiceMarkers=markerFrets!==null;
  const matches=(beat:model.Beat,index:number)=>index===0&&strings&&(hasVoiceMarkers||beat.notes.length>1)?matchesBoundaryChord(beat,strings):
    phraseStaff?matchesBoundary(beat,phraseStaff,index,0):beat.notes.length===1&&beat.notes[0].realValue===79+index&&beat.playbackDuration===480;
  if(beats.length<=8||boundary.some((beat,index)=>!matches(beat,index))) {
    throw new Error('Guitar Pro did not insert a phrase before the temporary score boundary.');
  }
  if(markerFrets)removeVoiceMarkers(staff,strings,markerFrets);
  // One-track All-Track Copy fits the phrase template, but unlike ordinary Copy it carries bar structure.
  const marker=boundary[0],markerBar=marker.voice.bar,inserted=staff.bars.slice(0,markerBar.index);
  const separateMarkerBar=marker.index===0&&markerBar.index>0&&markerBar.index===score.masterBars.length-1;
  const hasBarStructure=separateMarkerBar&&inserted.some(bar=>{
    const master=bar.masterBar;
    return master.timeSignatureNumerator!==4||master.timeSignatureDenominator!==4||master.isRepeatStart||master.repeatCount||master.alternateEndings||
      master.isFreeTime||master.fermata?.size||master.tripletFeel!==markerBar.masterBar.tripletFeel||
      bar.keySignature!==markerBar.keySignature||bar.keySignatureType!==markerBar.keySignatureType;
  });
  const toClip=(asBars=hasBarStructure):MusicClip=>{
    if(asBars){
      if(!staff.isPercussion)fitTemporaryTuning(staff,inserted.flatMap(bar=>bar.voices.flatMap(voice=>voice.beats)));
      for(const bar of score.masterBars)bar.tempoAutomations=[];
      if(destinationTempo!==undefined)score.masterBars[0].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,destinationTempo,2)];
      return makeMusicClip(score,{kind:'bars',tracks:[0],firstBar:0,lastBar:inserted.length-1},'multiTrack');
    }
    const preceding=beats[beats.length-boundary.length-1];
    // GP8 may add an editing placeholder before the marker, even after a written rest.
    const first=marker.index===0&&preceding.isRest&&gpClipboardPlaceholders(score,settings).has(preceding)?preceding:marker;
    const voices=new Set([0]),endBar=first.voice.bar.index,endTick=first.playbackStart;
    const phraseBeats=beats.slice(0,beats.indexOf(first));
    for(const bar of staff.bars)for(const voice of bar.voices.slice(1))for(const beat of voice.beats){
      if(beat.isEmpty)continue;
      if(bar.index>endBar||bar.index===endBar&&(beat.playbackStart>=endTick||beat.playbackStart+beat.playbackDuration>endTick)){
        throw new Error('A Guitar Pro voice extends beyond the copied phrase boundary.');
      }
      voices.add(voice.index);phraseBeats.push(beat);
    }
    if(!staff.isPercussion)fitTemporaryTuning(staff,phraseBeats);
    // Guitar Pro can paste an overfull phrase and its markers into one measured bar.
    // Use the written length when extracting that phrase from the scratch score.
    const endMeasure=first.voice.bar.masterBar;
    if(endTick>endMeasure.calculateDuration(false))endMeasure.isFreeTime=true;
    return makeMusicClip(score,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:endBar,tick:endTick},
      lanes:[...voices].map(voice=>({track:0,staff:0,voice}))}},'singleTrack',{preserveVoiceGaps:true});
  };
  return {separateMarkerBar,hasBarStructure,markerBar,toClip};
}

export function readGuitarProPhrase(bytes:Uint8Array,phraseStaff?:model.Staff,destinationTempo?:number):MusicClip {
  return readStaffCapture(bytes,phraseStaff,destinationTempo).toClip();
}

export async function readGuitarProStaffPaste(staff:model.Staff,tempo:number,read:(template?:Uint8Array)=>Promise<Uint8Array>) {
  const standard=model.Tuning.getDefaultTuningFor(6)!.tunings;
  const needsStaff=staff.isPercussion||staff.capo!==0||staff.transpositionPitch!==0||
    staff.tuning.length!==standard.length||staff.tuning.some((pitch,index)=>pitch!==standard[index]);
  const bytes=await read(needsStaff?guitarProStaffPhraseTemplate(staff):undefined);
  if(!bytes.length)return null;
  const capture=readStaffCapture(bytes,needsStaff?staff:undefined,tempo);
  let asBars=capture.hasBarStructure;
  if(capture.separateMarkerBar&&!capture.hasBarStructure){
    // Ordinary Copy inherits the scratch key. All-Track Copy keeps the source key.
    const key=model.KeySignature.G;
    const alternate=await read(guitarProStaffPhraseTemplate(staff,key));
    if(alternate.length){
      const probe=readStaffCapture(alternate,staff);
      asBars=probe.markerBar.keySignature===key&&probe.hasBarStructure;
    }
  }
  // The caller can capture bars again against the first track before validating their fingering.
  return {kind:asBars?'bars' as const:'phrase' as const,toClip:()=>capture.toClip(asBars)};
}
