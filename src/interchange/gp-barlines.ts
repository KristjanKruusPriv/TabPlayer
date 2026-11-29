import { model } from '@coderline/alphatab';

const styles=model.BarLineStyle;

/** GP stores barlines on the master bar, so a double barline must agree across the exported staves. */
export function planGpBarlines(score:model.Score,nativeClipboard=false):{doubleBars:model.MasterBar[];omitted:model.Bar[]} {
  const staves=score.tracks.flatMap(track=>track.staves);
  const doubleBars:model.MasterBar[]=[],omitted:model.Bar[]=[];
  for(const master of score.masterBars){
    const bars=staves.flatMap(staff=>staff.bars[master.index]?[staff.bars[master.index]]:[]);
    if(!bars.some(bar=>bar.barLineLeft!==styles.Automatic||bar.barLineRight!==styles.Automatic))continue;
    // Repeat, final and free-time barlines take precedence over DoubleBar.
    // The final bar of a clipboard score can become an interior bar after paste.
    let right=master.isRepeatEnd||!nativeClipboard&&master.index===score.masterBars.length-1?styles.LightHeavy:
      master.isFreeTime?styles.Dashed:master.isDoubleBar?styles.LightLight:styles.Regular;
    if(right===styles.Regular&&bars.every(bar=>bar.barLineRight===styles.LightLight)){
      doubleBars.push(master);right=styles.LightLight;
    }
    for(const bar of bars){
      const leftLost=bar.barLineLeft!==styles.Automatic&&!(master.isRepeatStart&&bar.barLineLeft===styles.HeavyLight);
      const rightLost=bar.barLineRight!==styles.Automatic&&bar.barLineRight!==right;
      if(leftLost)omitted.push(bar);
      if(rightLost)omitted.push(bar);
    }
  }
  return {doubleBars,omitted};
}
