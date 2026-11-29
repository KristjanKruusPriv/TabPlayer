import { describe,expect,it } from 'vitest';
import { getNoteAudio,setNoteAudio } from './note-audio';
import { model,Settings } from '@coderline/alphatab';
import { strFromU8,strToU8,unzipSync,zipSync } from 'fflate';
import { music } from './fixtures';
import { makeMusicClip } from './clipboard-source';
import { preparePasteMusic } from './clipboard-paste';
import { restBeats,rhythmTicks } from './common';
import { scoreFromJson } from '../model-clone';
import { restoreNoteLinks } from './links';
import { buildPlaybackPlan } from '../audio/plan';
import { guitarProCopyScore } from './gp8-clipboard';
import { exportGpInterchange,loadInterchangeScore,restoreGpClipboardEffects } from '../interchange/gp';
import { applyCutSelection,cutCommandFor } from './range-cut';
import { applyRangeEdit } from './range-edits';
import { validateParityCommand } from '../parity-commands';
import type { ClipboardCommand,MusicClip } from './clipboard-types';

const json=(score:model.Score)=>model.JsonConverter.scoreToJson(score);
const range=(start:[number,number],end:[number,number])=>({kind:'range' as const,range:{start:{bar:start[0],tick:start[1]},end:{bar:end[0],tick:end[1]},lanes:[{track:0,staff:0,voice:0}]}});
const decode=(clip:MusicClip)=>{const score=scoreFromJson(clip.scoreJson,new Settings());restoreNoteLinks(score,clip.links.map(link=>({...link,slideOutType:link.slideOutType??undefined})));return score;};
const beatsOf=(score:model.Score,bar:number)=>score.tracks[0].staves[0].bars[bar].voices[0].beats;
const total=(score:model.Score,bar:number)=>beatsOf(score,bar).reduce((sum,beat)=>sum+rhythmTicks(beat),0);
const shapes=(score:model.Score,bar:number)=>beatsOf(score,bar).map(beat=>[beat.duration,beat.dots]);
/** Bar 0 becomes [first, then quarters]; `first` is a sustained beat of the given written length. */
function sustained(duration:number,dots=0,quarters=0) {
  const score=music(),bar=score.tracks[0].staves[0].bars[0],voice=bar.voices[0];
  const lead=voice.beats[0];lead.duration=duration;lead.dots=dots;voice.beats=[lead];
  for(let index=0;index<quarters;index++){const beat=new model.Beat();beat.duration=4;beat.isEmpty=false;const note=new model.Note();note.string=5;note.fret=2;beat.addNote(note);voice.addBeat(beat);}
  return scoreFromJson(json(score),new Settings());
}

it('a range starting inside a sustained beat copies only the tail as tied-free exact time',()=>{
  const score=sustained(2,0,2),before=json(score),clip=makeMusicClip(score,range([0,480],[1,0]),'singleTrack'),copy=decode(clip);
  expect(total(copy,0)).toBe(1440+1920);expect(shapes(copy,0)[0]).toEqual([4,1]);expect(clip.links).toEqual([]);expect(json(score)).toBe(before);
});
it('a range ending inside a sustained beat copies only the head and drops the link to the excluded remainder',()=>{
  const score=sustained(2,0,2),before=json(score),clip=makeMusicClip(score,range([0,0],[0,480]),'singleTrack'),copy=decode(clip);
  expect(total(copy,0)).toBe(480);expect(shapes(copy,0)).toEqual([[8,0]]);expect(clip.links).toEqual([]);expect(json(score)).toBe(before);
});
it('cuts on both sides leave exactly the middle',()=>{
  const score=sustained(1),clip=makeMusicClip(score,range([0,960],[0,2880]),'singleTrack'),copy=decode(clip);
  expect(total(copy,0)).toBe(1920);expect(shapes(copy,0)).toEqual([[2,0]]);
});
it('a dotted note cut exactly splits into plain written lengths',()=>{
  const score=sustained(2,1,0),clip=makeMusicClip(score,range([0,0],[0,960]),'singleTrack');
  expect(total(decode(clip),0)).toBe(960);expect(shapes(decode(clip),0)).toEqual([[4,0]]);
  const tail=makeMusicClip(score,range([0,960],[0,2880]),'singleTrack');expect(shapes(decode(tail),0)).toEqual([[2,0]]);
});
it.each([
  [model.Rasgueado.Ii,480],
  [model.Rasgueado.PmpAnapaest,240],
  [model.Rasgueado.MiiTriplet,320],
  [model.Rasgueado.Ppp,240],
  [model.Rasgueado.Peami,192],
] as const)('copies and cuts complete strokes at an exact rasgueado edge (%s)',(pattern,edge)=>{
  const source=sustained(4,0,3),beat=beatsOf(source,0)[0];
  beat.rasgueado=pattern;
  const first=beat.notes[0];first.accentuated=model.AccentuationType.Normal;
  beat.addNote(Object.assign(new model.Note(),{string:3,fret:5,dynamics:model.DynamicValue.P}));
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(n=>[n.key,n.startTick,n.endTick,n.velocity]);
  const original=attacks(source),head=range([0,0],[0,edge]),tail=range([0,edge],[0,960]);
  const prefix=original.filter(([,start])=>start<edge);
  const suffix=original.filter(([,start])=>start>=edge&&start<960).map(([key,start,end,velocity])=>[key,start-edge,end-edge,velocity]);
  expect(prefix).toHaveLength(2);
  expect(suffix.length).toBeGreaterThanOrEqual(2);
  for(const [selection,expected] of [[head,prefix],[tail,suffix]] as const){
    const clip=makeMusicClip(source,selection,'singleTrack');
    expect(attacks(decode(clip))).toEqual(expected);
    const timing=(notes:number[][])=>notes.map(note=>note.slice(0,3));
    expect(timing(attacks(loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings())))).toEqual(timing(expected));
  }
  const edit=cutCommandFor(source,head);
  expect(edit).toMatchObject({type:'cutSelection',preserveRasgueado:true});
  expect(()=>validateParityCommand(edit)).not.toThrow();
  applyRangeEdit(source,JSON.parse(JSON.stringify(edit)));
  const after=scoreFromJson(json(source),new Settings());
  expect(attacks(after)).toEqual(original.filter(([,start])=>start>=edge));
});

it('refuses a range inside a single rasgueado stroke without changing the score',()=>{
  const source=sustained(4,0,3),beat=beatsOf(source,0)[0];beat.rasgueado=model.Rasgueado.Ii;
  beat.addNote(Object.assign(new model.Note(),{string:3,fret:5}));
  const before=json(source),selection=range([0,0],[0,240]);
  expect(()=>makeMusicClip(source,selection,'singleTrack')).toThrow(/rasgueado stroke/i);
  expect(()=>applyRangeEdit(source,cutCommandFor(source,selection))).toThrow(/rasgueado stroke/i);
  expect(json(source)).toBe(before);
  expect(()=>applyRangeEdit(source,{type:'cutSelection',selection})).not.toThrow();
});

it.each([[model.BrushType.BrushDown,240],[model.BrushType.ArpeggioUp,360]] as const)('keeps delayed string attacks on the correct side of an exact brush cut (%s, %s ticks)',(type,edge)=>{
  const source=sustained(4,0,3),beat=beatsOf(source,0)[0];
  beat.brushType=type;beat.brushDuration=480;
  beat.addNote(Object.assign(new model.Note(),{string:1,fret:5}));
  beat.addNote(Object.assign(new model.Note(),{string:3,fret:5}));
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(n=>[n.startTick,n.key,n.endTick]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const original=attacks(source).slice(0,3);
  expect(original.map(([start])=>start)).toEqual([0,240,480]);
  const sortAttacks=(a:number[],b:number[])=>a[0]-b[0]||a[1]-b[1];
  const before=json(source),head=range([0,0],[0,edge]),tail=range([0,edge],[0,960]);
  expect(attacks(decode(makeMusicClip(source,head,'singleTrack')))).toEqual(original.filter(([start])=>start<edge).map(([start,key])=>[start,key,edge]));
  const clip=makeMusicClip(source,tail,'singleTrack');
  const expected=original.map(([start,key,end])=>[Math.max(0,start-edge),key,end-edge]).sort(sortAttacks);
  expect(attacks(decode(clip))).toEqual(expected);
  expect(attacks(loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()))).toEqual(expected);
  expect(json(source)).toBe(before);
  const edit=cutCommandFor(source,head);
  expect(edit).toMatchObject({type:'cutSelection',preserveBrush:true});
  expect(()=>validateParityCommand(edit)).not.toThrow();
  applyRangeEdit(source,JSON.parse(JSON.stringify(edit)));
  expect(attacks(scoreFromJson(json(source),new Settings())).slice(0,3)).toEqual(expected.map(([start,key,end])=>[start+edge,key,end+edge]));
});

it('refuses an unrepresentable delayed brush attack without changing the source',()=>{
  const source=sustained(4,0,3),beat=beatsOf(source,0)[0];
  beat.brushType=model.BrushType.BrushDown;beat.brushDuration=482;
  beat.addNote(Object.assign(new model.Note(),{string:1,fret:5}));
  beat.addNote(Object.assign(new model.Note(),{string:3,fret:5}));
  const before=json(source),prefix=range([0,0],[0,240]);
  const head=decode(makeMusicClip(source,prefix,'singleTrack'));
  expect(buildPlaybackPlan(head,0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,240]]);
  expect(()=>makeMusicClip(source,range([0,0],[0,480]),'singleTrack')).toThrow(/string attack timing/);
  expect(()=>applyRangeEdit(source,cutCommandFor(source,prefix))).toThrow(/string attack timing/);
  expect(json(source)).toBe(before);
  const throughSweep=range([0,0],[0,720]);
  applyRangeEdit(source,cutCommandFor(source,throughSweep));
  expect(buildPlaybackPlan(scoreFromJson(json(source),new Settings()),0).notes.slice(0,3).map(note=>[note.startTick,note.endTick]))
    .toEqual([[720,960],[720,960],[720,960]]);
});

it('copies the dead-note attack once and copies its written tail as silence',()=>{
  const source=sustained(2,0,1);note0(source).isDead=true;
  const first=buildPlaybackPlan(source,0).notes[0],before=json(source);
  const head=makeMusicClip(source,range([0,0],[0,480]),'singleTrack'),copy=decode(head);
  expect(note0(copy).isDead).toBe(true);
  expect(head.links).toEqual([]);
  expect(buildPlaybackPlan(copy,0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,first.endTick]]);
  expect(note0(loadInterchangeScore(guitarProCopyScore(head).bytes,new Settings())).isDead).toBe(true);
  const tail=makeMusicClip(source,range([0,480],[0,1920]),'singleTrack');
  expect(total(decode(tail),0)).toBe(1440);
  expect(buildPlaybackPlan(decode(tail),0).notes).toEqual([]);
  expect(json(source)).toEqual(before);
});

it('copies a dead slap at its written onset and treats its remaining duration as silence',()=>{
  const score=sustained(2,0,2);beatsOf(score,0)[0].deadSlapped=true;
  const source=scoreFromJson(json(score),new Settings()),before=json(source);
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(note=>[note.key,note.startTick,note.endTick,note.articulation]);
  const original=attacks(source).filter(note=>note[1]===0);
  expect(original).toHaveLength(6);
  const head=makeMusicClip(source,range([0,0],[0,960]),'singleTrack');
  const tail=makeMusicClip(source,range([0,960],[0,1920]),'singleTrack');
  expect(total(decode(head),0)).toBe(960);
  expect(attacks(decode(head))).toEqual(original);
  const stagedHead=loadInterchangeScore(guitarProCopyScore(head).bytes,new Settings());
  expect(beatsOf(stagedHead,0)[0].deadSlapped).toBe(true);
  expect(beatsOf(stagedHead,0)[0].notes).toEqual([]);
  expect(attacks(stagedHead)).toEqual(original);
  expect(total(decode(tail),0)).toBe(960);
  expect(attacks(decode(tail))).toEqual([]);
  const {bytes}=guitarProCopyScore(tail);
  expect(attacks(loadInterchangeScore(bytes,new Settings()))).toEqual([]);
  expect(()=>makeMusicClip(source,range([0,30],[0,1920]),'singleTrack')).toThrow(/dead note/);
  expect(json(source)).toBe(before);
});

it.each([false,true])('cuts an exact dead-slap range while preserving only the unselected attack (starts after attack: %s)',tail=>{
  const input=sustained(2,0,2);beatsOf(input,0)[0].deadSlapped=true;
  const score=scoreFromJson(json(input),new Settings()),selection=tail?range([0,960],[0,1920]):range([0,0],[0,960]);
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(note=>[note.key,note.startTick,note.endTick,note.articulation]);
  const before=attacks(score),edit=cutCommandFor(score,selection);
  expect(edit).toMatchObject({type:'cutSelection',selection,preserveDeadSlap:true});
  expect(()=>validateParityCommand(edit)).not.toThrow();
  applyRangeEdit(score,edit);
  const reopened=scoreFromJson(json(score),new Settings());
  expect(attacks(reopened)).toEqual(tail?before:before.filter(note=>note[1]!==0));
  expect(total(reopened,0)).toBe(3840);
});

it('preserves a split staccato release in Copy, Guitar Pro staging and new Cut replay',()=>{
  const score=sustained(2,0,2);
  note0(score).isStaccato=true;
  const attacks=(part:model.Score)=>buildPlaybackPlan(part,0).notes.filter(n=>n.startTick<1920).map(n=>[n.startTick,n.endTick]);
  const head=makeMusicClip(score,range([0,0],[0,960]),'singleTrack');
  const tail=makeMusicClip(score,range([0,960],[0,1920]),'singleTrack');
  const inside=makeMusicClip(score,range([0,480],[0,1440]),'singleTrack');
  expect(attacks(score)).toEqual([[0,960]]);
  expect(attacks(decode(head))).toEqual([[0,960]]);
  expect(attacks(decode(tail))).toEqual([]);
  expect(attacks(decode(inside))).toEqual([[0,480]]);
  expect(attacks(loadInterchangeScore(guitarProCopyScore(head).bytes,new Settings()))).toEqual([[0,960]]);
  expect(attacks(loadInterchangeScore(guitarProCopyScore(tail).bytes,new Settings()))).toEqual([]);
  const selection=range([0,960],[0,1920]);
  const legacy=scoreFromJson(json(score),new Settings());
  applyRangeEdit(legacy,{type:'cutSelection',selection});
  expect(attacks(legacy)).toEqual([[0,480]]);
  const command=cutCommandFor(score,selection);
  expect(command).toEqual({type:'cutSelection',selection,preserveStaccato:true});
  applyRangeEdit(score,command);
  expect(attacks(score)).toEqual([[0,960]]);
  expect(total(score,0)).toBe(3840);
});

it('keeps a held chord tone beyond the release of a neighboring staccato tone',()=>{
  const raw=sustained(2,0,2),beat=beatsOf(raw,0)[0];
  note0(raw).isStaccato=true;
  beat.addNote(Object.assign(new model.Note(),{string:1,fret:9}));
  const score=scoreFromJson(json(raw),new Settings());
  const selection=range([0,960],[0,1920]);
  const copied=decode(makeMusicClip(score,selection,'singleTrack'));
  expect(buildPlaybackPlan(copied,0).notes.map(note=>[note.key,note.startTick,note.endTick])).toEqual([[49,0,960]]);
  note0(score).isPalmMute=true;
  const before=json(score);
  expect(()=>makeMusicClip(score,selection,'singleTrack')).toThrow(/staccato release/);
  expect(()=>applyRangeEdit(score,cutCommandFor(score,selection))).toThrow(/staccato release/);
  expect(json(score)).toBe(before);
});

it('keeps a trill’s auxiliary-first phase through Copy, Cut and Guitar Pro staging',()=>{
  const source=sustained(2,0,1),origin=note0(source);
  const base=origin.realValue,auxiliary=base+2,next=note0(source,0,1).realValue;
  Object.assign(origin,{trillValue:auxiliary,trillSpeed:model.Duration.Sixteenth});
  const selection=range([0,240],[0,1200]),before=json(source);
  const clip=makeMusicClip(source,selection,'singleTrack'),copy=decode(clip);
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(note=>[note.key,note.startTick,note.endTick]);
  const expected=[[auxiliary,0,240],[base,240,480],[auxiliary,480,720],[base,720,960]];
  expect(attacks(copy)).toEqual(expected);
  expect(clip.links).toEqual([]);
  const {bytes}=guitarProCopyScore(clip);
  const stage=loadInterchangeScore(bytes,new Settings());
  expect(attacks(stage)).toEqual(expected);
  expect(strFromU8(unzipSync(bytes)['Content/score.gpif'])).toContain('<XProperty id="688062467"><Int>120</Int></XProperty>');
  expect(json(source)).toEqual(before);

  applyCutSelection(source,selection);
  const result=scoreFromJson(json(source),new Settings());
  expect(attacks(result).slice(0,5)).toEqual([[base,0,240],[auxiliary,1200,1440],[base,1440,1680],[auxiliary,1680,1920],[next,1920,2880]]);
});

it('refuses a written measure edge inside a trill pulse without mutating the score',()=>{
  const score=sustained(2,0,1);Object.assign(note0(score),{trillValue:note0(score).realValue+2,trillSpeed:model.Duration.Sixteenth});
  const before=json(score),selection=range([0,120],[0,480]);
  expect(()=>makeMusicClip(score,selection,'singleTrack')).toThrow(/trilled/);
  expect(()=>applyCutSelection(score,selection)).toThrow(/trilled/);
  expect(json(score)).toEqual(before);
});

it.each([model.Duration.Eighth,model.Duration.ThirtySecond])('keeps an auxiliary-first split at trill speed %i',trillSpeed=>{
  const score=sustained(2,0,1),note=note0(score),base=note.realValue,pulse=3840/trillSpeed;
  Object.assign(note,{trillValue:base+2,trillSpeed});
  const copied=decode(makeMusicClip(score,range([0,pulse],[0,pulse*3]),'singleTrack'));
  expect(buildPlaybackPlan(copied,0).notes.map(note=>[note.key,note.startTick,note.endTick])).toEqual([[base+2,0,pulse],[base,pulse,pulse*2]]);
  expect(note0(copied).trillSpeed).toBe(trillSpeed);
});

it('keeps the original tremolo-picked attacks through Copy, Cut and Guitar Pro staging',()=>{
  const score=sustained(2,0,2),head=beatsOf(score,0)[0],pitch=head.notes[0].realValue;
  head.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:3});
  const attacks=(part:model.Score)=>buildPlaybackPlan(part,0).notes.filter(note=>note.key===pitch&&note.startTick<3840).map(note=>[note.startTick,note.endTick]);
  const expected=Array.from({length:8},(_,i)=>[240*i,240*(i+1)]);
  expect(attacks(score)).toEqual(expected);
  const selection=range([0,240],[0,960]),clip=makeMusicClip(score,selection,'singleTrack'),copy=decode(clip);
  expect(attacks(copy)).toEqual(expected.slice(0,3));
  const native=guitarProCopyScore(clip),settings=new Settings(),staged=loadInterchangeScore(native.bytes,settings);
  expect(strFromU8(unzipSync(native.bytes)['Content/score.gpif'])).toContain('<Tremolo>1/4</Tremolo>');
  restoreGpClipboardEffects(staged,settings);
  expect(attacks(staged)).toEqual(expected.slice(0,3));
  expect(clip.links).toEqual([]);
  expect(attacks(score)).toEqual(expected);
  applyCutSelection(score,selection);
  expect(attacks(scoreFromJson(json(score),new Settings()))).toEqual([expected[0],...expected.slice(4)]);
});

it.for([
  {rhythm:'dotted half',duration:2,dots:1,ratio:null,pulse:360,nativeRate:'3/8'},
  {rhythm:'quarter triplet',duration:4,dots:0,ratio:[3,2],pulse:160,nativeRate:'1/6'},
] as const)('keeps $rhythm tremolo attacks through Copy, Cut and Guitar Pro staging',({duration,dots,ratio,pulse,nativeRate})=>{
  const source=sustained(duration,dots,1),head=beatsOf(source,0)[0],pitch=head.notes[0].realValue;
  if(ratio)[head.tupletNumerator,head.tupletDenominator]=ratio;
  head.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:ratio?2:3});
  const score=scoreFromJson(json(source),new Settings()),before=json(score),length=rhythmTicks(beatsOf(score,0)[0]);
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.filter(note=>note.key===pitch&&note.startTick<length)
    .map(note=>[note.startTick,note.endTick]);
  const original=Array.from({length:length/pulse},(_,i)=>[i*pulse,(i+1)*pulse]);
  expect(attacks(score)).toEqual(original);
  const selection=range([0,pulse],[0,pulse*3]),clip=makeMusicClip(score,selection,'singleTrack');
  expect(attacks(decode(clip))).toEqual(original.slice(0,2));
  const {bytes}=guitarProCopyScore(clip),settings=new Settings(),native=loadInterchangeScore(bytes,settings);
  expect(strFromU8(unzipSync(bytes)['Content/score.gpif'])).toContain(`<Tremolo>${nativeRate}</Tremolo>`);
  restoreGpClipboardEffects(native,settings);
  expect(attacks(native)).toEqual(original.slice(0,2));
  expect(json(score)).toBe(before);
  applyCutSelection(score,selection);
  expect(attacks(scoreFromJson(json(score),new Settings()))).toEqual([original[0],...original.slice(3)]);
});

it('retains an exact dotted tremolo internally when Guitar Pro cannot time its odd-length pulses',()=>{
  const score=sustained(4,1,1);
  beatsOf(score,0)[0].tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:5});
  const clip=makeMusicClip(score,range([0,90],[0,270]),'singleTrack');
  expect(buildPlaybackPlan(decode(clip),0).notes.map(note=>note.startTick)).toEqual([0,45,90,135]);
  expect(()=>guitarProCopyScore(clip)).toThrow(/Guitar Pro cannot preserve this tremolo rate/);
});

it.for([
  { name:'dotted quarter', dots:1, ratio:false, length:1440, count:6 },
  { name:'quarter triplet', dots:0, ratio:true, length:640, count:3 },
] as const)('preserves the fixed native picking interval of a $name through clipboard replay',({dots,ratio,length,count})=>{
  const settings=new Settings(),source=sustained(4,dots,1),beat=beatsOf(source,0)[0],file='Content/score.gpif';
  if(ratio){beat.tupletNumerator=3;beat.tupletDenominator=2;}
  beat.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:2});
  const bytes=unzipSync(exportGpInterchange(source,settings));
  const xml=strFromU8(bytes[file]).replace(/<Tremolo>[^<]+<\/Tremolo>/,'<Tremolo>1/4</Tremolo>');
  const raw=new DOMParser().parseFromString(xml,'application/xml');
  const voiceBeats=raw.querySelectorAll('GPIF > Voices > Voice > Beats');
  // Guitar Pro references the same beat definitions from different voices.
  voiceBeats[1].textContent=voiceBeats[0].textContent;
  bytes[file]=strToU8(new XMLSerializer().serializeToString(raw));
  const native=loadInterchangeScore(zipSync(bytes),settings);
  restoreGpClipboardEffects(native,settings);
  const pitch=note0(native).realValue;
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.filter(note=>note.key===pitch&&note.startTick<length)
    .map(note=>[note.startTick,note.endTick]);
  const expected=Array.from({length:count},(_,i)=>[i*240,(i+1)*240]);
  expect(attacks(native)).toEqual(expected);
  expect(buildPlaybackPlan(native,0).notes.filter(note=>note.key===pitch&&note.startTick>=3840&&note.startTick<3840+length)
    .map(note=>[note.startTick-3840,note.endTick-3840])).toEqual(expected);
  const clip=makeMusicClip(native,range([0,0],[0,length]),'singleTrack'),replayed=decode(clip);
  expect(shapes(replayed,0)).toEqual([[4,dots]]);
  expect(beatsOf(replayed,0)[0].hasTuplet).toBe(ratio);
  expect(attacks(replayed)).toEqual(expected);
  const destination=preparePasteMusic(music(),{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],count:1,placement:'currentBar',
    filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false},
  }}).score;
  expect(attacks(scoreFromJson(json(destination),settings))).toEqual(expected);
  const staged=guitarProCopyScore(clip);
  expect(strFromU8(unzipSync(staged.bytes)[file])).toContain('<Tremolo>1/4</Tremolo>');
  const readBack=loadInterchangeScore(staged.bytes,settings);
  restoreGpClipboardEffects(readBack,settings);
  expect(attacks(readBack)).toEqual(expected);
  if(!ratio){
    const selected=range([0,480],[0,1200]);
    expect(attacks(decode(makeMusicClip(native,selected,'singleTrack')))).toEqual(expected.slice(0,3));
    applyCutSelection(native,selected);
    expect(attacks(scoreFromJson(json(native),settings))).toEqual([...expected.slice(0,2),expected[5]]);
  }else{
    const before=json(native),invalid=range([0,240],[0,400]);
    expect(()=>makeMusicClip(native,invalid,'singleTrack')).toThrow(/tremolo/i);
    expect(()=>applyCutSelection(native,invalid)).toThrow(/tremolo/i);
    expect(json(native)).toBe(before);
    for(const [from,to] of [[0,240],[240,480],[240,640],[480,640]]){
      const selected=range([0,from],[0,to]),excerpt=makeMusicClip(native,selected,'singleTrack');
      const copied=expected.filter(([start])=>start>=from&&start<to).map(([start,end])=>[start-from,end-from]);
      expect(attacks(decode(excerpt))).toEqual(copied);
      expect(total(decode(excerpt),0)).toBe(to-from);
      const stagedExcerpt=loadInterchangeScore(guitarProCopyScore(excerpt).bytes,settings);
      restoreGpClipboardEffects(stagedExcerpt,settings);
      expect(attacks(stagedExcerpt)).toEqual(copied);
      const cut=scoreFromJson(before,settings);
      applyCutSelection(cut,selected);
      expect(attacks(scoreFromJson(json(cut),settings))).toEqual(expected.filter(([start])=>start<from||start>=to));
    }
    const notes=buildPlaybackPlan(native,0).notes.map(note=>[note.startTick,note.endTick,note.key]);
    applyRangeEdit(native,{type:'transposeSelection',exactRange:true,semitones:2,selection:range([0,480],[0,640])});
    expect(buildPlaybackPlan(scoreFromJson(json(native),settings),0).notes.map(note=>[note.startTick,note.endTick,note.key]))
      .toEqual(notes.map(([start,end,key])=>[start,end,key+(start===480?2:0)]));
  }
});

it('refuses a second range edge inside the original tremolo pulse without changing the score',()=>{
  const score=sustained(2,0,2),beat=beatsOf(score,0)[0];
  beat.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:3});
  const before=json(score),selection=range([0,1680],[0,1800]);
  expect(()=>makeMusicClip(score,selection,'singleTrack')).toThrow(/tremolo/i);
  expect(()=>applyCutSelection(score,selection)).toThrow(/tremolo/i);
  expect(json(score)).toEqual(before);
});

it('new Cut commands preserve the tremolo rate and saved cuts without the flag keep their original marks',()=>{
  const score=sustained(2,0,2),beat=beatsOf(score,0)[0];
  beat.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:3});
  const selection=range([0,0],[0,960]),old=scoreFromJson(json(score),new Settings());
  const edit=cutCommandFor(score,selection);
  expect(edit).toEqual({type:'cutSelection',selection,preserveTremolo:true});
  applyRangeEdit(old,{type:'cutSelection',selection});
  applyRangeEdit(score,edit);
  expect(beatsOf(old,0)[1].tremoloPicking?.marks).toBe(3);
  expect(beatsOf(score,0)[1].tremoloPicking?.marks).toBe(2);
});

it('cuts a mixed chord without retriggering its dead note or moving the next note',()=>{
  const source=sustained(2,0,1),beat=beatsOf(source,0)[0];
  beat.addNote(Object.assign(new model.Note(),{string:4,fret:5,isDead:true}));
  const selection=range([0,480],[0,1440]);
  const copy=decode(makeMusicClip(source,selection,'singleTrack'));
  expect(beatsOf(copy,0)[0].notes.map(note=>note.isDead)).toEqual([false]);
  applyCutSelection(source,selection);
  const written=beatsOf(source,0);
  expect(written.map(piece=>piece.notes.map(note=>note.isDead))).toEqual([[false,true],[],[false],[false]]);
  const plan=buildPlaybackPlan(scoreFromJson(json(source),new Settings()),0);
  expect(plan.notes.filter(note=>note.articulation==='dead').map(note=>[note.startTick,note.endTick])).toEqual([[0,60]]);
  expect(plan.notes.some(note=>note.startTick===1920)).toBe(true);
});

it('refuses a written split that would shorten the dead-note attack',()=>{
  const score=sustained(2,0,1);note0(score).isDead=true;
  score.masterBars[0].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,240,2)];
  const before=json(score),selection=range([0,60],[0,480]);
  expect(()=>makeMusicClip(score,selection,'singleTrack')).toThrow(/dead note/);
  expect(()=>applyCutSelection(score,selection)).toThrow(/dead note/);
  expect(json(score)).toEqual(before);
});
it('copies and cuts an overridden length when every piece has an exact written rhythm',()=>{
  const input=sustained(4,3,1);
  beatsOf(input,0)[0].overrideDisplayDuration=1800;
  const score=scoreFromJson(json(input),new Settings()),before=json(score),selection=range([0,1320],[0,1800]);
  const clip=makeMusicClip(score,selection,'singleTrack'),copied=decode(clip);
  expect(shapes(copied,0)).toEqual([[8,0]]);
  expect(beatsOf(copied,0)[0].overrideDisplayDuration).toBeUndefined();
  expect(buildPlaybackPlan(copied,0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,480]]);
  const gp=guitarProCopyScore(clip),staged=loadInterchangeScore(gp.bytes,new Settings());
  expect(gp.beats).toBe(1);
  expect(buildPlaybackPlan(staged,0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,480]]);
  expect(json(score)).toEqual(before);

  applyCutSelection(score,selection);
  expect(shapes(score,0)).toEqual([[4,0],[16,1],[8,0],[4,0]]);
  expect(beatsOf(score,0).map(beat=>[rhythmTicks(beat),beat.notes.length,beat.overrideDisplayDuration])).toEqual([
    [960,1,undefined],[360,1,undefined],[480,0,undefined],[960,1,undefined],
  ]);
  const cut=scoreFromJson(json(score),new Settings());
  expect(buildPlaybackPlan(cut,0).notes.slice(0,2).map(note=>[note.startTick,note.endTick])).toEqual([[0,1320],[1800,2760]]);
});

it('copies through a generated lower-voice rest and preserves the following attacks on Cut',()=>{
  const input=music(),staff=input.tracks[0].staves[0];
  for(const bar of staff.bars){
    const voice=new model.Voice();bar.addVoice(voice);
    if(bar.index>0)voice.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
  }
  const lower=staff.bars[0].voices[1];
  const lead=Object.assign(new model.Beat(),{duration:16,tupletNumerator:3,tupletDenominator:2});
  lead.addNote(Object.assign(new model.Note(),{string:5,fret:3}));lower.addBeat(lead);
  for(const rest of restBeats(3680))lower.addBeat(rest);
  expect(rhythmTicks(lower.beats[1])).toBe(3600);
  const source=scoreFromJson(json(input),new Settings()),before=json(source);
  const selection=range([0,0],[0,1920]);selection.range.lanes.push({track:0,staff:0,voice:1});
  const attacks=(score:model.Score)=>buildPlaybackPlan(score,0).notes.map(note=>[note.source.target.voice,note.key,note.startTick,note.endTick]);
  const expected=attacks(source).filter(note=>note[2]<1920);
  const clip=makeMusicClip(source,selection,'singleTrack'),copied=decode(clip);
  expect(copied.tracks[0].staves[0].bars[0].voices.map(voice=>voice.calculateDuration())).toEqual([1920,1920]);
  expect(attacks(copied)).toEqual(expected);
  const native=guitarProCopyScore(clip),staged=loadInterchangeScore(native.bytes,new Settings());
  expect(attacks(staged)).toEqual(expected);
  expect(staged.tracks[0].staves[0].bars[0].voices.map(voice=>voice.calculateDuration())).toEqual([3840,3840]);
  expect(json(source)).toBe(before);
  expect(makeMusicClip(source,selection,'singleTrack',{cut:true})).toEqual(clip);
  const following=attacks(source).filter(note=>note[2]>=1920);
  applyCutSelection(source,selection,true);
  expect(attacks(scoreFromJson(json(source),new Settings()))).toEqual(following);
});
it('pieces inside the selection are tied in sequence and paste as valid ties',()=>{
  const score=sustained(2,0,0),clip=makeMusicClip(score,range([0,0],[0,1200]),'singleTrack'),copy=decode(clip);
  expect(shapes(copy,0)).toEqual([[4,0],[16,0]]);expect(clip.links.map(link=>link.kind)).toEqual(['tie']);expect(total(copy,0)).toBe(1200);
  const destination=music(),command:ClipboardCommand={type:'pasteMusic',clip,options:{target:{track:0,staff:0,bar:1,voice:0,beat:0},destinations:[{sourceTrack:0,track:0,staffMap:[0]}],count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false}}};
  const result=preparePasteMusic(destination,command).score,pasted=result.tracks[0].staves[0].bars[1].voices[0].beats;
  expect(pasted[0].notes[0].tieDestination).toBe(pasted[1].notes[0]);expect(pasted[1].notes[0].isTieDestination).toBe(true);
});
it('a chord ties every note',()=>{
  const score=sustained(2,0,0),beat=beatsOf(score,0)[0],extra=new model.Note();extra.string=4;extra.fret=2;beat.addNote(extra);
  const clip=makeMusicClip(score,range([0,0],[0,1200]),'singleTrack');expect(clip.links.filter(link=>link.kind==='tie')).toHaveLength(2);expect(decode(clip).tracks[0].staves[0].bars[0].voices[0].beats[1].notes).toHaveLength(2);
});
it('a cut across a barline copies the tail of one measure and the head of the next',()=>{
  const score=music(),staff=score.tracks[0].staves[0];
  for(const bar of [0,1]){const voice=staff.bars[bar].voices[0],lead=voice.beats[0];lead.duration=1;voice.beats=[lead];}
  const copy=scoreFromJson(json(score),new Settings()),clip=makeMusicClip(copy,range([0,2880],[1,480]),'singleTrack'),result=decode(clip);
  expect(total(result,0)).toBe(960);expect(total(result,1)).toBe(480);expect(shapes(result,0)).toEqual([[4,0]]);expect(shapes(result,1)).toEqual([[8,0]]);
});
it('copies from and cuts inside a short free-time measure without changing later onsets',()=>{
  const input=sustained(2,0,1);
  Object.assign(input.masterBars[0],{isFreeTime:true,isAnacrusis:true});
  const source=scoreFromJson(json(input),new Settings()),before=json(source),selection=range([0,480],[0,1440]);
  const clip=makeMusicClip(source,selection,'singleTrack');
  expect(buildPlaybackPlan(decode(clip),0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,960]]);
  const {bytes}=guitarProCopyScore(clip);
  expect(buildPlaybackPlan(loadInterchangeScore(bytes,new Settings()),0).notes.map(note=>[note.startTick,note.endTick])).toEqual([[0,960]]);
  expect(json(source)).toEqual(before);

  applyCutSelection(source,selection);
  const after=scoreFromJson(json(source),new Settings());
  expect(shapes(after,0)).toEqual([[8,0],[4,0],[8,0],[4,0]]);
  expect(after.masterBars[0].isFreeTime).toBe(true);
  expect(buildPlaybackPlan(after,0).notes.slice(0,4).map(note=>[note.startTick,note.endTick])).toEqual([
    [0,480],[1440,1920],[1920,2880],[2880,3840],
  ]);
});
it('a tuplet beat splits into the same tuplet or refuses',()=>{
  const score=sustained(8,0,0),lead=beatsOf(score,0)[0];lead.tupletNumerator=3;lead.tupletDenominator=2;
  const clip=makeMusicClip(score,range([0,0],[0,160]),'singleTrack'),piece=beatsOf(decode(clip),0)[0];
  expect([piece.duration,piece.tupletNumerator,piece.tupletDenominator]).toEqual([16,3,2]);expect(total(decode(clip),0)).toBe(160);
  expect(()=>makeMusicClip(score,range([0,0],[0,1]),'singleTrack')).toThrow(/exact written length/);
});
it('copies a straight bend tail at the current pitch, with the original endpoint and no source edit',()=>{
  const score=sustained(2,0,0),note=beatsOf(score,0)[0].notes[0];note.bendType=model.BendType.Bend;note.addBendPoint(new model.BendPoint(0,0));note.addBendPoint(new model.BendPoint(60,4));
  const before=json(score),clip=makeMusicClip(score,range([0,960],[0,1920]),'singleTrack'),copy=decode(clip);
  const points=(part:model.Score)=>beatsOf(part,0)[0].notes[0].bendPoints?.map(point=>[point.offset,point.value]);
  expect(points(copy)).toEqual([[0,2],[60,4]]);expect(clip.links).toEqual([]);expect(clip.held).toBeUndefined();
  const [sounding]=buildPlaybackPlan(copy,0).notes;
  expect([sounding.startTick,sounding.endTick]).toEqual([0,960]);
  expect([sounding.pitch[0].semitones,sounding.pitch.at(-1)!.semitones]).toEqual([1,2]);
  for(const point of sounding.pitch)expect(point.semitones).toBeCloseTo(1+point.tick/960,2);
  const native=guitarProCopyScore(clip);
  expect(native.beats).toBe(1);
  expect(points(loadInterchangeScore(native.bytes,new Settings()))).toEqual([[0,2],[60,4]]);
  expect(json(score)).toBe(before);
});
it('keeps one attack when the selected part of a straight bend uses tied pieces',()=>{
  const score=sustained(1),note=beatsOf(score,0)[0].notes[0];note.bendType=model.BendType.Bend;note.addBendPoint(new model.BendPoint(0,0));note.addBendPoint(new model.BendPoint(60,8));
  const clip=makeMusicClip(score,range([0,480],[0,2160]),'singleTrack'),copy=decode(clip);
  expect(clip.links.map(link=>link.kind)).toEqual(['tie']);
  const notes=buildPlaybackPlan(copy,0).notes;
  expect(notes.map(n=>[n.startTick,n.endTick,n.pitch[0].semitones,n.pitch.at(-1)?.semitones])).toEqual([[0,1680,.5,2.25]]);
});
it('copies the tail of a straight whammy dive without restarting its pitch',()=>{
  const score=sustained(2,0,0),beat=beatsOf(score,0)[0];
  beat.whammyBarType=model.WhammyType.Dive;
  beat.addWhammyBarPoint(new model.BendPoint(0,0));beat.addWhammyBarPoint(new model.BendPoint(60,-4));
  const original=buildPlaybackPlan(score,0).notes[0];
  const clip=makeMusicClip(score,range([0,960],[0,1920]),'singleTrack'),copy=decode(clip);
  const points=(part:model.Score)=>beatsOf(part,0)[0].whammyBarPoints?.map(point=>[point.offset,point.value]);
  expect(points(copy)).toEqual([[0,-2],[60,-4]]);expect(clip.held).toBeUndefined();
  const [sounding]=buildPlaybackPlan(copy,0).notes;
  expect([sounding.startTick,sounding.endTick]).toEqual([0,960]);
  expect(original.pitch.at(-1)?.semitones).toBe(-2);
  expect([sounding.pitch[0].semitones,sounding.pitch.at(-1)?.semitones]).toEqual([-1,-2]);
  const native=guitarProCopyScore(clip);
  expect(points(loadInterchangeScore(native.bytes,new Settings()))).toEqual([[0,-2],[60,-4]]);
});
it.each([
  ['pre-bend release',model.BendType.PrebendRelease,4,0],
  ['pre-bend followed by a bend',model.BendType.PrebendBend,4,8],
  ['held pre-bend',model.BendType.Prebend,4,4],
  ['return from a pre-dive',model.WhammyType.PrediveDive,-4,0],
  ['held pre-dive',model.WhammyType.Predive,-4,-4],
  ['straight upward whammy',model.WhammyType.Dive,0,4],
  ['return from a raised whammy',model.WhammyType.PrediveDive,4,0],
  ['held raised whammy',model.WhammyType.Predive,4,4],
] as const)('keeps the pitch of a %s on both sides of an exact edge',(name,type,from,to)=>{
  const score=sustained(2,0,2),beat=beatsOf(score,0)[0],note=beat.notes[0],whammy=name.includes('pre-dive')||name.includes('whammy');
  const start=new model.BendPoint(0,from),end=new model.BendPoint(60,to);
  if(whammy){beat.whammyBarType=type as model.WhammyType;beat.addWhammyBarPoint(start);beat.addWhammyBarPoint(end);}
  else{note.bendType=type as model.BendType;note.addBendPoint(start);note.addBendPoint(end);}
  const points=(part:model.Score)=>{
    const first=beatsOf(part,0)[0];
    return (whammy?first.whammyBarPoints:first.notes[0].bendPoints)?.map(point=>[point.offset,point.value]);
  };
  const selection=range([0,960],[0,1920]),mid=(from+to)/2;
  const clip=makeMusicClip(score,selection,'singleTrack',{cut:true}),tail=decode(clip);
  expect(points(tail)).toEqual([[0,mid],[60,to]]);
  expect(points(loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()))).toEqual([[0,mid],[60,to]]);
  const [copied]=buildPlaybackPlan(tail,0).notes;
  expect([copied.startTick,copied.endTick,copied.pitch[0]?.semitones,copied.pitch.at(-1)?.semitones]).toEqual([0,960,mid/2,to/2]);
  applyCutSelection(score,selection);
  expect(points(score)).toEqual([[0,from],[60,mid]]);
  expect(beatsOf(score,0)[1].isRest).toBe(true);
  const [left,next]=buildPlaybackPlan(scoreFromJson(json(score),new Settings()),0).notes;
  expect([left.startTick,left.endTick,left.pitch[0]?.semitones,left.pitch.at(-1)?.semitones,next.startTick]).toEqual([0,960,from/2,mid/2,1920]);
});
it.each([1,-1])('keeps a whammy curve crossing neutral through two partial selection edges (%s)',sign=>{
  const score=sustained(2,0,2),source=beatsOf(score,0)[0];
  source.whammyBarType=model.WhammyType.PrediveDive;
  source.addWhammyBarPoint(new model.BendPoint(0,8*sign));
  source.addWhammyBarPoint(new model.BendPoint(60,-8*sign));
  const selection=range([0,480],[0,1440]),before=json(score);
  const clip=makeMusicClip(score,selection,'singleTrack'),copy=decode(clip);
  const points=(beat:model.Beat)=>beat.whammyBarPoints?.map(point=>[point.offset,point.value]);
  expect(points(beatsOf(copy,0)[0])).toEqual([[0,4*sign],[60,-4*sign]]);
  const [note]=buildPlaybackPlan(copy,0).notes;
  expect([note.startTick,note.endTick,note.pitch[0].semitones,note.pitch.at(-1)?.semitones]).toEqual([0,960,2*sign,-2*sign]);
  const left=note.pitch.filter(point=>point.tick<=480).at(-1)!,right=note.pitch.find(point=>point.tick>=480)!;
  const middle=left.tick===right.tick?left.semitones:left.semitones+(right.semitones-left.semitones)*(480-left.tick)/(right.tick-left.tick);
  expect(middle).toBeCloseTo(0,2);
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings());
  expect(points(beatsOf(staged,0)[0])).toEqual([[0,4*sign],[60,-4*sign]]);
  expect(makeMusicClip(score,selection,'singleTrack',{cut:true})).toEqual(clip);
  expect(json(score)).toEqual(before);

  applyCutSelection(score,selection);
  const [head,rest,tail]=beatsOf(score,0);
  expect([rhythmTicks(head),rhythmTicks(rest),rhythmTicks(tail)]).toEqual([480,960,480]);
  expect(points(head)).toEqual([[0,8*sign],[60,4*sign]]);
  expect(rest.isRest).toBe(true);expect(points(rest)).toBeUndefined();
  expect(points(tail)).toEqual([[0,-4*sign],[60,-8*sign]]);
});
it.each([1,-1])('keeps the turn of a pre-positioned whammy through two partial selection edges (%s)',sign=>{
  const score=sustained(2,0,2),source=beatsOf(score,0)[0];
  source.whammyBarType=model.WhammyType.Dip;
  for(const [offset,value] of [[0,4*sign],[30,-8*sign],[60,0]])source.addWhammyBarPoint(new model.BendPoint(offset,value));
  const selection=range([0,480],[0,1440]),clip=makeMusicClip(score,selection,'singleTrack'),copy=decode(clip);
  const points=(beat:model.Beat)=>beat.whammyBarPoints?.filter((point,index,all)=>!index||point.offset!==all[index-1].offset).map(point=>[point.offset,point.value]);
  const expected=[[0,-2*sign],[30,-8*sign],[60,-4*sign]];
  expect(points(beatsOf(copy,0)[0])).toEqual(expected);
  expect(points(beatsOf(loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()),0)[0])).toEqual(expected);
  const [note]=buildPlaybackPlan(copy,0).notes;
  expect([note.startTick,note.endTick,note.pitch[0].semitones,note.pitch.at(-1)?.semitones]).toEqual([0,960,-sign,-2*sign]);
  const turn=note.pitch.find(point=>point.semitones===-4*sign);
  expect(Math.abs((turn?.tick??0)-480)).toBeLessThanOrEqual(1);
  expect(makeMusicClip(score,selection,'singleTrack',{cut:true})).toEqual(clip);

  applyCutSelection(score,selection);
  const [head,rest,tail]=beatsOf(score,0);
  expect([rhythmTicks(head),rhythmTicks(rest),rhythmTicks(tail)]).toEqual([480,960,480]);
  expect(points(head)).toEqual([[0,4*sign],[60,-2*sign]]);
  expect(rest.isRest).toBe(true);expect(points(rest)).toBeUndefined();
  expect(points(tail)).toEqual([[0,-4*sign],[60,0]]);
});
it.each(['bend','whammy'] as const)('copies and cuts exact custom %s contours without dropping interior knees',kind=>{
  const score=sustained(1),beat=beatsOf(score,0)[0],note=beat.notes[0],sign=kind==='bend'?1:-1;
  const authored=[[0,0],[7.5,2],[15,2],[30,8],[37.5,6],[45,6],[52.5,4],[60,0]];
  if(kind==='bend'){
    note.bendType=model.BendType.Custom;
    for(const [offset,value] of authored)note.addBendPoint(new model.BendPoint(offset,value));
  }else{
    beat.whammyBarType=model.WhammyType.Custom;
    for(const [offset,value] of authored)beat.addWhammyBarPoint(new model.BendPoint(offset,value===0?0:value*sign));
  }
  const ordinate=(item:model.Beat)=>kind==='bend'?item.notes[0]?.bendPoints:item.whammyBarPoints;
  const curve=(item:model.Beat)=>ordinate(item)?.map(p=>[p.offset,Math.abs(p.value)]);
  const selection=range([0,960],[0,2880]),before=json(score);
  const clip=makeMusicClip(score,selection,'singleTrack'),excerpt=beatsOf(decode(clip),0)[0];
  expect(rhythmTicks(excerpt)).toBe(1920);
  expect(curve(excerpt)).toEqual([[0,2],[30,8],[45,6],[60,6]]);
  const [sounding]=buildPlaybackPlan(decode(clip),0).notes;
  expect([sounding.startTick,sounding.endTick,sounding.pitch[0].semitones,sounding.pitch.at(-1)?.semitones]).toEqual([0,1920,sign,3*sign]);
  expect(sounding.pitch.some(p=>Math.abs(p.tick-960)<=1&&p.semitones===4*sign)).toBe(true);
  expect(makeMusicClip(score,selection,'singleTrack',{cut:true})).toEqual(clip);
  expect(json(score)).toBe(before);
  const pasted=preparePasteMusic(music(),{type:'pasteMusic',clip,options:{target:{track:0,staff:0,bar:1,voice:0,beat:0},
    destinations:[{sourceTrack:0,track:0,staffMap:[0]}],count:1,placement:'currentBar',
    filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false}}}).score;
  expect(curve(beatsOf(pasted,1)[0])).toEqual(curve(excerpt));
  expect(rhythmTicks(beatsOf(pasted,1)[0])).toBe(1920);

  applyCutSelection(score,selection);
  const reopened=scoreFromJson(json(score),new Settings()),[head,rest,tail]=beatsOf(reopened,0);
  expect([rhythmTicks(head),rhythmTicks(rest),rhythmTicks(tail)]).toEqual([960,1920,960]);
  expect(curve(head)).toEqual([[0,0],[30,2],[60,2]]);
  expect(rest.isRest).toBe(true);expect(ordinate(rest)).toBeFalsy();
  expect(curve(tail)).toEqual([[0,6],[30,4],[60,0]]);
});
it.each(['bend and release','whammy dip','upward whammy and return'] as const)('keeps the turning point when a range cuts a %s',kind=>{
  const score=sustained(2,0,0),beat=beatsOf(score,0)[0],note=beat.notes[0],bend=kind==='bend and release',sign=kind==='whammy dip'?-1:1;
  if(bend)note.bendType=model.BendType.BendRelease;else beat.whammyBarType=model.WhammyType.Dip;
  for(const [offset,value] of [[0,0],[30,4*sign],[60,0]]){
    const point=new model.BendPoint(offset,value);
    if(bend)note.addBendPoint(point);else beat.addWhammyBarPoint(point);
  }
  const clip=makeMusicClip(score,range([0,0],[0,1440]),'singleTrack'),copy=decode(clip);
  const curve=(part:model.Score)=>{
    const first=beatsOf(part,0)[0],points=bend?first.notes[0].bendPoints:first.whammyBarPoints;
    return points?.filter((point,i)=>i===0||point.offset!==points[i-1].offset).map(point=>[point.offset,point.value]);
  };
  const expected=[[0,0],[40,4*sign],[60,2*sign]];
  expect(curve(copy)).toEqual(expected);
  const [sounding]=buildPlaybackPlan(copy,0).notes;
  expect(sounding.endTick).toBe(1440);
  expect(sounding.pitch.find(point=>point.tick===960)?.semitones).toBe(2*sign);
  expect(sounding.pitch.at(-1)?.semitones).toBe(sign);
  expect(curve(loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()))).toEqual(expected);
});
it('keeps one attack per chord note across tied subdivisions of a whammy dive',()=>{
  const score=sustained(1),beat=beatsOf(score,0)[0],second=Object.assign(new model.Note(),{string:4,fret:5});beat.addNote(second);
  beat.whammyBarType=model.WhammyType.Dive;
  beat.addWhammyBarPoint(new model.BendPoint(0,0));beat.addWhammyBarPoint(new model.BendPoint(60,-8));
  const clip=makeMusicClip(score,range([0,480],[0,2160]),'singleTrack');
  const plan=buildPlaybackPlan(decode(clip),0);
  expect(plan.notes.map(n=>[n.startTick,n.endTick,n.pitch[0].semitones,n.pitch.at(-1)?.semitones])).toEqual([
    [0,1680,-.5,-2.25],[0,1680,-.5,-2.25],
  ]);
});
it('a slide leaves from the final piece, so a head-only copy drops it and a tail copy keeps it',()=>{
  const score=sustained(2,0,1),first=beatsOf(score,0)[0].notes[0],next=beatsOf(score,0)[1].notes[0];
  first.string=5;first.fret=2;first.slideOutType=model.SlideOutType.Shift;first.slideTarget=next;next.slideOrigin=first;
  const head=decode(makeMusicClip(score,range([0,0],[0,480]),'singleTrack')).tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];expect(head.slideOutType).toBe(model.SlideOutType.None);
  const clip=makeMusicClip(score,range([0,480],[1,0]),'singleTrack');expect(clip.links.map(link=>link.kind)).toEqual(['slide']);
  const tail=decode(clip).tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];expect(tail.slideOutType).toBe(model.SlideOutType.Shift);
});
it('cut of a range that cuts a sustained beat makes the clip Copy makes, and cut of whole beats is unchanged',()=>{
  const score=sustained(2,0,2);
  expect(makeMusicClip(score,range([0,480],[1,0]),'singleTrack',{cut:true})).toEqual(makeMusicClip(score,range([0,480],[1,0]),'singleTrack'));
  expect(makeMusicClip(score,range([0,1920],[1,0]),'singleTrack',{cut:true}).kind).toBe('phrase');
});

// Round two: sustained properties, plain written values, and what stays on the attack.
const note0=(score:model.Score,bar=0,beat=0)=>beatsOf(score,bar)[beat].notes[0];
function decorate(score:model.Score) {
  const beat=beatsOf(score,0)[0],note=beat.notes[0];
  note.dynamics=model.DynamicValue.PP;note.isPalmMute=true;note.isLetRing=true;note.vibrato=model.VibratoType.Slight;note.isGhost=true;note.accentuated=model.AccentuationType.Normal;
  beat.dynamics=model.DynamicValue.PP;beat.vibrato=model.VibratoType.Slight;beat.pickStroke=model.PickStroke.Down;beat.text='attack text';
  return note;
}
const sustainedProps=(note:model.Note)=>[note.dynamics,note.isPalmMute,note.isLetRing,note.vibrato,note.isGhost,note.beat.dynamics,note.beat.vibrato];
const expectedProps=[model.DynamicValue.PP,true,true,model.VibratoType.Slight,true,model.DynamicValue.PP,model.VibratoType.Slight];
it('a tail copied from inside a sustained note keeps its dynamics and sustained techniques but not the attack marks',()=>{
  const score=sustained(2,0,2);decorate(score);const copy=decode(makeMusicClip(score,range([0,960],[1,0]),'singleTrack')),tail=note0(copy);
  expect(sustainedProps(tail)).toEqual(expectedProps);expect(tail.accentuated).toBe(model.AccentuationType.None);expect(tail.beat.pickStroke).toBe(model.PickStroke.None);expect(tail.beat.text).toBeNull();
});
it('every piece of a head that needs two written values carries the sustained properties, and only the first the attack marks',()=>{
  const score=sustained(2,0,0);decorate(score);const copy=decode(makeMusicClip(score,range([0,0],[0,1200]),'singleTrack')),pieces=beatsOf(copy,0);
  expect(pieces).toHaveLength(2);for(const piece of pieces)expect(sustainedProps(piece.notes[0])).toEqual(expectedProps);
  expect(pieces[0].notes[0].accentuated).toBe(model.AccentuationType.Normal);expect(pieces[0].text).toBe('attack text');expect(pieces[1].notes[0].accentuated).toBe(model.AccentuationType.None);expect(pieces[1].text).toBeNull();expect(pieces[1].pickStroke).toBe(model.PickStroke.None);
});
it('a range wholly inside one whole note keeps the sustained properties and no attack marks',()=>{
  const score=sustained(1);decorate(score);const copy=decode(makeMusicClip(score,range([0,960],[0,2880]),'singleTrack')),middle=note0(copy);
  expect(sustainedProps(middle)).toEqual(expectedProps);expect(middle.accentuated).toBe(model.AccentuationType.None);expect(middle.beat.text).toBeNull();
});
it('text and a chord diagram stay on the first piece of a cut beat only',()=>{
  const score=sustained(2,0,0),staff=score.tracks[0].staves[0],chord=new model.Chord();chord.name='Am';staff.addChord('am',chord);
  const beat=beatsOf(score,0)[0];beat.text='head only';beat.chordId='am';
  const head=beatsOf(decode(makeMusicClip(score,range([0,0],[0,1200]),'singleTrack')),0);expect([head[0].text,head[0].chordId,head[1].text,head[1].chordId]).toEqual(['head only','am',null,null]);
  const tail=beatsOf(decode(makeMusicClip(score,range([0,480],[1,0]),'singleTrack')),0);expect([tail[0].text,tail[0].chordId]).toEqual([null,null]);
});
it('a two-voice bar cuts both voices and keeps each voice\'s properties',()=>{
  const score=sustained(2,0,2),voice=new model.Voice();
  for(let index=0;index<4;index++){const beat=new model.Beat();beat.duration=4;beat.isEmpty=false;const note=new model.Note();note.string=4;note.fret=7;note.dynamics=model.DynamicValue.MF;beat.addNote(note);voice.addBeat(beat);}
  score.tracks[0].staves[0].bars[0].addVoice(voice);for(const bar of score.tracks[0].staves[0].bars.slice(1)){const extra=new model.Voice();for(let index=0;index<4;index++){const beat=new model.Beat();beat.duration=4;beat.isEmpty=false;extra.addBeat(beat);}bar.addVoice(extra);}
  const prepared=scoreFromJson(json(score),new Settings());decorate(prepared);
  const selection={kind:'range' as const,range:{start:{bar:0,tick:480},end:{bar:1,tick:0},lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}};
  const copy=decode(makeMusicClip(prepared,selection,'singleTrack')),voices=copy.tracks[0].staves[0].bars[0].voices;
  expect(voices).toHaveLength(2);expect(voices[0].beats.reduce((sum,beat)=>sum+rhythmTicks(beat),0)).toBe(3360);expect(voices[1].beats.reduce((sum,beat)=>sum+rhythmTicks(beat),0)).toBe(3360);
  expect(sustainedProps(voices[0].beats[0].notes[0])).toEqual(expectedProps);expect(voices[1].beats[0].notes[0].dynamics).toBe(model.DynamicValue.MF);expect(voices[1].beats[0].notes[0].fret).toBe(7);
});
it('a cut that is not on a plain or dotted written boundary is refused, not written as tiny tied pieces',()=>{
  const score=sustained(2,1,0);
  expect(()=>makeMusicClip(score,range([0,0],[0,640]),'singleTrack')).toThrow(/no exact written length/);
  expect(()=>makeMusicClip(score,range([0,640],[1,0]),'singleTrack')).toThrow(/no exact written length/);
});
it('a long tail is written with single dots at most',()=>{
  const score=sustained(1),copy=decode(makeMusicClip(score,range([0,480],[1,0]),'singleTrack'));
  expect(shapes(copy,0)).toEqual([[2,1],[8,0]]);expect(total(copy,0)).toBe(3360);
});

it('a cut needing more than four tied notes on one side is refused',()=>{
  const score=music();score.masterBars[0].timeSignatureNumerator=6;const voice=score.tracks[0].staves[0].bars[0].voices[0],lead=voice.beats[0];lead.duration=1;lead.dots=1;voice.beats=[lead];
  const six=scoreFromJson(json(score),new Settings());
  expect(()=>makeMusicClip(six,range([0,0],[0,5190]),'singleTrack')).toThrow(/more than 4 tied notes/);
});
it('the tie leaving a cut note leaves from its final piece and reaches the next note',()=>{
  const score=sustained(2,0,1),first=note0(score,0,0),next=note0(score,0,1);first.tieDestination=next;next.tieOrigin=first;next.isTieDestination=true;next.fret=first.fret;next.string=first.string;
  const clip=makeMusicClip(score,range([0,480],[1,0]),'singleTrack'),copy=decode(clip),beats=beatsOf(copy,0);
  expect(clip.links.map(link=>link.kind)).toEqual(['tie']);expect(beats[0].notes[0].tieDestination).toBe(beats[1].notes[0]);expect(beats[1].notes[0].isTieDestination).toBe(true);
});
it('refuses beats whose written length, curve or note kind cannot be cut',()=>{
  const cut=(change:(score:model.Score)=>void)=>{const score=sustained(2,0,0);change(score);return ()=>makeMusicClip(score,range([0,0],[0,480]),'singleTrack');};
  expect(cut(score=>{beatsOf(score,0)[0].overrideDisplayDuration=1919;})).toThrow(/no exact written length/);
  expect(cut(score=>{const beat=beatsOf(score,0)[0];beat.whammyBarType=model.WhammyType.Dive;beat.whammyStyle=model.BendStyle.Fast;beat.addWhammyBarPoint(new model.BendPoint(0,0));beat.addWhammyBarPoint(new model.BendPoint(60,-4));})).toThrow(/whammy/);
  expect(cut(score=>{note0(score).trillValue=5;})).toThrow(/trilled/);
  expect(cut(score=>{note0(score).isDead=true;beatsOf(score,0)[0].brushType=model.BrushType.BrushDown;})).toThrow(/dead note/);
});

it('every sustained note and beat field is carried to every piece, and a harmonic keeps the pitch tie-equal',()=>{
  const score=sustained(2,0,0),beat=beatsOf(score,0)[0],note=beat.notes[0];
  note.harmonicType=model.HarmonicType.Natural;note.harmonicValue=12;note.string=5;note.fret=12;note.durationPercent=.5;note.accidentalMode=model.NoteAccidentalMode.ForceSharp;
  beat.ottava=model.Ottavia._8va;beat.crescendo=model.CrescendoType.Crescendo;beat.slashed=true;beat.wahPedal=model.WahPedal.Open;
  const copy=decode(makeMusicClip(score,range([0,0],[0,1200]),'singleTrack')),second=beatsOf(copy,0)[1],tail=second.notes[0];
  expect([tail.harmonicType,tail.harmonicValue,tail.durationPercent,tail.accidentalMode,tail.realValue]).toEqual([model.HarmonicType.Natural,12,.5,model.NoteAccidentalMode.ForceSharp,beatsOf(copy,0)[0].notes[0].realValue]);
  expect([second.ottava,second.crescendo,second.slashed,second.wahPedal]).toEqual([model.Ottavia._8va,model.CrescendoType.Crescendo,true,model.WahPedal.Open]);
});
it('slur and hammer links leave from the final piece too',()=>{
  const score=sustained(2,0,1),first=note0(score,0,0),next=note0(score,0,1);next.string=first.string;next.fret=first.fret+2;
  first.slurDestination=next;next.slurOrigin=first;next.isSlurDestination=true;first.hammerPullDestination=next;next.hammerPullOrigin=first;first.isHammerPullOrigin=true;
  const clip=makeMusicClip(score,range([0,480],[1,0]),'singleTrack'),copy=decode(clip),beats=beatsOf(copy,0),tail=beats[0].notes[0],following=beats[1].notes[0];
  expect(beats).toHaveLength(2);expect(clip.links.map(link=>link.kind).sort()).toEqual(['hammerPull','slur']);expect(tail.slurDestination).toBe(following);expect(tail.hammerPullDestination).toBe(following);expect(tail.isHammerPullOrigin).toBe(true);
});

it('still refuses a triplet subdivision that does not land on a third of the note',()=>{
  const score=sustained(1);
  expect(()=>makeMusicClip(score,range([0,320],[1,0]),'singleTrack')).toThrow(/no exact written length/);
});
it.each([1,2,4,8,16,32])('writes the middle third of a straight 1/%i note as a triplet',duration=>{
  const source=sustained(duration),third=1280/duration;
  const clip=makeMusicClip(source,range([0,third],[0,2*third]),'singleTrack'),beat=beatsOf(decode(clip),0)[0];
  expect([beat.duration,beat.tupletNumerator,beat.tupletDenominator,rhythmTicks(beat)]).toEqual([2*duration,3,2,third]);
});
it.each([1,2,4,8,16])('copies an interior fifth of a straight 1/%i note on a quintuplet grid',duration=>{
  const source=sustained(duration),fifth=768/duration,pitch=note0(source).realValue;
  const clip=makeMusicClip(source,range([0,fifth*2],[0,fifth*3]),'singleTrack');
  const beat=beatsOf(decode(clip),0)[0];
  expect([beat.duration,beat.tupletNumerator,beat.tupletDenominator,rhythmTicks(beat)]).toEqual([4*duration,5,4,fifth]);
  expect(buildPlaybackPlan(decode(clip),0).notes.map(note=>[note.startTick,note.endTick,note.key])).toEqual([[0,fifth,pitch]]);
});
it.each([1,2])('keeps the unselected thirds when cutting a straight 1/%i note',duration=>{
  const score=sustained(duration,0,duration===1?0:2),third=1280/duration,pitch=note0(score).realValue;
  const selection=range([0,third],[0,2*third]);
  const clip=makeMusicClip(score,selection,'singleTrack');
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings());
  const copied=beatsOf(staged,0)[0];
  expect([rhythmTicks(copied),copied.tupletNumerator,copied.tupletDenominator,copied.notes[0].realValue]).toEqual([third,3,2,pitch]);
  applyCutSelection(score,selection);
  expect(beatsOf(score,0).slice(0,3).map(beat=>[rhythmTicks(beat),beat.notes.map(note=>note.realValue)])).toEqual([
    [third,[pitch]],[third,[]],[third,[pitch]],
  ]);
  expect(total(score,0)).toBe(3840);
});
it('copies and cuts between quintuplet attacks across two voices',()=>{
  const source=sustained(4,0,3),bar=source.tracks[0].staves[0].bars[0],lower=new model.Voice();
  for(let index=0;index<5;index++){
    const beat=Object.assign(new model.Beat(),{duration:model.Duration.Sixteenth,tupletNumerator:5,tupletDenominator:4});
    beat.addNote(Object.assign(new model.Note(),{string:1,fret:index}));lower.addBeat(beat);
  }
  bar.addVoice(lower);
  for(const following of bar.staff.bars.slice(1)){
    const voice=new model.Voice();voice.addBeat(Object.assign(new model.Beat(),{duration:model.Duration.Whole}));following.addVoice(voice);
  }
  const score=scoreFromJson(json(source),new Settings()),before=json(score),pitch=note0(score).realValue;
  const selection=range([0,384],[0,576]);selection.range.lanes.push({track:0,staff:0,voice:1});
  const clip=makeMusicClip(score,selection,'singleTrack'),staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings());
  const shape=(beat:model.Beat)=>[beat.duration,beat.tupletNumerator,beat.tupletDenominator,rhythmTicks(beat),beat.notes.map(note=>note.realValue)];
  const expected=[[16,5,4,192,[pitch]],[16,5,4,192,[42]]];
  for(const result of [decode(clip),staged])expect(result.tracks[0].staves[0].bars[0].voices.slice(0,2).map(voice=>shape(voice.beats[0]))).toEqual(expected);
  expect(json(score)).toBe(before);
  applyCutSelection(score,selection,true);
  const written=score.tracks[0].staves[0].bars[0].voices;
  expect(written[0].beats.slice(0,3).map(beat=>[rhythmTicks(beat),beat.notes.length])).toEqual([[384,1],[192,0],[384,1]]);
  expect(written[0].beats.slice(3).map(beat=>rhythmTicks(beat))).toEqual([960,960,960]);
  expect(written[1].beats.map(beat=>[rhythmTicks(beat),beat.notes.length])).toEqual([[192,1],[192,1],[192,0],[192,1],[192,1]]);
});
it('copies and cuts the middle triplet of a held quarter across two voices',()=>{
  const source=sustained(4,0,3),bar=source.tracks[0].staves[0].bars[0],lower=new model.Voice();
  for(let index=0;index<3;index++){
    const beat=Object.assign(new model.Beat(),{duration:model.Duration.Eighth,tupletNumerator:3,tupletDenominator:2});
    beat.addNote(Object.assign(new model.Note(),{string:1,fret:index}));lower.addBeat(beat);
  }
  bar.addVoice(lower);
  for(const following of bar.staff.bars.slice(1)){
    const voice=new model.Voice();
    voice.addBeat(Object.assign(new model.Beat(),{duration:model.Duration.Whole}));
    following.addVoice(voice);
  }
  const score=scoreFromJson(json(source),new Settings()),before=json(score);
  const selection=range([0,320],[0,640]);selection.range.lanes.push({track:0,staff:0,voice:1});
  const clip=makeMusicClip(score,selection,'singleTrack');
  const shape=(beat:model.Beat)=>[beat.duration,beat.tupletNumerator,beat.tupletDenominator,rhythmTicks(beat),beat.notes.map(note=>note.realValue)];
  const expected=[[8,3,2,320,[note0(score).realValue]],[8,3,2,320,[41]]];
  expect(decode(clip).tracks[0].staves[0].bars[0].voices.map(voice=>shape(voice.beats[0]))).toEqual(expected);
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings());
  expect(staged.tracks[0].staves[0].bars[0].voices.slice(0,2).map(voice=>shape(voice.beats[0]))).toEqual(expected);
  expect(json(score)).toBe(before);
  applyCutSelection(score,selection,true);
  const cut=score.tracks[0].staves[0].bars[0];
  expect(cut.voices.map(voice=>voice.beats.slice(0,3).map(beat=>[rhythmTicks(beat),beat.notes.length]))).toEqual([
    [[320,1],[320,0],[320,1]],[[320,1],[320,0],[320,1]],
  ]);
  expect(cut.voices[0].beats.slice(3).map(beat=>rhythmTicks(beat))).toEqual([960,960,960]);
});
describe('per-note audio settings (length, offset, velocity) on a cut note',()=>{
  const audio={length:50,offset:10,velocity:5};
  const audible=()=>{const score=sustained(2,0,2);setNoteAudio(note0(score),audio);return score;};
  it('stay on the first piece, and a tail copied from mid-note keeps length and velocity but not the shifted start',()=>{
    const head=decode(makeMusicClip(audible(),range([0,0],[0,480]),'singleTrack'));expect(getNoteAudio(note0(head))).toEqual(audio);
    const tail=decode(makeMusicClip(audible(),range([0,960],[1,0]),'singleTrack'));expect(getNoteAudio(note0(tail))).toEqual({length:50,offset:0,velocity:5});
  });
  it('a piece tied on to the first one carries none, as the editor already requires for a tie',()=>{
    const pieces=beatsOf(decode(makeMusicClip(audible(),range([0,0],[0,1200]),'singleTrack')),0);
    expect(getNoteAudio(pieces[0].notes[0])).toEqual(audio);expect(getNoteAudio(pieces[1].notes[0])).toBeNull();
  });
  it('a whole-beat copy still keeps them',()=>{expect(getNoteAudio(note0(decode(makeMusicClip(audible(),range([0,0],[0,1920]),'singleTrack'))))).toEqual(audio);});
});
