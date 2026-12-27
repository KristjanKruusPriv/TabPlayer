import { describe,expect,it } from 'vitest';
import { importer,model,Settings } from '@coderline/alphatab';
import { exportMidi } from './midi';
import { isBassTrack,KEY_SWITCHES,type KeySwitchLayout } from './key-switches';
import { readMidiFile } from '../interchange/midi-smf';

type Event={tick:number;on:boolean;key:number;velocity:number;channel:number};
/** The channel events of one track in file order, read from the bytes. */
function read(bytes:Uint8Array,wanted=1){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),notes:Event[]=[],bends:number[]=[];let p=14;
  for(let track=0;track<view.getUint16(10);track++){
    const stop=p+8+view.getUint32(p+4);p+=8;let tick=0;
    const variable=()=>{let v=0,n=0;do{n=bytes[p++];v=v<<7|n&127;}while(n&128);return v;};
    while(p<stop){
      tick+=variable();const status=bytes[p++];
      if(status===255){p++;const n=variable();p+=n;continue;}
      const kind=status&240,a=bytes[p++],b=kind===192||kind===208?0:bytes[p++];
      if(track!==wanted)continue;
      if(kind===144||kind===128)notes.push({tick,on:kind===144&&b>0,key:a,velocity:b,channel:status&15});
      if(kind===224)bends.push(a|b<<7);
    }
  }
  return {notes,bends};
}
const BASS='\\tuning G2 D2 A1 E1 .\n';
const tex=(source:string,head=BASS)=>importer.ScoreLoader.loadAlphaTex(head+source,new Settings());
const all={tracks:[0],range:null};
const run=(score:model.Score,keySwitches:KeySwitchLayout='djinnbass',selection:Parameters<typeof exportMidi>[1]=all)=>read(exportMidi(score,selection,{keySwitches}));
/** On and off of every press, with key switches and notes apart; checks that nothing hangs or overlaps itself. */
function presses(events:Event[]){
  const down=new Map<number,Event>(),out:{key:number;on:number;off:number;velocity:number}[]=[];
  for(const event of events){
    if(event.on){expect(down.has(event.key),`key ${event.key} overlaps itself at ${event.tick}`).toBe(false);down.set(event.key,event);}
    else{const start=down.get(event.key);expect(start,`key ${event.key} let go at ${event.tick} without being down`).toBeDefined();out.push({key:event.key,on:start!.tick,off:event.tick,velocity:start!.velocity});down.delete(event.key);}
  }
  expect([...down.keys()]).toEqual([]);
  out.sort((a,b)=>a.on-b.on||a.key-b.key);
  const isSwitch=(key:number)=>key<=20||key>=123;
  return {switches:out.filter(press=>isSwitch(press.key)),notes:out.filter(press=>!isSwitch(press.key))};
}
/** The switches held when a note starts, going by the order in the file. */
function heldAt(events:Event[],index:number){
  const held=new Set<number>();let seen=0;
  for(const event of events){
    const isSwitch=event.key<=20||event.key>=123;
    if(event.on&&!isSwitch&&seen++===index)return [...held].sort((a,b)=>a-b);
    if(isSwitch)if(event.on)held.add(event.key);else held.delete(event.key);
  }
  throw new Error('No such note.');
}

describe('key switches for EuroBass',()=>{
  it('changes nothing when absent, and nothing on a track that is not a bass',()=>{
    const bass=tex(':4 3.4 5.4 7.4 8.4 |');
    expect(Array.from(exportMidi(bass,all,{keySwitches:undefined}))).toEqual(Array.from(exportMidi(bass,all)));
    const guitar=tex(':4 3.4{sl} 5.4 7.4{h} 8.4 |','');
    expect(isBassTrack(guitar.tracks[0])).toBe(false);
    expect(Array.from(exportMidi(guitar,all,{keySwitches:'eurobass'}))).toEqual(Array.from(exportMidi(guitar,all)));
  });
  it('writes notes an octave up and holds the key of their string, before the first note and across a line',()=>{
    for(const [layout,low,next] of [['djinnbass',5,4],['eurobass',127,126]] as const){
      const {notes:events}=run(tex(':4 3.4 5.4 3.3 5.3 |'),layout),{switches,notes}=presses(events);
      expect(notes.map(note=>[note.key,note.on])).toEqual([[43,0],[45,960],[48,1920],[50,2880]]);
      expect(switches.map(press=>press.key)).toEqual([low,next]);
      expect([0,1,2,3].map(index=>heldAt(events,index))).toEqual([[low],[low],[next],[next]]);
      expect(switches[1].on).toBeLessThan(1920);expect(switches[0].off).toBeLessThan(switches[1].on);
      expect(new Set(events.map(event=>event.channel)).size).toBe(1);
    }
  });
  it('numbers the strings of a five-string from its lowest',()=>{
    const {notes}=run(tex(':4 0.5 0.4 0.3 0.1 |','\\tuning G2 D2 A1 E1 B0 .\n'));
    expect([0,1,2,3].map(index=>heldAt(notes,index))).toEqual([[5],[4],[3],[1]]);
  });
  it.each([
    ['dead note','x.4','dead'],['palm mute','3.4{pm}','mute'],['natural harmonic','12.4{nh}','harmonic'],
    ['slap','3.4 {s}','slap'],['pop','3.4 {p}','pop'],['tap','3.4 {tt}','tap'],['up stroke','3.4 {su}','up'],['down stroke','3.4 {sd}','down'],
  ] as const)('holds the key of a %s for that note only',(_name,note,technique)=>{
    for(const layout of ['djinnbass','eurobass'] as const){
      const {notes}=run(tex(`:4 5.4 ${note} 5.4 r |`),layout),low=KEY_SWITCHES[layout].strings[0],key=KEY_SWITCHES[layout][technique];
      presses(notes);
      expect(heldAt(notes,0)).toEqual([low]);expect(heldAt(notes,1)).toEqual([low,key].sort((a,b)=>a-b));expect(heldAt(notes,2)).toEqual([low]);
    }
  });
  it('writes a natural harmonic where it is fingered',()=>{
    expect(presses(run(tex(':4 7.4{nh} r r r |')).notes).notes[0].key).toBe(28+7+12);
  });
  it('keeps the written length of a palm mute',()=>{
    expect(presses(run(tex(':4 3.4{pm} r r r |')).notes).notes[0].off).toBe(960);
  });
  it('joins a hammered note to the one before it and marks only the second',()=>{
    const {notes:events}=run(tex(':4 3.4{h} 5.4 r r |')),{notes}=presses(events);
    expect(notes[0].off).toBe(notes[1].on);expect(heldAt(events,0)).toEqual([5]);expect(heldAt(events,1)).toEqual([5,9]);
  });
  it('writes a legato slide as two notes under the slide key, without a bend',()=>{
    const {notes:events,bends}=run(tex(':4 3.4{sl} 8.4 r r |')),{switches,notes}=presses(events),slide=switches.find(press=>press.key===11)!;
    expect(notes.map(note=>note.key)).toEqual([43,48]);
    // At 120 bpm five frets take 130 ms, 250 ticks: the slide arrives on the written beat.
    expect(notes[1].on).toBe(960-250);expect(notes[0].off).toBe(notes[1].on);expect(notes[1].off).toBe(1920);
    expect(slide.on).toBeGreaterThan(notes[0].on);expect(slide.off).toBeGreaterThan(notes[1].on);
    expect(bends.every(value=>value===8192)).toBe(true);
  });
  it('lets the slide key go between two slides in a row',()=>{
    const {switches,notes}=presses(run(tex(':8 3.4{sl} 5.4{sl} 7.4 r r r r r |')).notes),slides=switches.filter(press=>press.key===11);
    expect(notes.map(note=>note.key)).toEqual([43,45,47]);expect(slides).toHaveLength(2);
    expect(slides[0].off).toBeGreaterThan(notes[1].on);expect(slides[1].on).toBeGreaterThan(slides[0].off);expect(slides[1].on).toBeLessThan(notes[2].on);
  });
  it('lets a shift slide arrive before its target is picked',()=>{
    const {notes:events}=run(tex(':4 3.4{ss} 8.4 r r |')),{notes}=presses(events);
    expect(notes.map(note=>note.key)).toEqual([43,48,48]);expect(notes[2].on).toBe(960);expect(notes[1].off).toBeLessThan(960);expect(heldAt(events,2)).toEqual([5]);
  });
  it('slides in from below and out downwards, but not below the open string',()=>{
    expect(presses(run(tex(':4 5.4{sib} r 5.4{sod} r |')).notes).notes.map(note=>note.key)).toEqual([42,45,45,42]);
    expect(presses(run(tex(':4 1.4{sib} r 0.4{sod} r |')).notes).notes.map(note=>note.key)).toEqual([40,41,40]);
  });
  it('slides from a tied note, and across a barline',()=>{
    const {notes}=presses(run(tex(':2 3.4 3.4{t sl} | 5.4 r |')).notes);
    expect(notes.map(note=>note.key)).toEqual([43,45]);expect(notes[1].on).toBeLessThan(3840);expect(notes[0].off).toBe(notes[1].on);
  });
  it('plays the target alone when the exported range leaves out where the slide or hammer began',()=>{
    for(const mark of ['sl','h']){
      const {notes:events}=run(tex(`:1 3.4{${mark}} | 5.4 |`),'djinnbass',{tracks:[0],range:{first:1,last:1}}),{notes}=presses(events);
      expect(notes).toMatchObject([{key:45,on:0,off:3840}]);expect(heldAt(events,0)).toEqual([5]);
    }
  });
  it('gives each note of a chord its own string key',()=>{
    const {notes:events}=run(tex(':4 (3.4 5.3) (3.4 5.3) r r |'));presses(events);
    expect([0,1,2,3].map(index=>heldAt(events,index))).toEqual([[5],[4],[5],[4]]);
  });
  it('never overlaps a key when notes ring over the same pitch on another string',()=>{
    const {notes}=presses(run(tex(':8 5.4{lr} 0.3{lr} 5.4{lr} 0.3 5.4 0.3 5.4 0.3 |')).notes);
    expect(notes).toHaveLength(8);
  });
  it('plays a trill as hammered notes after the first stroke',()=>{
    const {notes:events}=run(tex(':4 3.4{tr (5 16)} r r r |')),{notes}=presses(events);
    expect(notes.length).toBeGreaterThan(2);expect(heldAt(events,0)).toEqual([5]);expect(heldAt(events,1)).toEqual([5,9]);
  });
  it('follows repeats, and stays valid at extreme tempos',()=>{
    for(const tempo of [30,120,300]){
      const score=tex(':16 3.4{sl} 5.4{h} 7.4{ss} 3.4{sl} x.3 5.3{h} 3.3{pm} 0.4 (3.4 5.3) 5.4{sod} 7.2{sib} 12.1{nh} 5.4{t} 3.4{sl} 4.4{sl} 3.4{sl} |',`\\tempo ${tempo} ${BASS}`);
      score.masterBars[0].isRepeatStart=true;score.masterBars[0].repeatCount=2;score.rebuildRepeatGroups();
      const bytes=exportMidi(score,all,{keySwitches:'eurobass'}),{notes:events}=read(bytes);presses(events);
      expect(Math.max(...events.map(event=>event.tick))).toBeLessThanOrEqual(7680);expect(()=>readMidiFile(bytes)).not.toThrow();
    }
  });
  it('leaves the score and the other tracks as they were',()=>{
    const score=tex('\\track "Bass" \\staff{tabs} \\tuning (G2 D2 A1 E1) :4 3.4{sl} 5.4{pm} 7.4{ss} 8.4 | \\track "Guitar" :4 3.4{sl} 5.4 7.4 8.4 |','');
    const before=JSON.stringify(model.JsonConverter.scoreToJson(score)),selection={tracks:[0,1],range:null};
    const plain=read(exportMidi(score,selection),2),changed=read(exportMidi(score,selection,{keySwitches:'eurobass'}),2);
    const bare=(list:Event[])=>list.map(({channel:_,...event})=>event);
    expect(isBassTrack(score.tracks[0])).toBe(true);expect(bare(changed.notes)).toEqual(bare(plain.notes));expect(changed.bends).toEqual(plain.bends);
    expect(JSON.stringify(model.JsonConverter.scoreToJson(score))).toBe(before);
  });
});
