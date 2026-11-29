import { importMidi,defaultMidiImportOptions } from '../interchange/midi-import';
import { readMidiFile } from '../interchange/midi-smf';
import { makeMusicClip } from './clipboard-source';
import { rhythmTicks } from './common';

/** Clip the imported staff to the SMF phrase, without the importer’s final measure padding. */
export function readMidiClipboardPhrase(bytes:Uint8Array) {
  const song=readMidiFile(bytes);
  const options={...defaultMidiImportOptions,voices:1 as const,tablature:false};
  const {score,summary}=importMidi(song,options);
  if(score.tracks.length!==1||summary.notes.some(note=>note.code==='shortened_notes'||note.code==='merged_notes'||note.code==='dropped_drum_notes'))return null;

  const quarter=960,grid=quarter*4/options.quantization;
  let rawEnd=0;
  for(const part of song.parts)for(const note of part.notes)rawEnd=Math.max(rawEnd,note.end);
  const staff=score.tracks[0].staves[0];
  let offset=0,soundingEnd=0;
  for(const bar of staff.bars){
    let tick=offset;
    for(const beat of bar.voices[0].beats){
      tick+=rhythmTicks(beat);
      if(beat.notes.length)soundingEnd=tick;
    }
    offset+=bar.masterBar.calculateDuration(false);
  }
  const fileEnd=Math.round(song.endTick*quarter/song.division/grid)*grid;
  let remaining=Math.min(offset,Math.max(soundingEnd,song.endTick>rawEnd?fileEnd:0));
  for(const bar of staff.bars){
    const duration=bar.masterBar.calculateDuration(false);
    if(remaining<=duration)return makeMusicClip(score,{kind:'range',range:{start:{bar:0,tick:0},
      end:{bar:bar.index,tick:remaining},lanes:[{track:0,staff:0,voice:0}]}},'singleTrack');
    remaining-=duration;
  }
  return null;
}
