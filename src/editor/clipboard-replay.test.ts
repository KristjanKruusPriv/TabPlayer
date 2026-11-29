import { expect,it } from 'vitest';
import { model,Settings } from '@coderline/alphatab';
import { createHash } from 'node:crypto';
import { strToU8,unzipSync,zipSync } from 'fflate';
import { buildDocument,exportGp,previewEdit,replayDocumentSettings,trackIdentity } from '../engine';
import { blankProject,type EditCommand } from '../project';
import { makeMusicClip,readMusicClip } from './clipboard-source';
import { guitarProAllTrackTemplate,guitarProCopyScore,readGuitarProAllTracks } from './gp8-clipboard';
import { getGpChordTheory,getHarmonyChord,setHarmonyChordSource,type GpChordTheory } from '../harmony/chord-source';
import type { HarmonyChord } from './harmony-types';
import { preparePasteMusic } from './clipboard-paste';
import { getTrackLyrics } from './lyrics';
import { loadInterchangeScore } from '../interchange/gp';
import { music,noteAt } from './fixtures';
import type { PasteOptions } from './clipboard-types';
import { exportMidi } from '../export/midi';

const target={track:0,staff:0,bar:1,voice:0,beat:0},raw='[VERSE]\r\nHel-lo  world+today',assetId='a'.repeat(64);
const options:PasteOptions={target,destinations:[{sourceTrack:0,track:0,staffMap:[0]}],count:2,placement:'beforeBar',filters:{diagrams:true,texts:true,timers:true,trackAutomations:true,masterAutomations:false,sections:false}};
function clip(){const source=music();noteAt(source).dynamics=3;return makeMusicClip(source,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'singleTrack');}
it('replays self-contained repeated paste with exact raw lyric/backing maps, settings fallback and undo redo',()=>{
  const project={...blankProject(),assets:{[assetId]:{filename:'authored.wav',mediaType:'audio/wav',byteLength:96044}},edits:[
    {type:'setTrackLyrics',track:0,visible:false,lines:[{startBar:1,text:raw}]},
    {type:'setBacking',backing:{assetId,offsetMs:10,anchors:[{bar:3,occurrence:0,ratio:0,audioMs:5000}],mix:{gain:.5,pan:0,mute:false,solo:false}}},
  ] as EditCommand[]},before=JSON.stringify(project);
  const pasted=previewEdit(project,{type:'pasteMusic',clip:clip(),options});
  expect(pasted.project.edits).toHaveLength(3);expect(pasted.score.masterBars).toHaveLength(6);expect(pasted.settings.backing?.anchors[0].bar).toBe(5);
  expect(getTrackLyrics(pasted.score,0)).toMatchObject({visible:false,lines:[{startBar:3,text:raw}]});expect(noteAt(pasted.score,1).dynamics).toBe(3);expect(noteAt(pasted.score,2).dynamics).toBe(3);
  expect(trackIdentity(pasted.score.tracks[0])).toBe('base/0');expect(pasted.sourceBarCount).toBe(4);
  const midi=(score:model.Score)=>exportMidi(score,{tracks:[0],range:null});
  const reopened=buildDocument(JSON.parse(JSON.stringify(pasted.project)));expect(midi(reopened.score)).toEqual(midi(pasted.score));
  expect(getTrackLyrics(reopened.score,0)).toMatchObject({visible:false,lines:[{startBar:3,text:raw}]});
  const changed={...pasted.project,edits:[...pasted.project.edits,{type:'setTrackMix' as const,trackId:'base/0',mix:{gain:.7,pan:0,mute:false,solo:false}}]};
  const full=buildDocument(changed),replayed=replayDocumentSettings(changed,pasted);expect(replayed.settings).toEqual(full.settings);expect(midi(replayed.score)).toEqual(midi(full.score));
  expect(replayed.score===pasted.score).toBe(true);expect(replayDocumentSettings(pasted.project,replayed).score===pasted.score).toBe(true);
  expect(buildDocument(project).score.masterBars).toHaveLength(4);expect(buildDocument(pasted.project).score.masterBars).toHaveLength(6);expect(JSON.stringify(project)).toBe(before);
});
it('preserves destination GP archives and embedded backing without retaining clipboard source provenance',()=>{
  const authored=music(),audio=new Uint8Array([82,73,70,70,1,2,3,4]);authored.backingTrack=new model.BackingTrack();authored.backingTrack.rawAudioFile=audio;
  const archive=unzipSync(exportGp(authored));archive['Content/Assets/destination.txt']=strToU8('destination sibling');
  const bytes=zipSync(archive),sha256=createHash('sha256').update(bytes).digest('hex'),project={...blankProject(),base:{kind:'file' as const,filename:'destination.gp',bytesBase64:Buffer.from(bytes).toString('base64'),sha256}};
  const before=JSON.stringify(project),pasted=previewEdit(project,{type:'pasteMusic',clip:clip(),options});
  const output=exportGp(buildDocument(JSON.parse(JSON.stringify(pasted.project))).score);
  expect(unzipSync(output)['Content/Assets/destination.txt']).toEqual(strToU8('destination sibling'));
  expect(loadInterchangeScore(output,new Settings()).backingTrack?.rawAudioFile).toEqual(audio);expect(pasted.embeddedBacking).toEqual(audio);
  expect(JSON.stringify(project)).toBe(before);expect(createHash('sha256').update(Buffer.from(project.base.bytesBase64,'base64')).digest('hex')).toBe(sha256);
});
it('carries imported GP chord theory into both clipboard directions and through a saved paste',()=>{
  const score=music(),staff=score.tracks[0].staves[0],beat=noteAt(score).beat;
  const shape:HarmonyChord={name:'Dm/F',nameMode:'manual',recipe:null,firstFret:1,frets:[1,3,2,0,0,1],
    fingers:Array(6).fill(-2),barreFrets:[],showName:true,showDiagram:true,showFingering:false};
  const theory:GpChordTheory=[
    {name:'KeyNote',attributes:{step:'D',accidental:'Natural'}},
    {name:'BassNote',attributes:{step:'F',accidental:'Natural'}},
    {name:'Degree',attributes:{interval:'Third',alteration:'Minor',omitted:'false'}},
    {name:'Degree',attributes:{interval:'Fifth',alteration:'Perfect',omitted:'false'}},
  ];
  const diagram=Object.assign(new model.Chord(),{name:shape.name,firstFret:shape.firstFret,strings:[...shape.frets],
    barreFrets:[],showName:true,showDiagram:true,showFingering:false});
  staff.addChord('native',diagram);beat.chordId='native';beat.lyrics=['Source lyric'];
  setHarmonyChordSource(diagram,shape,theory);
  const settings=new Settings(),nativeBytes=exportGp(score),imported=loadInterchangeScore(nativeBytes,settings);
  expect(getGpChordTheory(noteAt(imported).beat.chord!)).toEqual(theory);
  const clip=makeMusicClip(imported,{kind:'bars',tracks:[0],firstBar:0,lastBar:0},'singleTrack');
  const accepted=readMusicClip(JSON.parse(JSON.stringify(clip)));
  expect(accepted.version).toBe(2);
  expect(JSON.stringify(accepted)).not.toContain('Source lyric');
  const staged=loadInterchangeScore(guitarProCopyScore(accepted).bytes,settings);
  expect(getGpChordTheory(noteAt(staged).beat.chord!)).toEqual(theory);
  expect(getHarmonyChord(noteAt(staged).beat.chord!)).toEqual(shape);

  const project=blankProject(),built=buildDocument(project);
  const pasteOptions={...options,count:1};
  const scratch=loadInterchangeScore(guitarProAllTrackTemplate(built.score),settings);
  const capture=preparePasteMusic(scratch,{type:'pasteMusic',clip:accepted,
    options:{...pasteOptions,target:{...target,bar:0}}}).score;
  const incoming=readGuitarProAllTracks(exportGp(capture),built.score);
  const pasted=previewEdit(project,{type:'pasteMusic',clip:incoming,options:pasteOptions});
  const replayed=buildDocument(JSON.parse(JSON.stringify(pasted.project))).score;
  const reexport=loadInterchangeScore(exportGp(replayed),settings);
  expect(getGpChordTheory(noteAt(reexport,1).beat.chord!)).toEqual(theory);
  expect(getHarmonyChord(noteAt(reexport,1).beat.chord!)).toEqual(shape);
  expect(noteAt(reexport,1).beat.lyrics).toBeNull();

  const without=previewEdit(project,{type:'pasteMusic',clip:incoming,options:{...pasteOptions,filters:{...pasteOptions.filters,diagrams:false}}});
  expect(noteAt(without.score,1).beat.chord).toBeNull();

  for(const gpTheory of [null,[],theory.slice(1),[theory[0],theory[2],theory[2]],
    [theory[0],{name:'Degree',attributes:{interval:'First',alteration:'Perfect',omitted:'true'}}]]){
    if(accepted.version!==2)throw new Error('Expected clipboard harmony.');
    const altered={...accepted,harmony:[{...accepted.harmony[0],gpTheory}]};
    expect(()=>readMusicClip(altered)).toThrow('Invalid Guitar Pro clipboard chord theory.');
  }
});

it('rejects invalid final mapping without changing the source project or existing built score',()=>{
  const project=blankProject(),built=buildDocument(project),before=exportGp(built.score);
  expect(()=>previewEdit(project,{type:'pasteMusic',clip:clip(),options:{...options,destinations:[{sourceTrack:0,track:99,staffMap:[0]}]}},built)).toThrow();
  expect(project.edits).toEqual([]);expect(exportGp(built.score)).toEqual(before);
});
