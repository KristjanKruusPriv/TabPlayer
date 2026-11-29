import { model } from '@coderline/alphatab';
import type { ChordDegree,ChordRecipe,HarmonyChord } from '../editor/harmony-types';
import { copyHarmonyChord,getGpChordTheory,getHarmonyChord,setHarmonyChordSource,type GpChordTheory } from '../harmony/chord-source';
import { chordDegrees } from '../harmony/chords';

const names=['DiagramWorkingSet','DiagramCollection'];
const fingerNames:Record<number,string>={[-1]:'None',0:'Thumb',1:'Index',2:'Middle',3:'Ring',4:'Pinky'};
const fingerValues:Record<string,number>={None:-1,Thumb:0,Index:1,Middle:2,Ring:3,Rank:3,Pinky:4};
function orderedTracks(doc:Document):(Element|undefined)[] {
  const tracks=new Map([...doc.querySelectorAll('GPIF > Tracks > Track')].map(track=>[track.getAttribute('id'),track]));
  return (doc.querySelector('GPIF > MasterTrack > Tracks')?.textContent??'').trim().split(/\s+/).filter(Boolean).map(id=>tracks.get(id));
}
function number(node:Element,name:string,fallback:number,min:number,max:number):number {
  const raw=node.getAttribute(name),value=raw===null?fallback:Number(raw);if(raw?.trim()===''||!Number.isInteger(value)||value<min||value>max)throw new Error('Invalid GPIF chord diagram.');return value;
}
function properties(node:Element,name:string):Element|undefined {
  return [...node.querySelectorAll(':scope > Property')].find(property=>property.getAttribute('name')===name);
}
function readDefinition(item:Element,previous:model.Chord|null):HarmonyChord {
  const diagram=item.querySelector(':scope > Diagram');
  const value:HarmonyChord={name:item.getAttribute('name')??'',nameMode:'manual',recipe:null,firstFret:1,frets:[],fingers:[],barreFrets:[],showName:true,showDiagram:!!diagram,showFingering:!!diagram};
  if(!diagram)return value;
  const count=number(diagram,'stringCount',6,0,12);
  // Guitar Pro build 18 writes -1 as unsigned, then clamps it on a second save.
  const rawBase=diagram.getAttribute('baseFret');
  const base=rawBase==='4294967295'||rawBase==='2147483647'?-1:number(diagram,'baseFret',0,-1,126);
  // Native diagrams reserve zero for an open string. Legacy barStates diagrams use a relative zero.
  const nativeOpen=base>0&&diagram.hasAttribute('barsStates');
  value.firstFret=base+1;value.frets=Array(count).fill(-1);value.fingers=Array(count).fill(-2);
  for(const fret of diagram.querySelectorAll(':scope > Fret')){
    const index=count-1-number(fret,'string',0,0,count-1),relative=number(fret,'fret',0,-126,128);
    const position=nativeOpen&&relative===0?0:base+relative;
    if(position<0||position>127)throw new Error('Invalid GPIF chord fret.');value.frets[index]=position;
  }
  const positions=[...diagram.querySelectorAll(':scope > Fingering > Position')],groups=new Map<string,Set<number>>();
  for(const position of positions){
    const index=count-1-number(position,'string',0,0,count-1),finger=fingerValues[position.getAttribute('finger')??'']??-2;
    // Native saves use unsigned -1 or unsigned (-1 - base) for a muted position.
    const encodedFret=position.getAttribute('fret');
    const muted=finger===-1&&value.frets[index]===-1&&(encodedFret==='4294967295'||(base>0&&encodedFret===String(0xffffffff-base)));
    const relative=muted?0:number(position,'fret',0,-127,128);
    const fret=muted?-1:nativeOpen&&relative===0?0:base+relative;
    if(fret!==value.frets[index])continue;value.fingers[index]=finger;
    if(finger>=0&&fret>=0){
      const key=`${finger}/${fret}`,strings=groups.get(key)??new Set<number>();groups.set(key,strings);
      if(!strings.has(index)&&strings.size===1)value.barreFrets.push(fret);strings.add(index);
    }
  }
  if(!positions.length)value.barreFrets=[...previous?.barreFrets??[]];
  for(const [name,key]of [['ShowName','showName'],['ShowDiagram','showDiagram'],['ShowFingering','showFingering']] as const){
    const field=properties(diagram,name);if(field)value[key]=field.getAttribute('value')==='true';
  }
  return value;
}
function publicFields(value:HarmonyChord) {
  return {name:value.name,firstFret:value.firstFret,strings:[...value.frets],barreFrets:[...value.barreFrets],showName:value.showName,showDiagram:value.showDiagram,showFingering:value.showFingering};
}

const theoryAttributes={KeyNote:['step','accidental'],BassNote:['step','accidental'],Degree:['interval','alteration','omitted']} as const;
const gpIntervals:Record<Exclude<ChordDegree,1>,{interval:string;qualities:Readonly<Record<number,string>>}>={
  2:{interval:'Second',qualities:{2:'Major'}},
  3:{interval:'Third',qualities:{3:'Minor',4:'Major'}},
  4:{interval:'Fourth',qualities:{5:'Perfect'}},
  5:{interval:'Fifth',qualities:{6:'Diminished',7:'Perfect',8:'Augmented'}},
  6:{interval:'Sixth',qualities:{9:'Major'}},
  7:{interval:'Seventh',qualities:{9:'Diminished',10:'Minor',11:'Major'}},
  9:{interval:'Ninth',qualities:{13:'Diminished',14:'Perfect',15:'Augmented'}},
  11:{interval:'Eleventh',qualities:{16:'Diminished',17:'Perfect',18:'Augmented'}},
  13:{interval:'Thirteenth',qualities:{20:'Diminished',21:'Perfect',22:'Augmented'}},
};
const clipboardQualities=new Map(Object.values(gpIntervals).map(({interval,qualities})=>[interval,Object.values(qualities)]));
const chordSteps=['C','D','E','F','G','A','B'];
const chordAccidentals=['Flat','Natural','Sharp'];
const exactFields=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>
  !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

/** Accept only the native fields the clipboard can pass safely to Guitar Pro. */
export function isGpClipboardTheory(value:unknown):value is GpChordTheory {
  if(!Array.isArray(value)||!value.length||value.length>clipboardQualities.size+2)return false;
  const degrees=new Set<string>();
  for(const [index,part] of value.entries()){
    if(!exactFields(part,['name','attributes']))return false;
    const {name,attributes}=part;
    if(index===0||name==='BassNote'){
      if(name!==(index===0?'KeyNote':'BassNote')||index>1||!exactFields(attributes,theoryAttributes.KeyNote))return false;
      if(!chordSteps.includes(attributes.step as string)||!chordAccidentals.includes(attributes.accidental as string))return false;
    }else{
      if(name!=='Degree'||!exactFields(attributes,theoryAttributes.Degree))return false;
      const {interval,alteration,omitted}=attributes;
      if(typeof interval!=='string'||!clipboardQualities.get(interval)?.includes(alteration as string)||!['true','false'].includes(omitted as string)||degrees.has(interval))return false;
      degrees.add(interval);
    }
  }
  return true;
}

function writeChordRecipe(recipe:ChordRecipe):GpChordTheory|undefined {
  const bass=recipe.bass??recipe.root;
  const rootAccidental=chordAccidentals[recipe.root.alteration+1],bassAccidental=chordAccidentals[bass.alteration+1];
  if(!rootAccidental||!bassAccidental)return;
  const parts:Array<GpChordTheory[number]>=[
    {name:'KeyNote',attributes:{step:chordSteps[recipe.root.step],accidental:rootAccidental}},
    {name:'BassNote',attributes:{step:chordSteps[bass.step],accidental:bassAccidental}},
  ];
  for(const {degree,semitones,omitted} of chordDegrees(recipe)){
    // Guitar Pro carries the root in KeyNote and leaves root omission to the voicing.
    if(degree===1)continue;
    const {interval,qualities}=gpIntervals[degree],alteration=qualities[semitones];
    parts.push({name:'Degree',attributes:{interval,alteration,omitted:String(omitted)}});
  }
  return parts;
}
function readChordTheory(item:Element):GpChordTheory|undefined {
  // Guitar Pro writes theory beside Diagram. The public writer's placeholder is inside Diagram.
  const theory=item.querySelector(':scope > Chord');
  if(!theory)return;
  const parts:Array<GpChordTheory[number]>=[];
  for(const node of theory.children){
    if(node.childElementCount||node.textContent?.trim()||!Object.hasOwn(theoryAttributes,node.tagName))return;
    const name=node.tagName as keyof typeof theoryAttributes,attributes:Record<string,string>={};
    for(const key of theoryAttributes[name]){
      const value=node.getAttribute(key);
      if(value===null||!/^[a-zA-Z0-9_-]{1,32}$/.test(value))return;
      attributes[key]=value;
    }
    parts.push({name,attributes});
  }
  if(parts[0]?.name==='KeyNote'&&parts.filter(part=>part.name==='KeyNote').length===1&&parts.filter(part=>part.name==='BassNote').length<=1)return parts;
}

/** Recover explicit fingers and carry declared native theory for later GP export. */
export function readGpifHarmony(score:model.Score,doc:Document):void {
  const updates:Array<{staff:model.Staff;id:string;chord:model.Chord;candidate:model.Chord;value:HarmonyChord}>=[];
  orderedTracks(doc).forEach((node,index)=>{
    const track=score.tracks[index];if(!track||!node)return;
    const staves=[...node.querySelectorAll(':scope > Staves > Staff')];
    track.staves.forEach((staff,staffIndex)=>{
      const definitions=new Map<string,Element>();
      for(const scope of [node.querySelector(':scope > Properties'),staves[staffIndex]?.querySelector(':scope > Properties')])if(scope)for(const name of names){
        for(const item of properties(scope,name)?.querySelectorAll(':scope > Items > Item')??[]){const id=item.getAttribute('id');if(id!==null)definitions.set(id,item);}
      }
      for(const [id,item]of definitions){
        const previous=staff.getChord(id),value=readDefinition(item,previous),candidate=new model.Chord();Object.assign(candidate,publicFields(value),{staff});setHarmonyChordSource(candidate,value,readChordTheory(item));
        updates.push({staff,id,chord:previous??new model.Chord(),candidate,value});
      }
    });
  });
  for(const {staff,id,chord,candidate,value}of updates){Object.assign(chord,publicFields(value));staff.addChord(id,chord);copyHarmonyChord(candidate,chord);}
}
function element(doc:Document,parent:Element,name:string,attributes:Record<string,string>={}):Element {
  const node=doc.createElement(name);for(const [key,value]of Object.entries(attributes))node.setAttribute(key,value);parent.append(node);return node;
}

/** Patch standard diagram fields and write native theory for carried chords and authored recipes. */
export function writeGpifHarmony(score:model.Score,doc:Document):void {
  const tracks=orderedTracks(doc);
  score.tracks.forEach((track,trackIndex)=>track.staves.forEach((staff,staffIndex)=>{
    if(!staff.chords?.size)return;
    const owner=tracks[trackIndex]?.querySelectorAll(':scope > Staves > Staff')[staffIndex],scope=owner?.querySelector(':scope > Properties');if(!scope)throw new Error('Missing GPIF staff for chord export.');
    for(const name of names){
      const collection=properties(scope,name)??element(doc,scope,'Property',{name}),items=collection.querySelector(':scope > Items')??element(doc,collection,'Items');
      for(const [id,chord]of staff.chords){
        const value=getHarmonyChord(chord),item=[...items.querySelectorAll(':scope > Item')].find(node=>node.getAttribute('id')===id)??element(doc,items,'Item',{id});item.setAttribute('name',value.name);
        const diagram=item.querySelector(':scope > Diagram')??element(doc,item,'Diagram',{fretCount:'5'}),base=value.firstFret-1;
        const nativeOpen=base>0&&value.frets.includes(0)&&value.frets.every(fret=>fret<=0||fret>base);
        const fretPosition=(fret:number)=>String(nativeOpen&&fret===0?0:fret-base);
        diagram.setAttribute('stringCount',String(value.frets.length));diagram.setAttribute('baseFret',String(base));
        if(nativeOpen){diagram.removeAttribute('barStates');diagram.setAttribute('barsStates','1 1 1 1 1');}
        else{diagram.removeAttribute('barsStates');diagram.setAttribute('barStates',value.frets.map(()=>'1').join(' '));}
        for(const fret of diagram.querySelectorAll(':scope > Fret'))fret.remove();
        const first=diagram.firstChild;
        value.frets.forEach((fret,index)=>{if(fret>=0)diagram.insertBefore(element(doc,diagram,'Fret',{string:String(value.frets.length-1-index),fret:fretPosition(fret)}),first);});
        // With no explicit fingers, keep the public writer's compatible-barre positions.
        if(value.fingers.some(finger=>finger!==-2)){
          const fingering=diagram.querySelector(':scope > Fingering')??element(doc,diagram,'Fingering');fingering.replaceChildren();
          const order=value.fingers.flatMap((finger,index)=>finger===-2?[]:[index]),rank=(index:number)=>{const position=value.barreFrets.indexOf(value.frets[index]);return position<0?value.barreFrets.length:position;};
          // Standard Positions express barres through repeated fingers; keep declared groups in order.
          order.sort((a,b)=>rank(a)-rank(b)||a-b);
          for(const index of order)element(doc,fingering,'Position',{finger:fingerNames[value.fingers[index]],fret:fretPosition(value.frets[index]),string:String(value.frets.length-1-index)});
        }
        for(const [field,flag]of [['ShowName',value.showName],['ShowDiagram',value.showDiagram],['ShowFingering',value.showFingering]] as const){
          const property=properties(diagram,field)??element(doc,diagram,'Property',{name:field,type:'bool'});property.setAttribute('value',String(flag));
        }
        const theory=getGpChordTheory(chord)??(value.recipe?writeChordRecipe(value.recipe):undefined);
        if(theory){
          diagram.querySelector(':scope > Chord')?.remove();
          item.querySelector(':scope > Chord')?.remove();
          const native=element(doc,item,'Chord');
          for(const part of theory)element(doc,native,part.name,part.attributes);
        }
      }
    }
  }));
}
