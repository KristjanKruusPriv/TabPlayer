import { LayoutMode,rendering,Settings,SystemsLayoutMode,type model } from '@coderline/alphatab';
import '../tremolo-guard';
import { strToU8 } from 'fflate';
import type { BarWidth } from '../engraving/types';
import { gpifScoreViewIds } from './xml';

type Archive=Record<string,Uint8Array>;
type RowLayout=Pick<model.Track,'systemsLayout'|'defaultSystemsLayout'>;
type WidthView={index:number;name:string;layout:RowLayout;bars:{displayScale:number}[]};
const fullScoreName='Full score';
const viewPath=(id:string)=>`Content/ScoreViews/${id}.gpsv`;
const sourceViews=new WeakMap<Archive,{ids:string[];layout:string;restored:boolean}>();
const authoredWidths=new WeakMap<model.Score,readonly BarWidth[]>();
const layoutOf=(score:model.Score)=>JSON.stringify([
  score.masterBars.map(bar=>bar.displayScale),score.defaultSystemsLayout,score.systemsLayout,
  score.tracks.map(track=>[track.name,track.defaultSystemsLayout,track.systemsLayout,[...track.lineBreaks??[]],track.staves.map(staff=>staff.bars.map(bar=>bar.displayScale))]),
]);
const viewReferences=(ids:string[])=>`<ScoreViews>${ids.map(id=>`<ScoreView id="${id}"/>`).join('')}</ScoreViews>`;

/** Do not activate retained view data on an excerpt or a changed layout. */
export function gpViewWidthReferences(score:model.Score,entries:Archive):string {
  const source=sourceViews.get(entries);
  if(!source?.restored||source.layout!==layoutOf(score))return '';
  return viewReferences(source.ids);
}

export function setGpAuthoredWidths(score:model.Score,widths:readonly BarWidth[]):void {
  if(widths.length)authoredWidths.set(score,widths);
}

export function copyGpAuthoredWidths(source:model.Score,destination:model.Score):void {
  const widths=authoredWidths.get(source);
  if(widths)authoredWidths.set(destination,widths);
}

const hasNativeViews=(entries:Archive)=>Object.keys(entries).some(path=>path.startsWith('Content/ScoreViews/')&&path.endsWith('.gpsv'));

function widthView(score:model.Score):WidthView|undefined {
  if(score.tracks.length>1)return {index:0,name:fullScoreName,layout:score,bars:score.masterBars};
  const track=score.tracks[0];
  if(track?.staves.length===1)return {index:1,name:track.name,layout:track,bars:track.staves[0].bars};
}

export function gpAuthoredWidthsUnsupported(score:model.Score,original:Archive|undefined):boolean {
  const widths=authoredWidths.get(score);
  if(!widths)return false;
  const view=widthView(score);
  return !view||!!original&&hasNativeViews(original)&&!existingRows(score,view,original,widths);
}

// The generated GP archive uses Guitar Pro's default A4 page with 10 mm side margins.
const defaultRowWidth=190;

function* fixedRows(layout:RowLayout,count:number):Generator<{start:number;length:number}> {
  for(let row=0,start=0;start<count;row++){
    const size=layout.systemsLayout[row]??layout.defaultSystemsLayout;
    if(!Number.isSafeInteger(size)||size<1)return;
    const length=Math.min(size,count-start);
    yield {start,length};
    start+=length;
  }
}

function authoredRows(score:model.Score,view:WidthView):number[] {
  const count=score.masterBars.length,rows=[...fixedRows(view.layout,count)].map(({length})=>length);
  if(rows.reduce((sum,length)=>sum+length,0)===count)return rows;
  // Freeze automatic wrapping at the GP page width so absolute view widths refer to the same rows.
  const settings=new Settings();settings.core.engine='svg';settings.core.useWorkers=false;settings.core.enableLazyLoading=false;
  settings.display.layoutMode=LayoutMode.Page;settings.display.systemsLayoutMode=SystemsLayoutMode.UseModelLayout;settings.display.padding=[0];
  const renderer=new rendering.ScoreRenderer(settings);renderer.width=defaultRowWidth*96/25.4;
  try{
    renderer.renderScore(score,view.index===0?score.tracks.map(track=>track.index):[0]);
    const starts=renderer.boundsLookup?.staffSystems.map(system=>system.bars[0].index)??[];
    if(starts[0]!==0)throw new Error('Could not resolve the measure rows for Guitar Pro bar widths.');
    return starts.map((start,index)=>(starts[index+1]??count)-start);
  }finally{renderer.destroy();}
}

function varintBytes(value:number):number[] {
  const bytes:number[]=[];
  do{const byte=value%128;value=Math.floor(value/128);bytes.push(byte+(value?128:0));}while(value);
  return bytes;
}

const wireBytes=(tag:number,value:ArrayLike<number>&Iterable<number>)=>[tag,...varintBytes(value.length),...value];
function widthField(width:number,authored:boolean):number[] {
  const bytes=new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0,width,true);
  return wireBytes(0x22,[0x0d,...bytes,...authored?[0x10,1]:[]]);
}
const widthWeights=(weights:number[],available:number)=>{
  const total=weights.reduce((sum,weight)=>sum+weight,0);
  return weights.map(weight=>available*weight/total);
};

/** Update or generate the part or shared score view used by Guitar Pro. */
export function planGpAuthoredViews(score:model.Score,original:Archive|undefined):{rows?:number[];entries:Archive;references:string}|undefined {
  const override=authoredWidths.get(score),view=widthView(score);
  if(!override||!view)return;
  const custom=new Map(override.map(({bar,scale})=>[bar,scale])),{bars}=view;
  if(original&&hasNativeViews(original)){
    const existing=existingRows(score,view,original,override);
    if(!existing)return;
    const {path,rows,references}=existing,source=original[path],member=source.slice();
    const output=new DataView(member.buffer,member.byteOffset,member.byteLength);
    const replacements:{start:number;end:number;bytes:Uint8Array}[]=[];
    for(const {start,measures,total} of rows){
      const weights=measures.map((_,index)=>custom.get(start+index)??bars[start+index].displayScale);
      widthWeights(weights,total).forEach((width,index)=>{
        const {span,record,body,insert}=measures[index];
        if(span){output.setFloat32(span.byteOffset-source.byteOffset,width,true);return;}
        const at=record.byteOffset-source.byteOffset;
        const bytes=Uint8Array.from(wireBytes(0x1a,[...body.subarray(0,insert),...widthField(width,custom.has(start+index)),...body.subarray(insert)]));
        replacements.push({start:at,end:at+record.length,bytes});
      });
    }
    return {entries:{[path]:replaceMeasureRecords(member,replacements)},references};
  }
  const rows=authoredRows(score,view);
  const records:number[]=[];
  let start=0;
  for(const length of rows){
    const group=bars.slice(start,start+length);
    if(length>1&&group.some((_,index)=>custom.has(start+index))){
      const weights=group.map((bar,index)=>custom.get(start+index)??bar.displayScale);
      widthWeights(weights,defaultRowWidth).forEach((widthMm,index)=>{
        const bar=start+index;
        records.push(...wireBytes(0x1a,[...bar?[0x08,...varintBytes(bar)]:[],0x10,...varintBytes(bar+1),...widthField(widthMm,custom.has(bar)),0x32,0]));
      });
    }
    start+=length;
  }
  if(!records.length)return;
  const entries:Archive={},ids:string[]=[];
  for(const [index,name] of [fullScoreName,...score.tracks.map(track=>track.name)].entries()){
    const id=String(index);
    ids.push(id);entries[viewPath(id)]=Uint8Array.from([...wireBytes(0x12,strToU8(name)),...index===view.index?records:[]]);
  }
  return {rows,entries,references:viewReferences(ids)};
}

function replaceMeasureRecords(member:Uint8Array,changes:{start:number;end:number;bytes:Uint8Array}[]):Uint8Array {
  if(!changes.length)return member;
  const size=changes.reduce((length,change)=>length+change.bytes.length-(change.end-change.start),member.length);
  const result=new Uint8Array(size);
  let source=0,target=0;
  for(const {start,end,bytes} of changes.sort((a,b)=>a.start-b.start)){
    result.set(member.subarray(source,start),target);target+=start-source;
    result.set(bytes,target);target+=bytes.length;source=end;
  }
  result.set(member.subarray(source),target);
  return result;
}

/** Score views are protobuf records. Unknown fields only need to be skipped. */
function* viewFields(bytes:Uint8Array):Generator<[tag:number,value:number|Uint8Array,record:Uint8Array]> {
  let at=0;
  const varint=()=>{
    let value=0;
    for(let shift=0;shift<70&&at<bytes.length;shift+=7){
      const byte=bytes[at++];value+=(byte&127)*2**shift;
      if(byte<128)return value;
    }
    throw new Error('Invalid score view varint.');
  };
  while(at<bytes.length){
    const start=at;
    const tag=varint(),wire=tag%8;
    if(tag<8||tag>0xffffffff)throw new Error('Invalid score view tag.');
    if(wire===0){const value=varint();yield [tag,value,bytes.subarray(start,at)];continue;}
    const size=wire===2?varint():wire===1?8:wire===5?4:-1;
    if(size<0||size>bytes.length-at)throw new Error('Invalid score view field length.');
    const value=bytes.subarray(at,at+size);at+=size;
    yield [tag,value,bytes.subarray(start,at)];
  }
}

type ViewMeasure={record:Uint8Array;body:Uint8Array;insert:number;span?:DataView};
function readMeasures(bytes:Uint8Array,trackName:string):Map<number,ViewMeasure>|undefined {
  try{
    let name='';
    const measures=new Map<number,ViewMeasure>();
    for(const [tag,value,record]of viewFields(bytes)){
      if(!(value instanceof Uint8Array))continue;
      if(tag===0x12){name=new TextDecoder().decode(value);continue;}
      if(tag!==0x1a)continue;
      let bar=0,end=0,insert=value.length,span:DataView|undefined,hasWidth=false;
      for(const [field,entry,encoded]of viewFields(value)){
        if(field===0x08&&typeof entry==='number')bar=entry;
        if(field===0x10&&typeof entry==='number')end=entry;
        if(field>0x22&&insert===value.length)insert=encoded.byteOffset-value.byteOffset;
        if(field!==0x22||!(entry instanceof Uint8Array))continue;
        if(hasWidth)return;
        hasWidth=true;
        for(const [part,bytes]of viewFields(entry))if(part===0x0d&&bytes instanceof Uint8Array){
          if(span)return;
          span=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        }
      }
      // A view can group multiple measures. Only a record for one measure has a usable width here.
      if(end!==bar+1||!Number.isSafeInteger(bar))continue;
      const width=span?.getFloat32(0,true)??0;
      if(hasWidth&&(!Number.isFinite(width)||width<=0))continue;
      if(measures.has(bar))return;
      measures.set(bar,{record,body:value,insert,span});
    }
    if(name===trackName)return measures;
  }catch{
    // Unrecognized view data is still retained in the original archive for native export.
  }
}

function pageContentWidth(entries:Archive,id:string):number|undefined {
  const sheet=entries['Content/Stylesheets/score.gpss'];
  if(!sheet)return;
  const field=(bytes:Uint8Array,tag:number)=>{
    const fields=[...viewFields(bytes)].filter(([candidate])=>candidate===tag);
    if(fields.length>1)throw new Error('Duplicate Guitar Pro page setting.');
    return fields[0]?.[1];
  };
  const float=(bytes:Uint8Array,tag:number)=>{
    const value=field(bytes,tag);
    return value instanceof Uint8Array?new DataView(value.buffer,value.byteOffset,value.byteLength).getFloat32(0,true):NaN;
  };
  try{
    const view=entries[`Content/Stylesheets/scoreview${id}.gpss`],pageOverride=view&&field(view,0x0a);
    if(pageOverride instanceof Uint8Array&&pageOverride.length)return;
    const page=field(sheet,0x0a);
    if(!(page instanceof Uint8Array))return;
    const size=field(page,0x0a),margins=field(page,0x12),orientation=field(page,0x18);
    if(!(size instanceof Uint8Array)||!(margins instanceof Uint8Array)||(orientation!==1&&orientation!==2))return;
    const width=float(size,orientation===1?0x0d:0x15),left=float(margins,0x0d),right=float(margins,0x1d),total=width-left-right;
    if(Number.isFinite(total)&&left>=0&&right>=0&&total>0)return total;
  }catch{
    // An unknown page setup cannot supply absolute widths for a previously unmeasured row.
  }
}

function existingRows(score:model.Score,view:WidthView,entries:Archive,widths:readonly BarWidth[]) {
  const source=sourceViews.get(entries);
  if(!source||source.layout!==layoutOf(score))return;
  const id=source.ids[view.index],path=viewPath(id);
  const original=readMeasures(entries[path],view.name);
  if(!original)return;
  const pending=new Set(widths.map(({bar})=>bar)),rows:{start:number;measures:ViewMeasure[];total:number}[]=[];
  let pageWidth:number|undefined;
  for(const {start,length} of fixedRows(view.layout,score.masterBars.length)){
    const bars=Array.from({length},(_,index)=>start+index);
    if(!bars.some(bar=>pending.has(bar)))continue;
    const measures=bars.map(bar=>original.get(bar));
    if(length===1||!measures.every((measure):measure is ViewMeasure=>!!measure))return;
    const measured=measures.filter(measure=>!!measure.span);
    if(measured.length&&measured.length!==length)return;
    const total=measured.length?measured.reduce((sum,{span})=>sum+span!.getFloat32(0,true),0):pageWidth??=pageContentWidth(entries,id);
    if(total===undefined)return;
    rows.push({start,measures,total});
    for(const bar of bars)pending.delete(bar);
  }
  if(!pending.size)return {path,rows,references:viewReferences(source.ids)};
}

function restoreMeasuredRows(layout:RowLayout,bars:{displayScale:number}[],measures:Map<number,ViewMeasure>):boolean {
  let restored=false;
  for(const {start,length} of fixedRows(layout,bars.length)){
    const group=bars.slice(start,start+length);
    const measured=group.map((_,index)=>measures.get(start+index)?.span?.getFloat32(0,true)??0);
    if(measured.some(width=>width<=0))continue;
    const average=measured.reduce((sum,width)=>sum+width,0)/group.length;
    group.forEach((bar,index)=>{bar.displayScale=measured[index]/average;});
    restored=true;
  }
  return restored;
}

/** Native widths are absolute lengths. Use their proportions within each complete fixed row. */
export function readGpViewWidths(score:model.Score,entries:Archive,xml:string):void {
  const configuration=entries['Content/PartConfiguration'],tracks=score.tracks.length;
  if(!configuration||configuration.length<9+tracks*7)return;
  const parts=new DataView(configuration.buffer,configuration.byteOffset,configuration.byteLength);
  if(parts.getInt32(0)!==tracks+1||parts.getInt32(5)!==tracks)return;
  if(!xml.includes('<ScoreViews'))return;
  const ids=gpifScoreViewIds(xml);
  if(ids.length!==tracks+1||ids.some(id=>!entries[viewPath(id)]))return;
  const shared=tracks>1?readMeasures(entries[viewPath(ids[0])],fullScoreName):undefined;
  let restored=shared?restoreMeasuredRows(score,score.masterBars,shared):false,recognized=!!shared?.size;
  for(const [index,track]of score.tracks.entries()){
    if(parts.getInt32(10+tracks+index*6)!==1||track.staves.length!==1)continue;
    const bytes=entries[viewPath(ids[index+1])];
    const measures=readMeasures(bytes,track.name);
    if(!measures?.size)continue;
    recognized=true;
    if(restoreMeasuredRows(track,track.staves[0].bars,measures))restored=true;
  }
  if(recognized)sourceViews.set(entries,{ids,layout:layoutOf(score),restored});
}
