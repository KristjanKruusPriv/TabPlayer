import type { MusicClip } from './clipboard-types';
import { readMusicClip } from './clipboard-source';

/** App-owned musical clipboard; document replacement does not own its lifetime. */
export class ClipboardStore {
  private clip:MusicClip|null=null;
  private guitarProSequenceAtCopy?:Promise<number|null>;
  private systemSequenceAtCopy?:Promise<number|null>;
  get():MusicClip|null {return this.clip?structuredClone(this.clip):null;}
  set(clip:MusicClip,guitarProSequence?:Promise<number|null>,systemSequence?:Promise<number|null>):void {
    this.clip=readMusicClip(clip);this.guitarProSequenceAtCopy=guitarProSequence?.catch(()=>null);
    this.systemSequenceAtCopy=systemSequence?.catch(()=>null);
  }
  async hasNewGuitarProCopy(sequence:number|null):Promise<boolean> {
    return sequence!==null&&sequence!==await this.guitarProSequenceAtCopy;
  }
  async systemSequence():Promise<number|null> {
    return await this.systemSequenceAtCopy??null;
  }
}
