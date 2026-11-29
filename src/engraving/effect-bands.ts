import { Environment,NotationElement,model,platform,type RenderingResources,type Settings } from '@coderline/alphatab';
import { displayedBpm,quarterUnit,shownBpm,tempoUnitOf } from '../editor/tempo-unit';

/** Gap in px between stacked effect bands above a staff (tempo, section marker, directions). alphaTab's default is 2, which leaves a tempo mark and a section name at the same bar start about 2 px apart; the screen renderer and PDF export both use this value so they stay in step. */
export const EFFECT_BAND_PADDING_BOTTOM=5;

export function applyEffectBandSpacing(settings:Settings):void {
  settings.display.effectBandPaddingBottom=EFFECT_BAND_PADDING_BOTTOM;
}

type TempoGlyph={
  _tempoAutomations?:model.Automation[];
  renderer:{resources:RenderingResources;getRatioPositionX(ratio:number):number};
  height:number;
  y:number;
  doLayout():void;
  paint(cx:number,cy:number,canvas:platform.ICanvas):void;
};
const tempoLabelFormat=Symbol.for('tabplayer.tempoLabelFormat');
type EffectInfo={notationElement:NotationElement;createNewGlyph(renderer:unknown,beat:model.Beat):TempoGlyph;[tempoLabelFormat]?:true};

const symbols=model.MusicFontSymbol;
// alphaTab 1.8.4 has no enum member or metrics for this SMuFL glyph. All three
// bundled music fonts have it, with the same placement and advance as MetNoteQuarterUp.
const metronomeHalf=0xeca3 as model.MusicFontSymbol;

function drawWrittenTempos(this:TempoGlyph,cx:number,cy:number,canvas:platform.ICanvas):void {
  const {engravingSettings:metrics,elementFonts}=this.renderer.resources;
  const scale=metrics.tempoNoteScale;
  const baseline=canvas.textBaseline,font=elementFonts.get(NotationElement.EffectMarker);
  if(font)canvas.font=font;
  canvas.textBaseline=platform.TextBaseline.Alphabetic;
  try{
    for(const automation of this._tempoAutomations??[]){
      const unit=tempoUnitOf(automation),dotted=unit===3||unit===5;
      const measureSymbol=unit===1?symbols.MetNote8thUp:symbols.MetNoteQuarterUp;
      const symbol=unit===4||unit===5?metronomeHalf:measureSymbol;
      const width=(metrics.glyphWidths.get(measureSymbol)??0)*scale;
      const y=cy+this.y+this.height+(metrics.glyphBottom.get(measureSymbol)??0)*scale;
      let x=cx+this.renderer.getRatioPositionX(automation.ratioPosition);
      if(automation.text){
        const label=`${automation.text} `;
        canvas.fillText(label,x,y);
        x+=canvas.measureText(label).width;
      }else x-=width/2;
      canvas.fillMusicFontSymbol(x,y,scale,symbol);
      x+=width;
      if(dotted){
        const dotWidth=(metrics.glyphWidths.get(symbols.MetAugmentationDot)??0)*scale;
        canvas.fillMusicFontSymbol(x+dotWidth/2,y,scale,symbols.MetAugmentationDot);
        x+=dotWidth*1.5;
      }
      canvas.fillText(` = ${shownBpm(displayedBpm(automation))}`,x,y);
    }
  }finally{canvas.textBaseline=baseline;}
}

// alphaTab 1.8.4 shares tempo effect factories between screen and print. Format
// the private glyph's copies so its measuring, drawing and score timing stay independent.
function installTempoLabelFormat():void {
  const factories=(Environment as unknown as {defaultRenderers?:Array<{effectBands?:Array<{effect?:EffectInfo}>}>}).defaultRenderers;
  for(const factory of factories??[])for(const band of factory.effectBands??[]){
    const info=band.effect;
    if(info?.notationElement!==NotationElement.EffectTempo||info[tempoLabelFormat])continue;
    const create=info.createNewGlyph;
    info.createNewGlyph=function(renderer,beat){
      const glyph=create.call(this,renderer,beat);
      const automations=glyph._tempoAutomations;
      if(automations?.some(automation=>tempoUnitOf(automation)!==quarterUnit)){
        glyph.paint=drawWrittenTempos;
        if(automations.some(automation=>tempoUnitOf(automation)===1)){
          const layout=glyph.doLayout;
          glyph.doLayout=function(){
            layout.call(this);
            const metrics=this.renderer.resources.engravingSettings;
            this.height=Math.max(this.height,(metrics.glyphHeights.get(symbols.MetNote8thUp)??0)*metrics.tempoNoteScale);
          };
        }
      }else if(automations)glyph._tempoAutomations=automations.map(automation=>{
        const value=shownBpm(automation.value);
        return value===automation.value?automation:{...automation,value};
      });
      return glyph;
    };
    info[tempoLabelFormat]=true;
  }
}
installTempoLabelFormat();
