import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect,it } from 'vitest';
import { exporter,importer,model,Settings } from '@coderline/alphatab';
import { strFromU8,strToU8,unzipSync,zipSync } from 'fflate';
import { convertClipboardBeat } from './clipboard-conversion';
import { clipboardWrittenVoices,makeMusicClip,scoreFromMusicClip } from './clipboard-source';
import { guitarProAllTrackTemplate,guitarProCopyScore,guitarProSourceLayoutTemplate,guitarProSourceTempo,guitarProStaffPhraseTemplate,readGuitarProAllTracks,readGuitarProPhrase,readGuitarProStaffPaste } from './gp8-clipboard';
import { exportGpInterchange,loadInterchangeScore,recoverGpClipboardPitches } from '../interchange/gp';
import { resolvePercussionArticulation } from './percussion-catalog';
import { preparePasteMusic } from './clipboard-paste';
import { music } from './fixtures';
import { buildPlaybackPlan } from '../audio/plan';
import { buildScore } from '../engine';
import { blankProject,type EditCommand } from '../project';
import { restBeats,rhythmTicks } from './common';
import { setPartialCapo } from './partial-capo';
import { blankScaleDiagram,listScaleDiagrams,newMark,setScaleDiagram } from '../harmony/scale-diagram';
import { buildTempo,tempoUnitOf } from './tempo-unit';
import type { MusicSelection } from './range-types';

function phraseWithTinyRestRounding(gap=800){
  const source=music(),voice=source.tracks[0].staves[0].bars[0].voices[0],lead=voice.beats[0],following=voice.beats[1];
  Object.assign(lead,{duration:16,tupletNumerator:3,tupletDenominator:2});
  following.notes[0].fret+=2;
  voice.beats=[];
  for(const beat of [lead,...restBeats(gap),following,...restBeats(3840-160-gap-960)])voice.addBeat(beat);
  return source;
}

it.each([960,1920])('keeps the native phrase edge at tick %i when generated dotted rests would round differently',end=>{
  const source=phraseWithTinyRestRounding(),before=model.JsonConverter.scoreToJson(source);
  const selection:MusicSelection={kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:end},lanes:[{track:0,staff:0,voice:0}]}};
  const clip=makeMusicClip(source,selection,'singleTrack'),{bytes,beats}=guitarProCopyScore(clip);
  const score=loadInterchangeScore(bytes,new Settings()),voice=score.tracks[0].staves[0].bars[0].voices[0];
  expect(voice.beats.slice(0,beats).reduce((sum,beat)=>sum+beat.playbackDuration,0)).toBe(end);
  expect(voice.calculateDuration()).toBe(3840);
  expect(voice.beats.filter(beat=>beat.notes.length).map(beat=>beat.playbackStart)).toEqual(end===960?[0]:[0,960]);
  expect(voice.beats.some(beat=>beat.isRest&&beat.duration===256&&beat.dots===2)).toBe(false);
  expect(model.JsonConverter.scoreToJson(source)).toBe(before);
});

it('rejects a native phrase ending in a rest that cannot reach the selected boundary exactly',()=>{
  const source=phraseWithTinyRestRounding(25),selection:MusicSelection={kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:185},lanes:[{track:0,staff:0,voice:0}]}};
  const clip=makeMusicClip(source,selection,'singleTrack');
  expect(scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0].beats.map(beat=>rhythmTicks(beat))).toEqual([160,25]);
  expect(()=>guitarProCopyScore(clip)).toThrow(/Guitar Pro.*rest/i);
});

it('preserves a text-bearing rest and the following note in a native whole-bar copy',()=>{
  const source=phraseWithTinyRestRounding();
  source.tracks[0].staves[0].bars[0].voices[0].beats[1].text='Hold';
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip);
  const voice=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars[0].voices[0];
  expect(beats).toBe(0);
  expect(voice.calculateDuration()).toBe(3840);
  expect(voice.beats.filter(beat=>beat.text).map(beat=>[beat.text,beat.playbackStart,beat.playbackDuration])).toEqual([['Hold',160,720]]);
  expect(voice.beats.filter(beat=>beat.notes.length).map(beat=>beat.playbackStart)).toEqual([0,960]);
});

it('stages the explicit double barline at the end of a complete-measure copy',()=>{
  const source=music();
  source.tracks[0].staves[0].bars[0].barLineRight=model.BarLineStyle.LightLight;
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const staged=guitarProCopyScore(clip);
  expect(staged.allTracks).toBe(true);
  const gpif=strFromU8(unzipSync(staged.bytes)['Content/score.gpif']);
  expect(gpif).toMatch(/<DoubleBar\s*\/>/);
  expect(source.masterBars[0].isDoubleBar).toBe(false);
});

it.each(['phrase','whole measure'] as const)('stages a playable Acoustic Piano %s without displaying tablature',kind=>{
  const destination={track:1,staff:0,bar:0,voice:0,beat:0};
  const source=buildScore({...blankProject(),edits:[
    {type:'addPitchedTrack',name:'Piano',program:0},
    ...[62,69].map(pitch=>({type:'addPitchedNote' as const,target:destination,pitch})),
  ]});
  const clip=kind==='phrase'
    ?makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:960},lanes:[{track:1,staff:0,voice:0}]}},'singleTrack')
    :makeMusicClip(source,{kind:'bars',tracks:[1],firstBar:0,lastBar:0},'multiTrack');
  const {bytes}=guitarProCopyScore(clip);
  const track=loadInterchangeScore(bytes,new Settings()).tracks[0],staff=track.staves[0];
  expect(track.playbackInfo.program).toBe(0);
  expect(staff).toMatchObject({showTablature:false,showStandardNotation:true});
  expect(staff.tuning).toEqual(model.Tuning.getDefaultTuningFor(6)!.tunings);
  const notes=staff.bars[0].voices[0].beats[0].notes;
  expect(notes.map(note=>note.realValue)).toEqual([62,69]);
  expect(notes.every(note=>note.isStringed&&note.fret>=0&&note.fret<=24)).toBe(true);
  expect(new Set(notes.map(note=>note.string)).size).toBe(2);
  expect(source.tracks[1].staves[0].tuning).toEqual([]);
  expect(source.tracks[1].staves[0].bars[0].voices[0].beats[0].notes.every(note=>note.isPiano)).toBe(true);
});

it.each(['phrase','whole measure'] as const)('stages every note of a wide Acoustic Piano chord in a %s',kind=>{
  const target={track:1,staff:0,bar:0,voice:0,beat:0};
  const pitches=[48,49,50,51,52,53,54,55];
  const source=buildScore({...blankProject(),edits:[
    {type:'addPitchedTrack',name:'Piano',program:0},
    ...pitches.map(pitch=>({type:'addPitchedNote' as const,target,pitch})),
  ]});
  const staff=source.tracks[1].staves[0];
  const clip=kind==='phrase'
    ?makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:960},lanes:[{track:1,staff:0,voice:0}]}},'singleTrack')
    :makeMusicClip(source,{kind:'bars',tracks:[1],firstBar:0,lastBar:0},'multiTrack');
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()).tracks[0].staves[0];
  expect(staged.tuning).toEqual(model.Tuning.getDefaultTuningFor(6)!.tunings);
  expect(staged.showTablature).toBe(false);
  const [beat]=staged.bars[0].voices[0].beats;
  expect(beat.playbackDuration).toBe(960);
  expect(beat.notes.map(note=>note.realValue)).toEqual(pitches);
  expect(beat.notes.every(note=>note.isStringed&&note.fret>=0)).toBe(true);
  expect(new Set(beat.notes.map(note=>note.string)).size).toBeLessThan(beat.notes.length);
  expect(staff.tuning).toEqual([]);
});

it('stages upper and lower Acoustic Piano staves using their native hidden tunings',()=>{
  const settings=new Settings();
  const source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-grand-staff.gp'),settings);
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,settings).tracks[0];
  expect(staged.staves.map(staff=>staff.tuning)).toEqual([[64,59,55,50,45,40],[43,38,33,28,23]]);
  expect(staged.staves.every(staff=>staff.showStandardNotation&&!staff.showTablature)).toBe(true);
  expect(staged.staves.map(staff=>staff.bars[0].voices[0].beats.map(beat=>[beat.playbackDuration,...beat.notes.map(note=>note.realValue)])))
    .toEqual([[72,71,69,67],[48,50,52,53]].map(pitches=>pitches.map(pitch=>[960,pitch])));
  expect(source.tracks[0].staves.map(staff=>staff.tuning)).toEqual([[],[]]);
});

it('stages the signed fret needed for low Acoustic Piano playback in Guitar Pro',()=>{
  const target={track:1,staff:0,bar:0,voice:0,beat:0};
  const pitches=[36,60,67,96];
  const source=buildScore({...blankProject(),edits:[
    {type:'addPitchedTrack',name:'Piano',program:0},
    ...pitches.map(pitch=>({type:'addPitchedNote' as const,target,pitch})),
  ]});
  const clip=makeMusicClip(source,{kind:'bars',tracks:[1],firstBar:0,lastBar:0},'multiTrack');
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()).tracks[0].staves[0];
  const {notes}=staged.bars[0].voices[0].beats[0];
  expect(notes.map(note=>note.realValue)).toEqual(pitches);
  expect(notes.every(note=>note.isStringed)).toBe(true);
  expect(notes[0]).toMatchObject({string:1,fret:-4});
});

it('keeps wide piano ties in notation when hidden strings would make them ambiguous',()=>{
  const target={track:1,staff:0,bar:0,voice:0,beat:0};
  const pitches=[48,49,50,51,52,53,54,55];
  const source=buildScore({...blankProject(),edits:[
    {type:'addPitchedTrack',name:'Piano',program:0},
    ...[0,1].flatMap(beat=>pitches.map(pitch=>({type:'addPitchedNote' as const,target:{...target,beat},pitch}))),
  ]});
  const [first,second]=source.tracks[1].staves[0].bars[0].voices[0].beats;
  second.notes.forEach((note,index)=>{
    note.isTieDestination=true;
    note.tieOrigin=first.notes[index];
    first.notes[index].tieDestination=note;
  });
  const clip=makeMusicClip(source,{kind:'bars',tracks:[1],firstBar:0,lastBar:0},'multiTrack');
  const staged=loadInterchangeScore(guitarProCopyScore(clip).bytes,new Settings()).tracks[0].staves[0];
  expect(staged.tuning).toEqual([]);
  const [,held]=staged.bars[0].voices[0].beats;
  expect(held.notes.map(note=>[note.realValue,note.tieOrigin?.realValue])).toEqual(pitches.map(pitch=>[pitch,pitch]));
});

it.each(['phrase','whole bar'] as const)('keeps scale diagrams at their original rest onsets in a native %s copy',kind=>{
  const source=phraseWithTinyRestRounding(),voice=source.tracks[0].staves[0].bars[0].voices[0];
  const diagrams=['First rest','Second rest'].map((name,index)=>({...blankScaleDiagram(6),name,marks:[newMark(6,3+index)]}));
  diagrams.forEach((diagram,index)=>setScaleDiagram(voice.beats[index+1],diagram));
  const clip=kind==='phrase'?makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},
    lanes:[{track:0,staff:0,voice:0}]}},'singleTrack'):makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const staged=guitarProCopyScore(clip,kind==='phrase'?undefined:{sections:false});
  const saved=loadInterchangeScore(staged.bytes,new Settings()),savedVoice=saved.tracks[0].staves[0].bars[0].voices[0];
  expect(listScaleDiagrams(saved).map(({target,diagram})=>[savedVoice.beats[target.beat].playbackStart,diagram]))
    .toEqual([[160,diagrams[0]],[880,diagrams[1]]]);
  expect(savedVoice.beats.filter(beat=>beat.notes.length).map(beat=>beat.playbackStart)).toEqual([0,960]);
  if(kind==='phrase')expect(savedVoice.beats[staged.beats].playbackStart).toBe(1920);
});

it('recounts distinct native selection steps across two voices after respelling rests',()=>{
  const source=phraseWithTinyRestRounding(),staff=source.tracks[0].staves[0],lower=new model.Voice();
  staff.bars[0].addVoice(lower);
  for(const bar of staff.bars.slice(1)){
    const voice=new model.Voice();voice.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));bar.addVoice(voice);
  }
  for(const duration of [8,8,4,2]){
    const beat=Object.assign(new model.Beat(),{duration});
    beat.addNote(Object.assign(new model.Note(),{string:5,fret:3}));lower.addBeat(beat);
  }
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},lanes:[0,1].map(voice=>({track:0,staff:0,voice}))}},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip),[a,b]=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars[0].voices;
  expect(a.beats.filter(beat=>beat.notes.length).map(beat=>beat.playbackStart)).toEqual([0,960]);
  expect(b.beats.filter(beat=>beat.notes.length).map(beat=>beat.playbackStart)).toEqual([0,480,960]);
  const onsets=Array.from(new Set([a,b].flatMap(voice=>voice.beats.map(beat=>beat.playbackStart)))).sort((a,b)=>a-b);
  expect(onsets[beats]).toBe(1920);
});

it.each([[30,60,model.Duration.ThirtySecond],[60,60,model.Duration.ThirtySecond],[240,240,model.Duration.Eighth]])('keeps a native %i-tick trill setting in the clipboard capture and GP export', (storedTicks,pulseTicks,speed)=>{
  const settings=new Settings(),original=readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp');
  const score=loadInterchangeScore(original,settings),note=score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];
  note.trillValue=note.realValue+2;note.trillSpeed=model.Duration.Sixteenth;
  const entries=unzipSync(exportGpInterchange(score,settings)),path='Content/score.gpif';
  entries[path]=strToU8(strFromU8(entries[path]).replace('<XProperty id="688062467"><Int>120</Int></XProperty>',`<XProperty id="688062467"><Int>${storedTicks}</Int></XProperty>`));
  const bytes=zipSync(entries),clip=readGuitarProPhrase(bytes),copied=scoreFromMusicClip(clip);
  const first=copied.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];
  expect(first.trillSpeed).toBe(speed);
  expect(buildPlaybackPlan(copied,0).notes.filter(note=>[first.realValue,first.trillValue].includes(note.key)).slice(0,2).map(note=>note.startTick)).toEqual([0,pulseTicks*2]);
  const outbound=guitarProCopyScore(clip);
  expect(strFromU8(unzipSync(outbound.bytes)[path])).toContain(`<XProperty id="688062467"><Int>${pulseTicks}</Int></XProperty>`);
});

it('restores fractional curve values from native clipboard captures while keeping legacy file import',()=>{
  const settings=new Settings();
  const original=readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp');
  const score=loadInterchangeScore(original,settings),beats=score.tracks[0].staves[0].bars[0].voices[0].beats;
  const bent=beats[0].notes[0],whammy=beats[1];
  bent.bendType=model.BendType.Bend;
  bent.addBendPoint(new model.BendPoint(0,0));bent.addBendPoint(new model.BendPoint(60,3.5));
  whammy.whammyBarType=model.WhammyType.PrediveDive;
  whammy.addWhammyBarPoint(new model.BendPoint(0,-1.5));whammy.addWhammyBarPoint(new model.BendPoint(60,-2.5));
  const entries=unzipSync(new exporter.Gp7Exporter().export(score,settings)),gpif='Content/score.gpif';
  entries[gpif]=strToU8(strFromU8(entries[gpif]).replace(/<!-- Written by alphaTab[^>]*-->/,''));
  const native=zipSync(entries),legacy=loadInterchangeScore(native,settings);
  expect(legacy.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0].bendPoints?.at(-1)?.value).toBe(3);
  const captured=scoreFromMusicClip(readGuitarProPhrase(native));
  const [a,b]=captured.tracks[0].staves[0].bars[0].voices[0].beats;
  expect(a.notes[0].bendPoints?.map(p=>[p.offset,p.value])).toEqual([[0,0],[60,3.5]]);
  expect(b.whammyBarPoints?.map(p=>[p.offset,p.value])).toEqual([[0,-1.5],[60,-2.5]]);
  const sounded=buildPlaybackPlan(captured,0).notes.filter(n=>n.source.target.voice===0);
  expect([sounded[1].pitch[0].semitones,sounded[1].pitch.at(-1)?.semitones]).toEqual([-.75,-1.25]);
  b.whammyBarPoints=null;b.whammyBarType=model.WhammyType.None;
  expect(buildPlaybackPlan(captured,0).notes.find(n=>n.source.target.voice===0)?.pitch.at(-1)?.semitones).toBeCloseTo(1.75,2);
});

it('retains fixed native thirty-second-note tremolo pulses on a captured quarter note',()=>{
  const settings=new Settings(),original=readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp');
  const score=loadInterchangeScore(original,settings),beat=score.tracks[0].staves[0].bars[0].voices[0].beats[0];
  beat.tremoloPicking=Object.assign(new model.TremoloPickingEffect(),{marks:3});
  const clip=readGuitarProPhrase(exportGpInterchange(score,settings)),copied=scoreFromMusicClip(clip);
  expect(buildPlaybackPlan(copied,0).notes.filter(note=>note.key===64).slice(0,8).map(note=>note.startTick))
    .toEqual([0,120,240,360,480,600,720,840]);
  expect(strFromU8(unzipSync(guitarProCopyScore(clip).bytes)['Content/score.gpif'])).toContain('<Tremolo>1/8</Tremolo>');
});

it.each(['bend','whammy'] as const)('keeps a %s internally and refuses native copy when GPIF drops or changes its points',kind=>{
  for(const authored of [[[0,0],[20,4],[40,3],[60,0]],[[0,0],[15,4],[30,2],[45,6],[60,0]],
    [[0,0],[15,1.750000005],[30,3.50000001],[45,1.750000005],[60,0]]]){
    const source=music(),beat=source.tracks[0].staves[0].bars[0].voices[0].beats[0],note=beat.notes[0];
    if(kind==='whammy'){
      beat.whammyBarType=model.WhammyType.Custom;
      for(const [offset,value] of authored)beat.addWhammyBarPoint(new model.BendPoint(offset,-value));
    }else{
      note.bendType=model.BendType.Custom;
      for(const [offset,value] of authored)note.addBendPoint(new model.BendPoint(offset,value));
    }
    const selection:MusicSelection={kind:'bars',tracks:[0],firstBar:0,lastBar:0};
    const clip=makeMusicClip(source,selection,'singleTrack');
    const first=scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0].beats[0];
    expect((kind==='whammy'?first.whammyBarPoints:first.notes[0].bendPoints)?.map(p=>[p.offset,Math.abs(p.value)])).toEqual(authored);
    expect(()=>guitarProCopyScore(clip)).toThrow(`Guitar Pro cannot preserve the ${kind} curve`);

    const unaffected:MusicSelection={kind:'range',range:{start:{bar:0,tick:960},end:{bar:0,tick:1920},lanes:[{track:0,staff:0,voice:0}]}};
    expect(guitarProCopyScore(makeMusicClip(source,unaffected,'singleTrack')).beats).toBe(1);
  }
});

it.each([['bend',4],['whammy',4],['bend',3.5],['whammy',2.5]] as const)('stages a %s with redundant points and a %s-unit turn', (kind,turn)=>{
  const source=music(),beat=source.tracks[0].staves[0].bars[0].voices[0].beats[0],note=beat.notes[0];
  const direction=kind==='bend'?1:-1;
  const authored=[[0,0],[15,turn/2*direction],[30,turn*direction],[45,turn/2*direction],[60,0]];
  const points=authored.map(([offset,value])=>new model.BendPoint(offset,value));
  if(kind==='bend'){
    note.bendType=model.BendType.Custom;
    for(const point of points)note.addBendPoint(point);
  }else{
    beat.whammyBarType=model.WhammyType.Custom;
    for(const point of points)beat.addWhammyBarPoint(point);
  }
  const selection:MusicSelection={kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:960},lanes:[{track:0,staff:0,voice:0}]}};
  const clip=makeMusicClip(source,selection,'singleTrack'),before=clip.scoreJson;
  const {bytes,beats}=guitarProCopyScore(clip);
  const xml=strFromU8(unzipSync(bytes)['Content/score.gpif']);
  const cents=kind==='bend'?xml.match(/name="BendMiddleValue"[^>]*><Float>([^<]+)/)?.[1]:xml.match(/<Whammy\s+(?:origin|destination)Offset=[^>]+middleValue="([^"]+)"/)?.[1];
  expect(Number(cents)).toBe(turn*direction*25);
  const staged=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars[0].voices[0].beats[0];
  const written=kind==='bend'?staged.notes[0].bendPoints:staged.whammyBarPoints;
  expect(written?.filter((p,index,curve)=>index===0||p.offset!==curve[index-1].offset).map(p=>[p.offset,p.value])).toEqual([[0,0],[30,turn*direction],[60,0]]);
  expect([staged.playbackDuration,staged.notes[0].realValue,beats]).toEqual([960,note.realValue,1]);
  expect(clip.scoreJson).toBe(before);
  expect((kind==='bend'?note.bendPoints:beat.whammyBarPoints)?.map(p=>[p.offset,p.value])).toEqual(authored);
});

it('stages the selected notes for native copy without the unsupported mid-track Sound entries',()=>{
  const source=music(),voice=source.tracks[0].staves[0].bars[0].voices[0];
  voice.beats[1].automations.push(model.Automation.buildInstrumentAutomation(false,.25,30));
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const {bytes,allTracks}=guitarProCopyScore(clip),settings=new Settings(),stage=loadInterchangeScore(bytes,settings);
  const stagedVoice=stage.tracks[0].staves[0].bars[0].voices[0];
  expect(allTracks).toBe(true);
  expect(stagedVoice.beats.flatMap(beat=>beat.notes.map(note=>note.realValue))).toEqual(voice.beats.flatMap(beat=>beat.notes.map(note=>note.realValue)));
  const programs=(v:model.Voice)=>v.beats.flatMap(beat=>beat.automations.filter(change=>change.type===model.AutomationType.Instrument).map(change=>change.value));
  expect(programs(stagedVoice)).toEqual([25]);
  expect(programs(scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0])).toEqual([25,30]);
});

it.each([undefined,{sections:false}])('writes the initial Guitar Pro sound when a clip starts at a later measure (%j)',special=>{
  const source=music();
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:1,lastBar:2},'multiTrack');
  const first=scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0].beats[0];
  expect(first.getAutomation(model.AutomationType.Instrument)).toBeNull();
  const {bytes}=guitarProCopyScore(clip,special);
  const stage=new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['Content/score.gpif']),'text/xml');
  const sounds=[...stage.querySelectorAll('Track > Sounds > Sound')];
  expect(sounds.map(sound=>sound.querySelector('MIDI > Program')?.textContent)).toEqual(['25']);
  const automations=[...stage.querySelectorAll('Track > Automations > Automation')];
  expect(automations.map(point=>['Type','Bar','Position'].map(field=>point.querySelector(field)?.textContent))).toEqual([['Sound','0','0']]);
});

it.for([
  {storage:'native MIDI positions',position:1,engine:'MIDI',fixture:'sound-automation'},
  {storage:'MIDI changes moved to a later beat',position:2,engine:'MIDI',fixture:'sound-automation'},
  {storage:'native RSE positions and effects',position:1,engine:'RSE',fixture:'rse-sounds'},
  {storage:'native RSE presets with a shared MIDI program',position:1,engine:'RSE',fixture:'shared-program-sounds'},
])('stages Guitar Pro Special Paste sounds with $storage',({position,engine,fixture})=>{
  const input=readFileSync(`src/interchange/fixtures/gp8-clipboard-${fixture}.gp`);
  const settings=new Settings(),source=loadInterchangeScore(input,settings);
  if(position===2){
    const voice=source.tracks[0].staves[0].bars[0].voices[0],first=voice.beats[0];
    const later=first.automations.filter(event=>event.ratioPosition>0);
    expect(later.some(event=>event.type===model.AutomationType.Instrument)).toBe(true);
    first.automations=first.automations.filter(event=>event.ratioPosition===0);
    for(const event of later){
      const originalPosition=event.ratioPosition;
      const beat=voice.beats.find(beat=>beat.displayStart===(originalPosition===1?position:originalPosition)*960)!;
      // A copied change can retain the ratio it had before it moved to another beat.
      beat.automations.push(Object.assign(event,{ratioPosition:originalPosition/4}));
    }
  }
  source.masterBars[0].section=Object.assign(new model.Section(),{text:'With sounds',marker:'A'});
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const {bytes,allTracks}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks:[0],firstBar:0}});
  const gpif=strFromU8(unzipSync(bytes)['Content/score.gpif']);
  const doc=new DOMParser().parseFromString(gpif,'application/xml');
  const sounds=[...doc.querySelectorAll('Track > Sounds > Sound')];
  const changes=[...doc.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound');
  const paths=sounds.map(sound=>['Path','Name','Role'].map(tag=>sound.querySelector(tag)?.textContent).join(';'));
  expect(allTracks).toBe(true);
  expect(doc.querySelector('Track > AudioEngineState')?.textContent).toBe(engine);
  expect(paths).toEqual(['Orchestra/Keyboard/Acoustic Piano;Track_0_Initial;Factory','Stringed/Electric Guitars/Distortion Guitar;Distortion Guitar_Edit;User']);
  if(engine==='RSE'){
    const original=new DOMParser().parseFromString(strFromU8(unzipSync(input)['Content/score.gpif']),'application/xml');
    const definitions=[...original.querySelectorAll('Track > Sounds > Sound > RSE')];
    expect(definitions.map(sound=>sound.querySelector('SoundbankPatch')?.textContent)).toEqual(['German-APiano','Classic-Guitar']);
    expect(sounds.map(sound=>sound.querySelector('RSE')?.outerHTML)).toEqual(definitions.map(sound=>sound.outerHTML));
  }
  expect(changes.map(event=>['Bar','Position','Value'].map(tag=>event.querySelector(tag)?.textContent))).toEqual([
    ['0','0',paths[0]],['0',String(position),paths[1]],['0','3',paths[0]],
  ]);
  const pitches=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices.map(voice=>voice.beats.map(beat=>beat.notes.map(note=>note.realValue)));
  const withSounds=loadInterchangeScore(bytes,settings);
  expect(pitches(withSounds)).toEqual(pitches(source));
  expect(withSounds.masterBars[0].section).toBeNull();
  const withSections=loadInterchangeScore(guitarProCopyScore(clip,{sections:true}).bytes,settings);
  expect(withSections.masterBars[0].section?.text).toBe('With sounds');
  expect(withSections.tracks[0].staves[0].bars[0].voices.flatMap(voice=>voice.beats.flatMap(beat=>beat.automations.filter(event=>event.type===model.AutomationType.Instrument).map(event=>event.value)))).toEqual([0]);
});

it('keeps shared-program sound changes at their edited measure after reopening the project',()=>{
  const path='Content/score.gpif',input=readFileSync('src/interchange/fixtures/gp8-clipboard-shared-program-sounds.gp');
  const base={kind:'file' as const,filename:'shared-program-sounds.gp',bytesBase64:input.toString('base64'),sha256:createHash('sha256').update(input).digest('hex')};
  const edits:EditCommand[]=[{type:'insertMeasures',beforeBar:0,count:1},{type:'duplicateTrack',track:0}];
  const source=buildScore(JSON.parse(JSON.stringify({...blankProject(),base,edits})));
  const clip=makeMusicClip(source,{kind:'bars',tracks:[1],firstBar:1,lastBar:1},'multiTrack');
  const staged=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks:[1],firstBar:1}});
  const xml=(bytes:Uint8Array)=>new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[path]),'application/xml');
  const changes=(doc:Document)=>[...doc.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound')
    .map(event=>['Bar','Position','Value'].map(tag=>event.querySelector(tag)?.textContent));
  const expected=changes(xml(input));
  expect(expected.map(([bar,position])=>[bar,position])).toEqual([['0','0'],['0','1'],['0','3']]);
  expect(expected[1][2]).not.toBe(expected[0][2]);
  expect(changes(xml(staged.bytes))).toEqual(expected);
});

it('carries the active shared-program preset into a selection that starts in a later measure',()=>{
  const path='Content/score.gpif',input=readFileSync('src/interchange/fixtures/gp8-clipboard-shared-program-sounds.gp');
  const entries=unzipSync(input),doc=new DOMParser().parseFromString(strFromU8(entries[path]),'application/xml');
  const changes=[...doc.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound');
  const active=changes[1].querySelector('Value')?.textContent;
  changes[2].remove();
  entries[path]=strToU8(new XMLSerializer().serializeToString(doc));
  const authored=zipSync(entries);
  const base={kind:'file' as const,filename:'shared-program-sounds.gp',bytesBase64:Buffer.from(authored).toString('base64'),sha256:createHash('sha256').update(authored).digest('hex')};
  const source=buildScore({...blankProject(),base,edits:[{type:'appendMeasure'}]});
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:1,lastBar:1},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks:[0],firstBar:1}});
  const staged=new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[path]),'application/xml');
  expect(staged.querySelector('Track > Sounds > Sound > Name')?.textContent).toBe('Distortion Guitar_Edit');
  expect([...staged.querySelectorAll('Track > Automations > Automation > Value')].map(node=>node.textContent)).toEqual([active]);
});

it('preserves both captured RSE definitions through a saved reverse paste and a new native copy',()=>{
  const path='Content/score.gpif',input=readFileSync('src/interchange/fixtures/gp8-clipboard-reverse-rse-sounds.gp');
  const capture=loadInterchangeScore(input,new Settings()),selection={kind:'bars' as const,tracks:[0],firstBar:0,lastBar:0};
  const clip=makeMusicClip(capture,selection,'multiTrack',{preserveGpSounds:true});
  const options={target:{track:0,staff:0,bar:0,voice:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],count:1,placement:'beforeBar' as const,
    filters:{diagrams:false,texts:false,timers:false,trackAutomations:true,masterAutomations:false,sections:false}};
  const paste={type:'pasteMusic' as const,clip,options};
  const project=JSON.parse(JSON.stringify({...blankProject(),edits:[paste]}));
  const source=buildScore(project);
  const stage=(score:model.Score)=>guitarProCopyScore(makeMusicClip(score,selection,'multiTrack'),{sections:false,sounds:{source:score,tracks:[0],firstBar:0}}).bytes;
  const xml=(bytes:Uint8Array)=>new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[path]),'application/xml');
  const sounds=(doc:Document)=>[...doc.querySelectorAll('Track > Sounds > Sound')].map(sound=>sound.outerHTML);
  const changes=(doc:Document)=>[...doc.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound')
    .map(event=>['Bar','Position','Value'].map(tag=>event.querySelector(tag)?.textContent));
  const expected=xml(input),actual=xml(stage(source));
  expect(sounds(actual)).toEqual(sounds(expected));
  expect(changes(actual)).toEqual(changes(expected));
  project.edits[0].options.filters.trackAutomations=false;
  const midi=xml(stage(buildScore(project)));
  expect(midi.querySelector('Track > AudioEngineState')?.textContent).toBe('MIDI');
  expect(midi.querySelector('Track > Sounds > Sound > RSE')?.childElementCount).toBe(0);
  expect(sounds(midi)).toHaveLength(1);
});

it('stages exact timed MIDI banks and programs from a track authored in TabPlayer',()=>{
  const source=music(),[track]=source.tracks;
  const beats=track.staves[0].bars[0].voices[0].beats;
  const change=(beat:model.Beat,bank:number,program:number)=>{
    beat.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Bank,value:bank}),
      Object.assign(new model.Automation(),{type:model.AutomationType.Instrument,value:program}));
  };
  change(beats[1],130,27);change(beats[3],0,25);
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks:[0],firstBar:0}});
  const doc=new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['Content/score.gpif']),'application/xml');
  expect(doc.querySelector('Track > AudioEngineState')?.textContent).toBe('MIDI');
  const definitions=new Map([...doc.querySelectorAll('Track > Sounds > Sound')].map(sound=>{
    expect(sound.querySelector('RSE')?.childElementCount).toBe(0);
    const identity=['Path','Name','Role'].map(tag=>sound.querySelector(tag)?.textContent).join(';');
    const program=['MSB','LSB','Program'].map(tag=>Number(sound.querySelector(`MIDI > ${tag}`)?.textContent));
    return [identity,program];
  }));
  expect(definitions.size).toBe(2);
  const positions=[...doc.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound')
    .map(event=>[Number(event.querySelector('Position')?.textContent),definitions.get(event.querySelector('Value')?.textContent??'')]);
  expect(positions).toEqual([[0,[0,0,25]],[1,[1,2,27]],[3,[0,0,25]]]);
});

it('stages authored percussion programs with the Guitar Pro Drumkit definition',()=>{
  const target={track:1,staff:0,bar:0,voice:0,beat:1};
  const source=buildScore({...blankProject(),edits:[{type:'addPercussionTrack',name:'Drums',program:0},
    {type:'addPercussionNote',target,articulation:38}]});
  const beat=source.tracks[1].staves[0].bars[0].voices[0].beats[1];
  beat.automations.push(Object.assign(new model.Automation(),{type:model.AutomationType.Instrument,value:8}));
  const tracks=[0,1],clip=makeMusicClip(source,{kind:'bars',tracks,firstBar:0,lastBar:0},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks,firstBar:0}});
  const doc=new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['Content/score.gpif']),'application/xml');
  const drum=doc.querySelectorAll('Tracks > Track')[1];
  expect(drum.querySelector('AudioEngineState')?.textContent).toBe('MIDI');
  expect([...drum.querySelectorAll('Sounds > Sound')].map(sound=>['Path','RSE > SoundbankPatch','MIDI > Program']
    .map(tag=>sound.querySelector(tag)?.textContent))).toEqual([
    ['Drums/Drums/Drumkit','Drumkit-Master','0'],['Drums/Drums/Drumkit','Drumkit-Master','8'],
  ]);
  expect([...drum.querySelectorAll('Automations > Automation')].map(event=>event.querySelector('Position')?.textContent)).toEqual(['0','1']);
  const rendered=loadInterchangeScore(bytes,new Settings()).tracks[1];
  const hit=rendered.staves[0].bars[0].voices[0].beats[1].notes[0];
  expect(resolvePercussionArticulation(rendered,hit.percussionArticulation)?.outputMidiNumber).toBe(38);
});

it.each(['pasted','imported'])('keeps a different preset with the same identity as a %s sound',origin=>{
  const path='Content/score.gpif',input=readFileSync('src/interchange/fixtures/gp8-clipboard-reverse-rse-sounds.gp');
  const xml=(bytes:Uint8Array)=>new DOMParser().parseFromString(strFromU8(unzipSync(bytes)[path]),'application/xml');
  const donor=unzipSync(input),changed=xml(input);
  changed.querySelector('Sound:nth-child(2) > RSE > EffectChain > Effect > Parameters')!.textContent='0.2 0 0.67';
  donor[path]=strToU8(new XMLSerializer().serializeToString(changed));
  const firstBar={kind:'bars' as const,tracks:[0],firstBar:0,lastBar:0};
  const clip=(bytes:Uint8Array)=>makeMusicClip(loadInterchangeScore(bytes,new Settings()),firstBar,'multiTrack',{preserveGpSounds:true});
  const original=clip(input),other=clip(zipSync(donor));
  const paste=(clip:ReturnType<typeof makeMusicClip>,bar:number):EditCommand=>({type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar,voice:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],count:1,placement:'beforeBar',
    filters:{diagrams:false,texts:false,timers:false,trackAutomations:true,masterAutomations:false,sections:false},
  }});
  const project=blankProject();
  if(origin==='imported')project.base={kind:'file',filename:'rse-receiver.gp',bytesBase64:input.toString('base64'),sha256:createHash('sha256').update(input).digest('hex')};
  else project.edits.push(paste(original,0));
  project.edits.push(paste(other,1),paste(other,2));
  const source=buildScore(JSON.parse(JSON.stringify(project))),selection={...firstBar,lastBar:2};
  const staged=xml(guitarProCopyScore(makeMusicClip(source,selection,'multiTrack'),{sections:false,sounds:{source,tracks:[0],firstBar:0}}).bytes);
  const definitions=[...staged.querySelectorAll('Track > Sounds > Sound')];
  expect(definitions.map(sound=>sound.querySelector('Name')?.textContent)).toEqual(['Track_0_Initial','Distortion Guitar_Edit','Distortion Guitar_Edit(1)']);
  expect(definitions.slice(1).map(sound=>sound.querySelector('EffectChain > Effect > Parameters')?.textContent)).toEqual(['0.85 0 0.67','0.2 0 0.67']);
  const events=[...staged.querySelectorAll('Track > Automations > Automation')];
  expect(events.map(event=>['Bar','Position'].map(field=>Number(event.querySelector(field)?.textContent))))
    .toEqual([[0,0],[0,1],[0,3],[1,1],[1,3],[2,1],[2,3]]);
  const changes=events.filter(event=>event.querySelector('Position')?.textContent==='1');
  expect(changes.map(event=>event.querySelector('Value')?.textContent?.split(';')[1])).toEqual(['Distortion Guitar_Edit','Distortion Guitar_Edit(1)','Distortion Guitar_Edit(1)']);
});

it.for([{tracks:[0,1]},{tracks:[1]}])('keeps each native sound timeline when staging selected tracks $tracks',({tracks})=>{
  const settings=new Settings(),source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-two-track-sounds.gp'),settings);
  const second=source.tracks[1].staves[0].bars[0].voices[0].beats[0];
  const moved=second.automations.filter(event=>event.ratioPosition===1);
  expect(moved.some(event=>event.type===model.AutomationType.Instrument&&event.value===30)).toBe(true);
  for(const event of moved)event.ratioPosition=2;
  const clip=makeMusicClip(source,{kind:'bars',tracks,firstBar:0,lastBar:0},'multiTrack');
  const {bytes,allTracks}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks,firstBar:0}});
  const doc=new DOMParser().parseFromString(strFromU8(unzipSync(bytes)['Content/score.gpif']),'application/xml');
  const positionAndProgram=[...doc.querySelectorAll('Tracks > Track')].map(track=>{
    const programs=new Map([...track.querySelectorAll('Sounds > Sound')].map(sound=>[
      ['Path','Name','Role'].map(key=>sound.querySelector(key)?.textContent).join(';'),Number(sound.querySelector('MIDI > Program')?.textContent),
    ]));
    return [...track.querySelectorAll('Track > Automations > Automation')].filter(event=>event.querySelector('Type')?.textContent==='Sound').map(event=>[
      Number(event.querySelector('Position')?.textContent),programs.get(event.querySelector('Value')?.textContent??''),
    ]);
  });
  expect(allTracks).toBe(true);
  expect(positionAndProgram).toEqual(tracks.map(index=>[[0,0],[index+1,30],[3,0]]));
  const openingPitch=(track:model.Track)=>track.staves[0].bars[0].voices[0].beats[0].notes[0].realValue;
  expect(loadInterchangeScore(bytes,settings).tracks.map(openingPitch)).toEqual(tracks.map(index=>openingPitch(source.tracks[index])));
});

it.for([{fixture:'guitar-piano',changedTrack:1},{fixture:'guitar-drums',changedTrack:0}])('stages native sound changes alongside the $fixture notation',({fixture,changedTrack})=>{
  const path='Content/score.gpif',settings=new Settings();
  const entries=unzipSync(readFileSync(`src/interchange/fixtures/gp8-clipboard-${fixture}.gp`));
  const doc=new DOMParser().parseFromString(strFromU8(entries[path]),'application/xml');
  const donorEntries=unzipSync(readFileSync('src/interchange/fixtures/gp8-clipboard-sound-automation.gp'));
  const donor=new DOMParser().parseFromString(strFromU8(donorEntries[path]),'application/xml');
  const receiver=doc.querySelectorAll('Tracks > Track')[changedTrack];
  receiver.querySelector('Sounds')!.append(doc.importNode(donor.querySelector('Track > Sounds > Sound:nth-child(2)')!,true));
  receiver.querySelector('Automations')!.append(doc.importNode(donor.querySelector('Track > Automations > Automation:nth-child(2)')!,true));
  entries[path]=strToU8(new XMLSerializer().serializeToString(doc));
  const source=loadInterchangeScore(zipSync(entries),settings),tracks=[0,1];
  // Restore notation from the existing native scratch-capture fixture before selecting it as source.
  if(fixture==='guitar-piano'){
    recoverGpClipboardPitches(source,new Set(source.tracks[1].staves),settings);
    const lower=source.tracks[1].staves[1].bars[0].voices[0];
    lower.beats.find(beat=>beat.displayStart===1920)!.automations.push(model.Automation.buildInstrumentAutomation(false,0,0));
  }
  const clip=makeMusicClip(source,{kind:'bars',tracks,firstBar:0,lastBar:0},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,sounds:{source,tracks,firstBar:0}});
  const stage=loadInterchangeScore(bytes,settings);
  const notation=(score:model.Score)=>score.tracks.map(track=>track.staves.map(staff=>[
    staff.isPercussion,staff.bars[0].voices.filter(voice=>voice.beats.some(beat=>beat.notes.length)).map(voice=>voice.beats.map(beat=>[
      beat.displayStart,beat.displayDuration,beat.notes.map(note=>note.isPercussion?resolvePercussionArticulation(track,note.percussionArticulation)?.outputMidiNumber:note.realValue),
    ])),
  ]));
  expect(notation(stage)).toEqual(notation(source));
  const tunings=source.tracks.map(track=>track.staves.map(staff=>staff.tuning));
  if(fixture==='guitar-piano')tunings[1]=[[64,59,55,50,45,40],[43,38,33,28,23]];
  expect(stage.tracks.map(track=>track.staves.map(staff=>staff.tuning))).toEqual(tunings);
  const programPositions=stage.tracks.map(track=>track.staves.flatMap(staff=>staff.bars[0].voices.flatMap(voice=>voice.beats.flatMap(beat=>
    beat.automations.filter(event=>event.type===model.AutomationType.Instrument).map(event=>[event.ratioPosition,event.value]),
  ))));
  const changed=fixture==='guitar-piano'?[[0,0],[1,30],[2,0]]:[[0,0],[1,30]];
  expect(programPositions).toEqual(tracks.map(track=>track===changedTrack?changed:[[0,0]]));
});

it.for<{action:string;edits:EditCommand[];tracks:number[];names:string[]|null}>([
  {action:'moving',edits:[{type:'moveTrack',track:1,to:0}],tracks:[0,1],names:['Second guitar distortion','Distortion Guitar_Edit']},
  {action:'removing',edits:[{type:'removeTrack',track:0}],tracks:[0],names:['Second guitar distortion']},
  {action:'duplicating',edits:[{type:'duplicateTrack',track:1}],tracks:[2],names:['Second guitar distortion']},
  {action:'adding and moving a new track',edits:[{type:'addTrack',name:'New MIDI track',program:0,tuning:[64,59,55,50,45,40]},{type:'moveTrack',track:2,to:0}],tracks:[0],names:null},
])('keeps native sound definitions attached to their tracks after $action',({edits,tracks,names})=>{
  const path='Content/score.gpif';
  const entries=unzipSync(readFileSync('src/interchange/fixtures/gp8-clipboard-two-track-sounds.gp'));
  const doc=new DOMParser().parseFromString(strFromU8(entries[path]),'application/xml');
  const second=doc.querySelectorAll('Tracks > Track')[1];
  for(const node of second.querySelectorAll('Sounds > Sound > Name, Automations > Automation > Value')){
    if(node.textContent?.includes('Distortion Guitar_Edit'))node.replaceChildren(doc.createCDATASection(node.textContent.replace('Distortion Guitar_Edit','Second guitar distortion')));
  }
  entries[path]=strToU8(new XMLSerializer().serializeToString(doc));
  const authored=zipSync(entries),base={kind:'file' as const,filename:'sound-origins.gp',bytesBase64:Buffer.from(authored).toString('base64'),sha256:createHash('sha256').update(authored).digest('hex')};
  const source=buildScore({...blankProject(),base,edits});
  const clip=makeMusicClip(source,{kind:'bars',tracks,firstBar:0,lastBar:0},'multiTrack');
  const stage=()=>guitarProCopyScore(clip,{sections:false,sounds:{source,tracks,firstBar:0}});
  const output=new DOMParser().parseFromString(strFromU8(unzipSync(stage().bytes)[path]),'application/xml');
  if(!names){
    expect(output.querySelector('Track > Name')?.textContent).toBe('New MIDI track');
    expect(output.querySelector('Track > Sounds > Sound > MIDI > Program')?.textContent).toBe('0');
    expect(output.querySelector('Track > Sounds > Sound > RSE')?.childElementCount).toBe(0);
    return;
  }
  expect([...output.querySelectorAll('Tracks > Track')].map(track=>track.querySelector('Sounds > Sound:nth-child(2) > Name')?.textContent)).toEqual(names);
});

it.each([true,false])('stages the surrounding Guitar Pro tempo with restore visibility %s',visible=>{
  const settings=new Settings(),source=music();
  source.masterBars[0].tempoAutomations.push(buildTempo(false,0,96,3));
  source.masterBars[1].tempoAutomations.push(buildTempo(false,.5,96));
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:1,lastBar:2},'multiTrack');
  const destination={bpm:94.5,unit:3 as const,linear:true,visible,hasPrefix:true};
  const {bytes,beats,allTracks}=guitarProCopyScore(clip,{sections:false,tempo:{...guitarProSourceTempo(source,1,2),destination}});
  const stage=loadInterchangeScore(bytes,settings);
  expect([beats,allTracks,stage.masterBars.length]).toEqual([0,true,2]);
  expect(stage.masterBars.map(bar=>bar.tempoAutomations.map(a=>[a.ratioPosition,a.value,tempoUnitOf(a),a.isLinear]))).toEqual([
    [[0,141.75,3,false],[1/(128*1920),144,3,false],[.5,96,2,false]],[[1,141.75,3,true]],
  ]);
  expect(stage.masterBars[0].tempoAutomations[0].isVisible).toBe(false);
  expect(stage.masterBars[1].tempoAutomations[0].isVisible).toBe(visible);
  expect(scoreFromMusicClip(clip).masterBars[0].tempoAutomations.map(event=>event.value)).toEqual([96]);
});

it('lets a clipped source progression end on the matching destination tempo',()=>{
  const settings=new Settings(),source=music();
  source.masterBars[1].tempoAutomations.push(buildTempo(true,0,136/1.5,3));
  source.masterBars[2].tempoAutomations.push(buildTempo(false,0,176));
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:1,lastBar:1},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,tempo:{...guitarProSourceTempo(source,1,1),destination:{bpm:88,unit:4,linear:false,visible:true,hasPrefix:false}}});
  const stage=loadInterchangeScore(bytes,settings);
  expect(stage.masterBars[0].tempoAutomations.map(a=>[a.ratioPosition,a.value,tempoUnitOf(a),a.isLinear])).toEqual([
    [0,136,3,true],[1,176,4,false],
  ]);
});

it('continues a ramp started in an earlier copied measure to the final native tick',()=>{
  const settings=new Settings(),source=music();
  source.masterBars[0].tempoAutomations=[buildTempo(false,0,120),buildTempo(true,.5,96)];
  source.masterBars[2].tempoAutomations=[buildTempo(false,0,176)];
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:1},'multiTrack');
  const {bytes}=guitarProCopyScore(clip,{sections:false,tempo:{...guitarProSourceTempo(source,0,1),destination:{bpm:74,unit:2,linear:false,visible:true,hasPrefix:false}}});
  const stage=loadInterchangeScore(bytes,settings);
  const [end,restore]=stage.masterBars[1].tempoAutomations;
  expect(end).toMatchObject({ratioPosition:1-1/1920,isVisible:false,isLinear:false});
  expect(end.value).toBeCloseTo(Math.sqrt(176**2-(176**2-96**2)/2880),9);
  expect(restore).toMatchObject({ratioPosition:1,value:74,isLinear:false});
  expect(scoreFromMusicClip(clip).masterBars[1].tempoAutomations).toEqual([]);
});

it('stages partial-capo notes at their TabPlayer sounding pitches for native Guitar Pro copy',()=>{
  const settings=new Settings(),bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-partial-capo.gp');
  const source=loadInterchangeScore(bytes,settings);
  const selection:MusicSelection={kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},lanes:[{track:0,staff:0,voice:0}]}};
  const shape=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices[0].beats[0].notes.map(note=>[note.string,note.fret,note.realValue]);
  const expected=[[6,0,62],[1,5,46]];
  expect(shape(importer.ScoreLoader.loadScoreFromBytes(bytes,settings))).toEqual([[6,0,62],[1,5,43]]);
  expect(shape(source)).toEqual(expected);
  const copy=guitarProCopyScore(makeMusicClip(source,selection,'singleTrack'));
  expect(copy.beats).toBe(1);
  expect(shape(importer.ScoreLoader.loadScoreFromBytes(copy.bytes,settings)).map(([, ,pitch])=>pitch)).toEqual([62,46]);
  expect(shape(source)).toEqual(expected);
});

it('keeps before-beat and on-beat grace groups inside the native Guitar Pro phrase selection',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-grace-phrase.gp');
  const clip=readGuitarProPhrase(bytes);
  const beats=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices[0].beats;
  const shape=(beat:model.Beat)=>[beat.graceType,beat.playbackStart,beat.playbackDuration,beat.notes.map(note=>note.realValue)];
  const expected=[
    [model.GraceType.BeforeBeat,-120,120,[65]],
    [model.GraceType.None,0,960,[67]],
    [model.GraceType.OnBeat,960,120,[64]],
    [model.GraceType.None,1080,360,[66]],
  ];
  expect(beats(scoreFromMusicClip(clip)).map(shape)).toEqual(expected);
  const outbound=guitarProCopyScore(clip);
  expect([outbound.beats,outbound.allTracks]).toEqual([4,false]);
  expect(beats(loadInterchangeScore(outbound.bytes,new Settings())).slice(0,4).map(shape)).toEqual(expected);
});

it('keeps GP8’s two upper quarters over a lower half when reading and publishing a partial phrase',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp');
  const clip=readGuitarProPhrase(bytes);
  const lines=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices.slice(0,2).map(voice=>
    voice.beats.filter(beat=>beat.notes.length).map(beat=>[beat.playbackStart,beat.playbackDuration,beat.notes.map(n=>n.realValue)]));
  const expected=[[[0,960,[64]],[960,960,[66]]],[[0,1920,[40]]]];
  expect(lines(scoreFromMusicClip(clip))).toEqual(expected);
  const outbound=guitarProCopyScore(clip);
  expect([outbound.beats,outbound.allTracks]).toEqual([2,false]);
  expect(lines(loadInterchangeScore(outbound.bytes,new Settings()))).toEqual(expected);
  const score=loadInterchangeScore(bytes,new Settings());
  const allSlots=score.tracks[0].staves[0].bars[0].voices.map(v=>({track:0,staff:0,voice:v.index}));
  const selection=clipboardWrittenVoices(score,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},lanes:allSlots}});
  const staffClip=makeMusicClip(score,selection,'singleTrack');
  expect(lines(scoreFromMusicClip(staffClip))).toEqual(expected);
  const lower=score.tracks[0].staves[0].bars[0].voices[1].beats[0];
  lower.duration=model.Duration.Whole;
  expect(()=>readGuitarProPhrase(exportGpInterchange(score,new Settings()))).toThrow('extends beyond the copied phrase');
});

it('uses a GP8 boundary slide without copying the temporary marker as a destination',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-outgoing-slide.gp'),settings=new Settings();
  const clip=readGuitarProPhrase(bytes);
  expect(clip.exits).toEqual([{from:expect.any(Number),kind:'slide',slideOutType:model.SlideOutType.Legato}]);
  const source=loadInterchangeScore(bytes,settings),voice=source.tracks[0].staves[0].bars[0].voices[0];
  // Play the two copied eighths into rests followed by an existing note on the original string.
  voice.beats.splice(2,2);
  voice.beats[2].notes[0].fret=7;
  for(const beat of voice.beats.slice(0,2))beat.notes=[];
  const {score}=preparePasteMusic(source,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar:0,voice:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false},
  }});
  const first=score.tracks[0].staves[0].bars[0].voices[0].beats;
  expect(first.slice(0,3).map(beat=>beat.notes.find(note=>note.string===6)?.fret)).toEqual([3,5,7]);
  expect(first[1].notes[0].slideTarget).toBe(first[2].notes[0]);
  expect(first[2].notes[0].slideOrigin).toBe(first[1].notes[0]);
  expect(first[1].isLegatoOrigin).toBe(false);
});

it('carries both outgoing string links through the native Guitar Pro phrase boundary',()=>{
  const captured=readFileSync('src/interchange/fixtures/gp8-clipboard-phrase-links.gp'),settings=new Settings();
  const clip=readGuitarProPhrase(captured);
  expect(clip.exits?.map(exit=>[exit.kind,exit.slideOutType])).toEqual([['slide',model.SlideOutType.Legato],['hammerPull',null]]);
  const phrase=scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0].beats;
  expect(phrase.map(beat=>beat.notes.map(note=>[note.string,note.fret]))).toEqual([[[6,3],[4,2]],[[6,5],[4,4]]]);
  const {bytes,beats,allTracks}=guitarProCopyScore(clip);
  expect([beats,allTracks]).toEqual([2,false]);
  const written=loadInterchangeScore(bytes,settings).tracks[0].staves[0].bars[0].voices[0].beats;
  expect(written.slice(0,beats).map(beat=>beat.notes.map(note=>[note.string,note.fret]))).toEqual([[[6,3],[4,2]],[[6,5],[4,4]]]);
  expect(written[1].notes[0].slideTarget?.beat).toBe(written[2]);
  expect(written[1].notes[1].hammerPullDestination?.beat).toBe(written[2]);
  expect(written[2].notes.map(note=>note.string)).toEqual([6,4]);
  const changed=loadInterchangeScore(captured,settings);
  changed.tracks[0].staves[0].bars[0].voices[0].beats[2].notes[1].fret++;
  expect(()=>readGuitarProPhrase(exportGpInterchange(changed,settings))).toThrow(/temporary score boundary/);
});

it('puts the outgoing slide landing note beyond a whole-bar phrase selection',()=>{
  const source=music(),first=source.tracks[0].staves[0].bars;
  const from=first[0].voices[0].beats[3].notes[0],to=first[1].voices[0].beats[0].notes[0];
  to.fret=7;from.slideOutType=model.SlideOutType.Shift;from.slideTarget=to;to.slideOrigin=from;
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:1,tick:0},
    lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip),written=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars;
  expect(beats).toBe(4);
  expect(written[0].voices[0].beats.map(beat=>beat.notes[0].fret)).toEqual([3,3,3,3]);
  expect(written[0].voices[0].beats[3].notes[0].slideTarget).toBe(written[1].voices[0].beats[0].notes[0]);
});

it.each([{layout:'measured',freeTime:false,end:3840},{layout:'overfull',freeTime:true,end:4800}])('preserves outgoing string links beyond a $layout chord phrase',({freeTime,end})=>{
  const source=music(),[first,next]=source.tracks[0].staves[0].bars;
  source.masterBars[0].isFreeTime=freeTime;
  const tail=first.voices[0].beats.at(-1)!,landing=next.voices[0].beats[0];
  if(freeTime)tail.duration=model.Duration.Half;
  const slide=tail.notes[0],slideTarget=landing.notes[0];
  slideTarget.fret=7;slide.slideOutType=model.SlideOutType.Shift;slide.slideTarget=slideTarget;slideTarget.slideOrigin=slide;
  const hammer=Object.assign(new model.Note(),{string:4,fret:2,isHammerPullOrigin:true});
  const hammerTarget=Object.assign(new model.Note(),{string:4,fret:4,hammerPullOrigin:hammer});
  hammer.hammerPullDestination=hammerTarget;tail.addNote(hammer);landing.addNote(hammerTarget);
  source.finish(new Settings());

  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:end},
    lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  expect(clip.exits?.map(exit=>exit.kind)).toEqual(['slide','hammerPull']);
  const {bytes,beats}=guitarProCopyScore(clip),[staged,markers]=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars;
  expect(beats).toBe(4);
  expect(staged.masterBar.isFreeTime).toBe(freeTime);
  expect(staged.voices[0].beats.map(rhythmTicks)).toEqual([960,960,960,end-2880]);
  const copied=staged.voices[0].beats.at(-1)!.notes;
  expect(copied.map(note=>[note.string,note.fret])).toEqual([[6,3],[4,2]]);
  expect(markers.voices[0].beats[0].notes.map(note=>note.string)).toEqual([6,4]);
  expect(copied[0].slideTarget?.beat.absolutePlaybackStart).toBe(markers.voices[0].beats[0].absolutePlaybackStart);
  expect(copied[1].hammerPullDestination?.beat.absolutePlaybackStart).toBe(markers.voices[0].beats[0].absolutePlaybackStart);
});

it('keeps an outgoing slide in a lower voice whose last beat ends with the selected upper voice',()=>{
  const settings=new Settings(),source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp'),settings);
  const lower=source.tracks[0].staves[0].bars[0].voices[1],first=lower.beats[0].notes[0];
  const nextBeat=new model.Beat(),next=Object.assign(new model.Note(),{string:first.string,fret:first.fret+2});
  nextBeat.addNote(next);lower.addBeat(nextBeat);
  first.slideOutType=model.SlideOutType.Shift;first.slideTarget=next;next.slideOrigin=first;
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},
    lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip),staged=loadInterchangeScore(bytes,settings).tracks[0].staves[0].bars[0].voices;
  expect(beats).toBe(2);
  expect(staged[0].beats[2].isRest).toBe(true);
  expect(staged[1].beats[0].notes[0].slideTarget).toBe(staged[1].beats[1].notes[0]);
});

it('counts the distinct Guitar Pro selection positions across both voices, excluding padding',()=>{
  const score=music(),staff=score.tracks[0].staves[0];
  for(const bar of staff.bars){
    const voice=new model.Voice();
    bar.addVoice(voice);
    if(bar.index>0)voice.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
  }
  const lower=staff.bars[0].voices[1];
  for(let fret=0;fret<4;fret++){
    const beat=new model.Beat();
    beat.duration=model.Duration.Eighth;
    beat.addNote(Object.assign(new model.Note(),{string:1,fret}));
    lower.addBeat(beat);
  }
  const selection:MusicSelection={kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},
    lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}};
  const clip=makeMusicClip(score,selection,'singleTrack');
  const outbound=guitarProCopyScore(clip);
  expect(outbound.beats).toBe(4);
  const staged=loadInterchangeScore(outbound.bytes,new Settings()).tracks[0].staves[0].bars[0].voices;
  expect(staged[0].beats.find(beat=>beat.playbackStart===1920)?.isRest).toBe(true);
  expect(staged[1].beats.filter(beat=>beat.notes.length>0).map(beat=>beat.playbackStart)).toEqual([0,480,960,1440]);
});

it('stages a partial Guitar Pro copy through the last selected beat in a longer lower voice',()=>{
  const score=music(),staff=score.tracks[0].staves[0];
  for(const bar of staff.bars){
    const voice=new model.Voice();
    bar.addVoice(voice);
    if(bar.index>0)voice.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
  }
  const lower=staff.bars[0].voices[1];
  for(const fret of [3,5]){
    const beat=new model.Beat();
    beat.addNote(Object.assign(new model.Note(),{string:1,fret}));
    lower.addBeat(beat);
  }
  const select=(voice:number,beat:number)=>({target:{track:0,staff:0,bar:0,voice,beat},noteIndex:0});
  const clip=makeMusicClip(score,{kind:'notes',notes:[select(0,0),select(1,0),select(1,1)]},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip);
  const staged=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars[0].voices;

  expect(beats).toBe(2);
  expect(staged.map(voice=>voice.beats.slice(0,2).map(beat=>[beat.playbackStart,beat.playbackDuration,beat.notes.map(note=>note.realValue)])))
    .toEqual([[[0,960,[67]],[960,960,[]]],[[0,960,[43]],[960,960,[45]]]]);
  expect(staged.every(voice=>voice.beats.some(beat=>beat.playbackStart===1920&&beat.isRest))).toBe(true);
  expect(scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices.map(voice=>voice.beats.length)).toEqual([1,2]);
});

it('keeps the source barline inside a single-voice Guitar Pro copy that starts mid-bar',()=>{
  const score=music();
  for(const bar of score.tracks[0].staves[0].bars)for(const beat of bar.voices[0].beats){
    beat.notes[0].fret=bar.index*4+beat.index+3;
  }
  const clip=makeMusicClip(score,{kind:'range',range:{start:{bar:0,tick:1920},end:{bar:2,tick:0},
    lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  const staged=guitarProCopyScore(clip);
  const bars=loadInterchangeScore(staged.bytes,new Settings()).tracks[0].staves[0].bars.slice(0,2);

  expect(staged).toMatchObject({startBeat:1,beats:6,allTracks:false});
  expect(bars.map(bar=>bar.voices[0].beats.flatMap(beat=>beat.notes.map(note=>[note.realValue,beat.playbackStart]))))
    .toEqual([[[69,1920],[70,2880]],[[71,0],[72,960],[73,1920],[74,2880]]]);
});

it.each([1920,640])('stages both voices from tick %i through a full next bar without copying padding',start=>{
  const score=music(),staff=score.tracks[0].staves[0];
  for(const bar of staff.bars){
    const lower=new model.Voice();
    bar.addVoice(lower);
    for(let index=0;index<4;index++){
      bar.voices[0].beats[index].notes[0].fret=bar.index*4+index+3;
      const beat=new model.Beat();
      beat.addNote(Object.assign(new model.Note(),{string:1,fret:bar.index*4+index}));
      lower.addBeat(beat);
    }
  }
  const clip=makeMusicClip(score,{kind:'range',range:{start:{bar:0,tick:start},end:{bar:2,tick:0},
    lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}},'singleTrack');
  const staged=guitarProCopyScore(clip);
  const voices=loadInterchangeScore(staged.bytes,new Settings()).tracks[0].staves[0].bars.slice(0,2)
    .map(bar=>bar.voices.map(voice=>voice.beats.flatMap(beat=>beat.notes.map(note=>[note.realValue,beat.playbackStart]))));

  const first=(pitch:number)=>[0,960,1920,2880].flatMap((tick,index)=>tick+960>start?[[pitch+index,Math.max(start,tick)]]:[]);
  expect(voices).toEqual([[first(67),first(40)],
    [[[71,0],[72,960],[73,1920],[74,2880]],[[44,0],[45,960],[46,1920],[47,2880]]]]);
  expect(staged).toMatchObject({startBeat:1,beats:first(67).length+4,allTracks:false});
});

it.each([false,true])('keeps measure time when the lower voice is silent and the upper voice is silent: %s',upperSilent=>{
  const score=music(),staff=score.tracks[0].staves[0];
  for(const bar of staff.bars){
    const lower=new model.Voice();
    bar.addVoice(lower);
    if(bar.index===1||bar.index===3){
      lower.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
    }else for(let fret=0;fret<4;fret++){
      const beat=new model.Beat();
      beat.addNote(Object.assign(new model.Note(),{string:1,fret:fret+bar.index}));
      lower.addBeat(beat);
    }
  }
  if(upperSilent)staff.bars[1].voices[0].beats=[Object.assign(new model.Beat(),{isEmpty:true})];
  const clip=makeMusicClip(score,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:2,tick:960},
    lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}},'singleTrack');
  const {bytes,beats}=guitarProCopyScore(clip);
  const staged=loadInterchangeScore(bytes,new Settings()).tracks[0].staves[0].bars;
  const silence=scoreFromMusicClip(clip).tracks[0].staves[0].bars[1].voices[1];

  expect(silence.beats.map(beat=>[beat.isRest,rhythmTicks(beat)])).toEqual([[true,3840]]);
  expect(beats).toBe(upperSilent?6:9);
  expect(staged.slice(0,3).map(bar=>bar.voices[0].beats.flatMap(beat=>beat.notes.map(note=>[note.realValue,beat.playbackStart]))))
    .toEqual([[[67,0],[67,960],[67,1920],[67,2880]],upperSilent?[]:[[67,0],[67,960],[67,1920],[67,2880]],[[67,0]]]);
  expect(staged[1].voices[1].beats.every(beat=>beat.isRest)).toBe(true);
  expect(staged[2].voices[1].beats[0].notes[0].realValue).toBe(42);
});

it('preserves lower voice links across a selected rest and stages the Guitar Pro landing notes after the selection',()=>{
  const settings=new Settings(),source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-two-voice-phrase.gp'),settings);
  const lower=source.tracks[0].staves[0].bars[0].voices[1],first=lower.beats[0],next=new model.Beat();
  first.duration=model.Duration.Quarter;
  const slide=first.notes[0],hammer=Object.assign(new model.Note(),{string:3,fret:2});
  const slideTo=Object.assign(new model.Note(),{string:slide.string,fret:7}),hammerTo=Object.assign(new model.Note(),{string:3,fret:6});
  const rest=new model.Beat();rest.duration=next.duration=model.Duration.Quarter;
  first.addNote(hammer);next.addNote(slideTo);next.addNote(hammerTo);lower.addBeat(rest);lower.addBeat(next);
  slide.slideOutType=model.SlideOutType.Shift;slide.slideTarget=slideTo;slideTo.slideOrigin=slide;
  hammer.isHammerPullOrigin=true;hammer.hammerPullDestination=hammerTo;hammerTo.hammerPullOrigin=hammer;
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},
    lanes:[{track:0,staff:0,voice:0},{track:0,staff:0,voice:1}]}},'singleTrack');
  expect(clip.exits?.map(exit=>exit.kind)).toEqual(['slide','hammerPull']);
  const pasted=preparePasteMusic(source,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false},
  }}).score.tracks[0].staves[0].bars[0].voices;
  expect(pasted[1].beats[1].isRest).toBe(true);
  expect(pasted[1].beats[0].notes[0].slideTarget).toBe(pasted[1].beats[2].notes[0]);
  expect(pasted[1].beats[0].notes[1].hammerPullDestination).toBe(pasted[1].beats[2].notes[1]);
  const {bytes,beats}=guitarProCopyScore(clip),staged=loadInterchangeScore(bytes,settings).tracks[0].staves[0].bars[0].voices;
  expect(beats).toBe(2);
  expect(staged[1].beats[1].isRest).toBe(true);
  expect(staged[1].beats.slice(0,2).flatMap(beat=>beat.notes).map(note=>note.fret)).toEqual([slide.fret,hammer.fret]);
  expect(staged[1].beats[2].playbackStart).toBe(1920);
  expect(staged[1].beats[0].notes[0].slideTarget).toBe(staged[1].beats[2].notes[0]);
  expect(staged[1].beats[0].notes[1].hammerPullDestination).toBe(staged[1].beats[2].notes[1]);
});

it('restores lower voice links from GP8 without copying any of the voice markers',()=>{
  const settings=new Settings(),bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-lower-voice-links.gp');
  const clip=readGuitarProPhrase(bytes),source=scoreFromMusicClip(clip),staff=source.tracks[0].staves[0];
  const contents=(bar:model.Bar)=>bar.voices.slice(0,2).map(voice=>voice.beats.map(beat=>[beat.playbackDuration,beat.notes.map(note=>note.fret)]));
  expect(staff.bars).toHaveLength(1);
  expect(staff.bars[0].voices).toHaveLength(2);
  expect(contents(staff.bars[0])).toEqual([[[960,[4]],[960,[6]]],[[960,[3,2]],[960,[]]]]);
  expect(clip.exits?.map(exit=>exit.kind)).toEqual(['slide','hammerPull']);

  const destination=music();
  for(const bar of destination.tracks[0].staves[0].bars){
    const lower=new model.Voice();bar.addVoice(lower);
    for(let index=0;index<4;index++){
      const beat=new model.Beat();beat.duration=model.Duration.Quarter;
      if(bar.index===0&&index===2){
        beat.addNote(Object.assign(new model.Note(),{string:1,fret:7}));
        beat.addNote(Object.assign(new model.Note(),{string:3,fret:6}));
      }
      lower.addBeat(beat);
    }
  }
  const result=preparePasteMusic(destination,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false},
  }}).score.tracks[0].staves[0].bars[0];
  const [copy,rest,landing]=result.voices[1].beats;
  expect(rest.isRest).toBe(true);
  expect(copy.notes[0].slideTarget).toBe(landing.notes[0]);
  expect(copy.notes[1].hammerPullDestination).toBe(landing.notes[1]);

  const changed=loadInterchangeScore(bytes,settings);
  changed.tracks[0].staves[0].bars[0].voices[3].beats[0].notes[0].fret++;
  expect(()=>readGuitarProPhrase(exportGpInterchange(changed,settings))).toThrow(/voice marker/);
});

it('leaves idle marker voices out of a single-voice Guitar Pro copy',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-idle-voice-markers.gp');
  const clip=readGuitarProPhrase(bytes),staff=scoreFromMusicClip(clip).tracks[0].staves[0];
  expect(staff.bars[0].voices).toHaveLength(1);
  expect(staff.bars[0].voices[0].beats.map(beat=>beat.notes.map(note=>note.fret))).toEqual([[3,2],[5,4]]);
});

it('uses complete low marker chords in both the built-in and seven-string scratch scores',()=>{
  const settings=new Settings();
  const staff=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-seven-string.gp'),settings).tracks[0].staves[0];
  const scratch=loadInterchangeScore(guitarProStaffPhraseTemplate(staff),settings);
  const builtIn=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-voice-boundary.gp'),settings);
  for(const [score,strings] of [[builtIn,6],[scratch,7]] as const){
    expect(score.title).toBe('TabPlayer phrase low voice markers');
    expect(score.tracks[0].staves[0].bars[0].voices.map(voice=>voice.beats[0].notes.map(note=>note.fret)))
      .toEqual([15,1,2,3].map(fret=>Array<number>(strings).fill(fret)));
  }
});

it('strips the low voice markers from a native two-voice capture without dropping either line',()=>{
  const captured=readFileSync('src/interchange/fixtures/gp8-clipboard-low-markers-two-voices.gp');
  const staff=scoreFromMusicClip(readGuitarProPhrase(captured)).tracks[0].staves[0];
  const lines=staff.bars[0].voices.map(voice=>voice.beats.map(beat=>[beat.playbackDuration,beat.notes.map(note=>note.realValue)]));
  expect(lines).toEqual([[[960,[64]],[960,[66]]],[[1920,[40]]]]);
});

it('transfers five quarters from an overfull Guitar Pro phrase into free time',()=>{
  const captured=readFileSync('src/interchange/fixtures/gp8-clipboard-overfull-phrase.gp');
  const clip=readGuitarProPhrase(captured),source=scoreFromMusicClip(clip);
  const notes=(voice:model.Voice)=>voice.beats.flatMap(beat=>beat.notes.map(note=>[note.realValue,beat.playbackStart,rhythmTicks(beat)]));
  const expected=[
    [[71,0,960],...[79,55,60,65,70,74].map(pitch=>[pitch,960,480]),...[80,81,82,83,84,85,86].map((pitch,index)=>[pitch,1440+index*480,480])],
    [[40,0,480],[41,480,480]],
  ];
  expect(source.tracks[0].staves[0].bars[0].voices.map(notes)).toEqual(expected);
  const destination=music();
  const command={type:'pasteMusic',clip:JSON.parse(JSON.stringify(clip)),options:{
    target:{track:0,staff:0,voice:0,bar:3,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations:false,sections:false},
  }} satisfies EditCommand;
  destination.masterBars[3].isFreeTime=true;
  const {score,barMap}=preparePasteMusic(destination,command);
  expect(barMap.inserted).toEqual([]);
  expect(score.tracks[0].staves[0].bars[3].voices.map(notes)).toEqual(expected);
  expect(score.masterBars.map(bar=>bar.isFreeTime)).toEqual([false,false,false,true]);
});

it.each([0,1])('continues an overfull Guitar Pro phrase from beat %i across measured bars',beat=>{
  const captured=readFileSync('src/interchange/fixtures/gp8-clipboard-overfull-phrase.gp');
  const clip=readGuitarProPhrase(captured),source=scoreFromMusicClip(clip),destination=music();
  const original=destination.tracks[0].staves[0].bars;
  const {score,barMap}=preparePasteMusic(destination,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations:false,sections:false},
  }});
  const pasted=score.tracks[0].staves[0].bars;
  const notes=(bars:model.Bar[],lane:number)=>bars.flatMap((bar,index)=>{
    let tick=index*3840;
    return bar.voices[lane]?.beats.flatMap(beat=>{
      const duration=rhythmTicks(beat),written=beat.notes.map(note=>[note.realValue,tick,duration]);
      tick+=duration;
      return written;
    })??[];
  });
  expect(barMap.inserted).toEqual([1]);
  expect(score.masterBars.every(bar=>!bar.isFreeTime)).toBe(true);
  for(let lane=0;lane<2;lane++)expect(notes(pasted.slice(0,2),lane)).toEqual([
    ...notes(original.slice(0,1),lane).filter(([,tick])=>tick<beat*960),
    ...notes(source.tracks[0].staves[0].bars,lane).map(([pitch,tick,length])=>[pitch,tick+beat*960,length]),
  ]);
  expect(notes(pasted.slice(2),0)).toEqual(notes(original.slice(1),0));
});

it('keeps a held pitch sounding across the new barline of a free-time phrase',()=>{
  const settings=new Settings(),source=music(),staff=source.tracks[0].staves[0],first=staff.bars[0];
  source.masterBars[0].isFreeTime=true;
  const held=first.voices[0].beats[3];
  held.duration=model.Duration.Half;held.notes[0].fret=7;
  for(const bar of staff.bars){
    const voice=new model.Voice(),beat=new model.Beat();
    if(bar===first)beat.addNote(Object.assign(new model.Note(),{string:1,fret:0}));else beat.isEmpty=true;
    bar.addVoice(voice);voice.addBeat(beat);
  }
  source.finish(settings);
  const clip=makeMusicClip(source,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:4800},
    lanes:[0,1].map(voice=>({track:0,staff:0,voice}))}},'singleTrack');
  const {score}=preparePasteMusic(music(),{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations:false,sections:false},
  }});
  const [firstBar,nextBar]=score.tracks[0].staves[0].bars;
  const firstNote=firstBar.voices[0].beats.at(-1)!.notes[0],nextNote=nextBar.voices[0].beats[0].notes[0];
  expect(firstNote.realValue).toBe(71);
  expect(firstNote.tieDestination).toBe(nextNote);
  expect(rhythmTicks(firstNote.beat)+rhythmTicks(nextNote.beat)).toBe(1920);
  const reopened=loadInterchangeScore(exportGpInterchange(score,settings),settings);
  expect(buildPlaybackPlan(reopened,0).notes.filter(note=>note.key===71).map(note=>[note.startTick,note.endTick])).toEqual([[2880,4800]]);
});

it('stages a five-quarter free-time phrase for the explicit Guitar Pro copy',()=>{
  const settings=new Settings(),captured=readFileSync('src/interchange/fixtures/gp8-clipboard-overfull-phrase.gp');
  const clip=readGuitarProPhrase(captured),source=scoreFromMusicClip(clip);
  const outbound=guitarProCopyScore(clip);
  expect(outbound).toMatchObject({beats:10,startBeat:0,allTracks:false});
  const stage=loadInterchangeScore(outbound.bytes,settings);
  const notes=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices.map(voice=>voice.beats.flatMap(beat=>
    beat.notes.map(note=>[note.realValue,beat.playbackStart,rhythmTicks(beat)])));
  expect(notes(stage)).toEqual(notes(source));
  expect(stage.masterBars[0]).toMatchObject({isFreeTime:true,timeSignatureNumerator:4,timeSignatureDenominator:4});
  expect(stage.tracks[0].staves[0].bars[0].voices[0].calculateDuration()).toBe(4800);
});

it('keeps the skipped middle voice outside a Guitar Pro phrase paste',()=>{
  const settings=new Settings(),captured=readFileSync('src/interchange/fixtures/gp8-clipboard-skipped-voice.gp');
  const clip=readGuitarProPhrase(captured),source=scoreFromMusicClip(clip).tracks[0].staves[0].bars[0];
  const pitches=(voice:model.Voice)=>voice.beats.flatMap(beat=>beat.notes.map(note=>[note.realValue,beat.playbackStart]));
  expect(source.voices.map(pitches)).toEqual([[[67,0],[68,960]],[],[[40,0],[41,960]]]);
  const outbound=guitarProCopyScore(clip);
  expect(outbound).toMatchObject({beats:2,startBeat:0,allTracks:false});
  const stage=loadInterchangeScore(outbound.bytes,settings).tracks[0].staves[0].bars[0];
  expect(stage.voices.slice(0,3).map(pitches)).toEqual(source.voices.map(pitches));

  const destination=music();
  for(const bar of destination.tracks[0].staves[0].bars){
    for(const beat of bar.voices[0].beats)beat.notes=[];
    const middle=new model.Voice(),lower=new model.Voice();
    bar.addVoice(middle);bar.addVoice(lower);
    const note=new model.Beat();
    note.addNote(Object.assign(new model.Note(),{string:6,fret:bar.index+12}));
    middle.addBeat(note);lower.addBeat(Object.assign(new model.Beat(),{isEmpty:true}));
  }
  destination.finish(settings);
  const {score}=preparePasteMusic(destination,{type:'pasteMusic',clip:JSON.parse(JSON.stringify(clip)),options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:3,placement:'currentBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations:false,sections:false},
  }});
  const pasted=score.tracks[0].staves[0].bars;
  expect(pasted).toHaveLength(4);
  expect(pasted.map(bar=>pitches(bar.voices[1]))).toEqual([76,77,78,79].map(pitch=>[[pitch,0]]));
  expect(pasted[1].voices.map(pitches)).toEqual([[[67,0],[68,960]],[[77,0]],[[40,0],[41,960]]]);
});

it('extracts both complete lines before GP8’s two-track boundary and rejects an untouched template',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-two-track.gp');
  const destination=loadInterchangeScore(bytes,new Settings());
  const clip=readGuitarProAllTracks(bytes,destination);
  expect(clip.mode).toBe('multiTrack');
  const score=scoreFromMusicClip(clip);
  expect(score.masterBars).toHaveLength(1);
  expect(score.tracks.map(t=>t.staves[0].bars[0].voices[0].beats.map(b=>[b.notes[0].realValue,b.playbackDuration])))
    .toEqual([[64,66,67,69],[47,45,43,40]].map(line=>line.map(pitch=>[pitch,960])));
  const template=guitarProAllTrackTemplate(destination);
  expect(()=>readGuitarProAllTracks(template,destination)).toThrow('did not insert complete bars');
  const scratch=loadInterchangeScore(template,new Settings());
  expect(scratch.tracks.map(t=>t.staves[0].bars[0].voices[0].beats.map(b=>b.notes[0].realValue)))
    .toEqual([[79,80,81,82,83,84,85,86],[48,49,50,51,52,53,54,55]]);
  destination.tracks[1].staves[0].bars.at(-1)!.voices[0].beats[3].notes[0].fret++;
  expect(()=>readGuitarProAllTracks(exportGpInterchange(destination,new Settings()),destination))
    .toThrow('did not preserve the temporary score boundary on every staff');
});

it('preserves selected scale diagrams through Guitar Pro all-track capture, paste and export',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-two-track.gp'),settings=new Settings();
  const saved=loadInterchangeScore(bytes,settings),target={track:0,staff:0,bar:0,voice:0,beat:1};
  const diagram={...blankScaleDiagram(6),name:'A minor pentatonic',marks:[newMark(6,5)]};
  setScaleDiagram(saved.tracks[0].staves[0].bars[0].voices[0].beats[1],diagram);
  const clip=readGuitarProAllTracks(exportGpInterchange(saved,settings),saved);
  expect(listScaleDiagrams(scoreFromMusicClip(clip))).toEqual([{target,diagram}]);
  const staged=guitarProCopyScore(clip);
  expect(listScaleDiagrams(loadInterchangeScore(staged.bytes,settings))).toEqual([{target,diagram}]);
  const paste=(diagrams:boolean)=>preparePasteMusic(saved,{type:'pasteMusic',clip:JSON.parse(JSON.stringify(clip)),options:{
    target:{...target,beat:0},destinations:[0,1].map(track=>({track,sourceTrack:track,staffMap:[0]})),count:2,placement:'beforeBar',
    filters:{diagrams,texts:false,timers:false,trackAutomations:false,masterAutomations:false,sections:false},
  }}).score;
  expect(listScaleDiagrams(paste(true))).toEqual([0,1,2].map(bar=>({target:{...target,bar},diagram})));
  expect(listScaleDiagrams(paste(false))).toEqual([{target:{...target,bar:2},diagram}]);
});

it('keeps scale diagrams at the selected phrase onsets and honors the diagram filter',()=>{
  const source=music(),destination=music(),target={track:0,staff:0,bar:0,voice:0,beat:1};
  const diagram={...blankScaleDiagram(6),name:'Source'},retained={...diagram,name:'Destination'};
  setScaleDiagram(source.tracks[0].staves[0].bars[0].voices[0].beats[1],diagram);
  setScaleDiagram(destination.tracks[0].staves[0].bars[0].voices[0].beats[1],retained);
  const clip=makeMusicClip(source,{kind:'range',range:{
    start:{bar:0,tick:960},end:{bar:0,tick:1920},lanes:[{track:0,staff:0,voice:0}],
  }},'singleTrack');
  expect(listScaleDiagrams(scoreFromMusicClip(clip))).toEqual([{target:{...target,beat:0},diagram}]);
  const paste=(diagrams:boolean)=>preparePasteMusic(destination,{type:'pasteMusic',clip,options:{
    target,destinations:[{track:0,sourceTrack:0,staffMap:[0]}],count:1,placement:'currentBar',
    filters:{diagrams,texts:false,timers:false,trackAutomations:false,masterAutomations:false,sections:false},
  }}).score;
  expect(listScaleDiagrams(paste(true))).toEqual([{target,diagram}]);
  expect(listScaleDiagrams(paste(false))).toEqual([{target,diagram:retained}]);
});

it('keeps the resolved drum hits and their timing from a Guitar Pro All-Track clipboard save',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-guitar-drums.gp');
  const settings=new Settings(),destination=loadInterchangeScore(bytes,settings);
  const drumLine=(score:model.Score)=>score.tracks[1].staves[0].bars[0].voices[0].beats.map(beat=>
    [beat.playbackDuration,resolvePercussionArticulation(score.tracks[1],beat.notes[0].percussionArticulation)?.outputMidiNumber]);
  const template=loadInterchangeScore(guitarProAllTrackTemplate(destination),settings);
  expect(template.tracks[1].staves[0].isPercussion).toBe(true);
  expect(drumLine(template)).toEqual([54,56,58,60,62,64,66,68].map(key=>[480,key]));
  const clip=scoreFromMusicClip(readGuitarProAllTracks(bytes,destination));
  expect(clip.masterBars).toHaveLength(1);
  expect(drumLine(clip)).toEqual([36,38,42,46].map(key=>[960,key]));
  const marker=destination.tracks[1].staves[0].bars[1].voices[0].beats[0];
  marker.notes[0].percussionArticulation=destination.tracks[1].staves[0].bars[0].voices[0].beats[0].notes[0].percussionArticulation;
  expect(()=>readGuitarProAllTracks(exportGpInterchange(destination,settings),destination)).toThrow('did not preserve the temporary score boundary');
});

it('uses the destination drum map when preparing and verifying a Guitar Pro paste',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-custom-drums.gp');
  const settings=new Settings(),destination=loadInterchangeScore(bytes,settings);
  const track=destination.tracks[1];
  const custom=track.percussionArticulations.findIndex(articulation=>articulation.outputMidiNumber===82);
  expect(custom).toBeGreaterThanOrEqual(0);
  const template=loadInterchangeScore(guitarProAllTrackTemplate(destination),settings);
  expect(template.tracks[1].percussionArticulations[custom].outputMidiNumber).toBe(82);
  const clip=scoreFromMusicClip(readGuitarProAllTracks(bytes,destination));
  const drums=clip.tracks[1];
  expect(drums.staves[0].bars[0].voices[0].beats.map(beat=>[
    beat.playbackDuration,resolvePercussionArticulation(drums,beat.notes[0].percussionArticulation)?.outputMidiNumber,
  ])).toEqual([36,38,42,82].map(key=>[960,key]));
  const table=track.percussionArticulations;
  track.percussionArticulations=[table[custom]];
  const shortMap=loadInterchangeScore(guitarProAllTrackTemplate(destination),settings).tracks[1];
  expect(shortMap.staves[0].bars[0].voices[0].beats.every(beat=>
    resolvePercussionArticulation(shortMap,beat.notes[0].percussionArticulation))).toBe(true);
});

it('uses the Guitar Pro source layout to keep a custom drum hit alongside the existing standard hit',()=>{
  const settings=new Settings();
  const source=readFileSync('src/interchange/fixtures/gp8-clipboard-custom-drums.gp');
  const destination=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-guitar-drums.gp'),settings);
  const {layout,template}=guitarProSourceLayoutTemplate(source,destination,0);
  const captured=readGuitarProAllTracks(source,layout);
  const lines=(score:model.Score)=>{
    const drums=score.tracks[1];
    return drums.staves[0].bars.map(bar=>bar.voices[0].beats.map(beat=>[
      beat.playbackDuration,...beat.notes.map(note=>resolvePercussionArticulation(drums,note.percussionArticulation)?.outputMidiNumber),
    ]));
  };
  expect(loadInterchangeScore(template,settings).tracks[1].percussionArticulations[5].outputMidiNumber).toBe(82);
  const before=lines(destination);
  expect(before[0].at(-1)).toEqual([960,46]);
  const pasted=preparePasteMusic(destination,{type:'pasteMusic',clip:captured,options:{
    target:{track:0,staff:0,bar:0,voice:0,beat:0},destinations:[0,1].map(track=>({track,sourceTrack:track,staffMap:[0]})),
    count:1,placement:'beforeBar',filters:{texts:true,diagrams:false,timers:true,trackAutomations:true,masterAutomations:true,sections:true},
  }}).score;
  expect(lines(loadInterchangeScore(exportGpInterchange(pasted,settings),settings))).toEqual([
    [36,38,42,82].map(key=>[960,key]),...before,
  ]);
  expect(lines(destination)).toEqual(before);
});

it('refuses a saved partial capo when no fingering preserves the captured pitch',()=>{
  const settings=new Settings(),source=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-guitar-bass-subset.gp'),settings);
  const bass=source.tracks[1].staves[0],low=bass.bars[0].voices[0].beats[0].notes[0];
  low.string=1;low.fret=0;
  const capture=exportGpInterchange(source,settings);
  setPartialCapo(bass,{fret:1,strings:[1]});
  expect(()=>readGuitarProAllTracks(capture,source,undefined,{retainSourcePartialCapos:true})).toThrow(/No playable fingering/);
  const ordinary=scoreFromMusicClip(readGuitarProAllTracks(capture,source));
  expect(ordinary.tracks[1].staves[0].bars[0].voices[0].beats[0].notes[0].realValue).toBe(28);
});

it('reads a piano chord wider than a guitar scratch can finger and preserves the written rest',()=>{
  const data=readFileSync('src/interchange/fixtures/gp8-clipboard-piano-phrase.gp'),settings=new Settings();
  const destination=loadInterchangeScore(data,settings).tracks[0].staves[0];
  destination.stringTuning.tunings=[];
  const clip=readGuitarProPhrase(data,destination);
  const contents=(score:model.Score)=>score.tracks[0].staves[0].bars[0].voices[0].beats.slice(0,3).map(beat=>
    [beat.playbackDuration,...beat.notes.map(note=>note.realValue)]);
  const expected=[[480,48,49,50,51,52,53,54,55],[960,76],[480]];
  expect(contents(scoreFromMusicClip(clip))).toEqual(expected);
  const outbound=guitarProCopyScore(clip);
  expect([outbound.beats,outbound.allTracks]).toEqual([3,false]);
  expect(contents(loadInterchangeScore(outbound.bytes,settings))).toEqual(expected);
});

it('reads an ordinary drum phrase and its written trailing rest before the matching kit markers',()=>{
  const data=readFileSync('src/interchange/fixtures/gp8-clipboard-drum-phrase.gp'),settings=new Settings();
  const destination=loadInterchangeScore(data,settings).tracks[0].staves[0];
  const clip=readGuitarProPhrase(data,destination),score=scoreFromMusicClip(clip);
  const track=score.tracks[0];
  const beats=track.staves[0].bars[0].voices[0].beats;
  expect(beats.map(beat=>[beat.playbackDuration,...beat.notes.map(note=>
    resolvePercussionArticulation(track,note.percussionArticulation)?.outputMidiNumber)])).toEqual([[480,82],[480]]);
  const outbound=guitarProCopyScore(clip);
  expect([outbound.beats,outbound.allTracks]).toEqual([2,false]);
  const result=loadInterchangeScore(outbound.bytes,settings).tracks[0];
  expect(result.staves[0].bars[0].voices[0].beats.slice(0,2).map(beat=>[beat.playbackDuration,...beat.notes.map(note=>
    resolvePercussionArticulation(result,note.percussionArticulation)?.outputMidiNumber)])).toEqual([[480,82],[480]]);
});

it('recovers both pitched piano staves from a Guitar Pro All-Track clipboard save',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-guitar-piano.gp');
  const settings=new Settings(),destination=loadInterchangeScore(bytes,settings);
  expect(destination.tracks.map(track=>track.staves.map(staff=>staff.tuning.length))).toEqual([[6],[0,0]]);
  const template=loadInterchangeScore(guitarProAllTrackTemplate(destination),settings);
  expect(template.tracks.map(track=>track.staves.map(staff=>staff.tuning.length))).toEqual([[6],[0,0]]);
  const lines=(score:model.Score)=>score.tracks.flatMap(track=>track.staves.map(staff=>
    staff.bars[0].voices[0].beats.map(beat=>[beat.playbackDuration,...beat.notes.map(note=>note.realValue)])));
  expect(lines(template).slice(1)).toEqual([48,60].map(start=>Array.from({length:8},(_,index)=>[480,start+index])));
  const clip=scoreFromMusicClip(readGuitarProAllTracks(bytes,destination));
  expect(clip.masterBars).toHaveLength(1);
  expect(clip.tracks.map(track=>track.staves.map(staff=>staff.tuning.length))).toEqual([[6],[0,0]]);
  expect(lines(clip)).toEqual([[64,66,67,69],[72,71,69,67],[48,50,52,53]].map(staff=>staff.map(pitch=>[960,pitch])));
  const archive=unzipSync(bytes),path='Content/score.gpif',xml=strFromU8(archive[path]);
  const corrupted=xml.replace(/(<Fret>-2147483648<\/Fret>\s*<\/Property>\s*<Property name="Midi">\s*<Number>)72</,'$1-1<');
  expect(corrupted).not.toBe(xml);
  archive[path]=strToU8(corrupted);
  expect(()=>readGuitarProAllTracks(zipSync(archive),destination)).toThrow('did not preserve the pitches');
});

it('recovers copied native piano fingerings on a notation-only Guitar Pro scratch staff',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-piano-fingerings.gp');
  const settings=new Settings(),destination=loadInterchangeScore(bytes,settings);
  const [staff]=destination.tracks[0].staves;
  expect(staff.tuning).toEqual([0,0,0,0,0,0]);
  const {notes}=staff.bars[0].voices[0].beats[0];
  expect(notes.map(note=>[note.string,note.fret])).toEqual([[5,3],[6,5]]);
  staff.stringTuning.tunings=[];
  const captures=[readGuitarProPhrase(bytes,staff),readGuitarProAllTracks(bytes,destination)];
  for(const clip of captures){
    const [pitched]=scoreFromMusicClip(clip).tracks[0].staves;
    expect(pitched.tuning).toEqual([]);
    const [beat]=pitched.bars[0].voices[0].beats;
    expect(beat.playbackDuration).toBe(3840);
    expect(beat.notes.map(note=>[note.isPiano,note.realValue])).toEqual([[true,62],[true,69]]);
  }
  const archive=unzipSync(bytes),path='Content/score.gpif',xml=strFromU8(archive[path]);
  const invalid=xml.replace(/(<Property name="Midi">\s*<Number>)62<\//,(_,prefix)=>`${prefix}63</`);
  expect(invalid).not.toBe(xml);
  archive[path]=strToU8(invalid);
  expect(()=>readGuitarProPhrase(zipSync(archive),staff)).toThrow('did not preserve the pitches');
});

it('recovers a native piano chord with a signed fret on the notation scratch staff',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-piano-register.gp');
  const [staff]=loadInterchangeScore(bytes,new Settings()).tracks[0].staves;
  expect(staff.tuning).toEqual([0,0,0,0,0,0]);
  expect(staff.bars[0].voices[0].beats[0].notes.some(note=>note.fret===-4)).toBe(true);
  staff.stringTuning.tunings=[];
  const clip=readGuitarProPhrase(bytes,staff);
  const [beat]=scoreFromMusicClip(clip).tracks[0].staves[0].bars[0].voices[0].beats;
  expect(beat.playbackDuration).toBe(3840);
  expect(beat.notes.every(note=>note.isPiano)).toBe(true);
  expect(beat.notes.map(note=>note.realValue).sort((a,b)=>a-b)).toEqual([36,60,67,96]);
  const archive=unzipSync(bytes),path='Content/score.gpif',xml=strFromU8(archive[path]);
  const invalid=xml.replace('<Fret>-4</Fret>','<Fret>-128</Fret>');
  expect(invalid).not.toBe(xml);
  archive[path]=strToU8(invalid);
  expect(()=>readGuitarProPhrase(zipSync(archive),staff)).toThrow('did not preserve the pitches');
});

it('keeps the copied fretted pitches when Guitar Pro saves the paste on a differently tuned staff',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-fretted-pitch.gp'),settings=new Settings();
  const destination=loadInterchangeScore(bytes,settings);
  const clip=readGuitarProAllTracks(bytes,destination);
  const line=scoreFromMusicClip(clip).tracks[1].staves[0].bars[0].voices[0].beats;
  expect(line.map(beat=>[beat.playbackDuration,beat.notes[0].realValue,beat.notes[0].string,beat.notes[0].fret]))
    .toEqual([[960,47,4,4],[960,45,4,2],[960,43,4,0],[960,40,3,2]]);
  const target=loadInterchangeScore(guitarProAllTrackTemplate(destination),settings);
  const result=preparePasteMusic(target,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar:0,voice:0,beat:0},
    destinations:[0,1].map(track=>({track,sourceTrack:track,staffMap:[0]})),
    count:1,placement:'beforeBar',filters:{texts:true,diagrams:false,timers:true,trackAutomations:true,masterAutomations:true,sections:true},
  }}).score;
  expect(result.tracks[1].staves[0].tuning).toEqual([64,59,55,50,45,40]);
  expect(result.tracks[1].staves[0].bars[0].voices[0].beats.map(beat=>beat.notes[0].realValue)).toEqual([47,45,43,40]);
  const archive=unzipSync(bytes),path='Content/score.gpif',xml=strFromU8(archive[path]);
  const invalid=xml.replace(/(<Property name="Midi">\s*<Number>)45<\/Number>/,(_,prefix)=>`${prefix}44</Number>`);
  expect(invalid).not.toBe(xml);
  archive[path]=strToU8(invalid);
  expect(()=>readGuitarProAllTracks(zipSync(archive),destination)).toThrow('did not preserve the pitches');
});

it('keeps pitches when Guitar Pro copies a string missing from the destination layout',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-fretted-missing-string.gp');
  const settings=new Settings(),saved=loadInterchangeScore(bytes,settings);
  const bass=saved.tracks[1].staves[0];
  expect(bass.tuning).toEqual([43,38,33,28]);
  expect(bass.bars[0].voices[0].beats.map(beat=>beat.notes[0].string)).toEqual([6,6,6,6]);
  const clip=readGuitarProAllTracks(bytes,saved);
  const target=loadInterchangeScore(guitarProAllTrackTemplate(saved),settings);
  const result=preparePasteMusic(target,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar:0,voice:0,beat:0},
    destinations:[0,1].map(track=>({track,sourceTrack:track,staffMap:[0]})),
    count:1,placement:'beforeBar',filters:{texts:true,diagrams:false,timers:true,trackAutomations:true,masterAutomations:true,sections:true},
  }}).score;
  const pasted=result.tracks[1].staves[0];
  expect(pasted.tuning).toEqual(bass.tuning);
  expect(pasted.bars[0].voices[0].beats.map(beat=>[beat.playbackDuration,beat.notes[0].realValue,beat.notes[0].string,beat.notes[0].fret]))
    .toEqual([64,65,66,67].map(pitch=>[960,pitch,4,pitch-43]));
  const archive=unzipSync(bytes),path='Content/score.gpif',xml=strFromU8(archive[path]);
  const inconsistent=xml.replace(/(<Property name="Midi">\s*<Number>)65<\//,(_,prefix)=>`${prefix}64</`);
  expect(inconsistent).not.toBe(xml);
  archive[path]=strToU8(inconsistent);
  expect(()=>readGuitarProAllTracks(zipSync(archive),saved)).toThrow('did not preserve the pitches');
});

it('keeps a copied repeat and both endings at the destination tempo',()=>{
  const data=readFileSync('src/interchange/fixtures/gp8-clipboard-repeat-group.gp'),settings=new Settings();
  const destination=loadInterchangeScore(data,settings);
  const [first,second]=destination.masterBars;
  first.tempoAutomations=[model.Automation.buildTempoAutomation(false,0,96,2),
    model.Automation.buildTempoAutomation(false,0.5,173,2)];
  second.tempoAutomations=[model.Automation.buildTempoAutomation(false,0.5,144,2)];
  const template=loadInterchangeScore(guitarProAllTrackTemplate(destination,1),settings);
  expect(template.tempo).toBe(173);
  second.tempoAutomations.unshift(model.Automation.buildTempoAutomation(false,0,102,2));
  expect(loadInterchangeScore(guitarProAllTrackTemplate(destination,1),settings).tempo).toBe(102);
  const clip=scoreFromMusicClip(readGuitarProAllTracks(data,destination));
  expect(clip.masterBars.map(bar=>[bar.timeSignatureNumerator,bar.isRepeatStart,bar.repeatCount,bar.alternateEndings])).toEqual(
    [[4,true,0,0],[3,false,2,1],[2,false,0,2]]);
  expect(clip.masterBars.map(bar=>bar.tempoAutomations.map(tempo=>tempo.value))).toEqual([[173],[],[]]);
  expect(clip.masterBars.every(bar=>!bar.section)).toBe(true);
});

it('keeps real bar structure from a one-track All-Track Copy without treating ordinary Copy as bars',()=>{
  const captures='src/interchange/fixtures/gp8-clipboard-one-track-';
  const all=readGuitarProPhrase(readFileSync(`${captures}repeat.gp`),undefined,173);
  expect([all.kind,all.mode]).toEqual(['bars','multiTrack']);
  const score=scoreFromMusicClip(all);
  expect(score.masterBars.map(bar=>[bar.timeSignatureNumerator,bar.isRepeatStart,bar.repeatCount,bar.alternateEndings]))
    .toEqual([[4,true,0,0],[3,false,2,1],[2,false,0,2]]);
  expect(score.masterBars.map(bar=>bar.tempoAutomations.map(tempo=>tempo.value))).toEqual([[173],[],[]]);
  expect(score.tracks[0].staves[0].bars.map(bar=>bar.voices[0].beats.map(beat=>[beat.playbackDuration,beat.notes[0]?.realValue])))
    .toEqual([[64,66,67,69],[73,74,75],[74,75]].map(bar=>bar.map(pitch=>[960,pitch])));
  const ordinary=readGuitarProPhrase(readFileSync(`${captures}phrase.gp`),undefined,173);
  expect([ordinary.kind,ordinary.mode]).toEqual(['phrase','singleTrack']);
});

it('recovers a complete navigation group from the matching saved source when native paste omits it',()=>{
  const path='src/interchange/fixtures/gp8-clipboard-directions-',settings=new Settings();
  const source=loadInterchangeScore(readFileSync(`${path}source.gp`),settings);
  const native=readFileSync(`${path}native-special.gp`);
  const marks=(score:model.Score)=>score.masterBars.map(bar=>[...bar.directions??[]]);
  const empty=[[],[],[],[],[],[]];
  const capture=()=>scoreFromMusicClip(readGuitarProAllTracks(native,source,undefined,{recoverSourceDirections:true}));
  expect(marks(scoreFromMusicClip(readGuitarProAllTracks(native,source)))).toEqual(empty);
  const restored=capture();
  expect(marks(restored)).toEqual([[],[model.Direction.TargetFine],[],[model.Direction.JumpDaCapoAlFine],[],[]]);
  expect(restored.tracks[0].staves[0].bars.map(bar=>bar.voices[0].beats.map(beat=>[beat.playbackDuration,beat.notes[0].realValue])))
    .toEqual([60,62,64,65,67,69].map(pitch=>[[3840,pitch]]));
  const note=source.tracks[0].staves[0].bars[0].voices[0].beats[0].notes[0];
  const fret=note.fret;
  note.fret++;
  expect(marks(capture())).toEqual(empty);
  note.fret=fret;
  source.masterBars[1].directions=null;
  expect(marks(capture())).toEqual(empty);
});

it.each([
  {kind:'unique',expected:Math.sqrt((96**2+176**2)/2),linear:true},
  {kind:'repeated',expected:120,linear:false},
  {kind:'mismatched tempo',expected:120,linear:false},
  {kind:'different opening',expected:132,linear:false},
  {kind:'inside a ramp',expected:Math.sqrt((96**2+176**2)/2),linear:true,clipped:true},
  {kind:'beginning at its authored ramp',expected:136,linear:true,clipped:true,authored:true},
  {kind:'inside a repeated ramp passage',expected:120,linear:false,clipped:true},
])('uses saved Guitar Pro source tempo only when supported by the $kind passage',({kind,expected,linear,clipped,authored})=>{
  const settings=new Settings(),project=blankProject();
  if(project.base.kind!=='blank')throw new Error('Expected a blank project.');
  const repeated=kind.includes('repeated');
  project.base.measureCount=repeated?5:3;
  for(let bar=0;bar<project.base.measureCount;bar++)for(let beat=0;beat<4;beat++){
    const firstFret=bar===0?0:bar%2===1?4:8;
    project.edits.push({type:'setNote',target:{track:0,staff:0,voice:0,bar,beat},string:6,fret:firstFret+beat});
  }
  const source=buildScore(project);
  source.masterBars[0].tempoAutomations=[buildTempo(true,0,96)];
  source.masterBars[2].tempoAutomations=[buildTempo(false,0,176)];
  if(repeated)source.masterBars[4].tempoAutomations=[buildTempo(false,0,176)];
  if(authored)source.masterBars[1].tempoAutomations=[buildTempo(true,0,136)];
  const {layout,template}=guitarProSourceLayoutTemplate(exportGpInterchange(source,settings),source,0);
  const clip=makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:1,lastBar:clipped?1:2},'multiTrack');
  const capture=preparePasteMusic(loadInterchangeScore(template,settings),{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,voice:0,bar:0,beat:0},destinations:[{track:0,sourceTrack:0,staffMap:[0]}],
    count:1,placement:'beforeBar',filters:{diagrams:false,texts:false,timers:false,trackAutomations:false,masterAutomations:false,sections:false},
  }}).score;
  const capturedOpening=authored?136:kind==='different opening'?132:120;
  capture.masterBars[0].tempoAutomations=[buildTempo(authored===true,0,capturedOpening)];
  if(!clipped)capture.masterBars[1].tempoAutomations=[buildTempo(false,0,kind==='mismatched tempo'?175:176)];
  capture.masterBars.at(-1)!.tempoAutomations=[];
  const bytes=exportGpInterchange(capture,settings);
  const pasted=scoreFromMusicClip(readGuitarProAllTracks(bytes,layout,undefined,{recoverSourceTempo:true}));
  const [opening,endpoint]=pasted.masterBars[0].tempoAutomations;
  expect(opening).toMatchObject({value:expect.closeTo(expected,9),isLinear:linear});
  if(clipped&&linear)expect(endpoint).toMatchObject({ratioPosition:1-1/1920,value:expect.closeTo(Math.sqrt(176**2-(176**2-expected**2)/1920),9),isVisible:false,isLinear:false});
  else expect(endpoint).toBeUndefined();
  if(!clipped)expect(pasted.masterBars[1].tempoAutomations[0].value).toBe(kind==='mismatched tempo'?175:176);
  expect(layout.masterBars[1].tempoAutomations.map(point=>point.value)).toEqual(authored?[136]:[]);
  expect(scoreFromMusicClip(readGuitarProAllTracks(bytes,layout)).masterBars[0].tempoAutomations[0].value)
    .toBe(capturedOpening);
});

it.each([
  {masterAutomations:false,sections:false},
  {masterAutomations:true,sections:false},
  {masterAutomations:false,sections:true},
  {masterAutomations:true,sections:true},
])('pastes a native Special Paste capture with tempo $masterAutomations and sections $sections',({masterAutomations,sections})=>{
  const settings=new Settings(),bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-special-repeat.gp');
  const capture=loadInterchangeScore(bytes,settings);
  const receiver=loadInterchangeScore(bytes,settings);
  for(const bar of receiver.masterBars)Object.assign(bar,{tempoAutomations:[],section:null,isRepeatStart:false,repeatCount:0,alternateEndings:0});
  receiver.masterBars[0].tempoAutomations=[model.Automation.buildTempoAutomation(false,0,173,2)];
  receiver.rebuildRepeatGroups();
  const clip=readGuitarProAllTracks(bytes,receiver);
  const notes=(score:model.Score,bar:number)=>score.tracks.map(track=>track.staves[0].bars[bar].voices[0].beats.map(beat=>
    [beat.playbackDuration,beat.notes.map(note=>note.isPercussion?resolvePercussionArticulation(track,note.percussionArticulation)?.outputMidiNumber:note.realValue)]));
  const result=preparePasteMusic(receiver,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar:3,voice:0,beat:0},destinations:[0,1].map(track=>({sourceTrack:track,track,staffMap:[0]})),
    count:1,placement:'beforeBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations,sections},
  }}).score;
  expect(result.masterBars.map(bar=>bar.tempoAutomations.map(tempo=>tempo.value))).toEqual(masterAutomations?[[173],[],[],[96],[144],[],[173]]:[[173],[],[],[],[],[],[]]);
  expect(result.masterBars.map(bar=>bar.section?.text??null)).toEqual([null,null,null,sections?'Verse control':null,null,null,null]);
  expect(result.masterBars.slice(3,6).map(bar=>[bar.timeSignatureNumerator,bar.isRepeatStart,bar.repeatCount,bar.alternateEndings]))
    .toEqual([[4,true,0,0],[3,false,2,1],[2,false,0,2]]);
  for(let bar=0;bar<3;bar++){
    expect(notes(result,bar)).toEqual(notes(receiver,bar));
    expect(notes(result,bar+3)).toEqual(notes(capture,bar));
  }
  expect(notes(result,6)).toEqual(notes(receiver,3));
});

it('recognizes a one-track All-Track Copy that changes only the key signature',()=>{
  const captures='src/interchange/fixtures/gp8-clipboard-one-track-key';
  const all=readGuitarProPhrase(readFileSync(`${captures}.gp`),undefined,173);
  expect([all.kind,all.mode]).toEqual(['bars','multiTrack']);
  const [bar]=scoreFromMusicClip(all).tracks[0].staves[0].bars;
  expect([bar.masterBar.timeSignatureNumerator,bar.masterBar.timeSignatureDenominator,bar.keySignature,bar.keySignatureType])
    .toEqual([4,4,model.KeySignature.G,model.KeySignatureType.Major]);
  expect(bar.voices[0].beats.map(beat=>[beat.playbackDuration,beat.notes[0]?.realValue]))
    .toEqual([64,66,67,69].map(pitch=>[960,pitch]));
  const ordinary=readGuitarProPhrase(readFileSync(`${captures}-ordinary.gp`),undefined,173);
  expect([ordinary.kind,ordinary.mode]).toEqual(['phrase','singleTrack']);
});

it.each([
  ['isFreeTime',true],
  ['tripletFeel',model.TripletFeel.Triplet8th],
  ['fermata',new Map([[0,Object.assign(new model.Fermata(),{type:model.FermataType.Medium,length:0.5})]])],
] as const)('keeps a one-track All-Track Copy with only %s changed',async (field,value)=>{
  const settings=new Settings();
  const capture=loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-clipboard-one-track-key.gp'),settings);
  const [inserted,marker]=capture.tracks[0].staves[0].bars;
  inserted.keySignature=marker.keySignature;
  Object.assign(inserted.masterBar,{[field]:value});
  const bytes=exportGpInterchange(capture,settings);
  expect(loadInterchangeScore(bytes,settings).masterBars.map(bar=>bar[field])).toEqual([value,marker.masterBar[field]]);

  const destination=music();
  const read=await readGuitarProStaffPaste(destination.tracks[0].staves[0],173,async template=>template?new Uint8Array():bytes);
  const clip=read!.toClip();
  expect([read!.kind,clip.kind,clip.mode]).toEqual(['bars','bars','multiTrack']);
  const result=preparePasteMusic(destination,{type:'pasteMusic',clip,options:{
    target:{track:0,staff:0,bar:0,voice:0,beat:0},destinations:[{sourceTrack:0,track:0,staffMap:[0]}],
    count:1,placement:'beforeBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:false,masterAutomations:false,sections:false},
  }}).score;
  expect(result.masterBars.slice(0,2).map(bar=>bar[field])).toEqual([value,destination.masterBars[0][field]]);
  expect(result.tracks[0].staves[0].bars[0].voices[0].beats.map(beat=>[beat.playbackDuration,beat.notes[0]?.realValue]))
    .toEqual([64,66,67,69].map(pitch=>[960,pitch]));
});

it('keeps the original cross-bar phrase when the alternate Guitar Pro capture inherits the probe key',async()=>{
  const captures='src/interchange/fixtures/gp8-clipboard-one-track-phrase';
  const original=readFileSync(`${captures}.gp`),alternate=readFileSync(`${captures}-probe.gp`);
  const templates:(Uint8Array|undefined)[]=[];
  const clip=await readGuitarProStaffPaste(music().tracks[0].staves[0],173,async template=>{
    templates.push(template);
    return template?alternate:original;
  });
  expect(templates).toHaveLength(2);
  expect(templates[0]).toBeUndefined();
  const probe=loadInterchangeScore(templates[1]!,new Settings()).tracks[0].staves[0].bars[0];
  expect(probe.keySignature).toBe(model.KeySignature.G);
  expect(clip?.toClip()).toEqual(readGuitarProPhrase(original));
});

it('identifies Guitar Pro All-Track Copy before validating notes captured on the active bass',async()=>{
  const staff=music().tracks[0].staves[0];
  staff.stringTuning.tunings=[43,38,33,28];
  const bytes=readFileSync('src/interchange/fixtures/gp8-clipboard-one-track-active-bass.gp');
  const capture=await readGuitarProStaffPaste(staff,120,async template=>{
    expect(loadInterchangeScore(template!,new Settings()).tracks[0].staves[0].tuning).toEqual(staff.tuning);
    return bytes;
  });
  expect(capture?.kind).toBe('bars');
  expect(()=>capture?.toClip()).toThrow('Invalid clipboard string or fret.');
});

it.each([3,4])('keeps the selected trailing rest and fills the temporary %i/4 bar',numerator=>{
  const selected=scoreFromMusicClip(readGuitarProPhrase(readFileSync('src/interchange/fixtures/gp8-clipboard-pasted-rest.gp')));
  selected.masterBars[0].timeSignatureNumerator=numerator;
  const clip=makeMusicClip(selected,{kind:'range',range:{start:{bar:0,tick:0},end:{bar:0,tick:1920},
    lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
  const {bytes,beats,allTracks}=guitarProCopyScore(clip);
  const score=loadInterchangeScore(bytes,new Settings());
  const bar=score.tracks[0].staves[0].bars[0];
  expect([beats,allTracks]).toEqual([3,false]);
  expect(bar.voices[0].beats.slice(0,beats).map(b=>[b.notes.map(n=>n.realValue),b.playbackDuration]))
    .toEqual([[[66],480],[[69],960],[[],480]]);
  expect(bar.voices[0].beats.reduce((sum,b)=>sum+b.playbackDuration,0)).toBe(numerator*960);
});

it.each([['gp8-clipboard-cross-bar.gp',false],['gp8-clipboard-cross-bar-rest.gp',true]] as const)(
  'excludes the GP8 editing placeholder but keeps a selected rest in %s',(name,rest)=>{
    const clip=readGuitarProPhrase(new Uint8Array(readFileSync('src/interchange/fixtures/'+name)));
    const bars=scoreFromMusicClip(clip).tracks[0].staves[0].bars;
    expect(bars.every(bar=>bar.voices.length===1)).toBe(true);
    const beats=bars.flatMap(bar=>bar.voices[0].beats.map(b=>[b.playbackDuration,b.notes.map(n=>n.realValue)]));
    expect(beats).toEqual([[960,[62]],[960,[64]],[960,[65]],[960,[67]],...(rest?[[960,[]]]:[])]);
  }
);

it('reads the negative fret GP8 wrote for low D and keeps every selected pitch and duration',()=>{
  const clip=readGuitarProPhrase(new Uint8Array(readFileSync('src/interchange/fixtures/gp8-clipboard-low-d.gp')));
  const staff=scoreFromMusicClip(clip).tracks[0].staves[0],beats=staff.bars[0].voices[0].beats;
  expect(beats.map(b=>[b.playbackDuration,b.notes.map(n=>n.realValue)])).toEqual([[480,[38]],[480,[64]],[960,[67]]]);
  const destination=new model.Staff();
  destination.stringTuning.tunings=[64,59,55,50,45,40];
  expect(()=>convertClipboardBeat(beats[0],staff,destination)).toThrow('No playable fingering');
  destination.stringTuning.tunings=[62,57,53,48,43,38];
  for(const beat of beats)convertClipboardBeat(beat,staff,destination);
  expect(beats.map(b=>b.notes.map(n=>[n.string,n.fret]))).toEqual([[[1,0]],[[6,2]],[[6,5]]]);
});
