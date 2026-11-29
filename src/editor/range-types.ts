import type { model } from '@coderline/alphatab';
import type { BeatTarget } from '../project';
import type { IndexedNoteTarget } from '../edit-types';

export interface VoiceAddress {track:number;staff:number;voice:number}
export interface MusicPoint {bar:number;tick:number}
export interface BeatRange {start:MusicPoint;end:MusicPoint;lanes:VoiceAddress[]}
export type MusicSelection =
  | {kind:'range';range:BeatRange}
  | {kind:'notes';notes:IndexedNoteTarget[]}
  | {kind:'bars';tracks:number[];firstBar:number;lastBar:number};
export type RangeCommand =
  | {type:'eraseSelection';selection:MusicSelection}
  /** Cut a range or complete measures, leaving rests in the selected time. */
  | {type:'cutSelection';selection:MusicSelection;splitAllVoices?:true;preserveTremolo?:true;preserveStaccato?:true;preserveDeadSlap?:true;preserveRasgueado?:true;preserveBrush?:true}
  | {type:'transposeSelection';selection:MusicSelection;semitones:number;exactRange?:true}
  | {type:'moveSelectionStrings';selection:MusicSelection;direction:'higher'|'lower';exactRange?:true}
  | {type:'refingerSelection';selection:MusicSelection;maxFret:number;exactRange?:true}
  | {type:'setSelectionSustain';selection:MusicSelection;strings:number[];kind:'letRing'|'palmMute';enabled:boolean;exactRange?:true}
  | {type:'setSelectionStrokes';selection:MusicSelection;technique:StrokeTechnique;pattern:StrokeDirection[]}
  | {type:'setSelectionTies';selection:MusicSelection;tied:boolean;exactRange?:true}
  /** Ties each selected guitar or bass note to the nearest earlier note on its string, taking that note's fret. */
  | {type:'tieSelectionToEarlierPitch';selection:MusicSelection;exactRange?:true};
export type StrokeTechnique='pick'|'brush'|'arpeggio';
export type StrokeDirection='down'|'up'|'none';
export interface FingeringRequest {note:model.Note;pitch:number;preferredString:number|null;fixedString:number|null;trillValue?:number}
export interface FingeringPlacement {note:model.Note;string:number;fret:number}
export interface RangePanelProps {
  score:model.Score;target:BeatTarget;selection:MusicSelection|null;busy:boolean;
  /** The document is finalized: selecting still works, editing the selected notes does not. */
  locked?:boolean;
  onSelection:(selection:MusicSelection|null)=>void;
  onEdit:(command:RangeCommand)=>void;
}
