import { model,Settings } from '@coderline/alphatab';
import { standardPercussionCatalog } from '../editor/percussion-catalog';

/** What an import found, shown before the score is opened. */
export interface AsciiTabSummary {title:string;strings:number;tuning:number[];measures:number;ignored:number;notes:string[]}
export interface AsciiTabImport {score:model.Score;summary:AsciiTabSummary}

const TEXT_LIMIT=256*1024,MEASURE_LIMIT=2000,FRET_LIMIT=30,NAME_BYTES=190;
const pitchClasses:Record<string,number>={c:0,d:2,e:4,f:5,g:7,a:9,b:11};
/** Lowest string of the usual tuning for each string count, used to place named tunings in the right octave. */
const lowestString:Record<number,number>={4:28,5:23,6:40,7:35,8:30};
const standardTunings:Record<number,number[]>={4:[43,38,33,28],5:[43,38,33,28,23],6:[64,59,55,50,45,40],7:[64,59,55,50,45,40,35],8:[64,59,55,50,45,40,35,30]};
export const isStandardTabTuning=(tuning:number[])=>standardTunings[tuning.length]?.every((pitch,i)=>pitch===tuning[i])??false;
const durations=[1,2,4,8,16,32];
const settings=new Settings();
/** Characters that belong in tab: dashes, frets, bar lines, technique signs and letters, and spacing. */
const tabCharacters=/[-\d|hpbrxX/\\~()<>:. *sStTvV^=,]/;
/** What may follow the last bar line and still be tab rather than a note to the reader. */
const tailCharacters=/^[-\d|hpbrxX/\\~()<>:.]*$/;
/** A remark after the tab, such as "x2", "3x" or "(let ring)"; bounded so long lines are checked in linear time. */
const remark=/\s{1,8}(?:[xX×]\s?\d{1,3}|\d{1,3}\s?[xX×]|\(?[A-Za-z][A-Za-z .,'!]{0,40}\)?)$/;

const fail=(message:string):never=>{throw new Error(message);};
const drumRow=/^\s*(Cr|Rd|HH|Tm|Sn|Bd)\s*\|([-\d|: ]+)$/i;
const partHeading=/^(.+) \[(drum tab Cr Rd HH Tm Sn Bd|[A-Ga-g][#b]?(?: [A-Ga-g][#b]?){3,7}|[A-G][#b]?-?\d(?: [A-G][#b]?-?\d){0,11})\](?: capo (\d+))?/;
const drumIds=new Set(standardPercussionCatalog.map(entry=>entry.id));

interface TabLine {name:string|null;body:string;dashes:number}
interface Note {string:number;fret:number;start:number;end:number;hammer?:boolean;slideOut?:boolean;slideIn?:'below'|'above';bend?:number;release?:boolean;vibrato?:boolean;dead?:boolean;ghost?:boolean;harmonic?:boolean}
type TabEvent=Note|{string:number;articulation:number;start:number;end:number};
type TabMeasure={width:number;notes:TabEvent[]};

/**
 * A tab line is an optional string name, a bar line, then mostly tab characters. Text after the
 * last bar line, such as "x2" or "Repeat 3 times", is a note to the reader unless it continues the tab.
 */
function tabLine(line:string):TabLine|null {
  // Trimmed first: two runs of optional spaces around an optional name would take quadratic time.
  const match=/^([A-Ga-g][#b]?(?:-?\d)?)?\s*\|(.*)$/.exec(line.trim());if(!match)return null;
  let body=match[2].replace(remark,'');const last=body.lastIndexOf('|');
  if(last>=0){const tail=body.slice(last+1).trim();if(!tailCharacters.test(tail)||!tail.includes('-'))body=body.slice(0,last+1);}
  const marks=[...body].filter(char=>char!==' '),tab=marks.filter(char=>tabCharacters.test(char)).length;
  if(!marks.length||!/[-\d]/.test(body)||tab<marks.length*0.8)return null;
  return {name:match[1]??null,body,dashes:body.match(/-/g)?.length??0};
}

/** An implicit clipboard import requires a block of tab lines with a written note. */
export function hasAsciiTab(text:string):boolean {
  if(text.length>TEXT_LIMIT)return false;
  let lines=0,dashes=false,sounds=false,drumLines=0,hit=false;
  for(const line of text.split(/\r?\n/)){
    if(drumRow.test(line)){
      drumLines++;hit||=/\d/.test(line);
      if(drumLines===6&&hit)return true;
    }else{drumLines=0;hit=false;}
    const tab=tabLine(line);
    if(!tab){lines=0;dashes=false;sounds=false;continue;}
    lines++;dashes||=tab.dashes>=4;sounds||=/[\dxX]/.test(tab.body);
    if(lines>=4&&dashes&&sounds)return true;
  }
  return false;
}

const pitchClass=(name:string)=>(pitchClasses[name[0].toLowerCase()]+(name[1]==='#'?1:name[1]==='b'?11:0))%12;
const hasOctave=(line:TabLine)=>/\d$/.test(line.name??'');
const openPitch=(line:TabLine)=>pitchClass(line.name!)+12*(1+Number(/-?\d$/.exec(line.name!)![0]));

/** Octaves of neighbouring strings run one way and lie at most an octave apart; string numbers such as e1 B2 G3 do not. */
function plausibleOctaves(lines:TabLine[]):boolean {
  const steps=lines.slice(1).map((line,index)=>openPitch(line)-openPitch(lines[index]));
  return steps.every(step=>step>0&&step<=12)||steps.every(step=>step<0&&step>=-12);
}

/**
 * True when names run from the lowest string at the top. E A D G B e says so by its case; when the case
 * does not, the order in which neighbouring strings rise by thirds and fourths wins.
 */
function lowFirst(lines:TabLine[]):boolean {
  if(lines.some(line=>!line.name))return false;
  if(lines.every(hasOctave))return openPitch(lines[0])<openPitch(lines.at(-1)!);
  const upper=(line:TabLine)=>/^[A-G]/.test(line.name!);
  if(upper(lines[0])!==upper(lines.at(-1)!))return upper(lines[0]);
  const classes=lines.map(line=>pitchClass(line.name!));
  const rising=(list:number[])=>list.slice(1).filter((value,index)=>[4,5].includes((value-list[index]+12)%12)).length;
  return rising(classes)>rising([...classes].reverse());
}

/** `headed`: TabPlayer writes its rows from the highest string down, even for a banjo's short fifth string. */
function tuningFor(lines:TabLine[],headed:boolean):number[] {
  if(lines.some(line=>!line.name))return standardTunings[lines.length];
  const ordered=!headed&&lowFirst(lines)?lines:[...lines].reverse();
  if(lines.every(hasOctave)){
    const tuning=ordered.map(openPitch).reverse();
    if(tuning.some(pitch=>pitch<0||pitch>127))fail('That tuning is outside the MIDI pitch range.');
    return tuning;
  }
  const classes=ordered.map(line=>pitchClass(line.name!));
  // The lowest string takes the highest pitch at most a whole step above the usual one, so lowered
  // tunings such as A standard stay low; each higher string is the next pitch up with its name.
  const limit=lowestString[lines.length]+2,first=limit-((limit-classes[0])%12+12)%12;
  const pitches=[first];for(const pitchClass of classes.slice(1)){const previous=pitches.at(-1)!;pitches.push(previous+(((pitchClass-previous%12)+12)%12||12));}
  if(pitches.at(-1)!>127)fail('That tuning goes above the highest MIDI pitch.');
  return pitches.reverse();
}

/** Reads the notes of one string in one measure; columns are relative to the measure. */
function readNotes(text:string,string:number,ignored:{count:number}):Note[] {
  const notes:Note[]=[];let index=0,lastEnd=-2;
  const number=(at:number)=>{const digits=/^\d{1,2}/.exec(text.slice(at,at+2))?.[0]??'';const value=Number(digits);return digits.length===2&&value>FRET_LIMIT?{value:Number(digits[0]),length:1}:{value,length:digits.length};};
  // A bend or release target may be written in brackets, as in 7b(9)r(7).
  const target=(at:number)=>{if(text[at]==='('){const inner=number(at+1);if(inner.length&&text[at+1+inner.length]===')')return {value:inner.value,length:inner.length+2};}return number(at);};
  while(index<text.length){
    const char=text[index];
    if(char==='-'||char===' '||char===':'||char==='|'||char==='.'||char==='*'){index++;continue;}
    let note:Note|null=null;
    if(/\d/.test(char)){const {value,length}=number(index);note={string,fret:value,start:index,end:index+length-1};index+=length;}
    else if(char==='x'||char==='X'){note={string,fret:0,start:index,end:index,dead:true};index++;}
    else if((char==='('||char==='<')&&/\d/.test(text[index+1]??'')){
      const {value,length}=number(index+1),close=char==='('?')':'>';
      if(text[index+1+length]===close){note={string,fret:value,start:index,end:index+1+length,...(char==='('?{ghost:true}:{harmonic:true})};index+=length+2;}
    }else if((char==='/'||char==='\\')&&/\d/.test(text[index+1]??'')&&lastEnd!==index-1){
      // A slide sign with no note before it slides into the next note.
      const {value,length}=number(index+1);note={string,fret:value,start:index+1,end:index+length,slideIn:char==='/'?'below':'above'};index+=length+1;
    }
    if(!note){ignored.count++;index++;continue;}
    // Signs written after a note describe that note, or link it to the next one.
    if(text[index]==='b'||text[index]==='^'){
      index++;const aim=target(index);index+=aim.length;
      // A bend aims above the fret; a lower target is not a bend this import can write.
      if(!aim.length)note.bend=4;else if(aim.value>note.fret)note.bend=(aim.value-note.fret)*2;else ignored.count++;
      if(text[index]==='r'){index++;index+=target(index).length;if(note.bend)note.release=true;else ignored.count++;}
    }
    if(text[index]==='~'){note.vibrato=true;while(text[index]==='~')index++;}
    const link=text[index];
    if((link==='h'||link==='p')&&/\d/.test(text[index+1]??'')){note.hammer=true;index++;}
    else if((link==='/'||link==='\\')&&/\d/.test(text[index+1]??'')){note.slideOut=true;index++;}
    lastEnd=note.end;notes.push(note);
  }
  return notes;
}

function readHits(text:string,row:number):TabEvent[] {
  return [...text.matchAll(/\d+/g)].map(match=>{
    const id=Number(match[0]);
    if(!drumIds.has(id))fail(`Unknown drum articulation ${match[0]}.`);
    return {string:row,articulation:id,start:match.index,end:match.index+match[0].length-1};
  });
}

/** Groups notes that overlap in columns into beats; a string sounds once per beat. */
function clusters(notes:TabEvent[]):{start:number;notes:TabEvent[]}[] {
  const result:{start:number;end:number;notes:TabEvent[]}[]=[];
  for(const note of [...notes].sort((a,b)=>a.start-b.start||a.string-b.string)){
    const last=result.at(-1);
    if(last&&note.start<=last.end&&!last.notes.some(other=>other.string===note.string)){last.notes.push(note);last.end=Math.max(last.end,note.end);}
    else result.push({start:note.start,end:note.end,notes:[note]});
  }
  return result;
}

/**
 * Turns column spacing into rhythm. The step is the widest column count that every gap between beats is close
 * to a whole multiple of. A lead-in of up to one step is padding; a longer one is a rest. The grid is the note
 * value whose bar length is nearest the bar's width in steps while holding every beat. Padding after the last
 * beat of up to one and a half steps makes it one step long; longer padding lets it ring, at most to the bar's
 * end. A lone note in the first half of a bar fills the bar. Returns onset and end slots on a grid of 1/grid
 * whole notes, and the bar length in slots.
 */
function rhythm(starts:number[],width:number,numerator:number,denominator:number):{slots:number[];end:number;total:number;grid:number} {
  const last=starts.at(-1)!,trailing=width-last,gaps=starts.slice(1).map((start,index)=>start-starts[index]);
  const lone=gaps.length===0&&starts[0]*2<width;
  const fits=(step:number)=>gaps.every(gap=>Math.round(gap/step)>=1&&Math.abs(gap/step-Math.round(gap/step))<=0.25);
  let step=1;
  if(!gaps.length)step=Math.max(1,trailing);
  else for(let candidate=Math.min(...gaps);candidate>1;candidate--)if(fits(candidate)){step=candidate;break;}
  const origin=lone||(gaps.length&&starts[0]<=step)?starts[0]:0;
  const positions=starts.map(point=>Math.round((point-origin)/step));
  for(let index=1;index<positions.length;index++)positions[index]=Math.max(positions[index],positions[index-1]+1);
  const need=positions.at(-1)!+1,span=Math.max(need,Math.round((width-origin)/step));
  const choice=durations.filter(value=>Number.isInteger(numerator*value/denominator)).map(grid=>({grid,total:numerator*grid/denominator}))
    .filter(option=>option.total>=need).sort((a,b)=>Math.abs(a.total-span)-Math.abs(b.total-span)||a.total-b.total)[0];
  if(!choice)return fail('A measure has more beats than fit as 32nd notes. Space the notes out or split the measure.');
  const end=lone?choice.total:trailing<=step*1.5?need:Math.min(choice.total,span);
  return {slots:positions,end,total:choice.total,grid:choice.grid};
}

/** Splits a span of grid slots into the longest written values, dotted where that fits. */
function values(slots:number,grid:number):{duration:number;dots:number}[] {
  const result:{duration:number;dots:number}[]=[];
  while(slots>0){
    const choice=durations.flatMap(duration=>[{duration,dots:1},{duration,dots:0}]).map(value=>({...value,size:grid/value.duration*(value.dots?1.5:1)}))
      .filter(value=>Number.isInteger(value.size)&&value.size<=slots).sort((a,b)=>b.size-a.size)[0];
    result.push({duration:choice.duration,dots:choice.dots});slots-=choice.size;
  }
  return result;
}

function header(lines:string[],name:string):string|undefined {
  const pattern=new RegExp(`^\\s*${name}\\s*[:=]([\\s\\S]*)$`,'i');
  for(const line of lines){const value=pattern.exec(line)?.[1].trim();if(value&&!/[\r\u2028\u2029]/.test(value))return value;}
  return undefined;
}

/**
 * Collects runs of tab lines; runs that cannot be a string block, such as a chord chart line, are skipped.
 * When most lines of a run are named strings, unnamed lines at its edges, such as a PM or chord line, are dropped.
 */
function readBlocks(lines:string[],drums:boolean,headed:boolean):{blocks:TabLine[][];skipped:number;unnamed:number} {
  const runs:TabLine[][]=[];let current:TabLine[]=[],unnamed=0;
  const finish=()=>{
    // Under a TabPlayer heading a digit is an octave. Elsewhere it may be a string number, or a chord such as G7 beside the block.
    if(!drums&&!headed){
      if(!current.every(hasOctave)){
        let start=0,end=current.length;while(start<end&&hasOctave(current[start]))start++;while(end>start&&hasOctave(current[end-1]))end--;
        current=current.slice(start,end);
      }else if(!plausibleOctaves(current))current=current.map(line=>({...line,name:line.name!.replace(/-?\d$/,'')}));
      if(!current.length)return;
    }
    if(current.filter(line=>line.name).length*2>current.length){
      let start=0,end=current.length;while(!current[start].name)start++;while(!current[end-1].name)end--;
      unnamed+=current.length-(end-start);current=current.slice(start,end);
    }
    runs.push(current);current=[];
  };
  for(const line of lines){
    const row=drums&&drumRow.exec(line);
    const tab=row?{name:row[1],body:row[2].trimEnd(),dashes:0}:drums?null:tabLine(line);
    if(tab)current.push(tab);else if(current.length)finish();
  }
  if(current.length)finish();
  if(drums){
    if(!runs.length)fail('No drum tab lines were found.');
    for(const run of runs){
      const labels=new Set(run.map(row=>row.name!.toLowerCase()));
      if(labels.size!==6||run.length!==6)fail('Each drum tab block needs one Cr, Rd, HH, Tm, Sn and Bd line.');
    }
    return {blocks:runs,skipped:0,unnamed:0};
  }
  // A block needs at least one line that is clearly tab; the others may be dense licks with few dashes.
  const candidates=runs.filter(run=>run.some(line=>line.dashes>=4));
  if(!candidates.length)fail('No tab lines were found. Paste one line per string, such as e|--0--3--|.');
  const blocks=candidates.filter(run=>(run.length>=4&&run.length<=8)||(run.length<=12&&run.every(hasOctave)));
  if(!blocks.length)fail('Each tab block needs 4 to 8 string lines.');
  if(blocks.some(run=>run.length!==blocks[0].length))fail('Every tab block must have the same number of strings.');
  return {blocks,skipped:runs.length-blocks.length,unnamed};
}

/**
 * Splits each line of a block into measures at its own bar lines, so a line one column longer does not shift
 * the others. When the lines disagree on the number of bars, all are split at the columns of the most common count.
 */
function measureParts(block:TabLine[]):{segments:string[][];byColumn:boolean} {
  const own=block.map(line=>line.body.split('|'));
  const bars=own.map(parts=>parts.length-(parts.at(-1)!.trim()?0:1));
  if(bars.every(count=>count===bars[0]))return {segments:own,byColumn:false};
  const tally=new Map<number,number>();for(const count of bars)tally.set(count,(tally.get(count)??0)+1);
  const common=[...tally].sort((a,b)=>b[1]-a[1]||b[0]-a[0])[0][0],reference=block[bars.indexOf(common)].body;
  const columns=[...reference].flatMap((char,index)=>char==='|'?[index]:[]);
  return {segments:block.map(line=>[...columns,line.body.length].map((column,index)=>line.body.slice(index?columns[index-1]+1:0,column))),byColumn:true};
}

/**
 * Finds the headings TabPlayer writes once per exported part. Tabs from elsewhere put chords or section names in
 * brackets too, so a heading counts only when it names the strings of the block below it and no tab precedes the first one.
 */
function partHeadings(lines:string[]) {
  const named=(line:string)=>drumRow.exec(line)?.[1]??tabLine(line)?.name??null;
  const firstRow=lines.findIndex(line=>named(line)!==null);
  const parts=lines.flatMap((line,index)=>{
    const match=partHeading.exec(line);if(!match)return [];
    const drums=match[2].startsWith('drum tab'),labels=drums?match[2].split(' ').slice(2):match[2].split(' ').reverse();
    let row=index+1;while(row<lines.length&&named(lines[row])===null&&!partHeading.test(lines[row]))row++;
    if(!labels.every((label,offset)=>named(lines[row+offset]??'')===label))return [];
    const capo=Number(match[3]??0);if(capo>FRET_LIMIT)fail('That capo is outside the fretboard.');
    return [{index,name:match[1],drums,capo}];
  });
  return parts.length&&parts[0].index<firstRow?parts:[];
}

/** Converts ASCII tablature into an editable score: pitches from string names or drum IDs, rhythm from column spacing. */
export function parseAsciiTab(text:string,fallbackTitle=''):AsciiTabImport {
  if(text.length>TEXT_LIMIT)fail('ASCII tab text is limited to 256 KB.');
  const lines=text.split(/\r?\n/);
  let parts=partHeadings(lines);
  // Without headings, a tab with a string block is read as that block, whatever drum lines stand beside it.
  let run=0;const strings=lines.some(line=>(run=tabLine(line)?run+1:0)>=4);
  const drums=parts.length?parts.some(part=>part.drums):!strings&&lines.some(line=>drumRow.test(line));
  if(!parts.length)parts.push({index:-1,name:'',drums,capo:0});
  const title=header(lines,'title')??fallbackTitle,artist=header(lines,'artist')??'';
  const score=new model.Score();score.title=title;score.artist=artist;
  const notes:string[]=[],ignored={count:0};
  const timeLines=lines.flatMap(line=>/^\s*time\s*[:=](.*)$/i.exec(line)?.[1]??[]);
  const listed=(line:string)=>line.includes('|')&&line.split('|').every(meter=>/^\s*\d{1,2}\s*\/\s*\d{1,2}\s*$/.test(meter));
  const meterList=timeLines.some(listed);
  const meters=timeLines.flatMap(line=>listed(line)?line.split('|'):[line]).map(meter=>meter.trim());
  if(!meters.length)meters.push(header(lines,'time')??'4/4');
  const readTime=(text:string)=>{
    const time=/^(\d{1,2})\s*\/\s*(\d{1,2})(?!\d)/.exec(text);
    const numerator=Number(time?.[1]),denominator=Number(time?.[2]);
    if(numerator>=1&&numerator<=32&&durations.includes(denominator))return {numerator,denominator};
    return null;
  };
  let times=meters.map(readTime);
  if(!meterList&&!times[0])notes.push(`the time "${meters[0]}" was not understood, so 4/4 is used`);
  const tempoText=header(lines,'tempo'),tempoMatch=/^\d+(\.\d+)?/.exec(tempoText??'120');let tempo=Number(tempoMatch?.[0]);
  if(!tempoMatch||tempo<1||tempo>999){tempo=120;notes.push(`the tempo "${tempoText}" was not understood, so 120 BPM is used`);}
  let read=parts.map((part,index)=>readPart(lines.slice(part.index+1,parts[index+1]?.index),part.drums,part.index>=0));
  if(read.some(part=>part.measures.length!==read[0].measures.length)){
    // TabPlayer writes parts of one length. Otherwise the headings mark sections of one tab, unless their strings differ.
    const same=parts.every((part,index)=>!part.drums&&part.capo===parts[0].capo&&read[index].tuning.join()===read[0].tuning.join());
    if(!same)fail('All tab parts need the same number of measures.');
    parts=[{...parts[0],index:-1,name:''}];read=[readPart(lines,false,true)];
    read[0].notes.push('the parts have different lengths, so they were joined into one track');
  }
  for(const [index,part] of parts.entries()){
    const {measures,tuning}=read[index];notes.push(...read[index].notes);ignored.count+=read[index].ignored.count;
    if(!index){
      if(meterList&&times.includes(null))fail('Invalid time signature in tab.');
      if(times.length>1&&(times.length!==measures.length||times.includes(null))){
        if(meterList)fail('Give one time signature per measure or one for the entire tab.');
        // Separate Time lines that do not cover every measure come from a pasted tab, not from TabPlayer.
        if(new Set(meters).size>1)notes.push('only the first of several time signatures is used');
        times=[times[0]];
      }
      for(let bar=0;bar<measures.length;bar++){
        const {numerator,denominator}=times[bar]??times[0]??{numerator:4,denominator:4};
        const master=new model.MasterBar();master.timeSignatureNumerator=numerator;master.timeSignatureDenominator=denominator;
        if(!bar)master.tempoAutomations=[model.Automation.buildTempoAutomation(false,0,tempo,2)];
        score.addMasterBar(master);
      }
    }
    addPart(score,part.name,tuning,measures,part.capo);
  }
  score.finish(settings);
  const tuning=score.tracks[0].staves[0].tuning;
  if(parts.length>1)notes.push(`imported ${parts.length} tracks${drums?' including percussion':''}`);
  return {score,summary:{title,strings:tuning.length,tuning,measures:score.masterBars.length,ignored:ignored.count,notes}};
}

function readPart(lines:string[],drums:boolean,headed:boolean) {
  const notes:string[]=[],ignored={count:0},{blocks,skipped,unnamed}=readBlocks(lines,drums,headed);
  if(skipped)notes.push(`${skipped} ${skipped===1?'line group that is not a string block was':'line groups that are not string blocks were'} skipped`);
  if(unnamed)notes.push(`${unnamed} unnamed ${unnamed===1?'line beside the named strings was':'lines beside the named strings were'} skipped`);
  const strings=drums?0:blocks[0].length,tuning=drums?[]:tuningFor(blocks[0],headed);
  const measures:TabMeasure[]=[];let byColumn=false;
  for(const block of blocks){
    const parts=measureParts(block),segments=parts.segments;byColumn||=parts.byColumn;
    const count=Math.max(...segments.map(line=>line.length)),reversed=!drums&&!headed&&lowFirst(block);
    for(let index=0;index<count;index++){
      const parts=segments.map(line=>drums?(line[index]??'').replace(/^:|:$/g,''):line[index]??'');
      // Doubled bar lines and the space before the first bar line hold nothing.
      if(parts.every(part=>!part.trim()))continue;
      const found=parts.flatMap((part,line)=>drums?readHits(part,line):readNotes(part,reversed?line+1:strings-line,ignored));
      if(!drums&&index===count-1&&!found.length)continue;
      measures.push({width:Math.max(...parts.map(part=>part.length)),notes:found});
    }
  }
  if(byColumn)notes.push('some lines have a different number of bar lines, so their notes were placed by column');
  if(!measures.length)fail('No measures were found between the bar lines.');
  if(measures.length>MEASURE_LIMIT)fail(`ASCII tab import is limited to ${MEASURE_LIMIT} measures.`);
  return {measures,tuning,notes,ignored};
}

function addPart(score:model.Score,name:string,tuning:number[],measures:TabMeasure[],capo:number) {
  const track=new model.Track(),drums=!tuning.length,bass=tuning.length>=4&&tuning.length<=6&&tuning[0]<55;
  track.name=name||(drums?'Drums':bass?'Bass':'Guitar');track.shortName=track.name.slice(0,12);
  const channel=(offset:number)=>{const index=(score.tracks.length*2+offset)%15;return index>=9?index+1:index;};
  track.playbackInfo.program=drums?0:bass?33:25;track.playbackInfo.primaryChannel=drums?9:channel(0);track.playbackInfo.secondaryChannel=drums?9:channel(1);
  const staff=new model.Staff();staff.isPercussion=drums;staff.capo=capo;staff.stringTuning.tunings=[...tuning];staff.showTablature=!drums;staff.showStandardNotation=true;track.addStaff(staff);score.addTrack(track);
  for(const [index,measure] of measures.entries()){
    const {timeSignatureNumerator:numerator,timeSignatureDenominator:denominator}=score.masterBars[index];
    const bar=new model.Bar();bar.clef=drums?model.Clef.Neutral:tuning[0]<55?model.Clef.F4:model.Clef.G2;const voice=new model.Voice();bar.addVoice(voice);staff.addBar(bar);
    const add=(value:{duration:number;dots:number},notes:TabEvent[])=>{
      const beat=new model.Beat();beat.duration=value.duration as model.Duration;beat.dots=value.dots;
      for(const source of notes)beat.addNote('articulation' in source?Object.assign(new model.Note(),{percussionArticulation:source.articulation}):note(source));
      voice.addBeat(beat);
    };
    const beats=clusters(measure.notes);
    // An empty measure holds one rest per beat of the time signature.
    if(!beats.length){for(let rest=0;rest<numerator;rest++)add({duration:denominator,dots:0},[]);continue;}
    const starts=beats.map(beat=>beat.start);
    // Exported drums have one padding column followed by four columns per slot.
    // Older files use variable spacing and follow the regular rhythm inference.
    const total=(measure.width-1)/4,grid=total*denominator/numerator;
    const plan=drums&&Number.isInteger(total)&&durations.includes(grid)&&starts.every(start=>start%4===1)
      ?{slots:starts.map(start=>(start-1)/4),end:total,total,grid}
      :rhythm(starts,measure.width,numerator,denominator);
    if(plan.slots[0]>0)values(plan.slots[0],plan.grid).forEach(value=>add(value,[]));
    beats.forEach((beat,position)=>{
      const [sounding,...rest]=values((plan.slots[position+1]??plan.end)-plan.slots[position],plan.grid);
      add(sounding,beat.notes);rest.forEach(value=>add(value,[]));
    });
    values(plan.total-plan.end,plan.grid).forEach(value=>add(value,[]));
  }
}

function note(source:Note):model.Note {
  const value=new model.Note();value.string=source.string;value.fret=source.fret;
  if(source.dead)value.isDead=true;
  if(source.ghost)value.isGhost=true;
  if(source.harmonic){value.harmonicType=model.HarmonicType.Natural;value.harmonicValue=source.fret;}
  if(source.hammer)value.isHammerPullOrigin=true;
  if(source.slideOut)value.slideOutType=model.SlideOutType.Legato;
  if(source.slideIn)value.slideInType=source.slideIn==='below'?model.SlideInType.IntoFromBelow:model.SlideInType.IntoFromAbove;
  if(source.vibrato)value.vibrato=model.VibratoType.Slight;
  if(source.bend){
    // GP files keep at most four bend points, so a release uses exactly four.
    const points=source.release?[[0,0],[20,source.bend],[40,source.bend],[60,0]]:[[0,0],[15,source.bend],[60,source.bend]];
    for(const [offset,amount] of points)value.addBendPoint(new model.BendPoint(offset,amount));
  }
  return value;
}

/** The score file name for an import: the text file's name with a .gp extension, short enough for the native limit. */
export function asciiTabFileName(source:string):string {
  let base=source.replace(/\.[^.\\/]*$/,'').replace(/[\\/:*?"<>|\p{Cc}]+/gu,' ').trim();
  const encoder=new TextEncoder();
  while(encoder.encode(base).length>NAME_BYTES)base=[...base].slice(0,-1).join('').trimEnd();
  return `${base||'Imported tab'}.gp`;
}
