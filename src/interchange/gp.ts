import { exporter, importer, model, Settings } from '@coderline/alphatab';
import { strToU8,unzipSync,zipSync } from 'fflate';
import { assertArchiveAccepted } from './archive-gate';
import { placeGpSoundChanges,trackMixAutomations } from './automation';
import { writePercussionReferences } from './percussion';
import { patchGpifNoteArticulations,projectGpifTracks } from './xml';
import { copyGpTransposingSpellings,gpifConcertPitch,preparePitchedGpScore,readGpTransposingSpellings,repairGpifTransposingPitches,restoreGpifNotationPitches } from './pitched';
import { copyLyricsSources,getLyricsSource } from '../editor/lyrics-source';
import { rhythmTicks,writtenTremoloPulse } from '../editor/common';
import { fixedTremoloInterval,setFixedTremoloInterval } from '../editor/fixed-tremolo';
import { readGpifLyrics,writeGpifLyrics } from './lyrics';
import { writeGpifNotation } from './notation';
import { readGpifHarmony,writeGpifHarmony } from './harmony';
import { readGpifScaleDiagrams,writeGpifScaleDiagrams } from './scale-diagram';
import { copyGpAuthoredWidths,gpAuthoredWidthsUnsupported,gpViewWidthReferences,planGpAuthoredViews,readGpViewWidths } from './gp-view-widths';
import { planGpBarlines } from './gp-barlines';
import { gpifCurvesProperty,gpifPlacement,hasGpifCurves,readGpifCurves,restoreGpBendHolds,restoreNativeClipboardCurves,writeGpifCurves } from './curves';
import { withPlainTrills } from '../editor/partial-capo';
import { withPlainDrone } from '../editor/banjo-drone';
import { hasPartialCapo,readGpifPartialCapo,writeGpifPartialCapo } from './partial-capo';
import { readGpifTempoUnits,writeGpifTempoUnits } from './tempo-unit';
import { scoreUsesTempoUnits } from '../editor/tempo-unit';
import { copyHarmonySources } from '../harmony/chord-source';
import { copyScaleDiagrams,listScaleDiagrams } from '../harmony/scale-diagram';
import { scoreFromJson } from '../model-clone';
import { captureNoteLinks,restoreNoteLinks } from '../editor/links';
import { copyTimeSignatureSources } from '../editor/time-signature-source';
import { readStylesheetTimeSignatures,writeStylesheetTimeSignatures } from './stylesheet';
import { prepareMusicXmlLoaderBytes } from './musicxml-tempo-offsets';
import { applyMusicXmlNaturalHarmonics } from './musicxml-natural-harmonics';
import { applyMusicXmlHammerPulls } from './musicxml-hammer-pulls';
import { applyMusicXmlDirectionMix } from './musicxml-direction-mix';
import { applyMusicXmlAlternateStaves } from './musicxml-alternate-staves';
import { applyMusicXmlTiedBends } from './musicxml-tied-bends';
import { applyMusicXmlLyricSyllables } from './musicxml-lyric-syllables';
import { applyMusicXmlTempoWords } from './musicxml-tempo-words';
import { applyMusicXmlTimeSymbols,copyMusicXmlTimeCarry } from './musicxml-time-symbols';
import type { ClipboardGpSounds } from '../editor/clipboard-types';

const gpifPath='Content/score.gpif';
const trillSpeedProperty='688062467';
const gpTrillRates=new Map<model.Duration,number>([[model.Duration.Eighth,240],[model.Duration.Sixteenth,120],[model.Duration.ThirtySecond,60]]);
/** Guitar Pro stores these pulses at 480 PPQ, half the editor's resolution. */
export function gpTrillPulseTicks(speed:model.Duration):number {
  return 2*(gpTrillRates.get(speed)??0);
}
// GPIF stores the fixed interval as a fraction of a quarter note.
function gpTremoloRate(ticks:number):string {
  let divisor=960,remainder=ticks;
  while(remainder){[divisor,remainder]=[remainder,divisor%remainder];}
  return `${ticks/divisor}/${960/divisor}`;
}
const sourceEntries=new WeakMap<model.Score,Record<string,Uint8Array>>();
const gpSoundSources=new WeakMap<model.Track,{gpif:Uint8Array;id:string}>();
const gpSoundTrackNodes=new WeakMap<Uint8Array,Map<string|null,Element>>();
const gpPastedSounds=new WeakMap<model.Track,readonly GpSoundDefinition[]>();
const gpSoundPositionsInQuarters=new WeakMap<model.Score,boolean>();
function unzip(bytes:Uint8Array,settings:Settings){
  assertArchiveAccepted(bytes,settings.importer.maxDecodingBufferSize);
  return unzipSync(bytes,{filter:entry=>{
    if(entry.originalSize>settings.importer.maxDecodingBufferSize||strToU8(entry.name).length>settings.importer.maxDecodingBufferSize)throw new Error('ZIP entry exceeds maxDecodingBufferSize.');
    return true;
  }});
}
function parseXml(xml:string){
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.querySelector('parsererror')||doc.documentElement.localName!=='GPIF')throw new Error('Invalid GPIF XML.');
  return doc;
}
function orderedTracks(doc:Document){
  const tracks=new Map([...doc.querySelectorAll('GPIF > Tracks > Track')].map(track=>[track.getAttribute('id'),track]));
  return (doc.querySelector('GPIF > MasterTrack > Tracks')?.textContent??'').trim().split(/\s+/).map(id=>tracks.get(id));
}
const text=(node:Element,name:string)=>node.querySelector(`:scope > ${name}`)?.textContent??'';

/** The empty voices that only carry a chord diagram, checked the way the export needs them: throws the message the export would refuse with. */
function harmonyCarriers(score:model.Score) {
  const carriers=score.tracks.flatMap((track,trackIndex)=>track.staves.flatMap((staff,staffIndex)=>staff.bars.flatMap((bar,barIndex)=>bar.voices.flatMap((voice,voiceIndex)=>voice.isEmpty&&voice.beats.some(beat=>beat.hasChord)?[{track:trackIndex,staff:staffIndex,bar:barIndex,voice:voiceIndex}]:[]))));
  for(const target of carriers){
    const voice=score.tracks[target.track].staves[target.staff].bars[target.bar].voices[target.voice],beat=voice.beats[0];
    if(voice.beats.length!==1||!beat.isEmpty||beat.notes.length||beat.duration!==model.Duration.Quarter||beat.dots!==0||beat.tupletNumerator>0||beat.tupletDenominator>0||beat.graceType!==model.GraceType.None||beat.overrideDisplayDuration!==undefined)throw new Error('GP export supports an annotated empty carrier only with one existing plain quarter rhythm.');
    const clock=voice.bar.masterBar.calculateDuration();if(!Number.isFinite(clock)||clock<960)throw new Error('The empty chord carrier would extend the existing measure clock in GP export.');
  }
  return carriers;
}
/** The message the export would throw for a chord carrier it cannot write, or null. Writes nothing. */
export function harmonyCarrierRefusal(score:model.Score):string|null {
  try{harmonyCarriers(score);return null;}catch(error){return error instanceof Error?error.message:String(error);}
}
function prepareHarmonyGpCarriers(score:model.Score,settings:Settings):model.Score {
  const carriers=harmonyCarriers(score);
  if(!carriers.length)return score;
  const copy=scoreFromJson(model.JsonConverter.scoreToJson(score),settings);restoreNoteLinks(copy,captureNoteLinks(score));copyGpInterchangeSource(score,copy);
  for(const target of carriers){
    const voice=copy.tracks[target.track].staves[target.staff].bars[target.bar].voices[target.voice],beat=voice.beats[0];
    // The public writer omits empty Voice references. GP therefore needs this
    // existing silent carrier represented as a rest on the detached export only.
    beat.isEmpty=false;voice.beats=[];voice.addBeat(beat);
  }
  if(copy.masterBars.some((bar,index)=>bar.calculateDuration()!==score.masterBars[index].calculateDuration()))throw new Error('The empty chord carrier would change the existing measure clock in GP export.');
  return copy;
}

/** `partialCapo` false leaves a partial capo the file holds unapplied, and a MusicXML time symbol uncarried, as projects logged before those features replay them. */
export function loadInterchangeScore(bytes:Uint8Array,settings:Settings,partialCapo=true,readExplicitTrillRates=true,readBendHolds=true,readPitchedNotes=true,readMusicXmlMarks=true):model.Score {
  // The patched MusicXML reader checks this for let-ring ties and section names (scripts/patch-alphatab.mjs).
  const options=settings.importer as Settings['importer']&{tabPlayerMusicXmlMarks?:boolean},before=options.tabPlayerMusicXmlMarks;
  options.tabPlayerMusicXmlMarks=readMusicXmlMarks;
  try {return loadScore(bytes,settings,partialCapo,readExplicitTrillRates,readBendHolds,readPitchedNotes);}
  finally {options.tabPlayerMusicXmlMarks=before;}
}
function loadScore(bytes:Uint8Array,settings:Settings,partialCapo:boolean,readExplicitTrillRates:boolean,readBendHolds:boolean,readPitchedNotes:boolean):model.Score {
  // Before the stock reader, which would otherwise inflate a refused archive first.
  assertArchiveAccepted(bytes,settings.importer.maxDecodingBufferSize);
  const entries=bytes[0]===0x50&&bytes[1]===0x4b?unzip(bytes,settings):undefined;
  const gpif=entries?.[gpifPath],xml=gpif?new TextDecoder(settings.importer.encoding).decode(gpif):'';
  let prepared:Uint8Array|undefined;
  if(readPitchedNotes&&xml.includes('-2147483648')&&/^utf-?8$/i.test(settings.importer.encoding)){
    const native=parseXml(xml);
    const staves=orderedTracks(native).flatMap(track=>[...(track?.querySelectorAll(':scope > Staves > Staff')??[])]);
    if(restoreGpifNotationPitches(native,staves)){
      const normalized=new XMLSerializer().serializeToString(native);
      prepared=zipSync({...entries,[gpifPath]:strToU8(normalized)},{level:0});
    }
  }
  const score=importer.ScoreLoader.loadScoreFromBytes(prepared??(gpif?bytes:prepareMusicXmlLoaderBytes(bytes,settings)),settings);
  const stockOrCarried=(value:model.Score)=>partialCapo?applyMusicXmlTimeSymbols(value,bytes,settings):value;
  const musicXml=()=>stockOrCarried(applyMusicXmlTempoWords(applyMusicXmlLyricSyllables(applyMusicXmlTiedBends(applyMusicXmlAlternateStaves(applyMusicXmlDirectionMix(applyMusicXmlHammerPulls(applyMusicXmlNaturalHarmonics(score,bytes,settings),bytes,settings),bytes,settings),bytes,settings),bytes,settings),bytes,settings),bytes,settings));
  if(!entries)return musicXml();
  // The stock GP reader takes any member named score.gpif, so such archives
  // never load from a MusicXML member.
  if(!entries[gpifPath])return Object.keys(entries).some(name=>name.split('/').pop()==='score.gpif')?score:musicXml();
  const projection=projectGpifTracks(xml),doc=parseXml(projection?.xml??xml);
  readGpifLyrics(score,doc);
  readGpifHarmony(score,doc);
  readGpifScaleDiagrams(score,doc);
  readGpViewWidths(score,entries,xml);
  readGpifPartialCapo(score,doc,partialCapo);
  // Gated with the partial capo: projects logged before units replay a file's tempo as quarter notes, as they did.
  if(partialCapo)readGpifTempoUnits(score,doc);
  const bendHolds=readBendHolds&&xml.includes('name="BendMiddleValue"'),trillRates=readExplicitTrillRates&&xml.includes(trillSpeedProperty);
  let fullDoc=projection?undefined:doc;
  if(bendHolds||trillRates){
    const full=fullDoc??=parseXml(xml);
    const staves=score.tracks.flatMap(track=>track.staves);
    if(bendHolds)restoreGpBendHolds(full,staves);
    if(trillRates)readGpTrillRates(full,gpifPlacement(full),staves,false);
  }
  if(xml.includes(gpifCurvesProperty))readGpifCurves(score,doc,xml);
  orderedTracks(doc).forEach((node,index)=>{
    const track=score.tracks[index];if(!node||!track)return;
    const id=node.getAttribute('id');
    if(id!==null)gpSoundSources.set(track,{gpif:entries[gpifPath],id});
    readGpSoundIdentities(node,track,true);
    const transpose=node.querySelector(':scope > Transpose');
    if(transpose) {
      const pitch=Number(text(transpose,'Octave'))*12+Number(text(transpose,'Chromatic'));
      if(Number.isFinite(pitch))for(const staff of track.staves)staff.displayTranspositionPitch=pitch;
    }
    const strip=node.querySelector(':scope > RSE > ChannelStrip');if(!strip)return;
    const parameters=text(strip,'Parameters').trim().split(/\s+/).map(Number);
    if(Number.isFinite(parameters[11]))track.playbackInfo.balance=parameters[11]*16;
    if(Number.isFinite(parameters[12]))track.playbackInfo.volume=parameters[12]*16;
    for(const item of strip.querySelectorAll(':scope > Automations > Automation')){
      const type=text(item,'Type');if(type!=='DSPParam_11'&&type!=='DSPParam_12')continue;
      const bar=Number(text(item,'Bar')),ratioPosition=Number(text(item,'Position')),value=Number(text(item,'Value'));
      if(!Number.isSafeInteger(bar)||bar<0||!Number.isFinite(ratioPosition)||ratioPosition<0||ratioPosition>1||!Number.isFinite(value)||value<0||value>1)throw new Error('Invalid GPIF channel-strip automation.');
      const owner=track.staves[0]?.bars[bar]?.voices[0]?.beats[0];if(!owner)throw new Error('GPIF automation refers to missing music.');
      owner.automations.push(Object.assign(new model.Automation(),{type:type==='DSPParam_11'?model.AutomationType.Balance:model.AutomationType.Volume,value:value*16,ratioPosition,isLinear:text(item,'Linear')==='true',isVisible:text(item,'Visible')!=='false',text:text(item,'Text')}));
    }
  });
  if(score.tracks.some(track=>track.staves.some(staff=>!staff.isPercussion&&staff.displayTranspositionPitch%12))){
    readGpTransposingSpellings(score,fullDoc??parseXml(xml));
  }
  readStylesheetTimeSignatures(score,entries);
  gpSoundPositionsInQuarters.set(score,!xml.includes('<!-- Written by alphaTab '));
  sourceEntries.set(score,entries);return score;
}

/** Guitar Pro can save an unusable shared row length. Preserve it for export but wrap normally when rendering. */
export function gpSystemLayoutForDisplay(score:model.Score):number {
  const count=score.defaultSystemsLayout;
  const usable=count===-1||validGpSystemSize(count);
  return !usable&&sourceEntries.has(score)?-1:count;
}

const validGpSystemSize=(count:number)=>Number.isInteger(count)&&count>=1&&count<=65_535;

/** Normalize the detached clipboard snapshot, so recorded project edits keep their original input. */
export function placeGpClipboardSounds(source:model.Score,copy:model.Score):void {
  const positionsInQuarters=gpSoundPositionsInQuarters.get(source);
  if(positionsInQuarters!==undefined)placeGpSoundChanges(copy,positionsInQuarters);
}

/** Read fixed effect speeds and native curve precision on the temporary capture. */
export function restoreGpClipboardEffects(score:model.Score,settings:Settings):void {
  const xml=new TextDecoder(settings.importer.encoding).decode(sourceEntries.get(score)?.[gpifPath]);
  const native=!xml.includes('<!-- Written by alphaTab ');
  const curves=native&&!xml.includes(gpifCurvesProperty)&&(xml.includes('<Whammy ')||xml.includes('name="Bended"'));
  if(!curves&&!xml.includes('<Trill>')&&!xml.includes('<Tremolo>'))return;
  const doc=parseXml(xml),staves=score.tracks.flatMap(track=>track.staves);
  if(curves||xml.includes('<Trill>')){
    const where=gpifPlacement(doc);
    if(curves)restoreNativeClipboardCurves(doc,where,staves);
    readGpTrillRates(doc,where,staves,native);
  }
  if(xml.includes('<Tremolo>'))readGpTremoloRates(doc,staves);
}

function readGpTremoloRates(doc:Document,staves:model.Staff[]):void {
  const rates=new Map<string|null,number>();
  for(const tremolo of doc.querySelectorAll('GPIF > Beats > Beat > Tremolo')){
    const rate=/^(\d+)\/(\d+)$/.exec(tremolo.textContent?.trim()??'');
    const pulse=rate?960*Number(rate[1])/Number(rate[2]):0;
    if(Number.isSafeInteger(pulse)&&pulse>0&&pulse%2===0)rates.set(tremolo.parentElement!.getAttribute('id'),pulse);
  }
  if(!rates.size)return;
  const refs=(node:Element|undefined,name:string)=>node?text(node,name).trim().split(/\s+/):[];
  const definitions=(name:string)=>new Map([...doc.querySelectorAll(`GPIF > ${name}s > ${name}`)].map(node=>[node.getAttribute('id'),node]));
  const bars=definitions('Bar'),voices=definitions('Voice');
  doc.querySelectorAll('GPIF > MasterBars > MasterBar').forEach((master,barIndex)=>{
    refs(master,'Bars').forEach((barId,staffIndex)=>{
      const bar=staves[staffIndex]?.bars[barIndex];
      refs(bars.get(barId),'Voices').filter(id=>id!=='-1').forEach((voiceId,voiceIndex)=>{
        refs(voices.get(voiceId),'Beats').filter(id=>id!=='-1').forEach((beatId,index)=>{
          const pulse=rates.get(beatId);
          if(pulse!==undefined)applyGpTremoloRate(bar?.voices[voiceIndex]?.beats[index],pulse);
        });
      });
    });
  });
}

function applyGpTremoloRate(beat:model.Beat|undefined,pulse:number):void {
  if(!beat?.tremoloPicking||beat.tremoloPicking.style!==model.TremoloPickingStyle.Default||
    beat.graceType!==model.GraceType.None||beat.overrideDisplayDuration!==undefined||beat.duration<=0)return;
  const length=rhythmTicks(beat),marks=Math.log2(length/pulse);
  if(marks===0)beat.tremoloPicking=undefined;
  else if(Number.isInteger(marks)&&marks>0&&marks<=model.TremoloPickingEffect.maxMarks&&
    writtenTremoloPulse(beat.duration,marks,length)===pulse)beat.tremoloPicking.marks=marks;
  else{
    if(!beat.tremoloPicking.marks)beat.tremoloPicking.marks=Math.max(1,Math.min(Math.round(marks),model.TremoloPickingEffect.maxMarks));
    setFixedTremoloInterval(beat,pulse);
  }
}

function readGpTrillRates(doc:Document,where:ReturnType<typeof gpifPlacement>,staves:model.Staff[],assumeNativeDefault:boolean):void {
  for(const trill of doc.querySelectorAll('GPIF > Notes > Note > Trill')){
    const node=trill.parentElement!,address=where(node.getAttribute('id'),true);
    if(!address)continue;
    const field=node.querySelector(`:scope > XProperties > XProperty[id="${trillSpeedProperty}"] > Int`);
    const ticks=field?Number(field.textContent):assumeNativeDefault?60:undefined;
    // Build 18 emits 60-tick MIDI pulses for its 30-tick minimum setting as well.
    const speed=[...gpTrillRates].find(([,interval])=>interval===(ticks===30?60:ticks))?.[0];
    const note=staves[address.staff]?.bars[address.bar]?.voices[address.voice]?.beats[address.beat]?.notes[address.note];
    if(speed!==undefined&&note?.isTrill)note.trillSpeed=speed;
  }
}

/** Editing placeholders look like written rests after GP import. Resolve their file IDs in the single-staff clipboard score. */
export function gpClipboardPlaceholders(score:model.Score,settings:Settings):Set<model.Beat> {
  const marked=new Set<model.Beat>(),xml=new TextDecoder(settings.importer.encoding).decode(sourceEntries.get(score)?.[gpifPath]);
  if(!xml.includes('<PlaceHolder'))return marked;
  const doc=parseXml(xml),where=gpifPlacement(doc),staff=score.tracks[0].staves[0];
  for(const flag of doc.querySelectorAll('GPIF > Beats > Beat > PlaceHolder')){
    const address=where(flag.parentElement!.getAttribute('id'),false);
    if(!address||address.staff!==0)continue;
    const beat=staff.bars[address.bar]?.voices[address.voice]?.beats[address.beat];
    if(beat&&beat.isRest)marked.add(beat);
  }
  return marked;
}

/** GP8 writes source MIDI pitches even when the temporary staff has dummy strings or a different tuning. */
export function recoverGpClipboardPitches(score:model.Score,pitchedStaves:Set<model.Staff>,settings:Settings,frettedBeforeBar=0):void {
  if(!pitchedStaves.size&&!frettedBeforeBar)return;
  const xml=new TextDecoder(settings.importer.encoding).decode(sourceEntries.get(score)?.[gpifPath]);
  const doc=parseXml(xml),staves=score.tracks.flatMap(track=>track.staves);
  const refs=(node:Element|undefined,tag:string)=>(node?.querySelector(`:scope > ${tag}`)?.textContent??'').trim().split(/\s+/);
  const byId=(section:string,tag:string)=>new Map([...doc.querySelectorAll(`GPIF > ${section} > ${tag}`)].map(node=>[node.getAttribute('id'),node]));
  const masters=[...doc.querySelectorAll('GPIF > MasterBars > MasterBar')];
  const bars=byId('Bars','Bar'),voices=byId('Voices','Voice'),beats=byId('Beats','Beat'),notes=byId('Notes','Note');
  for(const [index,staff] of staves.entries()){
    const pitched=pitchedStaves.has(staff);
    if(!pitched&&(!frettedBeforeBar||!staff.tuning.length||staff.isPercussion))continue;
    const invalid=()=>new Error(`Guitar Pro did not preserve the pitches of the copied ${pitched?'notation':'fretted'} staff.`);
    if(pitched&&staff.tuning.some(pitch=>pitch!==0))throw invalid();
    const offsets=new Map<number,number>();
    const extraTunings=new Map<number,number>(),extraNotes:model.Note[]=[];
    const copiedBars=pitched?staff.bars:staff.bars.slice(0,frettedBeforeBar);
    for(const bar of copiedBars){
      const voiceIds=refs(bars.get(refs(masters[bar.index],'Bars')[index]),'Voices');
      for(const voice of bar.voices){
        const beatIds=refs(voices.get(voiceIds[voice.index]),'Beats');
        for(const beat of voice.beats){
          const noteIds=refs(beats.get(beatIds[beat.index]),'Notes');
          for(const [i,note] of beat.notes.entries()){
            if(pitched&&note.isPiano)continue;
            const native=notes.get(noteIds[i]);
            const properties=native?.querySelector(':scope > Properties');
            const midi=properties?.querySelector('Property[name="Midi"] > Number')?.textContent?.trim();
            const pitch=midi&&/^\d+$/.test(midi)?Number(midi):NaN;
            if(!note.isStringed||!Number.isInteger(pitch)||pitch<0||pitch>127)throw invalid();
            if(!pitched){
              const string=properties?.querySelector('Property[name="String"] > String')?.textContent;
              const fret=properties?.querySelector('Property[name="Fret"] > Fret')?.textContent;
              const stringIndex=staff.tuning.length-note.string;
              if(string==null||fret==null||Number(string)+1!==note.string||Number(fret)!==note.fret||stringIndex>=staff.tuning.length)throw invalid();
              if(stringIndex<0){
                // GP can keep the source string and fret even when that string is absent from the receiver.
                const tuning=pitch-note.fret-staff.capo+staff.transpositionPitch,prior=extraTunings.get(note.string);
                if(!Number.isInteger(note.string)||note.string>12||note.isHarmonic||!Number.isInteger(tuning)||tuning<0||tuning>127||prior!==undefined&&prior!==tuning)throw invalid();
                extraTunings.set(note.string,tuning);extraNotes.push(note);
                continue;
              }
              const base=note.realValueWithoutHarmonic;
              const offset=note.isHarmonic&&pitch===note.realValue?0:pitch-base;
              const prior=offsets.get(stringIndex);
              if(!Number.isInteger(offset)||prior!==undefined&&prior!==offset)throw invalid();
              offsets.set(stringIndex,offset);
              continue;
            }
            // Native piano can retain a signed fret on the all-zero scratch tuning.
            if(note.fret!==-2147483648&&(!Number.isInteger(note.fret)||Math.abs(note.fret)>127||note.string>staff.tuning.length||
              note.isHarmonic||gpifConcertPitch(native)!==pitch))throw invalid();
            note.string=-1;note.fret=-1;
            const written=pitch+staff.transpositionPitch;
            note.octave=Math.floor(written/12);note.tone=written%12;
            if(!note.isPiano||note.calculateRealValue(true,false)!==pitch)throw invalid();
          }
        }
      }
    }
    if(pitched){
      staff.stringTuning.tunings=[];
      staff.showStandardNotation=true;staff.showTablature=false;
    }else if(extraTunings.size||[...offsets.values()].some(offset=>offset!==0)){
      // Add only the missing strings that have a known tuning. The paste planner refingers them on the receiver.
      const extra=[...extraTunings].sort(([a],[b])=>b-a);
      const tuning=[...extra.map(([,pitch])=>pitch),...staff.tuning.map((pitch,index)=>pitch+(offsets.get(index)??0))];
      if(tuning.some(pitch=>pitch<0||pitch>127)||copiedBars.some(bar=>bar.voices.some(voice=>voice.beats.some(beat=>
        beat.hasChord||beat.isBarre||beat.notes.some(note=>note.isHarmonic)))))throw invalid();
      const strings=new Map(extra.map(([string],index)=>[string,tuning.length-index]));
      for(const note of extraNotes)note.string=strings.get(note.string)!;
      staff.stringTuning.tunings=tuning;
    }
  }
}
// A fixed DOS timestamp keeps equal scores byte-identical across export calls.
const archiveOptions={mtime:new Date(1980,0,1)};

/** Keep the native sound definitions that GP8 can resolve when it pastes track automations. */
export function stageGpClipboardSounds(bytes:Uint8Array,source:model.Score,trackIndices:readonly number[],firstBar:number,barCount:number):Uint8Array {
  const entries=unzipSync(bytes),doc=parseXml(new TextDecoder().decode(entries[gpifPath])),staged=orderedTracks(doc);
  if(trackIndices.length!==staged.length)throw unsupportedClipboardSounds();
  const detached=scoreFromJson(model.JsonConverter.scoreToJson(source),new Settings());
  placeGpClipboardSounds(source,detached);
  for(const [index,trackIndex] of trackIndices.entries()){
    const target=staged[index],track=detached.tracks[trackIndex],owner=source.tracks[trackIndex];
    const original=gpSoundTrackNode(owner),pasted=gpPastedSounds.get(owner);
    if(!target||!track?.staves.length)throw unsupportedClipboardSounds();
    const authoredMidi=!original&&!pasted;
    const engine=authoredMidi?'MIDI':text(original??target,'AudioEngineState');
    const stagedEngine=target.querySelector(':scope > AudioEngineState');
    if(!stagedEngine||engine!=='MIDI'&&engine!=='RSE')throw unsupportedClipboardSounds();
    stagedEngine.textContent=engine;
    writeGpClipboardTrackSounds(target,gpSoundDefinitions(original?.querySelector(':scope > Sounds')??null),pasted??[],track,firstBar,barCount,authoredMidi);
  }
  entries[gpifPath]=strToU8(new XMLSerializer().serializeToString(doc));
  return zipSync(entries,archiveOptions);
}

const unsupportedClipboardSounds=()=>new Error('Guitar Pro Special Paste with sounds requires tracks with matching native sound definitions.');

function gpSoundTrackNode(track:model.Track):Element|undefined {
  const source=gpSoundSources.get(track);
  if(!source)return;
  let tracks=gpSoundTrackNodes.get(source.gpif);
  if(!tracks){
    const xml=new TextDecoder().decode(source.gpif),doc=parseXml(projectGpifTracks(xml)?.xml??xml);
    tracks=new Map([...doc.querySelectorAll('GPIF > Tracks > Track')].map(node=>[node.getAttribute('id'),node]));
    gpSoundTrackNodes.set(source.gpif,tracks);
  }
  return tracks.get(source.id);
}

type GpSoundDefinition={node:Element;identity:string;program:number;bank:number};
function gpSoundDefinitions(sounds:Element|null):GpSoundDefinition[]{
  return [...sounds?.children??[]].flatMap(node=>{
    const midi=node.querySelector(':scope > MIDI');
    if(node.tagName!=='Sound'||!midi)return [];
    const parts=['Path','Name','Role'].map(key=>text(node,key));
    return [{node,identity:parts.every(Boolean)?parts.join(';'):'',program:Number(text(midi,'Program')),
      bank:Number(text(midi,'MSB'))*128+Number(text(midi,'LSB'))}];
  });
}

function readGpSoundIdentities(node:Element,track:model.Track,onlySharedPrograms:boolean):GpSoundDefinition[] {
  const definitions=gpSoundDefinitions(node.querySelector(':scope > Sounds'));
  if(onlySharedPrograms&&new Set(definitions.map(sound=>`${sound.bank}/${sound.program}`)).size===definitions.length)return definitions;
  const byIdentity=new Map(definitions.map(sound=>[sound.identity,sound]));
  const offsets=new Map<model.Beat,number>();
  for(const event of node.querySelectorAll(':scope > Automations > Automation')){
    if(text(event,'Type')!=='Sound')continue;
    const value=event.querySelector(':scope > Value');
    if(value?.firstChild?.nodeName!=='#cdata-section')continue;
    const identity=value.textContent??'',definition=byIdentity.get(identity);
    const carrier=track.staves[0]?.bars[Number(text(event,'Bar'))]?.voices[0]?.beats[0];
    if(!definition||!carrier)continue;
    const position=Number(text(event,'Position'));
    for(let index=offsets.get(carrier)??0;index<carrier.automations.length;index++){
      const change=carrier.automations[index];
      if(change.type!==model.AutomationType.Instrument||change.value!==definition.program||change.ratioPosition!==position)continue;
      // The model clones and serializes text with the automation when its beat moves.
      change.text=identity;
      offsets.set(carrier,index+1);
      break;
    }
  }
  return definitions;
}

function gpSoundReferences(track:model.Track,first:number,last:number):Set<string> {
  return new Set(track.staves.flatMap(staff=>staff.bars.slice(first,last+1).flatMap(bar=>bar.voices.flatMap(voice=>voice.beats.flatMap(beat=>
    beat.automations.filter(change=>change.type===model.AutomationType.Instrument&&change.text).map(change=>change.text))))));
}

export function captureGpClipboardSounds(source:model.Score,copy:model.Score,tracks:readonly number[],firstBar:number,lastBar:number):ClipboardGpSounds[] {
  const gpif=sourceEntries.get(source)?.[gpifPath];
  if(!gpif)return [];
  const xml=new TextDecoder().decode(gpif),doc=parseXml(projectGpifTracks(xml)?.xml??xml),originals=orderedTracks(doc),serializer=new XMLSerializer();
  return tracks.flatMap((track,output)=>{
    const original=originals[track],modelTrack=copy.tracks[track];
    if(!original||!modelTrack)return [];
    const definitions=readGpSoundIdentities(original,modelTrack,false),used=gpSoundReferences(modelTrack,firstBar,lastBar);
    const selected=definitions.filter(sound=>used.has(sound.identity)&&sound.node.querySelector(':scope > RSE'));
    return selected.length?[{track:output,xml:`<Sounds>${selected.map(sound=>serializer.serializeToString(sound.node)).join('')}</Sounds>`}]:[];
  });
}

export function installGpClipboardSounds(score:model.Score,records:readonly ClipboardGpSounds[]):void {
  for(const record of records){
    const track=score.tracks[record.track],doc=new DOMParser().parseFromString(record.xml,'application/xml'),root=doc.documentElement;
    const definitions=gpSoundDefinitions(root);
    if(!track||doc.doctype||root.tagName!=='Sounds'||doc.querySelector('parsererror')||!definitions.length||definitions.length!==root.children.length){
      throw new Error('Invalid Guitar Pro clipboard sound definitions.');
    }
    const used=gpSoundReferences(track,0,score.masterBars.length-1);
    if(new Set(definitions.map(sound=>sound.identity)).size!==definitions.length||definitions.some(sound=>
      !sound.identity||!used.has(sound.identity)||!sound.node.querySelector(':scope > RSE')||!Number.isInteger(sound.program)||sound.program<0||sound.program>127||
      !Number.isInteger(sound.bank)||sound.bank<0||sound.bank>16383))throw new Error('Invalid Guitar Pro clipboard sound definitions.');
    gpPastedSounds.set(track,definitions);
  }
}

function mergeGpSoundDefinitions(first:readonly GpSoundDefinition[],second:readonly GpSoundDefinition[]):GpSoundDefinition[] {
  const merged=[...first];
  for(const sound of second){
    const existing=merged.find(value=>value.identity===sound.identity);
    if(!existing)merged.push(sound);
    else if(!existing.node.isEqualNode(sound.node))throw new Error('The same Guitar Pro sound name refers to different preset definitions.');
  }
  return merged;
}

export function pasteGpClipboardSounds(source:model.Track,destination:model.Track):void {
  const sounds=gpPastedSounds.get(source);
  if(!sounds)return;
  const native=gpSoundDefinitions(gpSoundTrackNode(destination)?.querySelector(':scope > Sounds')??null);
  const pasted=[...gpPastedSounds.get(destination)??[]];
  const existing=new Map([...native,...pasted].map(sound=>[sound.identity,sound]));
  const incoming=new Set(sounds.map(sound=>sound.identity)),renamed=new Map<string,string>();
  for(const sound of sounds){
    let candidate=sound,known=existing.get(sound.identity);
    if(known&&!known.node.isEqualNode(sound.node)){
      const node=sound.node.cloneNode(true) as Element,name=node.querySelector(':scope > Name')!;
      const path=text(node,'Path'),original=name.textContent,role=text(node,'Role');
      for(let suffix=1;;suffix++){
        const label=`${original}(${suffix})`,identity=`${path};${label};${role}`;
        if(incoming.has(identity))continue;
        name.replaceChildren(node.ownerDocument.createCDATASection(label));
        known=existing.get(identity);
        if(known&&!known.node.isEqualNode(node))continue;
        candidate={...sound,node,identity};
        renamed.set(sound.identity,identity);
        break;
      }
    }
    if(!known){pasted.push(candidate);existing.set(candidate.identity,candidate);}
  }
  if(pasted.length)gpPastedSounds.set(destination,pasted);
  if(!renamed.size)return;
  for(const staff of source.staves)for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats){
    for(const change of beat.automations){
      if(change.type===model.AutomationType.Instrument)change.text=renamed.get(change.text)??change.text;
    }
  }
}

function authoredMidiSound(doc:Document,bank:number,program:number,percussion:boolean):GpSoundDefinition {
  if(!Number.isInteger(bank)||bank<0||bank>16383||!Number.isInteger(program)||program<0||program>127)throw unsupportedClipboardSounds();
  // GP8 resolves an empty RSE block to its own preset for this MIDI program.
  // A generic Midi/ path loses the program during native Special Paste.
  const path=percussion?'Drums/Drums/Drumkit':'Orchestra/Keyboard/Acoustic Piano',name=`TabPlayer MIDI ${bank}-${program}`;
  const node=doc.createElement('Sound');
  const midi=doc.createElement('MIDI');
  for(const [key,value] of Object.entries({Name:name,Label:`MIDI Bank ${bank} Program ${program}`,Path:path,Role:'User'})){
    const field=doc.createElement(key);
    field.append(key==='Name'||key==='Label'?doc.createCDATASection(value):doc.createTextNode(value));
    node.append(field);
  }
  for(const [key,value] of Object.entries({LSB:bank%128,MSB:Math.floor(bank/128),Program:program})){
    const field=doc.createElement(key);field.textContent=String(value);midi.append(field);
  }
  const rse=doc.createElement('RSE');
  if(percussion){
    // Without the kit patch, Guitar Pro resolves drum programs as pitched instruments.
    const patch=doc.createElement('SoundbankPatch');patch.textContent='Drumkit-Master';rse.append(patch);
  }
  node.append(midi,rse);
  return {node,identity:`${path};${name};User`,bank,program};
}

function writeGpClipboardTrackSounds(staged:Element,native:readonly GpSoundDefinition[],pasted:readonly GpSoundDefinition[],track:model.Track,firstBar:number,barCount:number,authoredMidi:boolean):void {
  const doc=staged.ownerDocument,staff=track.staves[0];
  const definitions=mergeGpSoundDefinitions(native,pasted);
  const sounds=staged.querySelector(':scope > Sounds'),automations=staged.querySelector(':scope > Automations');
  if(!sounds||!automations)throw unsupportedClipboardSounds();
  sounds.replaceChildren();
  for(const item of [...automations.children])if(text(item,'Type')==='Sound')item.remove();

  const used=new Set<Element>();
  const midiDefinitions=new Map<string,GpSoundDefinition>();
  let {bank,program}=track.playbackInfo;
  let identity='',lastWritten:Element|undefined;
  const initial=native[0];
  if(initial?.bank===bank&&initial.program===program)identity=initial.identity;
  const add=(bar:number,position:number)=>{
    const candidates=identity?definitions:native;
    const matching=candidates.filter(definition=>definition.program===program&&definition.bank===bank&&(!identity||definition.identity===identity));
    let definition=matching[0];
    if(authoredMidi&&!identity){
      const key=`${bank}/${program}`;
      definition=midiDefinitions.get(key)??authoredMidiSound(doc,bank,program,track.isPercussion);
      midiDefinitions.set(key,definition);
    }else if(matching.length!==1)throw unsupportedClipboardSounds();
    // GP8 can drop a previous change when the current sound is reasserted at the next barline.
    if(position===0&&lastWritten===definition.node)return;
    if(!used.has(definition.node)){
      if(!definition.identity||!definition.node.querySelector(':scope > RSE')||definitions.some(sound=>sound!==definition&&sound.identity===definition.identity))throw unsupportedClipboardSounds();
      used.add(definition.node);
      sounds.append(doc.importNode(definition.node,true));
    }
    const event=doc.createElement('Automation');
    for(const [name,value] of Object.entries({Type:'Sound',Linear:'false',Bar:String(bar),Position:String(position),Visible:'true',Value:definition.identity})){
      const node=doc.createElement(name);
      node.append(name==='Value'?doc.createCDATASection(value):doc.createTextNode(value));
      event.append(node);
    }
    automations.append(event);
    lastWritten=definition.node;
  };
  for(const bar of staff.bars.slice(0,firstBar+barCount)){
    const measureTicks=bar.masterBar.calculateDuration(false),carrier=bar.voices[0]?.beats[0];
    const points=new Map<number,Map<model.AutomationType,model.Automation>>();
    const voices=track.staves.flatMap(lane=>lane.bars[bar.index].voices);
    for(const voice of voices)for(const beat of voice.beats)for(const event of beat.automations){
      if(event.syncPointValue||event.type!==model.AutomationType.Bank&&event.type!==model.AutomationType.Instrument)continue;
      // Unaligned GPIF events stay on the first beat's carrier. An event
      // attached to another beat moves with that beat when music is edited.
      const tick=beat===carrier?event.ratioPosition*measureTicks:beat.displayStart;
      const changes=points.get(tick)??new Map<model.AutomationType,model.Automation>();
      const previous=changes.get(event.type);
      if(previous&&(previous.value!==event.value||previous.text&&event.text&&previous.text!==event.text))throw unsupportedClipboardSounds();
      if(!previous?.text)changes.set(event.type,event);
      points.set(tick,changes);
    }
    if(bar.index===firstBar&&!points.has(0))points.set(0,new Map());
    for(const [tick,changes] of [...points].sort(([a],[b])=>a-b)){
      const nextBank=changes.get(model.AutomationType.Bank)?.value,instrument=changes.get(model.AutomationType.Instrument);
      const explicit=instrument?.text&&definitions.find(sound=>sound.identity===instrument.text&&sound.program===instrument.value);
      if(explicit&&nextBank!==undefined&&explicit.bank!==nextBank)throw unsupportedClipboardSounds();
      if(explicit)identity=explicit.identity;
      else if(instrument&&(instrument.value!==program||bar.index!==0||tick!==0)||nextBank!==undefined&&nextBank!==bank)identity='';
      bank=nextBank??(explicit?explicit.bank:bank);
      program=instrument?.value??program;
      if(bar.index>=firstBar)add(bar.index-firstBar,tick/960);
    }
  }
}

export function exportGpInterchange(score:model.Score,settings:Settings,nativeClipboard=false):Uint8Array {
  const source=score;score=preparePitchedGpScore(score,settings);copyGpInterchangeSource(source,score);
  score=prepareHarmonyGpCarriers(score,settings);
  const lyricBeatIds=new Set<number>();
  const allBeats=(value:model.Score)=>value.tracks.flatMap(track=>track.staves.flatMap(staff=>staff.bars.flatMap(bar=>bar.voices.flatMap(voice=>voice.beats))));
  const allStaves=(value:model.Score)=>value.tracks.flatMap(track=>track.staves);
  // Names the XML text cannot carry as written: a CDATA terminator, or a carriage return the parser turns into a line feed.
  const tuningNames=score.tracks.map(track=>track.staves.map(staff=>staff.stringTuning.name)),rawTuning=tuningNames.flat().some(name=>name.includes(']]>')||name.includes('\r'));
  const splitTuning=allStaves(score).some(staff=>staff.stringTuning.name.includes(']]>'));
  if(splitTuning||allBeats(score).some(beat=>beat.lyrics?.some(text=>text.includes(']]>')))){
    const copy=scoreFromJson(model.JsonConverter.scoreToJson(score),settings);
    restoreNoteLinks(copy,captureNoteLinks(score));copyGpInterchangeSource(score,copy);score=copy;
    // The public writer interpolates CDATA verbatim. Split its terminator on
    // this detached export model so both Track and Beat lyrics remain valid XML.
    for(const staff of allStaves(score))if(staff.stringTuning.name.includes(']]>'))staff.stringTuning.name=staff.stringTuning.name.replaceAll(']]>',']]]]><![CDATA[>');
    for(const beat of allBeats(score))if(beat.lyrics?.some(text=>text.includes(']]>'))){lyricBeatIds.add(beat.id);beat.lyrics=beat.lyrics.map(text=>text.replaceAll(']]>',']]]]><![CDATA[>'));}
  }
  const beatIds=new Set([...lyricBeatIds,...allBeats(score).filter(beat=>beat.invertBeamDirection).map(beat=>beat.id)]);
  const masterBars=score.masterBars.some(bar=>!!bar.fermata?.size),notation=beatIds.size||masterBars?{beatIds,masterBars}:undefined;
  const lyrics=score.tracks.some(track=>{const source=getLyricsSource(track);return source&&(source.managed||!source.value.visible||source.value.lines.some(line=>line.text.length>0));});
  const harmony=score.tracks.some(track=>track.staves.some(staff=>!!staff.chords?.size));
  const scales=listScaleDiagrams(score).length>0;
  const partialCapo=hasPartialCapo(score),curves=hasGpifCurves(score);
  const addedSounds=new Map<model.Beat,model.Automation[]>();
  const originalTrackLayouts=new Map<model.Track,number[]>();
  const originalSharedRows=score.systemsLayout,originalSharedDefault=score.defaultSystemsLayout;
  const original=sourceEntries.get(score);
  const {doubleBars}=planGpBarlines(score,nativeClipboard);
  let authoredViews:ReturnType<typeof planGpAuthoredViews>;
  let raw:Uint8Array;
  try {
    // Guitar Pro stores the resulting track row lengths rather than TabPlayer's break positions.
    for(const track of score.tracks){
      if(!track.lineBreaks?.size||track.defaultSystemsLayout<1)continue;
      const rows:number[]=[];
      let length=0;
      for(let bar=0;bar<score.masterBars.length;bar++){
        length++;
        const limit=track.systemsLayout[rows.length]??track.defaultSystemsLayout;
        if(length===limit||track.lineBreaks.has(bar)||bar===score.masterBars.length-1){rows.push(length);length=0;}
      }
      originalTrackLayouts.set(track,track.systemsLayout);
      track.systemsLayout=rows;
    }
    authoredViews=nativeClipboard?undefined:planGpAuthoredViews(score,original);
    if(authoredViews?.rows){
      if(score.tracks.length>1){
        score.systemsLayout=authoredViews.rows;
        if(!validGpSystemSize(score.defaultSystemsLayout))score.defaultSystemsLayout=authoredViews.rows[0];
      }else{
        const track=score.tracks[0];
        if(!originalTrackLayouts.has(track))originalTrackLayouts.set(track,track.systemsLayout);
        track.systemsLayout=authoredViews.rows;
      }
    }
    tracks: for(const track of score.tracks){
      let first:model.Beat|undefined;
      for(const staff of track.staves)for(const bar of staff.bars)for(const voice of bar.voices)for(const beat of voice.beats){
        if(beat.getAutomation(model.AutomationType.Instrument))continue tracks;
        first??=beat;
      }
      // The GP writer omits the sound table when there are no program events.
      if(first){
        addedSounds.set(first,first.automations);
        first.automations=[...first.automations,model.Automation.buildInstrumentAutomation(false,0,track.playbackInfo.program)];
      }
    }
    for(const bar of doubleBars)bar.isDoubleBar=true;
    raw=withPlainDrone(score,()=>withPlainTrills(score,()=>new exporter.Gp7Exporter().export(score,settings)));
  }finally{
    for(const bar of doubleBars)bar.isDoubleBar=false;
    score.systemsLayout=originalSharedRows;score.defaultSystemsLayout=originalSharedDefault;
    for(const [beat,automations]of addedSounds)beat.automations=automations;
    for(const [track,layout]of originalTrackLayouts)track.systemsLayout=layout;
  }
  const changes=score.tracks.map(trackMixAutomations),needsXml=harmony||scales||lyrics||!!notation||changes.some(stream=>stream.length>0)||score.tracks.some(track=>track.isPercussion)||rawTuning||partialCapo||curves;
  const generated=unzip(raw,settings);
  // alphaTab writes every tempo as quarter notes; a tempo written in another note keeps its own unit in the file.
  if(scoreUsesTempoUnits(score))generated[gpifPath]=strToU8(writeGpifTempoUnits(score,new TextDecoder().decode(generated[gpifPath])));
  const trillRates=new Map<number,number>();
  const transposingNotes=new Map<number,model.Note>();
  for(const beat of allBeats(score))for(const note of beat.notes){
    const ticks=gpTrillRates.get(note.trillSpeed);
    if(note.isTrill&&ticks!==undefined)trillRates.set(note.id,ticks);
    if(!note.isPercussion&&beat.voice.bar.staff.displayTranspositionPitch%12)transposingNotes.set(note.id,note);
  }
  const tremoloRates=new Map<number,string>();
  for(const beat of allBeats(score)){
    const fixed=fixedTremoloInterval(beat);
    if(fixed!==undefined){tremoloRates.set(beat.id,gpTremoloRate(fixed));continue;}
    if(!nativeClipboard)continue;
    if(!beat.tremoloPicking?.marks||beat.tremoloPicking.style!==model.TremoloPickingStyle.Default||
      beat.duration<=0||beat.graceType!==model.GraceType.None||beat.overrideDisplayDuration!==undefined)continue;
    const pulse=writtenTremoloPulse(beat.duration,beat.tremoloPicking.marks,rhythmTicks(beat));
    if(pulse>0&&Number.isInteger(pulse/2))tremoloRates.set(beat.id,gpTremoloRate(pulse));
    else if(beat.notes.length&&(beat.dots||beat.hasTuplet)){
      throw new Error('Guitar Pro cannot preserve this tremolo rate at its 480-tick resolution. Use Copy to keep the tremolo within TabPlayer.');
    }
  }
  if(trillRates.size||tremoloRates.size||transposingNotes.size){
    // Guitar Pro's MIDI export defaults to a faster trill when this 480-PPQ field is absent.
    const doc=parseXml(new TextDecoder().decode(generated[gpifPath]));
    if(tremoloRates.size)for(const node of doc.querySelectorAll('GPIF > Beats > Beat')){
      const value=tremoloRates.get(Number(node.getAttribute('id')));
      if(value===undefined)continue;
      let tremolo=node.querySelector(':scope > Tremolo');
      if(!tremolo){tremolo=doc.createElement('Tremolo');node.append(tremolo);}
      tremolo.textContent=value;
    }
    for(const note of doc.querySelectorAll('GPIF > Notes > Note')){
      const id=Number(note.getAttribute('id')),transposing=transposingNotes.get(id);
      if(transposing)repairGpifTransposingPitches(note,transposing);
      const ticks=trillRates.get(id);
      if(ticks===undefined||!note.querySelector(':scope > Trill'))continue;
      let properties=note.querySelector(':scope > XProperties');
      if(!properties){properties=doc.createElement('XProperties');note.append(properties);}
      const property=doc.createElement('XProperty'),value=doc.createElement('Int');
      property.setAttribute('id',trillSpeedProperty);value.textContent=String(ticks);property.append(value);properties.append(property);
    }
    generated[gpifPath]=strToU8(new XMLSerializer().serializeToString(doc));
  }
  const views=authoredViews?.references??(!nativeClipboard&&original?gpViewWidthReferences(score,original):'');
  const sharedLayout=!nativeClipboard&&score.tracks.length>1&&(!!authoredViews?.rows||validGpSystemSize(score.defaultSystemsLayout)&&score.systemsLayout.every(validGpSystemSize));
  if(views||sharedLayout){
    let xml=new TextDecoder().decode(generated[gpifPath]);
    // The portable GP 8 reader needs plain text for the score-level row lengths.
    if(sharedLayout)xml=xml.replace(/<(ScoreSystemsDefaultLayout|ScoreSystemsLayout)><!\[CDATA\[([0-9 ]*)\]\]><\/\1>/g,'<$1>$2</$1>');
    if(views)xml=xml.replace(/<\/GPIF>\s*$/,`${views}</GPIF>`);
    generated[gpifPath]=strToU8(xml);
  }
  const entries:Record<string,Uint8Array>={...generated,...original,...authoredViews?.entries,[gpifPath]:generated[gpifPath]};
  if(original?.[partConfigurationPath]){
    entries[partConfigurationPath]=updateGpPartNotation(original[partConfigurationPath],score);
  }
  const activeBacking='Content/Assets/backing-track';
  if(generated[activeBacking])entries[activeBacking]=generated[activeBacking];
  if(!needsXml)return zipSync(writeStylesheetTimeSignatures(score,entries),archiveOptions);
  const xml=new TextDecoder().decode(generated[gpifPath]),projection=projectGpifTracks(xml,notation),doc=parseXml(projection?.xml??xml);
  const references=writePercussionReferences(score,doc,settings);
  writeGpifLyrics(score,doc);writeGpifNotation(score,doc);if(harmony)writeGpifHarmony(score,doc);if(scales)writeGpifScaleDiagrams(score,doc);if(partialCapo)writeGpifPartialCapo(score,doc);if(curves)writeGpifCurves(score,doc,xml);
  for(const node of doc.querySelectorAll('GPIF > Beats > Beat'))if(lyricBeatIds.has(Number(node.getAttribute('id')))){
    // alphaTab's reader keeps only the final adjacent CDATA chunk. Plain XML
    // text retains the combined literal syllable for both readers.
    for(const line of node.querySelectorAll(':scope > Lyrics > Line'))line.textContent=line.textContent;
  }
  if(rawTuning)orderedTracks(doc).forEach((node,index)=>node?.querySelectorAll(':scope > Staves > Staff').forEach((staff,at)=>{
    // As with lyrics, alphaTab's reader keeps only the last adjacent CDATA chunk, and the parser has already turned
    // carriage returns into line feeds, so these labels are rewritten as plain text from the model, matched by position.
    const name=tuningNames[index]?.[at],label=staff.querySelector(':scope > Properties > Property[name="Tuning"] > Label');
    if(label&&name!==undefined&&(name.includes(']]>')||name.includes('\r')))label.textContent=name;
  }));
  orderedTracks(doc).forEach((node,index)=>{
    if(!node)return;
    const strip=node.querySelector(':scope > RSE > ChannelStrip')!;
    let automations=strip.querySelector(':scope > Automations');
    if(!automations){automations=doc.createElement('Automations');strip.append(automations);}
    for(const {bar,automation}of changes[index]){
      const item=doc.createElement('Automation');
      for(const [name,value]of [['Type',automation.type===model.AutomationType.Balance?'DSPParam_11':'DSPParam_12'],['Linear',String(automation.isLinear)],['Bar',String(bar)],['Position',String(automation.ratioPosition)],['Visible',String(automation.isVisible)],['Value',String(automation.value/16)],['Text',automation.text]]){
        const field=doc.createElement(name);field.textContent=value;item.append(field);
      }
      automations.append(item);
    }
  });
  const serializer=new XMLSerializer();
  // XML normalizes literal carriage returns on reimport; preserve raw lyric text.
  const serialize=(node:Node)=>serializer.serializeToString(node).replace(/\r/g,'&#13;');
  let outputXml:string;
  if(projection){
    const patches=[{...projection.tracks,value:serialize(doc.querySelector('GPIF > Tracks')!)}];
    if(projection.masterBars)patches.push({...projection.masterBars,value:serialize(doc.querySelector('GPIF > MasterBars')!)});
    for(const node of doc.querySelectorAll('GPIF > Beats > Beat')){
      const span=projection.beats?.get(Number(node.getAttribute('id')));if(span)patches.push({...span,value:serialize(node)});
    }
    outputXml=xml;
    for(const patch of patches.sort((a,b)=>b.start-a.start))outputXml=outputXml.slice(0,patch.start)+patch.value+outputXml.slice(patch.end);
  }else outputXml=serialize(doc);
  if(references.size){
    const patched=projection?patchGpifNoteArticulations(outputXml,references):undefined;
    if(patched!==undefined)outputXml=patched;
    else{
      const full=projection?parseXml(outputXml):doc;
      for(const note of full.querySelectorAll('GPIF > Notes > Note')){
        const reference=references.get(Number(note.getAttribute('id')));
        if(reference!==undefined)note.querySelector(':scope > InstrumentArticulation')!.textContent=String(reference);
      }
      outputXml=serializer.serializeToString(full);
    }
  }
  entries[gpifPath]=strToU8(outputXml);
  return zipSync(writeStylesheetTimeSignatures(score,entries),archiveOptions);
}
const partConfigurationPath='Content/PartConfiguration';

/** Keep native view data while applying only the staff notation bits changed since import. */
function updateGpPartNotation(source:Uint8Array,score:model.Score):Uint8Array {
  // View count, then each view's multirest byte, group count and one notation byte per track.
  const view=new DataView(source.buffer,source.byteOffset,source.byteLength),trackCount=score.tracks.length;
  const master=9;
  if(source.length<master+trackCount||view.getInt32(0)<1||view.getInt32(5)!==trackCount)return source;
  const singleViews:number[]=[];
  if(view.getInt32(0)===trackCount+1){
    for(let offset=master+trackCount;singleViews.length<trackCount;offset+=6){
      if(offset+6>source.length||view.getInt32(offset+1)!==1)break;
      singleViews.push(offset+5);
    }
  }
  let output=source;
  for(const [index,track] of score.tracks.entries()){
    const staff=track.staves[0],before=source[master+index]||1;
    const flags=(staff.showStandardNotation?1:0)|(staff.showTablature?2:0)|(staff.showSlash?4:0)|(staff.showNumbered?8:0);
    // The importer never applies the native tab flag to a percussion staff.
    const changed=(before^flags)&(staff.isPercussion?13:15);
    if(!changed)continue;
    if(output===source)output=source.slice();
    output[master+index]=(before&~changed)|(flags&changed);
    if(singleViews.length===trackCount){
      const offset=singleViews[index];
      output[offset]=((source[offset]||1)&~changed)|(flags&changed);
    }
  }
  return output;
}

/** Source archive entries that describe tracks by position. Once tracks are added, removed or
 * reordered they would describe the wrong tracks, so export uses alphaTab's regenerated copies. */
const trackOrderedEntry=(path:string)=>path===partConfigurationPath||path==='Content/LayoutConfiguration'||path.startsWith('Content/ScoreViews/');
const rebuiltViews=new WeakSet<model.Score>();
/** Whether the source file's views were dropped from this score, so the export writes alphaTab's regenerated ones. */
export const sourceViewsRebuilt=(score:model.Score)=>rebuiltViews.has(score);
export const sourceGpAuthoredWidthsUnsupported=(score:model.Score)=>gpAuthoredWidthsUnsupported(score,sourceEntries.get(score));
export function forgetTrackOrderedEntries(score:model.Score):void {
  const entries=sourceEntries.get(score);
  if(!entries)return;
  const kept=Object.entries(entries).filter(([path])=>!trackOrderedEntry(path));
  if(kept.length<Object.keys(entries).length)rebuiltViews.add(score);
  sourceEntries.set(score,Object.fromEntries(kept));
}

/** A note or track edit can change the current track position without changing its native definitions. */
export function copyGpTrackSoundSource(source:model.Track,destination:model.Track):void {
  const origin=gpSoundSources.get(source);
  if(origin)gpSoundSources.set(destination,origin);
  else gpSoundSources.delete(destination);
  const pasted=gpPastedSounds.get(source);
  if(pasted)gpPastedSounds.set(destination,pasted);
  else gpPastedSounds.delete(destination);
}

/** Carry source archive siblings and binary backing data omitted by model JSON. */
export function copyGpInterchangeSource(source:model.Score,destination:model.Score):void {
  copyGpAuthoredWidths(source,destination);
  copyGpTransposingSpellings(source,destination);
  copyLyricsSources(source,destination);
  copyHarmonySources(source,destination);
  copyScaleDiagrams(source,destination);
  copyTimeSignatureSources(source,destination);
  const entries=sourceEntries.get(source);if(entries)sourceEntries.set(destination,entries);
  source.tracks.forEach((track,index)=>{
    if(destination.tracks[index])copyGpTrackSoundSource(track,destination.tracks[index]);
  });
  const positionsInQuarters=gpSoundPositionsInQuarters.get(source);
  if(positionsInQuarters!==undefined)gpSoundPositionsInQuarters.set(destination,positionsInQuarters);
  if(rebuiltViews.has(source))rebuiltViews.add(destination);
  copyMusicXmlTimeCarry(source,destination);
  if(source.backingTrack?.rawAudioFile&&!destination.backingTrack?.rawAudioFile) {
    destination.backingTrack??=new model.BackingTrack();destination.backingTrack.rawAudioFile=source.backingTrack.rawAudioFile.slice();
  }
}
