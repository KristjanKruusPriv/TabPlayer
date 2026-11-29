import { describe,expect,it } from 'vitest';
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'rolldown';
import { importer, midi, model, Settings } from '@coderline/alphatab';
import { buildScore } from '../engine';
import { blankProject } from '../project';
import { exportClipboardMidi,exportMidi } from './midi';
import { makeMusicClip } from '../editor/clipboard-source';
import { loadInterchangeScore } from '../interchange/gp';
import { exportGp,previewEdit } from '../engine';
import { backingLocationsForScore,buildPlaybackPlan } from '../audio/plan';
// Independent Standard MIDI byte decoder; does not use alphaTab's reader or writer.
function decode(bytes:Uint8Array) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let p=0;
  const ascii=(n:number)=>String.fromCharCode(...bytes.slice(p,p+=n));
  const u32=()=>{const n=view.getUint32(p);p+=4;return n;};const u16=()=>{const n=view.getUint16(p);p+=2;return n;};
  const variable=()=>{let v=0,n=0;do{n=bytes[p++];v=(v<<7)|(n&127);}while(n&128);return v;};
  expect(ascii(4)).toBe('MThd');expect(u32()).toBe(6);const format=u16(),tracks=u16(),division=u16();
  const events:{tick:number;type:number;channel?:number;data:number[];track:number}[]=[];
  for(let track=0;track<tracks;track++) {
    expect(ascii(4)).toBe('MTrk');const end=p+4+view.getUint32(p);p+=4;let tick=0,status=0;
    while(p<end){tick+=variable();let type=bytes[p++];if(type<128){p--;type=status;}else if(type<240)status=type;
      if(type===255){const meta=bytes[p++],len=variable();events.push({tick,type:meta,data:[...bytes.slice(p,p+=len)],track});}
      else if(type===240||type===247){p+=variable();}
      else {const kind=type&240;const n=kind===192||kind===208?1:2;events.push({tick,type:kind,channel:type&15,data:[...bytes.slice(p,p+=n)],track});}
    }
  }expect(p).toBe(bytes.length);return {events,format,division};
}
it.each([
  ['D.C. al Fine with Fine in the second ending',4,model.Direction.JumpDaCapoAlFine,2,model.Direction.TargetFine,[0,1,0,2,3,4,0,1,0,2]],
  ['D.C. al Fine with Fine in the first ending',4,model.Direction.JumpDaCapoAlFine,1,model.Direction.TargetFine,[0,1,0,2,3,4,0,1]],
  ['plain Da Capo with Fine in the first ending',3,model.Direction.JumpDaCapo,1,model.Direction.TargetFine,[0,1,0,2,3,0,1,0,2,3,4,5]],
  ['D.C. al Coda with To Coda in the second ending',3,model.Direction.JumpDaCapoAlCoda,2,model.Direction.JumpDaCoda,[0,1,0,2,3,0,1,0,2,4,5]],
  ['D.C. al Double Coda with To Double Coda in the second ending',3,model.Direction.JumpDaCapoAlDoubleCoda,2,model.Direction.JumpDaDoubleCoda,[0,1,0,2,3,0,1,0,2,5]],
] as const)('follows the native route for %s',(_label,jumpBar,jump,targetBar,target,bars)=>{
  const source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-native-fine-repeat.gp'),new Settings());
  source.masterBars[2].directions=null;
  source.masterBars[4].directions=null;
  source.masterBars[jumpBar].directions=new Set([jump]);
  source.masterBars[targetBar].directions=new Set([target]);
  if(jump===model.Direction.JumpDaCapoAlCoda||jump===model.Direction.JumpDaCapoAlDoubleCoda)source.masterBars[4].directions=new Set([model.Direction.TargetCoda]);
  if(jump===model.Direction.JumpDaCapoAlDoubleCoda)source.masterBars[5].directions=new Set([model.Direction.TargetDoubleCoda]);
  const pitches=bars.map(bar=>[60,62,64,65,67,69][bar]);
  const plan=buildPlaybackPlan(source,1);
  const {events,division}=decode(exportMidi(source,{tracks:[0],range:null}));
  expect(division).toBe(960);
  expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual(pitches.map((note,i)=>[i*3840,note]));
  expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual(pitches.map((note,i)=>[(i+1)*3840,note]));
  expect(plan.occurrences.map(o=>o.bar)).toEqual(bars);
  expect(plan.durationMs).toBe(bars.length*2000);
  expect(backingLocationsForScore(source).map(o=>o.bar)).toEqual(bars);
});
describe.each([
  ['D.S.',model.Direction.TargetSegno,[
    model.Direction.JumpDalSegno,model.Direction.JumpDalSegnoAlFine,
    model.Direction.JumpDalSegnoAlCoda,model.Direction.JumpDalSegnoAlDoubleCoda,
  ]],
  ['D.S.S.',model.Direction.TargetSegnoSegno,[
    model.Direction.JumpDalSegnoSegno,model.Direction.JumpDalSegnoSegnoAlFine,
    model.Direction.JumpDalSegnoSegnoAlCoda,model.Direction.JumpDalSegnoSegnoAlDoubleCoda,
  ]],
] as const)('%s returns to a repeat opening',(_label,segno,jumps)=>{
  it.each([
    ['plain',0,model.Direction.TargetFine,null,[4,5]],
    ['al Fine',1,model.Direction.TargetFine,null,[]],
    ['al Coda',2,model.Direction.JumpDaCoda,model.Direction.TargetCoda,[5]],
    ['al Double Coda',3,model.Direction.JumpDaDoubleCoda,model.Direction.TargetDoubleCoda,[5]],
  ] as const)('replays the alternate endings with the %s direction',(_variant,jump,ending,coda,afterReturn)=>{
    const settings=new Settings();
    const written=importer.ScoreLoader.loadAlphaTex(':1 1.2 | 3.2 | 5.2 | 6.2 | 8.2 | 10.2 |',settings);
    written.masterBars[1].isRepeatStart=true;
    written.masterBars[1].directions=new Set([segno]);
    written.masterBars[2].repeatCount=2;
    written.masterBars[2].alternateEndings=1;
    written.masterBars[3].alternateEndings=2;
    written.masterBars[3].directions=new Set([ending]);
    written.masterBars[4].directions=new Set([jumps[jump]]);
    if(coda!==null)written.masterBars[5].directions=new Set([coda]);
    const score=model.JsonConverter.jsonToScore(model.JsonConverter.scoreToJson(written),settings);
    const bars=[0,1,2,1,3,4,1,2,1,3,...afterReturn];
    const notes=bars.map(bar=>[60,62,64,65,67,69][bar]);
    const plan=buildPlaybackPlan(score,1);
    const {events,division}=decode(exportMidi(score,{tracks:[0],range:null}));
    expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[i*4*division,note]));
    expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[(i+1)*4*division,note]));
    expect(plan.occurrences.map(o=>o.bar)).toEqual(bars);
    expect(plan.durationMs).toBe(bars.length*2000);
    expect(backingLocationsForScore(score).map(o=>o.bar)).toEqual(bars);
  });
});
it.each([
  ['three unmarked repeats',[[1,3,0]],[0,1,0,1,0,1,2,3,4,5]],
  ['a single first ending with a count of three',[[1,3,1]],[0,1,0,2,3,4,5]],
  ['two endings with a count of four',[[1,4,1],[2,0,2]],[0,1,0,2,3,4,5]],
  ['three endings with a count of two',[[1,2,3],[2,0,4]],[0,1,0,1,0,2,3,4,5]],
  ['a missing second ending before the third',[[1,3,1],[2,0,4]],[0,1,0,0,2,3,4,5]],
  ['two separate closings before the final ending',[[1,3,1],[2,3,2],[3,0,4]],[0,1,0,2,0,3,4,5]],
  ['closings used in a different order than written',[[1,3,5],[2,3,2]],[0,1,0,2,0,1,3,4,5]],
] as const)('matches Guitar Pro playback for %s',(_label,marks,bars)=>{
  const settings=new Settings();
  const score=importer.ScoreLoader.loadAlphaTex(':1 1.2 | 3.2 | 5.2 | 6.2 | 8.2 | 10.2 |',settings);
  score.masterBars[0].isRepeatStart=true;
  for(const [bar,count,endings] of marks){
    score.masterBars[bar].repeatCount=count;
    score.masterBars[bar].alternateEndings=endings;
  }
  score.rebuildRepeatGroups();
  const notes=bars.map(bar=>[60,62,64,65,67,69][bar]);
  const {events,division}=decode(exportMidi(score,{tracks:[0],range:null}));
  expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[i*4*division,note]));
  expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[(i+1)*4*division,note]));
  expect(buildPlaybackPlan(score,1).occurrences.map(o=>o.bar)).toEqual(bars);
  expect(backingLocationsForScore(score).map(o=>o.bar)).toEqual(bars);
});
it.each([
  ['D.S. al Coda and To Coda on the same bar',[
    [3,model.Direction.TargetSegno],[4,model.Direction.TargetCoda],[5,model.Direction.JumpDalSegnoAlCoda,model.Direction.JumpDaCoda],
  ],[0,1,0,2,3,4,5,3,4,5,4,5],true],
  ['D.C. al Coda and To Coda on the same bar',[
    [2,model.Direction.TargetCoda],[4,model.Direction.JumpDaCapoAlCoda,model.Direction.JumpDaCoda],
  ],[0,1,2,3,4,0,1,2,3,4,2,3,4,5],false],
  ['D.S.S. al Double Coda and To Double Coda on the same bar',[
    [0,model.Direction.TargetSegnoSegno],[2,model.Direction.TargetDoubleCoda],
    [4,model.Direction.JumpDalSegnoSegnoAlDoubleCoda,model.Direction.JumpDaDoubleCoda],
  ],[0,1,2,3,4,0,1,2,3,4,2,3,4,5],false],
  ['D.S. al Coda followed by a separate D.S.S.',[
    [0,model.Direction.TargetSegno],[1,model.Direction.JumpDaCoda],[2,model.Direction.JumpDalSegnoAlCoda],
    [3,model.Direction.TargetCoda,model.Direction.TargetSegnoSegno],[4,model.Direction.JumpDalSegnoSegno],
  ],[0,1,2,0,1,3,4,3,4,5],false],
] as const)('finishes the Guitar Pro route for %s',(_label,signs,bars,hasRepeat)=>{
  const settings=new Settings();
  const score=importer.ScoreLoader.loadAlphaTex(':1 1.2 | 3.2 | 5.2 | 6.2 | 8.2 | 10.2 |',settings);
  for(const [bar,...directions] of signs)score.masterBars[bar].directions=new Set(directions);
  if(hasRepeat){
    score.masterBars[0].isRepeatStart=true;
    score.masterBars[1].repeatCount=3;
    score.masterBars[1].alternateEndings=1;
    score.masterBars[2].alternateEndings=2;
    score.rebuildRepeatGroups();
  }
  // Bound the note stream before calling the regular exporter and playback planner.
  const handler=new midi.AlphaSynthMidiFileHandler(new midi.MidiFile());
  const addNote=handler.addNote.bind(handler);
  let noteCount=0;
  handler.addNote=(...args)=>{
    if(++noteCount>bars.length)throw new Error('Navigation continued past the final note.');
    addNote(...args);
  };
  new midi.MidiFileGenerator(score,settings,handler).generate();

  const notes=bars.map(bar=>[60,62,64,65,67,69][bar]);
  const {events,division}=decode(exportMidi(score,{tracks:[0],range:null}));
  expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[i*4*division,note]));
  expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual(notes.map((note,i)=>[(i+1)*4*division,note]));
  expect(buildPlaybackPlan(score,1).occurrences.map(o=>o.bar)).toEqual(bars);
  expect(backingLocationsForScore(score).map(o=>o.bar)).toEqual(bars);
});
it('places only the selected quarter and eighth on the GP8 clipboard, contiguous across a barline at 480 PPQ',()=>{
  const source=importer.ScoreLoader.loadAlphaTex(':4 3.1 5.1 7.1 8.1 | :8 10.1 12.1 :4 4.1 4.1 4.1 |',new Settings());
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:2880},end:{bar:1,tick:480},lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  const {events,division}=decode(exportClipboardMidi(clip));
  expect(division).toBe(480);
  expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual([[0,72],[480,74]]);
  expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual([[480,72],[720,74]]);
  expect(events.filter(e=>e.type===47).map(e=>e.tick)).toEqual([720,720]);
});

it.each([[1920,960],[2880,1440]])('ends the clipboard MIDI at the selected tick %i, including a trailing rest', (tick,end)=>{
  const source=importer.ScoreLoader.loadAlphaTex(':4 0.1 2.1 r 5.1 |',new Settings());
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick},lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  const {events,division}=decode(exportClipboardMidi(clip));
  expect(division).toBe(480);
  expect(events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual([[0,64],[480,66]]);
  expect(events.filter(e=>e.type===128).map(e=>[e.tick,e.data[0]])).toEqual([[480,64],[960,66]]);
  expect(events.filter(e=>e.type===47).map(e=>[e.track,e.tick])).toEqual([[0,end],[1,end]]);
});

function score() {
  const s=buildScore(blankProject());s.tracks[0].name='Guitar Ä';s.tracks[0].playbackInfo.program=29;
  for(let bar=0;bar<4;bar++){const beat=s.tracks[0].staves[0].bars[bar].voices[0].beats[0];beat.automations=beat.automations.filter(a=>a.type!==model.AutomationType.Instrument);const n=new model.Note();n.string=6;n.fret=bar;n.isPalmMute=bar===1;beat.addNote(n);beat.isEmpty=false;}
  s.tracks[0].staves[0].capo=2;s.masterBars[1].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,90,2)];
  s.masterBars[1].isRepeatStart=true;s.masterBars[2].repeatCount=2;return model.JsonConverter.jsonToScore(model.JsonConverter.scoreToJson(s),new Settings());
}
it('writes track mix controls when only the lower staff of an imported GP is selected',()=>{
  const score=previewEdit(blankProject(),{type:'addStaff',track:0,settings:{tuning:[],capo:0,transposition:0,displayTransposition:0,clef:4,showTab:false,showNotation:true}}).score;
  score.tracks[0].staves[0].bars[0].voices[0].beats[0].automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Volume,value:4,ratioPosition:.75}));
  const imported=loadInterchangeScore(exportGp(score),new Settings());
  const parsed=decode(exportMidi(imported,{tracks:[0],staves:{0:[1]},range:null}));
  expect(parsed.events.filter(event=>event.type===176&&event.data[0]===7&&event.data[1]===32).map(event=>event.tick)).toContain(2880);
});
function manyTracks(count:number,barCount=2){
  const s=new model.Score();for(let bar=0;bar<barCount;bar++)s.addMasterBar(new model.MasterBar());s.masterBars[0].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,120,2)];
  s.masterBars[1].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,90,2)];
  for(let index=0;index<count;index++){
    const track=new model.Track();track.name=`Instrument ${index+1}`;track.playbackInfo.program=10+index;track.playbackInfo.primaryChannel=index*2;track.playbackInfo.secondaryChannel=index*2+1;
    const staff=new model.Staff();staff.stringTuning.tunings=[64,59,55,50,45,40];track.addStaff(staff);s.addTrack(track);
    for(let bar=0;bar<barCount;bar++){
      const measure=new model.Bar();measure.clef=model.Clef.G2;const voice=new model.Voice();measure.addVoice(voice);staff.addBar(measure);
      for(let beat=0;beat<2;beat++){const b=new model.Beat();b.duration=model.Duration.Half;b.isEmpty=false;const n=new model.Note();n.string=6;n.fret=index+3;
        if(beat===1){n.bendType=model.BendType.Bend;n.addBendPoint(new model.BendPoint(0,0));n.addBendPoint(new model.BendPoint(60,4));}b.addNote(n);voice.addBeat(b);}
    }
  }
  s.finish(new Settings());return s;
}
describe('standard MIDI export',()=>{
  it('exports long-duration tremolo in a guarded process with exact rhythmic ticks',async()=>{
    const s=score();s.masterBars[0].timeSignatureNumerator=8;const voice=s.tracks[0].staves[0].bars[0].voices[0];voice.beats.splice(1);voice.beats[0].duration=-2;voice.beats[0].tremoloPicking=new model.TremoloPickingEffect();voice.beats[0].tremoloPicking.marks=4;
    mkdirSync('.analysis/expansion',{recursive:true});
    await build({input:'src/export/midi.ts',external:['@coderline/alphatab'],output:{file:'.analysis/expansion/midi-export-worker.mjs',format:'es'}});
    const file=pathToFileURL(resolve('.analysis/expansion/midi-export-worker.mjs')).href;
    const json=JSON.stringify(model.JsonConverter.scoreToJson(s));
    const script=`import {exportMidi} from ${JSON.stringify(file)};import{model,Settings}from '@coderline/alphatab';const score=model.JsonConverter.jsonToScore(${json},new Settings());process.stdout.write(Buffer.from(exportMidi(score,{tracks:[0],range:{first:0,last:0}})).toString('base64'));`;
    writeFileSync('.analysis/expansion/long-tremolo-worker.mjs',script);
    const result=await promisify(execFile)(process.execPath,['.analysis/expansion/long-tremolo-worker.mjs'],{timeout:4000,maxBuffer:1024*1024});
    const p=decode(new Uint8Array(Buffer.from(result.stdout,'base64')));expect(p.events.filter(e=>e.type===144).map(e=>e.tick)).toEqual([0,480,960,1440,1920,2400,2880,3360,3840,4320,4800,5280,5760,6240,6720,7200]);
  },8000);
  it('writes standard notes capo programs names tempo and repeated occurrences',()=>{
    const data=exportMidi(score(),{tracks:[0],range:null});const parsed=decode(data);
    expect(parsed.format).toBe(1);expect(parsed.division).toBe(960);
    expect(parsed.events.filter(e=>e.type===144).map(e=>e.data[0])).toEqual([66,67,68,67,68,69]);
    expect(parsed.events.filter(e=>e.type===192).map(e=>e.data[0])).toEqual([29,29]);
    expect(parsed.events.some(e=>e.type===3&&new TextDecoder().decode(new Uint8Array(e.data))==='Guitar Ä')).toBe(true);
    expect(parsed.events.filter(e=>e.type===81).map(e=>e.tick)).toEqual([0,3840,11520]);
    mkdirSync('.analysis/expansion',{recursive:true});writeFileSync('.analysis/expansion/authored-export.mid',data);
  });
  it('writes a golpe as a percussion-channel hit in its own track on every pass, leaving the written notes as they were',()=>{
    const plain=decode(exportMidi(score(),{tracks:[0],range:null})),marked=score(),beats=marked.tracks[0].staves[0].bars;
    beats[0].voices[0].beats[0].golpe=model.GolpeType.Thumb;beats[2].voices[0].beats[0].golpe=model.GolpeType.Finger;
    const data=decode(exportMidi(marked,{tracks:[0],range:null})),knocks=data.events.filter(e=>(e.type===144||e.type===128)&&e.channel===9);
    expect(plain.events.filter(e=>e.channel===9)).toEqual([]);
    expect(knocks.map(e=>[e.type,e.tick,e.data[0],e.track])).toEqual([[144,0,77,1],[128,120,77,1],[144,7680,37,1],[128,7800,37,1],[144,15360,37,1],[128,15480,37,1]]);
    expect(data.events.filter(e=>e.channel!==9)).toEqual(plain.events);
  });
  it('concatenates selected played bars with state at zero and balanced note boundaries',()=>{
    const p=decode(exportMidi(score(),{tracks:[0],range:{first:2,last:2}}));
    expect(p.events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual([[0,68],[3840,68]]);
    expect(p.events.filter(e=>e.type===81)[0]).toMatchObject({tick:0,data:[10,44,42]});
    expect(p.events.filter(e=>e.type===192)[0].tick).toBe(0);
    expect(p.events.filter(e=>e.type===128)).toHaveLength(2);
    expect(p.events.filter(e=>e.type===47).every(e=>e.tick===7680)).toBe(true);
  });
  it('exports bends using ordinary pitch wheel events and rejects invalid selections',()=>{
    const s=score();const note=s.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];note.bendType=model.BendType.Bend;note.addBendPoint(new model.BendPoint(0,0));note.addBendPoint(new model.BendPoint(60,4));
    const p=decode(exportMidi(s,{tracks:[0],range:null}));expect(p.events.some(e=>e.type===224&&((e.data[1]<<7)|e.data[0])>8192)).toBe(true);
    expect(()=>exportMidi(s,{tracks:[4],range:null})).toThrow(/track/i);
    expect(()=>exportMidi(s,{tracks:[0],range:{first:2,last:1}})).toThrow(/range/i);
  });
  it('clips a sustained tie crossing the start of a range instead of losing its sound',()=>{
    const s=score();s.masterBars[1].isRepeatStart=false;s.masterBars[2].repeatCount=0;
    const v0=s.tracks[0].staves[0].bars[0].voices[0],v1=s.tracks[0].staves[0].bars[1].voices[0];
    v0.beats.splice(1);v1.beats.splice(1);v0.beats[0].duration=model.Duration.Whole;v1.beats[0].duration=model.Duration.Whole;
    const a=v0.beats[0].notes[0],b=v1.beats[0].notes[0];b.fret=a.fret;b.isPalmMute=false;b.isTieDestination=true;
    const copy=model.JsonConverter.jsonToScore(model.JsonConverter.scoreToJson(s),new Settings());
    const p=decode(exportMidi(copy,{tracks:[0],range:{first:1,last:1}}));
    expect(p.events.filter(e=>e.type===144).map(e=>[e.tick,e.data[0]])).toEqual([[0,66]]);
    expect(p.events.filter(e=>e.type===128).map(e=>e.tick)).toEqual([3840]);
  });
  it('retains the first before-beat grace instead of cutting it at the shifted bar start',()=>{
    const s=score();const voice=s.tracks[0].staves[0].bars[0].voices[0];const grace=new model.Beat();grace.duration=model.Duration.Eighth;grace.graceType=model.GraceType.BeforeBeat;grace.isEmpty=false;const n=new model.Note();n.string=6;n.fret=0;grace.addNote(n);voice.beats.unshift(grace);
    const copy=model.JsonConverter.jsonToScore(model.JsonConverter.scoreToJson(s),new Settings());
    const p=decode(exportMidi(copy,{tracks:[0],range:{first:0,last:0}}));expect(p.events.filter(e=>e.type===144).map(e=>e.data[0])).toEqual([66,66]);expect(p.events.filter(e=>e.type===144)[0].tick).toBe(0);
  });
  it('isolates programs notes and controllers for ten simultaneous tracks with logical channels above fifteen',()=>{
    const s=manyTracks(10),before=JSON.stringify(model.JsonConverter.scoreToJson(s));expect(s.tracks[8].playbackInfo.primaryChannel).toBeGreaterThan(15);
    const bytes=exportMidi(s,{tracks:s.tracks.map(t=>t.index),range:{first:0,last:0}}),p=decode(bytes);
    const programs=new Map(p.events.filter(e=>e.type===192&&e.tick===0).map(e=>[e.channel,e.data[0]]));
    for(const note of p.events.filter(e=>e.type===144))expect(programs.get(note.channel)).toBe(10+note.track-1);
    const owners=new Map<number,number>();for(const event of p.events.filter(e=>e.channel!==undefined)){
      expect(event.channel).not.toBe(9);if(owners.has(event.channel!))expect(owners.get(event.channel!)).toBe(event.track);else owners.set(event.channel!,event.track);
    }
    expect(owners.size).toBe(15);expect(p.events.filter(e=>e.type===144)).toHaveLength(20);expect(p.events.some(e=>e.type===224&&e.data[1]>64)).toBe(true);
    expect(JSON.stringify(model.JsonConverter.scoreToJson(s))).toBe(before);mkdirSync('.analysis/expansion',{recursive:true});writeFileSync('.analysis/expansion/authored-many-track-export.mid',bytes);
  });
  it('reserves channel nine for percussion and keeps melodic bend channels distinct when capacity permits',()=>{
    const s=manyTracks(4),drums=s.tracks[3];drums.staves[0].isPercussion=true;drums.staves[0].stringTuning.tunings=[];
    for(const bar of drums.staves[0].bars)for(const beat of bar.voices[0].beats){beat.notes=[];const n=new model.Note();n.percussionArticulation=beat.index?42:38;beat.addNote(n);}
    s.finish(new Settings());const p=decode(exportMidi(s,{tracks:[0,1,2,3],range:{first:0,last:0}}));
    expect(p.events.filter(e=>e.type===144&&e.track===4).map(e=>[e.channel,e.data[0]])).toEqual([[9,38],[9,42]]);
    const melodic=new Set<number>();for(let track=1;track<=3;track++){
      const channels=new Set(p.events.filter(e=>e.type===144&&e.track===track).map(e=>e.channel!));expect(channels.size).toBe(2);
      for(const channel of channels){expect(channel).not.toBe(9);expect(melodic.has(channel)).toBe(false);melodic.add(channel);}
    }
  });
  describe('drum maps',()=>{
    const kit=()=>{const s=manyTracks(4),drums=s.tracks[3];drums.staves[0].isPercussion=true;drums.staves[0].stringTuning.tunings=[];
      for(const bar of drums.staves[0].bars)for(const beat of bar.voices[0].beats){beat.notes=[];const n=new model.Note();n.percussionArticulation=beat.index?42:38;beat.addNote(n);}
      s.finish(new Settings());return s;};
    const selection={tracks:[3],range:{first:0,last:0}};
    const keys=(bytes:Uint8Array)=>decode(bytes).events.filter(e=>e.type===144).map(e=>[e.channel,e.data[0]]);
    const maps=[undefined,undefined,undefined,{preset:'gm',keys:[[38,40],[42,null]] as [number,number|null][]}];
    it('is byte-identical to today when the option is off or absent, even for a track with a map',()=>{
      const s=kit(),plain=exportMidi(s,selection);
      expect(Array.from(exportMidi(s,selection,{}))).toEqual(Array.from(plain));
      expect(Array.from(exportMidi(s,selection,{drumMaps:undefined}))).toEqual(Array.from(plain));
      expect(keys(plain)).toEqual([[9,38],[9,42]]);
    });
    it('writes a mapped hit on its mapped key and leaves out a hit the map silences',()=>{
      expect(keys(exportMidi(kit(),selection,{drumMaps:maps}))).toEqual([[9,40]]);
    });
    it('leaves a track without a map, and a melodic track, as written',()=>{
      const s=kit();expect(Array.from(exportMidi(s,selection,{drumMaps:[]}))).toEqual(Array.from(exportMidi(s,selection)));
      const all={tracks:[0,3],range:{first:0,last:0}};
      expect(decode(exportMidi(s,all,{drumMaps:maps})).events.filter(e=>e.type===144&&e.track===1).length).toBe(decode(exportMidi(s,all)).events.filter(e=>e.type===144&&e.track===1).length);
    });
  });
  it('rejects sixteen selected melodic tracks but exports a nonzero track alone with conductor tempo intact',()=>{
    const s=manyTracks(16),before=JSON.stringify(model.JsonConverter.scoreToJson(s));
    expect(()=>exportMidi(s,{tracks:s.tracks.map(t=>t.index),range:null})).toThrow(/15.*melodic.*select|select.*fewer.*tracks/i);
    const p=decode(exportMidi(s,{tracks:[8],range:{first:1,last:1}}));expect(p.events.filter(e=>e.type===144)).toHaveLength(2);
    expect(p.events.filter(e=>e.type===192).map(e=>[e.track,e.data[0]])).toEqual([[1,18],[1,18]]);
    expect(p.events.filter(e=>e.type===81)).toContainEqual({tick:0,type:81,data:[10,44,42],track:0});
    expect(p.events.filter(e=>e.type===144).every(e=>e.track===1&&e.channel!==9)).toBe(true);expect(JSON.stringify(model.JsonConverter.scoreToJson(s))).toBe(before);
  });
  it.each([false,true])('retains the dead brushed note duration with later same-pitch notes=%s',laterNotes=>{
    const s=manyTracks(1),voice=s.tracks[0].staves[0].bars[0].voices[0];voice.beats.splice(1);const beat=voice.beats[0];beat.duration=model.Duration.Quarter;beat.brushType=model.BrushType.BrushDown;beat.brushDuration=120;beat.notes[0].isDead=true;
    const high=new model.Note();high.string=1;high.fret=3;high.isDead=true;beat.addNote(high);if(!laterNotes)for(const later of s.tracks[0].staves[0].bars[1].voices[0].beats){later.notes=[];later.isEmpty=true;}s.finish(new Settings());const before=JSON.stringify(model.JsonConverter.scoreToJson(s));
    const p=decode(exportMidi(s,{tracks:[0],range:{first:0,last:0}}));
    expect(p.events.filter(e=>e.type===144).map(e=>e.tick)).toEqual([0,120]);expect(p.events.filter(e=>e.type===144).map(e=>e.data[0]).sort((a,b)=>a-b)).toEqual([43,67]);
    expect(p.events.filter(e=>e.type===128).map(e=>e.tick)).toEqual([60,180]);expect(JSON.stringify(model.JsonConverter.scoreToJson(s))).toBe(before);
  });
  it('corrects a selected nonzero-track dead brush using tempo inherited from the preceding bar',()=>{
    const s=manyTracks(10,3),voice=s.tracks[8].staves[0].bars[2].voices[0];voice.beats.splice(1);const beat=voice.beats[0];beat.duration=model.Duration.Quarter;beat.brushType=model.BrushType.BrushDown;beat.brushDuration=120;beat.notes[0].isDead=true;
    const high=new model.Note();high.string=1;high.fret=3;high.isDead=true;beat.addNote(high);s.finish(new Settings());const before=JSON.stringify(model.JsonConverter.scoreToJson(s));
    const p=decode(exportMidi(s,{tracks:[8],range:{first:2,last:2}}));expect(p.events.filter(e=>e.type===144).map(e=>[e.track,e.tick])).toEqual([[1,0],[1,120]]);
    expect(p.events.filter(e=>e.type===128).map(e=>e.tick)).toEqual([45,165]);expect(p.events.filter(e=>e.type===81)).toContainEqual({tick:0,type:81,data:[10,44,42],track:0});
    expect(JSON.stringify(model.JsonConverter.scoreToJson(s))).toBe(before);
  });
});

// The playback plan rounds fractional Guitar Pro mixes (12.08 → 97); the file must match.
it('writes rounded Guitar Pro mix controllers',async()=>{
  const {readFileSync}=await import('node:fs');
  const score=loadInterchangeScore(readFileSync(`${process.cwd()}/.analysis/compatibility/guitarpro7-bends.gp`),new Settings());
  for(const track of score.tracks)for(const staff of track.staves)for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats)
    beat.automations=beat.automations.filter(automation=>automation.type!==model.AutomationType.Volume&&automation.type!==model.AutomationType.Balance);
  const {events}=decode(exportMidi(score,{tracks:[0],range:null}));
  expect([...new Set(events.filter(event=>event.type===176&&(event.data[0]===7||event.data[0]===10)).map(event=>event.data.join(':')))].sort()).toEqual(['10:64','7:97']);
});

it('restores the automated level after a fade in the exported file',()=>{
  const s=score(),beat=s.tracks[0].staves[0].bars[0].voices[0].beats[0];beat.fade=model.FadeType.FadeOut;beat.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Volume,value:4,ratioPosition:0,isLinear:false}));
  const parsed=decode(exportMidi(s,{tracks:[0],range:null})),volume=parsed.events.filter(e=>e.type===176&&e.data[0]===7&&e.channel===parsed.events.find(n=>n.type===144)!.channel);
  const zero=volume.filter(e=>e.data[1]===0).at(-1)!;
  // The last event at the first tick after the fade wins; later bars repeat the automated level anyway.
  const restored=volume.find(e=>e.tick>zero.tick)!.tick;
  expect(volume.filter(e=>e.tick===restored).at(-1)!.data[1]).toBe(32);
});
it('runs a fade in the automated volume in the exported file, not the written one',()=>{
  const s=score(),beat=s.tracks[0].staves[0].bars[0].voices[0].beats[0];beat.fade=model.FadeType.FadeOut;beat.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Volume,value:4,ratioPosition:0,isLinear:false}));
  const parsed=decode(exportMidi(s,{tracks:[0],range:null})),channel=parsed.events.find(n=>n.type===144)!.channel;
  // The last event written at a tick wins; the ramp steps are the fade's share of the level in force (32), so it never rises above it.
  const levels=[...new Map(parsed.events.filter(e=>e.type===176&&e.data[0]===7&&e.channel===channel&&e.tick<=960).map(e=>[e.tick,e.data[1]])).entries()];
  expect(levels).toEqual([[0,32],[120,27],[240,22],[360,17],[480,12],[600,7],[768,0],[960,32]]);
});
it('runs a fade in the automated volume in the exported file on a track written at volume 0',()=>{
  const s=score(),beat=s.tracks[0].staves[0].bars[0].voices[0].beats[0];s.tracks[0].playbackInfo.volume=0;beat.fade=model.FadeType.FadeOut;beat.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Volume,value:4,ratioPosition:0,isLinear:false}));
  const parsed=decode(exportMidi(s,{tracks:[0],range:null})),channel=parsed.events.find(n=>n.type===144)!.channel;
  const levels=[...new Map(parsed.events.filter(e=>e.type===176&&e.data[0]===7&&e.channel===channel&&e.tick<=960).map(e=>[e.tick,e.data[1]])).entries()];
  expect(levels).toEqual([[0,32],[120,27],[240,22],[360,17],[480,12],[600,7],[768,0],[960,32]]);
});
it('starts a swell that follows another swell at silence on an automated track in the exported file',()=>{
  const s=score(),voice=s.tracks[0].staves[0].bars[0].voices[0],first=voice.beats[0];
  // Two quarter notes back to back: the first swell's restore lands on the tick the second swell starts at.
  const second=new model.Beat();second.duration=model.Duration.Quarter;first.duration=model.Duration.Quarter;voice.beats.length=1;
  const n=new model.Note();n.string=6;n.fret=1;second.addNote(n);second.isEmpty=false;voice.addBeat(second);
  first.fade=model.FadeType.VolumeSwell;second.fade=model.FadeType.VolumeSwell;first.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Volume,value:4,ratioPosition:0,isLinear:false}));
  s.finish(new Settings());
  const parsed=decode(exportMidi(s,{tracks:[0],range:null})),channel=parsed.events.find(e=>e.type===144)!.channel;
  expect(parsed.events.filter(e=>e.type===144).map(e=>e.tick).slice(0,2)).toEqual([0,960]);
  const levels=[...new Map(parsed.events.filter(e=>e.type===176&&e.data[0]===7&&e.channel===channel&&e.tick<=1920).map(e=>[e.tick,e.data[1]])).entries()];
  // The first swell ends at tick 960 where the second starts: the second begins at silence and never rises above the level in force (32).
  expect(levels.find(e=>e[0]===960)).toEqual([960,0]);
  expect(Math.max(...levels.filter(e=>e[0]>960).map(e=>e[1]))).toBeLessThanOrEqual(32);
});
it('raises the track volume again after a fade out so later notes sound in the exported file',()=>{
  const s=score();s.tracks[0].staves[0].bars[0].voices[0].beats[0].fade=model.FadeType.FadeOut;
  const parsed=decode(exportMidi(s,{tracks:[0],range:null})),volume=parsed.events.filter(e=>e.type===176&&e.data[0]===7&&e.channel===parsed.events.find(n=>n.type===144)!.channel);
  const zero=volume.filter(e=>e.data[1]===0).at(-1)!,after=volume.filter(e=>e.tick>zero.tick);
  expect(zero.tick).toBeGreaterThan(0);expect(after.length).toBeGreaterThan(0);expect(after[0].data[1]).toBeGreaterThan(0);
});
