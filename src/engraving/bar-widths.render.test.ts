import { expect,it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LayoutMode,importer,model,rendering,Settings,SystemsLayoutMode } from '@coderline/alphatab';
import { unzipSync,zipSync } from 'fflate';
import { buildPlaybackPlan } from '../audio/plan';
import { buildScore,trackIdentity } from '../engine';
import { blankProject } from '../project';
import { renderPdfPages } from '../export/pdf';
import { selectScore } from '../export/selection';
import { defaultDocumentSettings,defaultPrintLayout } from '../document-settings';
import { projectGpDocument } from '../interchange/backing-projection';
import { exportGpInterchange,loadInterchangeScore } from '../interchange/gp';
import { gpLosses } from '../interchange/gp-losses';
import { withBarWidths } from './bar-widths';
import { configureEngraving,defaultEngraving,projectEngraving } from './projection';
import { threeTrackScore } from './staff-fixtures';
import type { EngravingOverrides } from './types';

const widths=(...entries:Array<[number,number]>):EngravingOverrides=>withBarWidths(defaultEngraving(),entries.map(([bar,scale])=>({bar,scale})));

it('renders the widened measure from a native Guitar Pro score view',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-bar-width.gp'),settings=new Settings();
  settings.core.engine='svg';settings.core.useWorkers=false;settings.core.enableLazyLoading=false;
  settings.display.layoutMode=LayoutMode.Page;settings.display.padding=[0];
  const engraving=defaultEngraving();configureEngraving(settings,engraving);
  const imported=loadInterchangeScore(bytes,settings),stock=importer.ScoreLoader.loadScoreFromBytes(bytes,settings);
  const bars=imported.tracks[0].staves[0].bars;
  expect(bars[0].displayScale).toBeCloseTo(1.334,3);
  expect(bars[1].displayScale).toBeCloseTo(.714,3);
  expect(bars[2].displayScale).toBeCloseTo(.952,3);
  expect(bars[3].displayScale).toBe(1);
  expect(imported.tracks[1].staves[0].bars.every(bar=>bar.displayScale===1)).toBe(true);
  const firstBarWidth=(score:model.Score)=>{
    const projected=projectEngraving(score,score.tracks.map(trackIdentity),engraving).score;
    const renderer=new rendering.ScoreRenderer(settings);renderer.width=900;
    try{renderer.renderScore(projected,[0]);return renderer.boundsLookup!.staffSystems[0].bars[0].realBounds.w;}finally{renderer.destroy();}
  };
  expect(firstBarWidth(imported)).toBeGreaterThan(firstBarWidth(stock)*1.2);
  const page={widthMm:297,heightMm:210,marginsMm:{top:10,right:10,bottom:10,left:10},scale:1,profile:'document' as const};
  const print=(score:model.Score)=>renderPdfPages(score,{tracks:[0],range:null},defaultPrintLayout(),{page,engraving,trackIds:score.tracks.map(trackIdentity)}).map(p=>p.svg).join('');
  expect(print(imported)).not.toBe(print(stock));
  expect(buildPlaybackPlan(imported,1).notes).toEqual(buildPlaybackPlan(stock,1).notes);
  const sourceView='Content/ScoreViews/2.gpsv';
  const references=(data:Uint8Array)=>[...new DOMParser().parseFromString(new TextDecoder().decode(data),'application/xml').querySelectorAll('GPIF > ScoreViews > ScoreView')].map(view=>view.getAttribute('id'));
  const exported=unzipSync(exportGpInterchange(imported,settings));
  expect(exported[sourceView]).toEqual(unzipSync(bytes)[sourceView]);
  expect(references(exported['Content/score.gpif'])).toEqual(['1','2','3']);
  const excerpt=selectScore(imported,{tracks:[0,1],range:{first:3,last:8}});
  expect(references(unzipSync(exportGpInterchange(excerpt,settings))['Content/score.gpif'])).toEqual([]);
  imported.tracks[0].systemsLayout=[2,2,2,2,2,2];
  expect(references(unzipSync(exportGpInterchange(imported,settings))['Content/score.gpif'])).toEqual([]);
});

it('keeps the score readable when a native view ends inside a width record',()=>{
  const entries=unzipSync(readFileSync('src/interchange/fixtures/gp8-native-bar-width.gp'));
  const sourceView='Content/ScoreViews/2.gpsv';
  entries[sourceView]=entries[sourceView].subarray(0,45);
  const loaded=loadInterchangeScore(zipSync(entries),new Settings());
  expect(loaded.masterBars).toHaveLength(12);
  expect(loaded.tracks[0].staves[0].bars.map(bar=>bar.displayScale)).toEqual(Array(12).fill(1));
});

it('uses the native full-score widths for a shared row and keeps the separate parts',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-multitrack-bar-width.gp'),settings=new Settings();
  const score=loadInterchangeScore(bytes,settings),stock=importer.ScoreLoader.loadScoreFromBytes(bytes,settings);
  expect(score.defaultSystemsLayout).toBe(4);expect(score.systemsLayout).toEqual([4,4]);
  const scales=[69.90416,29.69973,45.19805,45.19805,47.5,47.5,47.5,47.5];
  score.masterBars.forEach((bar,index)=>expect(bar.displayScale).toBeCloseTo(scales[index]/47.5,5));
  expect(score.tracks.map(track=>track.staves[0].bars.map(bar=>bar.displayScale))).toEqual(stock.tracks.map(track=>track.staves[0].bars.map(bar=>bar.displayScale)));
  settings.core.engine='svg';settings.core.useWorkers=false;settings.core.enableLazyLoading=false;
  settings.display.layoutMode=LayoutMode.Page;settings.display.systemsLayoutMode=SystemsLayoutMode.UseModelLayout;
  const firstWidth=(value:model.Score)=>{
    const renderer=new rendering.ScoreRenderer(settings);renderer.width=900;
    try{renderer.renderScore(value,[0,1]);return renderer.boundsLookup!.staffSystems[0].bars[0].realBounds.w;}finally{renderer.destroy();}
  };
  expect(firstWidth(score)).toBeGreaterThan(firstWidth(stock)*1.2);
  const archive=unzipSync(bytes),output=exportGpInterchange(score,settings),exported=unzipSync(output);
  for(const id of [0,1,2]){const view=`Content/ScoreViews/${id}.gpsv`;expect(exported[view]).toEqual(archive[view]);}
  const xml=new TextDecoder().decode(exported['Content/score.gpif']);
  expect(xml).toContain('<ScoreSystemsDefaultLayout>4</ScoreSystemsDefaultLayout>');
  expect(xml).toContain('<ScoreSystemsLayout>4 4</ScoreSystemsLayout>');
  expect(xml).toContain('<ScoreViews><ScoreView id="0"/><ScoreView id="1"/><ScoreView id="2"/></ScoreViews>');
  const reloaded=loadInterchangeScore(output,settings);
  expect(reloaded.masterBars.map(bar=>bar.displayScale)).toEqual(score.masterBars.map(bar=>bar.displayScale));
  expect(buildPlaybackPlan(reloaded,1).notes).toEqual(buildPlaybackPlan(score,1).notes);
});

it('reports an omitted custom width when exporting an existing native view',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-bar-width.gp'),settings=new Settings();
  const score=loadInterchangeScore(bytes,settings),edited={...defaultDocumentSettings(),engraving:widths([0,2])};
  const selection={tracks:[0,1],range:null};
  const projected=projectGpDocument({score,settings:edited,selection,bytes:null,backing:false});
  expect(gpLosses(projected)).toContain('custom bar widths are omitted from this Guitar Pro layout');
  const output=unzipSync(exportGpInterchange(projected,settings));
  const view='Content/ScoreViews/2.gpsv';
  expect(output[view]).toEqual(unzipSync(bytes)[view]);
});

it('writes an authored shared width to the native full view and leaves the individual parts intact',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-multitrack-bar-width.gp'),settings=new Settings();
  const score=loadInterchangeScore(bytes,settings);
  const projected=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([0,2])},selection:{tracks:[0,1],range:null},bytes:null,backing:false});
  expect(gpLosses(projected)).not.toContain('custom bar widths are omitted from this Guitar Pro layout');
  const before=model.JsonConverter.scoreToJson(projected),output=exportGpInterchange(projected,settings),original=unzipSync(bytes),exported=unzipSync(output);
  const fullView='Content/ScoreViews/0.gpsv';
  for(const key of Object.keys(original))if(key!==fullView&&key!=='Content/score.gpif')expect(exported[key],key).toEqual(original[key]);
  expect(exported[fullView]).not.toEqual(original[fullView]);
  const loaded=loadInterchangeScore(output,settings);
  expect(loaded.masterBars[0].displayScale/loaded.masterBars[1].displayScale).toBeCloseTo(2/score.masterBars[1].displayScale,5);
  expect(loaded.systemsLayout).toEqual([4,4]);
  expect(buildPlaybackPlan(loaded,1).notes).toEqual(buildPlaybackPlan(projected,1).notes);
  expect(model.JsonConverter.scoreToJson(projected)).toBe(before);
});

it('updates an existing native single-track row and preserves the other view data',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-single-track-bar-width.gp'),settings=new Settings();
  const score=loadInterchangeScore(bytes,settings);
  const selection={tracks:[0],range:null};
  const projected=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([0,1])},selection,bytes:null,backing:false});
  expect(gpLosses(projected)).not.toContain('custom bar widths are omitted from this Guitar Pro layout');
  const before=model.JsonConverter.scoreToJson(projected),output=exportGpInterchange(projected,settings);
  const original=unzipSync(bytes),exported=unzipSync(output);
  for(const path of ['Content/PartConfiguration','Content/LayoutConfiguration','Content/ScoreViews/0.gpsv'])expect(exported[path]).toEqual(original[path]);
  const view='Content/ScoreViews/1.gpsv',rewritten=exported[view].slice();
  const span=new DataView(rewritten.buffer);
  for(const [offset,value] of [[21,95],[38,47.5],[53,47.5]])span.setFloat32(offset,value,true);
  expect(rewritten).toEqual(original[view]);
  const imported=loadInterchangeScore(output,settings);
  imported.tracks[0].staves[0].bars.forEach((bar,index)=>expect(bar.displayScale).toBeCloseTo([1.2,.9,.9,1][index],6));
  expect(buildPlaybackPlan(imported,1).notes).toEqual(buildPlaybackPlan(projected,1).notes);
  expect(model.JsonConverter.scoreToJson(projected)).toBe(before);
  expect(unzipSync(exportGpInterchange(score,settings))[view]).toEqual(original[view]);
  score.tracks[0].lineBreaks=new Set([0]);
  const withBreak=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([0,1])},selection,bytes:null,backing:false});
  expect(gpLosses(withBreak)).toContain('custom bar widths are omitted from this Guitar Pro layout');
});

it('adds widths to an unmeasured native row using the imported landscape page',()=>{
  const bytes=readFileSync('src/interchange/fixtures/gp8-native-landscape-unmeasured.gp'),settings=new Settings();
  const score=loadInterchangeScore(bytes,settings);
  const projected=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([0,.25])},selection:{tracks:[0],range:null},bytes:null,backing:false});
  expect(gpLosses(projected)).not.toContain('custom bar widths are omitted from this Guitar Pro layout');
  const output=exportGpInterchange(projected,settings),original=unzipSync(bytes),exported=unzipSync(output);
  const view='Content/ScoreViews/2.gpsv';
  for(const key of Object.keys(original))if(key!==view&&key!=='Content/score.gpif')expect(exported[key],key).toEqual(original[key]);
  const adjusted=exported[view],span=new DataView(adjusted.buffer,adjusted.byteOffset,adjusted.byteLength);
  const measured=[21,38,53].map(offset=>span.getFloat32(offset,true));
  const weights=[.25,.237456,.31386],total=weights.reduce((sum,weight)=>sum+weight,0);
  measured.forEach((width,index)=>expect(width).toBeCloseTo(277*weights[index]/total,4));
  const beforeRecords=adjusted.subarray(0,14),afterRecords=adjusted.subarray(59);
  const withoutWidths=[[14,2,9],[29,4,7],[44,4,7]].flatMap(([start,before,inserted])=>{
    const body=start+2,finish=body+adjusted[start+1];
    return [adjusted[start],adjusted[start+1]-inserted,...adjusted.subarray(body,body+before),...adjusted.subarray(body+before+inserted,finish)];
  });
  expect(Uint8Array.from([...beforeRecords,...withoutWidths,...afterRecords])).toEqual(original[view]);
  const imported=loadInterchangeScore(output,settings);
  imported.tracks[0].staves[0].bars.forEach((bar,index)=>expect(bar.displayScale).toBeCloseTo(index===3?1:3*weights[index]/total,6));
  expect(buildPlaybackPlan(imported,1).notes).toEqual(buildPlaybackPlan(projected,1).notes);
});

it.each(['fixed','automatic'])('exports authored bar widths on a new score with %s rows',mode=>{
  const {score}=threeTrackScore({bars:6}),settings=new Settings();
  if(mode==='automatic'){
    score.tracks[0].defaultSystemsLayout=-1;
    score.tracks[0].systemsLayout=[];
  }
  const selection={tracks:[0],range:{first:1,last:4}};
  const projected=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([1,2])},selection,bytes:null,backing:false});
  const before=model.JsonConverter.scoreToJson(projected);
  const data=exportGpInterchange(projected,settings),entries=unzipSync(data);
  expect(entries['Content/ScoreViews/1.gpsv']).toBeDefined();
  const loaded=loadInterchangeScore(data,settings),bars=loaded.tracks[0].staves[0].bars;
  expect(bars).toHaveLength(4);
  expect(bars[0].displayScale/bars[1].displayScale).toBeCloseTo(2,5);
  expect(buildPlaybackPlan(loaded,1).notes).toEqual(buildPlaybackPlan(projected,1).notes);
  expect(model.JsonConverter.scoreToJson(projected)).toBe(before);
});

it.each(['fixed','automatic'])('generates a shared native width view for %s rows',mode=>{
  const {score}=threeTrackScore({bars:6}),settings=new Settings();
  score.defaultSystemsLayout=mode==='fixed'?3:-1;
  score.systemsLayout=mode==='fixed'?[3,3]:[];
  const projected=projectGpDocument({score,settings:{...defaultDocumentSettings(),engraving:widths([0,2])},selection:{tracks:[0,1],range:null},bytes:null,backing:false});
  const before=model.JsonConverter.scoreToJson(projected),data=exportGpInterchange(projected,settings),entries=unzipSync(data);
  const xml=new TextDecoder().decode(entries['Content/score.gpif']);
  expect(xml).toContain('<ScoreViews><ScoreView id="0"/><ScoreView id="1"/><ScoreView id="2"/></ScoreViews>');
  expect(xml).toMatch(/<ScoreSystemsDefaultLayout>[1-9]\d*<\/ScoreSystemsDefaultLayout>/);
  const loaded=loadInterchangeScore(data,settings);
  expect(loaded.masterBars[0].displayScale/loaded.masterBars[1].displayScale).toBeCloseTo(2,5);
  expect(loaded.tracks.map(track=>track.staves[0].bars[0].displayScale)).toEqual([1,1]);
  if(mode==='fixed')expect(loaded.systemsLayout).toEqual([3,3]);
  expect(buildPlaybackPlan(loaded,1).notes).toEqual(buildPlaybackPlan(projected,1).notes);
  expect(model.JsonConverter.scoreToJson(projected)).toBe(before);
});

it('widens the bar the renderer draws and honours the widths in PDF output',()=>{
  const score=buildScore(blankProject());score.defaultSystemsLayout=4;score.systemsLayout=[4];
  const ids=score.tracks.map(trackIdentity),measure=(engraving:EngravingOverrides)=>{
    const copy=projectEngraving(score,ids,engraving).score,settings=new Settings();settings.core.engine='svg';settings.core.useWorkers=false;settings.core.enableLazyLoading=false;
    configureEngraving(settings,engraving);settings.display.layoutMode=LayoutMode.Page;settings.display.systemsLayoutMode=SystemsLayoutMode.UseModelLayout;settings.display.padding=[0];
    const renderer=new rendering.ScoreRenderer(settings);renderer.width=900;
    try{renderer.renderScore(copy,[0]);const bars=renderer.boundsLookup!.staffSystems[0].bars;return bars.map(bar=>bar.realBounds.w);}finally{renderer.destroy();}
  };
  const plain=measure(defaultEngraving()),wide=measure(widths([1,3]));
  expect(plain.length).toBeGreaterThanOrEqual(3);expect(wide[1]/wide[2]).toBeGreaterThan(plain[1]/plain[2]*1.5);expect(wide[1]).toBeGreaterThan(plain[1]);
  const before=model.JsonConverter.scoreToJson(score),page={widthMm:297,heightMm:210,marginsMm:{top:10,right:10,bottom:10,left:10},scale:1,profile:'document' as const};
  const layout=defaultPrintLayout(),render=(engraving:EngravingOverrides)=>renderPdfPages(score,{tracks:[0],range:null},layout,{page,engraving,trackIds:ids}).map(p=>p.svg).join('');
  expect(render(widths([1,3]))).not.toBe(render(defaultEngraving()));expect(render(widths([1,3]))).toBe(render(widths([1,3])));expect(model.JsonConverter.scoreToJson(score)).toBe(before);
});
