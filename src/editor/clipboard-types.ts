import type { model } from '@coderline/alphatab';
import type { BeatTarget } from '../project';
import type { MusicSelection } from './range-types';
import type { BarIndexMap } from './measures-types';
import type { TempoUnit } from './tempo-unit';
import type { HarmonyChord } from './harmony-types';
import type { GpChordTheory } from '../harmony/chord-source';
import type { ScaleDiagram } from '../harmony/scale-diagram';

export type ClipboardMode='singleTrack'|'multiTrack';
export type GuitarProPasteFilters=Pick<PasteFilters,'trackAutomations'|'masterAutomations'|'sections'>;
export interface GuitarProTempo {bpm:number;unit:TempoUnit;linear:boolean;visible:boolean;hasPrefix:boolean}
export interface ClipboardLink {from:number;to:number;kind:'tie'|'slur'|'slide'|'hammerPull';slideOutType:number|null}
/** An outgoing link on a voice's last sounding beat whose destination was outside the phrase. */
export type ClipboardExit=Pick<ClipboardLink,'from'|'slideOutType'>&{kind:'slide'|'hammerPull'};
export interface ClipboardHarmony {track:number;staff:number;chordId:string;chord:HarmonyChord;gpTheory?:GpChordTheory}
export interface ClipboardGpSounds {track:number;xml:string}
/**
 * Optional: notes of the clip (by clip note ID) that carry on a held note across a clip edge. `continues` are notes of the first beat that were tied
 * from a note before the clip; `continued` are notes of the last beat that were tied to a note after it. Absent in clips made before; such a clip pastes
 * as it always did.
 */
export interface ClipboardHeld {continues:number[];continued:number[]}
interface MusicClipBase {
  format:'TabPlayerClip';engineVersion:'1.8.4';mode:ClipboardMode;kind:'phrase'|'bars';scoreJson:string;links:ClipboardLink[];held?:ClipboardHeld;exits?:ClipboardExit[];gpSounds?:ClipboardGpSounds[];
  scaleDiagrams?:Array<{target:BeatTarget;diagram:ScaleDiagram}>;
}
export type MusicClip=MusicClipBase&({version:1}|{version:2;harmony:ClipboardHarmony[]});
export interface PasteFilters {diagrams:boolean;texts:boolean;timers:boolean;trackAutomations:boolean;masterAutomations:boolean;sections:boolean}
export interface PasteDestination {sourceTrack:number;track:number;staffMap:number[]}
export interface PasteOptions {target:BeatTarget;destinations:PasteDestination[];count:number;placement:'currentBar'|'beforeBar';filters:PasteFilters}
export type ClipboardCommand={type:'pasteMusic';clip:MusicClip;options:PasteOptions;preserveDeadSlap?:true;fitTrills?:true;restoreTempoRamp?:true;preserveTempoPrefix?:true;nativeTempoRamp?:true};
/** `addedTracks` counts destination tracks a multitrack bar paste appended after the existing tracks. */
export interface PreparedMusicPaste {score:model.Score;barMap:BarIndexMap;addedTracks?:number}
export interface ClipboardPanelProps {
  score:model.Score;target:BeatTarget;selection:MusicSelection|null;clip:MusicClip|null;busy:boolean;
  /** The document is finalized: copying still works, cutting and pasting do not. */
  locked?:boolean;
  /** Whether a paste starts with chord and scale diagrams included (the input preference). */
  diagramsDefault?:boolean;
  onCopyToGuitarPro?:(mode:ClipboardMode)=>void;
  onCopy:(mode:ClipboardMode)=>void;onCut:(mode:ClipboardMode)=>void;onPaste:(options:PasteOptions)=>void;
}
