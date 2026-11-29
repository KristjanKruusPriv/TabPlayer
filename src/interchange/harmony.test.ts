import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect,it } from 'vitest';
import { exporter,importer,model,Settings } from '@coderline/alphatab';
import { strFromU8,strToU8,unzipSync,zipSync } from 'fflate';
import type { ChordRecipe,HarmonyChord } from '../editor/harmony-types';
import { music,noteAt,target } from '../editor/fixtures';
import { buildDocument } from '../engine';
import { selectScore } from '../export/selection';
import { applyHarmonyEdit } from '../harmony/edits';
import { getHarmonyChord } from '../harmony/chord-source';
import { formatChordName } from '../harmony/chords';
import { blankProject } from '../project';
import { exportGpInterchange,loadInterchangeScore } from './gp';
import { readGpifHarmony,writeGpifHarmony } from './harmony';
import { projectGpifTracks } from './xml';

const settings=new Settings(),path='Content/score.gpif';
const parse=(xml:string)=>new DOMParser().parseFromString(xml,'application/xml');
const serialize=(doc:Document)=>new XMLSerializer().serializeToString(doc);
const raw=(score:model.Score)=>unzipSync(new exporter.Gp7Exporter().export(score,settings));
const fixture=()=>parse(readFileSync('src/interchange/fixtures/harmony-authored.gpif','utf8'));
const definition=():HarmonyChord=>({name:'Cm',nameMode:'theory',recipe:{root:{step:0,alteration:0},formula:'minor',alterations:[],omissions:[],bass:null},firstFret:3,frets:[3,4,5,5,3,-1],fingers:[1,2,3,4,1,0],barreFrets:[3],showName:false,showDiagram:true,showFingering:false});
function authored(alias:'Ring'|'Rank'='Ring') {
  const score=music(),chord=new model.Chord();chord.name='Cm';chord.firstFret=3;chord.strings=[3,4,5,5,3,-1];chord.barreFrets=[3];score.tracks[0].staves[0].addChord('cm',chord);noteAt(score).beat.chordId='cm';
  const entries=raw(score),doc=parse(strFromU8(entries[path]));for(const name of ['DiagramCollection','DiagramWorkingSet']){
    const source=fixture().querySelector(`Property[name="${name}"]`)!;const replacement=doc.importNode(source,true) as Element;for(const position of replacement.querySelectorAll('Position[finger="Ring"], Position[finger="Rank"]'))position.setAttribute('finger',alias);
    doc.querySelector(`Track > Staves > Staff > Properties > Property[name="${name}"]`)!.replaceWith(replacement);
  }
  entries[path]=strToU8(serialize(doc));return zipSync(entries);
}
function roundtrip(value:HarmonyChord) {
  const score=music();applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:value,fillEmptyBeat:false},4);const entries=raw(score),doc=parse(strFromU8(entries[path]));writeGpifHarmony(score,doc);entries[path]=strToU8(serialize(doc));
  const reopened=importer.ScoreLoader.loadScoreFromBytes(zipSync(entries),settings);readGpifHarmony(reopened,doc);return {native:getHarmonyChord(noteAt(score).beat.chord!),gp:getHarmonyChord(noteAt(reopened).beat.chord!)};
}

it.each(['Ring','Rank'] as const)('imports_authored_public_fields_and_%s_alias_without_touching_music',alias=>{
  const bytes=authored(alias),before=bytes.slice(),score=importer.ScoreLoader.loadScoreFromBytes(bytes,settings),json=model.JsonConverter.scoreToJson(score),doc=parse(strFromU8(unzipSync(bytes)[path]));
  readGpifHarmony(score,parse(projectGpifTracks(serialize(doc))!.xml));
  expect(getHarmonyChord(noteAt(score).beat.chord!)).toEqual({...definition(),nameMode:'manual',recipe:null});expect(model.JsonConverter.scoreToJson(score)).toBe(json);expect(bytes).toEqual(before);
});

it('writes_explicit_fingers_and_literal_reversed_string_relative_fret_fields_in_both_sets',()=>{
  const score=music();applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:definition(),fillEmptyBeat:false},4);const entries=raw(score),doc=parse(projectGpifTracks(strFromU8(entries[path]))!.xml),before=model.JsonConverter.scoreToJson(score);
  writeGpifHarmony(score,doc);
  for(const name of ['DiagramCollection','DiagramWorkingSet']){
    const item=doc.querySelector(`Property[name="${name}"] > Items > Item`)!;expect(item.getAttribute('name')).toBe('Cm');const diagram=item.querySelector('Diagram')!;
    expect(diagram.getAttribute('baseFret')).toBe('2');expect(diagram.getAttribute('stringCount')).toBe('6');
    expect([...diagram.querySelectorAll(':scope > Fret')].map(node=>[node.getAttribute('string'),node.getAttribute('fret')])).toEqual([['5','1'],['4','2'],['3','3'],['2','3'],['1','1']]);
    expect([...diagram.querySelectorAll('Fingering > Position')].map(node=>[node.getAttribute('finger'),node.getAttribute('fret'),node.getAttribute('string')])).toEqual([['Index','1','5'],['Index','1','1'],['Middle','2','4'],['Ring','3','3'],['Pinky','3','2'],['Thumb','-3','0']]);
    expect([...diagram.querySelectorAll(':scope > Property')].map(node=>[node.getAttribute('name'),node.getAttribute('value')])).toEqual([['ShowName','false'],['ShowDiagram','true'],['ShowFingering','false']]);
    expect([...diagram.children].map(node=>node.tagName)).toEqual(['Fret','Fret','Fret','Fret','Fret','Fingering','Property','Property','Property']);
    expect(item.querySelector(':scope > Chord > Degree[interval="Third"]')?.getAttribute('alteration')).toBe('Minor');
  }
  expect(model.JsonConverter.scoreToJson(score)).toBe(before);expect(serialize(doc)).not.toMatch(/TabPlayer|ScaleDiagram|recipe/);
});

it('public_gp_reopen_preserves_shape_flags_and_compatible_barre_while_owned_reader_recovers_fingers_without_recipe',()=>{
  const score=music();applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:definition(),fillEmptyBeat:false},4);const entries=raw(score),doc=parse(strFromU8(entries[path]));writeGpifHarmony(score,doc);entries[path]=strToU8(serialize(doc));const bytes=zipSync(entries),reopened=importer.ScoreLoader.loadScoreFromBytes(bytes,settings),chord=noteAt(reopened).beat.chord!;
  expect(chord.name).toBe('Cm');expect(chord.firstFret).toBe(3);expect(chord.strings).toEqual([3,4,5,5,3,-1]);expect(chord.barreFrets).toEqual([3]);expect([chord.showName,chord.showDiagram,chord.showFingering]).toEqual([false,true,false]);
  expect(getHarmonyChord(chord).fingers).toEqual([-2,-2,-2,-2,-2,-2]);readGpifHarmony(reopened,doc);expect(getHarmonyChord(chord)).toEqual({...definition(),nameMode:'manual',recipe:null});expect(getHarmonyChord(noteAt(score).beat.chord!).nameMode).toBe('theory');
});

it('reads_working_set_only_definitions_and_keeps_unrelated_existing_definitions',()=>{
  const score=music(),doc=fixture();doc.querySelector('Property[name="DiagramCollection"]')!.remove();doc.querySelector('MasterTrack > Tracks')!.textContent='42';const legacy=new model.Chord();legacy.name='untouched';score.tracks[0].staves[0].addChord('legacy',legacy);
  readGpifHarmony(score,doc);expect(getHarmonyChord(score.tracks[0].staves[0].getChord('cm')!)).toEqual({...definition(),nameMode:'manual',recipe:null});expect(score.tracks[0].staves[0].getChord('legacy')).toBe(legacy);
});

it('preserves_first_fret_zero_wide_hidden_and_zero_string_name_only_standard_fields',()=>{
  for(const frets of [[0,30,2,-1,19,0],[]]){
    const score=music();if(!frets.length)score.tracks[0].staves[0].stringTuning.tunings=[];
    const value:HarmonyChord={...definition(),name:' legacy ',nameMode:'manual',recipe:null,firstFret:0,frets,fingers:frets.map(()=>-1),barreFrets:[],showName:false,showDiagram:false,showFingering:false};applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:value,fillEmptyBeat:false},5);
    const entries=raw(score),doc=parse(strFromU8(entries[path]));writeGpifHarmony(score,doc);entries[path]=strToU8(serialize(doc));const reopened=importer.ScoreLoader.loadScoreFromBytes(zipSync(entries),settings);readGpifHarmony(reopened,doc);expect(getHarmonyChord(noteAt(reopened).beat.chord!)).toEqual(value);
  }
});

it.each(['4294967295','2147483647'])('imports native Guitar Pro base fret %s as -1',nativeBase=>{
  const score=music();
  const value:HarmonyChord={...definition(),name:'C/E',nameMode:'manual',recipe:null,firstFret:0,frets:[0,1,0,2,3,0],fingers:[0,1,-1,2,3,-2],barreFrets:[]};
  applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:value,fillEmptyBeat:false},4);
  const entries=raw(score),doc=parse(strFromU8(entries[path]));
  writeGpifHarmony(score,doc);
  const diagrams=[...doc.querySelectorAll('Diagram[baseFret="-1"]')];
  expect(diagrams).toHaveLength(2);
  for(const diagram of diagrams)diagram.setAttribute('baseFret',nativeBase);
  entries[path]=strToU8(serialize(doc));
  const reopened=loadInterchangeScore(zipSync(entries),settings);
  expect(getHarmonyChord(noteAt(reopened).beat.chord!)).toEqual(value);
});

it.each([[1,'4294967295'],[10,'4294967295'],[10,'4294967286']])('imports native no-finger positions at first fret %i encoded as %s',(firstFret,encodedFret)=>{
  const score=music();
  const chord:HarmonyChord={...definition(),name:'Native muted strings',nameMode:'manual',recipe:null,firstFret,
    frets:[-1,firstFret,-1,-1,-1,-1],fingers:[-1,1,-1,-1,-1,-1],barreFrets:[]};
  applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord,fillEmptyBeat:false},4);
  const entries=unzipSync(exportGpInterchange(score,settings)),doc=parse(strFromU8(entries[path]));
  const positions=doc.querySelectorAll('Diagram > Fingering > Position[finger="None"]');
  expect(positions).toHaveLength(10);
  for(const position of positions)position.setAttribute('fret',encodedFret);
  entries[path]=strToU8(serialize(doc));
  expect(getHarmonyChord(noteAt(loadInterchangeScore(zipSync(entries),settings)).beat.chord!)).toEqual(chord);
});

const highOpen=():HarmonyChord=>({...definition(),name:'F#dim/A',nameMode:'manual',recipe:null,firstFret:5,
  frets:[5,7,5,7,0,8],fingers:[1,3,1,2,-1,4],barreFrets:[5]});

it('reads zero as an open fret only in a native high-position GP diagram',()=>{
  const score=music(),chord=highOpen();
  // Older exports count every value relative to the diagram's base, including zero.
  applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:{...chord,frets:[5,7,5,7,4,8]},fillEmptyBeat:false},4);
  const entries=raw(score),doc=parse(strFromU8(entries[path]));
  for(const diagram of doc.querySelectorAll('Diagram')){
    const finger=doc.createElement('Position');
    for(const [name,value] of Object.entries({string:'1',fret:'0',finger:'None'}))finger.setAttribute(name,value);
    diagram.querySelector('Fingering')!.append(finger);
  }
  const reopen=()=>{entries[path]=strToU8(serialize(doc));return getHarmonyChord(noteAt(loadInterchangeScore(zipSync(entries),settings)).beat.chord!);};
  expect(reopen()).toMatchObject({firstFret:5,frets:[5,7,5,7,4,8],fingers:[1,-2,1,-2,-1,-2]});
  for(const diagram of doc.querySelectorAll('Diagram')){
    diagram.removeAttribute('barStates');diagram.setAttribute('barsStates','1 1 1 1 1');
  }
  expect(reopen()).toMatchObject({firstFret:5,frets:chord.frets,fingers:[1,-2,1,-2,-1,-2]});
});

it.each([-1,-2])('writes a high-position chord with an open string and finger value %i in both lists',finger=>{
  const score=music(),chord=highOpen();chord.fingers[4]=finger;
  applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord,fillEmptyBeat:false},4);
  const bytes=exportGpInterchange(score,settings),doc=parse(strFromU8(unzipSync(bytes)[path]));
  const diagrams=doc.querySelectorAll('Item > Diagram');expect(diagrams).toHaveLength(2);
  for(const diagram of diagrams){
    expect(diagram.getAttribute('baseFret')).toBe('4');
    expect(diagram.getAttribute('barsStates')).toBe('1 1 1 1 1');
    expect(diagram.querySelector('Fret[string="1"]')?.getAttribute('fret')).toBe('0');
    const position=diagram.querySelector('Fingering > Position[string="1"]');
    if(finger===-1)expect([position?.getAttribute('finger'),position?.getAttribute('fret')]).toEqual(['None','0']);
    else expect(position).toBeNull();
  }
  expect(getHarmonyChord(noteAt(loadInterchangeScore(bytes,settings)).beat.chord!)).toEqual(chord);
});

it('re-exports the declared theory of a native Dm/F diagram after project replay and export selection',()=>{
  const score=music(),value:HarmonyChord={...definition(),name:'Dm/F',nameMode:'manual',recipe:null,firstFret:1,frets:[1,3,2,0,0,1],fingers:[2,4,3,-1,-1,1],barreFrets:[]};
  applyHarmonyEdit(score,{type:'setHarmonyChord',target,chord:value,fillEmptyBeat:false},4);
  const entries=unzipSync(exportGpInterchange(score,settings)),doc=parse(strFromU8(entries[path]));
  const theory=parse('<Chord><KeyNote step="D" accidental="Natural"/><BassNote step="F" accidental="Natural"/><Degree interval="Third" alteration="Minor" omitted="false"/><Degree interval="Fifth" alteration="Perfect" omitted="false"/></Chord>').documentElement;
  for(const item of doc.querySelectorAll('Item[name="Dm/F"]')){
    item.querySelector('Diagram > Chord')?.remove();
    item.append(doc.importNode(theory,true));
  }
  entries[path]=strToU8(serialize(doc));
  const bytes=Buffer.from(zipSync(entries));
  const base={kind:'file' as const,filename:'native-chord.gp',bytesBase64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')};
  const project={...blankProject(),base,edits:[{type:'setBeatText' as const,target,text:'Unrelated edit'}]};
  const reopened=buildDocument(JSON.parse(JSON.stringify(project))).score;
  expect(getHarmonyChord(noteAt(reopened).beat.chord!)).toEqual(value);
  const selection=selectScore(reopened,{tracks:[0],range:null});
  const output=parse(strFromU8(unzipSync(exportGpInterchange(selection,settings))[path]));
  const chords=[...output.querySelectorAll('Item[name="Dm/F"] > Chord')];
  expect(chords).toHaveLength(2);
  for(const chord of chords)expect(chord.isEqualNode(theory)).toBe(true);
  expect(output.querySelector('Item[name="Dm/F"] > Diagram > Chord')).toBeNull();

  noteAt(selection).beat.chord!.name='Renamed chord';
  const renamed=parse(strFromU8(unzipSync(exportGpInterchange(selection,settings))[path]));
  expect(renamed.querySelector('Item[name="Renamed chord"] > Chord')).toBeNull();
});

const theoryCases: Array<{recipe:Partial<ChordRecipe>;key:string[];bass:string[];degrees:string[]}>=[
  {recipe:{bass:{step:2,alteration:0}},key:['C','Natural'],bass:['E','Natural'],degrees:['Third:Major','Fifth:Perfect']},
  {recipe:{root:{step:1,alteration:0},formula:'minor',bass:{step:3,alteration:0}},key:['D','Natural'],bass:['F','Natural'],degrees:['Third:Minor','Fifth:Perfect']},
  {recipe:{root:{step:0,alteration:1},formula:'13',alterations:[{degree:5,shift:1},{degree:9,shift:-1}],omissions:[11]},key:['C','Sharp'],bass:['C','Sharp'],degrees:['Third:Major','Fifth:Augmented','Seventh:Minor','Ninth:Diminished','Eleventh:Perfect:true','Thirteenth:Perfect']},
  {recipe:{root:{step:2,alteration:-1},formula:'dim7',omissions:[1]},key:['E','Flat'],bass:['E','Flat'],degrees:['Third:Minor','Fifth:Diminished','Seventh:Diminished']},
  {recipe:{formula:'sus2'},key:['C','Natural'],bass:['C','Natural'],degrees:['Second:Major','Fifth:Perfect']},
  {recipe:{formula:'6'},key:['C','Natural'],bass:['C','Natural'],degrees:['Third:Major','Fifth:Perfect','Sixth:Major']},
  {recipe:{formula:'11'},key:['C','Natural'],bass:['C','Natural'],degrees:['Third:Major','Fifth:Perfect','Seventh:Minor','Ninth:Perfect','Eleventh:Perfect']},
];

it.each(theoryCases)('writes native theory for an authored recipe $recipe',({recipe:fields,key,bass,degrees})=>{
  const recipe:ChordRecipe={root:{step:0,alteration:0},formula:'major',alterations:[],omissions:[],bass:null,...fields};
  const chord:HarmonyChord={...definition(),name:formatChordName(recipe),recipe,frets:Array(6).fill(-1),fingers:Array(6).fill(-2),barreFrets:[]};
  const bytes=Buffer.from(exportGpInterchange(music(),settings));
  const base={kind:'file' as const,filename:'chord-base.gp',bytesBase64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')};
  const project={...blankProject(),base,edits:[{type:'setHarmonyChord' as const,target,chord,fillEmptyBeat:false}]};
  const source=buildDocument(JSON.parse(JSON.stringify(project))).score;
  const score=selectScore(source,{tracks:[0],range:null});
  const output=parse(strFromU8(unzipSync(exportGpInterchange(score,settings))[path]));
  expect(getHarmonyChord(noteAt(score).beat.chord!)).toEqual(chord);
  const definitions=[...output.querySelectorAll('Item > Chord')];
  expect(definitions).toHaveLength(2);
  for(const elements of definitions){
    for(const [tag,expected] of [['KeyNote',key],['BassNote',bass]] as const){
      const note=elements.querySelector(tag)!;
      expect([note.getAttribute('step'),note.getAttribute('accidental')]).toEqual(expected);
    }
    expect([...elements.querySelectorAll('Degree')].map(node=>['interval','alteration','omitted'].map(name=>node.getAttribute(name)).join(':')))
      .toEqual(degrees.map(degree=>degree.endsWith(':true')?degree:degree+':false'));
  }
  expect(output.querySelector('Item > Diagram > Chord')).toBeNull();
});

it('preserves_declared_order_of_coherent_compatible_explicit_barres_using_position_order',()=>{
  const value:HarmonyChord={...definition(),name:'manual',nameMode:'manual',recipe:null,fingers:[1,2,3,3,1,-2],barreFrets:[3,5]},result=roundtrip(value);
  expect(result.gp).toEqual(value);expect(result.native).toEqual(value);
});

it('reads_a_single_compatible_f_barre_once_when_three_strings_use_its_index_finger',()=>{
  const value:HarmonyChord={...definition(),name:'F',nameMode:'manual',recipe:null,firstFret:1,frets:[1,1,2,3,3,1],fingers:[1,1,2,4,3,1],barreFrets:[1],showName:true,showDiagram:true,showFingering:true},result=roundtrip(value);
  expect(result.gp).toEqual(value);expect(result.native).toEqual(value);
});

it.each([
  ['no_fingers_with_a_declared_barre',[-1,-1,-1,-1,-1,-1],[3],[-1,-1,-1,-1,-1,-1],[]],
  ['unknown_fingers_with_a_declared_barre',[-2,-2,-2,-2,-2,-2],[3],[1,-2,-2,-2,1,-2],[3]],
  ['repeated_explicit_finger_without_a_declared_barre',[1,2,3,4,1,0],[],[1,2,3,4,1,0],[3]],
] as Array<[string,number[],number[],number[],number[]]>)('documents_standard_gp_only_limit_%s_without_normalizing_the_native_snapshot',(_,fingers,barreFrets,gpFingers,gpBarres)=>{
  const value:HarmonyChord={...definition(),name:'manual',nameMode:'manual',recipe:null,fingers,barreFrets},result=roundtrip(value);
  // Standard Positions couple repeated fingers to barres; native snapshots store these independently.
  expect(result.gp).toEqual({...value,fingers:gpFingers,barreFrets:gpBarres});expect(result.native).toEqual(value);
});
