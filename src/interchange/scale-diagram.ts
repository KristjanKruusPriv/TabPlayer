import { model } from '@coderline/alphatab';
import { listScaleDiagrams,setScaleDiagram,validateScaleDiagram,type ScaleDiagram,type ScaleMark } from '../harmony/scale-diagram';

/** The staff property also carries the exact staff and voice for TabPlayer and its older releases. */
export const gpifScaleProperty='TabPlayerScaleDiagrams';
function orderedTracks(doc:Document):(Element|undefined)[] {
  const tracks=new Map([...doc.querySelectorAll('GPIF > Tracks > Track')].map(track=>[track.getAttribute('id'),track]));
  return (doc.querySelector('GPIF > MasterTrack > Tracks')?.textContent??'').trim().split(/\s+/).filter(Boolean).map(id=>tracks.get(id));
}
const property=(scope:Element)=>[...scope.querySelectorAll(':scope > Property')].find(item=>item.getAttribute('name')===gpifScaleProperty);
function element(doc:Document,parent:Element,name:string,attributes:Record<string,string>={},text?:string):Element {
  const node=doc.createElement(name);for(const [key,value]of Object.entries(attributes))node.setAttribute(key,value);if(text!==undefined)node.textContent=text;parent.append(node);return node;
}
const childText=(node:Element,name:string)=>node.querySelector(`:scope > ${name}`)?.textContent??'';
const titleCase=(text:string)=>text[0].toUpperCase()+text.slice(1);
const rgb=(hex:string)=>[1,3,5].map(start=>parseInt(hex.slice(start,start+2),16)).join(' ');
function nativeText(doc:Document,parent:Element,name:string,text:string):void {
  const node=element(doc,parent,name),parts=text.split(']]>');
  // Guitar Pro reads diagram labels from CDATA. Keep every chunk valid XML even if the label contains its delimiter.
  parts.forEach((part,index)=>node.append(doc.createCDATASection((index?'>' : '')+part+(index+1<parts.length?']]' : ''))));
}

/** A native Diagram automation identifies a track and musical position, without a staff or voice. */
export function gpScaleDiagramPosition(beat:model.Beat):number|undefined {
  const {voice}=beat,{bar}=voice;
  if(bar.staff!==bar.staff.track.staves[0]||voice!==bar.voices[0]||bar.staff.isPercussion||beat.isEmpty||beat.graceType!==model.GraceType.None)return;
  const position=beat.displayStart/bar.masterBar.calculateDuration(false);
  if(position>=0&&position<1)return position;
}

function writeNativeDiagram(doc:Document,track:Element,bar:number,position:number,diagram:ScaleDiagram):void {
  const list=track.querySelector(':scope > Automations')??element(doc,track,'Automations');
  const automation=element(doc,list,'Automation');
  for(const [name,text] of [['Type','Diagram'],['Linear','false'],['Bar',String(bar)],['Position',String(position)],['Visible','true']]){
    element(doc,automation,name,{},text);
  }
  const node=element(doc,element(doc,automation,'Value'),'Diagram',{
    stringCount:String(diagram.strings),fretCount:String(diagram.frets),baseFret:String(diagram.firstFret===1?0:diagram.firstFret),
  });
  nativeText(doc,node,'Title',diagram.name);
  element(doc,node,'Orientation',{},titleCase(diagram.orientation));
  if(diagram.showFretMarkers)element(doc,node,'ShowLandmarks');
  const marks=element(doc,node,'Marks');
  for(const mark of diagram.marks){
    const entry=element(doc,marks,'Mark',{string:String(mark.string-1),fret:String(mark.fret===0?0:mark.fret-diagram.firstFret+1)});
    if(mark.text)nativeText(doc,entry,'Text',mark.text);
    element(doc,entry,'Shape',{},titleCase(mark.shape));
    element(doc,entry,'TextColor',{},rgb(mark.textColor));
    element(doc,entry,'BackgroundColor',{},rgb(mark.color));
  }
}

export function writeGpifScaleDiagrams(score:model.Score,doc:Document):void {
  const tracks=orderedTracks(doc);
  for(const {target,diagram}of listScaleDiagrams(score)){
    const track=tracks[target.track];
    const scope=track?.querySelectorAll(':scope > Staves > Staff')[target.staff]?.querySelector(':scope > Properties');
    if(!track||!scope)throw new Error('Missing GPIF staff for scale diagram export.');
    const beat=score.tracks[target.track].staves[target.staff].bars[target.bar].voices[target.voice].beats[target.beat];
    const position=gpScaleDiagramPosition(beat);
    if(position!==undefined)writeNativeDiagram(doc,track,target.bar,position,diagram);
    const items=(property(scope)??element(doc,scope,'Property',{name:gpifScaleProperty})).querySelector(':scope > Items')??element(doc,property(scope)!,'Items');
    const item=element(doc,items,'Item',{bar:String(target.bar),voice:String(target.voice),beat:String(target.beat)});
    const node=element(doc,item,'Diagram',{strings:String(diagram.strings),frets:String(diagram.frets),firstFret:String(diagram.firstFret),orientation:diagram.orientation,showFretMarkers:String(diagram.showFretMarkers)});
    element(doc,node,'Name',{},diagram.name);
    for(const mark of diagram.marks){
      const entry=element(doc,node,'Mark',{string:String(mark.string),fret:String(mark.fret),shape:mark.shape,color:mark.color,textColor:mark.textColor});
      element(doc,entry,'Text',{},mark.text);
    }
  }
}
const whole=(value:string|null)=>value!==null&&/^\d+$/.test(value)?Number(value):NaN;
const hexColor=(value:string)=>{
  const parts=value.trim().split(/\s+/).map(whole);
  return parts.length===3&&parts.every(v=>Number.isInteger(v)&&v<=255)?'#'+parts.map(v=>v.toString(16).padStart(2,'0')).join(''):'';
};

function readNativeDiagrams(track:model.Track,node:Element):void {
  for(const item of node.querySelectorAll(':scope > Automations > Automation')){
    if(childText(item,'Type')!=='Diagram')continue;
    try{
      const staff=track.staves[0],bar=staff?.bars[whole(childText(item,'Bar'))],positionValue=childText(item,'Position').trim();
      const position=positionValue?Number(positionValue):NaN;
      const ticks=bar?.masterBar.calculateDuration(false)??0;
      const beat=bar?.voices[0]?.beats.find(beat=>!beat.isEmpty&&beat.graceType===model.GraceType.None&&Math.abs(beat.displayStart-position*ticks)<0.5);
      const diagram=item.querySelector(':scope > Value > Diagram');
      if(!beat||staff.isPercussion||!(position>=0&&position<1)||!diagram)throw new Error('Invalid GPIF scale diagram position.');
      const base=whole(diagram.getAttribute('baseFret')),firstFret=base===0?1:base;
      setScaleDiagram(beat,{
        name:childText(diagram,'Title'),strings:whole(diagram.getAttribute('stringCount')),frets:whole(diagram.getAttribute('fretCount')),firstFret,
        orientation:childText(diagram,'Orientation').toLowerCase() as ScaleDiagram['orientation'],showFretMarkers:!!diagram.querySelector(':scope > ShowLandmarks'),
        marks:[...diagram.querySelectorAll(':scope > Marks > Mark')].map(mark=>{
          const fret=whole(mark.getAttribute('fret'));
          return {string:whole(mark.getAttribute('string'))+1,fret:fret===0?0:firstFret+fret-1,
            shape:childText(mark,'Shape').toLowerCase() as ScaleMark['shape'],text:childText(mark,'Text'),
            color:hexColor(childText(mark,'BackgroundColor')),textColor:hexColor(childText(mark,'TextColor'))};
        }),
      });
    }catch(cause){console.warn(`Skipped a malformed scale diagram in the GP file: ${cause instanceof Error?cause.message:String(cause)}`);}
  }
}

export function readGpifScaleDiagrams(score:model.Score,doc:Document):void {
  orderedTracks(doc).forEach((node,index)=>{
    const track=score.tracks[index];if(!track||!node)return;
    readNativeDiagrams(track,node);
    [...node.querySelectorAll(':scope > Staves > Staff')].forEach((staffNode,staffIndex)=>{
      const scope=staffNode.querySelector(':scope > Properties'),holder=scope&&property(scope);if(!holder)return;
      for(const item of holder.querySelectorAll(':scope > Items > Item')){
        try{const beat=track.staves[staffIndex]?.bars[whole(item.getAttribute('bar'))]?.voices[whole(item.getAttribute('voice'))]?.beats[whole(item.getAttribute('beat'))],diagramNode=item.querySelector(':scope > Diagram');
        if(!beat||!diagramNode)throw new Error('Invalid GPIF scale diagram.');
        const diagram={
          name:diagramNode.querySelector(':scope > Name')?.textContent??'',strings:whole(diagramNode.getAttribute('strings')),frets:whole(diagramNode.getAttribute('frets')),firstFret:whole(diagramNode.getAttribute('firstFret')),
          orientation:diagramNode.getAttribute('orientation') as ScaleDiagram['orientation'],showFretMarkers:diagramNode.getAttribute('showFretMarkers')==='true',
          marks:[...diagramNode.querySelectorAll(':scope > Mark')].map(mark=>({
            string:whole(mark.getAttribute('string')),fret:whole(mark.getAttribute('fret')),shape:mark.getAttribute('shape') as ScaleMark['shape'],
            color:mark.getAttribute('color')??'',text:mark.querySelector(':scope > Text')?.textContent??'',textColor:mark.getAttribute('textColor')??'',
          })),
        };
        validateScaleDiagram(diagram);setScaleDiagram(beat,diagram);}catch(cause){console.warn(`Skipped a malformed scale diagram in the GP file: ${cause instanceof Error?cause.message:String(cause)}`);}
      }
    });
  });
}
