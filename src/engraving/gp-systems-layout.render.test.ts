import { LayoutMode, Settings, rendering, type model } from '@coderline/alphatab';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defaultPrintLayout } from '../document-settings';
import { applyStructureEdit } from '../editor/structure';
import { renderPdfPages } from '../export/pdf';
import { selectScore } from '../export/selection';
import { exportGpInterchange, loadInterchangeScore } from '../interchange/gp';
import { configureEngraving, defaultEngraving, projectEngraving } from './projection';
import { threeTrackScore } from './staff-fixtures';

const engraving = defaultEngraving();
const settings = new Settings();
settings.core.engine = 'svg';
settings.core.useWorkers = false;
settings.core.enableLazyLoading = false;
settings.display.layoutMode = LayoutMode.Page;
settings.display.padding = [0];
configureEngraving(settings, engraving);

function renderSystems(score: model.Score, tracks: number[], width: number) {
  const renderer = new rendering.ScoreRenderer(settings);
  renderer.width = width;
  try {
    renderer.renderScore(score, tracks);
    return renderer.boundsLookup!.staffSystems.map(system => system.bars.map(bar => bar.index));
  } finally {
    renderer.destroy();
  }
}

function importedLayout(defaultSystemsLayout: number, systemsLayout: number[] = []) {
  const { score, ids } = threeTrackScore();
  score.defaultSystemsLayout = defaultSystemsLayout;
  score.systemsLayout = systemsLayout;
  const source = loadInterchangeScore(exportGpInterchange(score, settings), settings);
  const projected = projectEngraving(source, ids, engraving).score;
  expect(source.defaultSystemsLayout).toBe(defaultSystemsLayout);
  return { source, projected, ids };
}

it('renders and exports a break after the first measure like the native Guitar Pro control', () => {
  const source = loadInterchangeScore(readFileSync('src/interchange/fixtures/gp8-native-line-break.gp'), settings);
  const ids = ['base/0', 'base/1'];
  const rows = (score: model.Score, track: number) => renderSystems(projectEngraving(score, ids, engraving).score, [track], 980).map(row => row.length);
  expect(source.tracks.map(track => track.systemsLayout)).toEqual([[1, 3, 3, 3, 2], [4, 4, 4]]);
  expect(rows(source, 0)).toEqual([1, 3, 3, 3, 2]);

  expect(applyStructureEdit(source, { type: 'setTrackLayout', track: 0, barsPerSystem: 3, lineBreaks: [0] }, 0)).toBe(true);
  const exported = loadInterchangeScore(exportGpInterchange(source, settings), settings);
  expect(exported.tracks.map(track => track.systemsLayout)).toEqual([[1, 3, 3, 3, 2], [4, 4, 4]]);
  expect(rows(source, 0)).toEqual(rows(exported, 0));
  expect(rows(source, 1)).toEqual(rows(exported, 1));
  expect([...source.tracks[0].lineBreaks!]).toEqual([0]);
  expect(source.tracks[0].systemsLayout).toEqual([]);
});

it('rebases authored breaks to the measures in a GP excerpt', () => {
  const { score } = threeTrackScore();
  applyStructureEdit(score, { type: 'setTrackLayout', track: 0, barsPerSystem: 3, lineBreaks: [0, 4, 8, 10] }, 0);
  const excerpt = selectScore(score, { tracks: [0], range: { first: 3, last: 10 } });
  const exported = loadInterchangeScore(exportGpInterchange(excerpt, settings), settings);
  expect(exported.tracks[0].systemsLayout).toEqual([2, 3, 1, 2]);
  expect(exported.masterBars).toHaveLength(8);
  expect([...score.tracks[0].lineBreaks!]).toEqual([0, 4, 8, 10]);
});

it.each([-1722904976, 0, 2001470132])('uses automatic wrapping for a malformed GP shared system default of %i', value => {
  const { source, projected } = importedLayout(value);
  const adaptive = importedLayout(-1).projected;

  expect(projected.defaultSystemsLayout).toBe(-1);
  expect(projected.tracks.map(track => track.systemsLayout)).toEqual(source.tracks.map(track => track.systemsLayout));
  for (const width of [760, 980]) {
    const rows = renderSystems(projected, [0, 1], width);
    expect(rows).toEqual(renderSystems(adaptive, [0, 1], width));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.flat()).toEqual(Array.from({ length: 12 }, (_, index) => index));
    expect(renderSystems(projected, [0], width).map(row => row.length)).toEqual([2, 2, 4, 2, 2]);
  }
  const exported = loadInterchangeScore(exportGpInterchange(source, settings), settings);
  expect(exported.defaultSystemsLayout).toBe(value);
});

it('keeps valid explicit GP rows and valid defaults, including a fixed row longer than the score', () => {
  const { projected } = importedLayout(2001470132, [2, 4]);
  expect(projected.systemsLayout).toEqual([2, 4]);
  expect(renderSystems(projected, [0, 1], 980).slice(0, 2).map(row => row.length)).toEqual([2, 4]);
  for (const value of [-1, 4, 16]) {
    expect(importedLayout(value).projected.defaultSystemsLayout).toBe(value);
  }
  expect(renderSystems(importedLayout(16).projected, [0, 1], 980).map(row => row.length)).toEqual([12]);
});

it('uses the same shared-system fallback for document print rendering', () => {
  const { source, ids } = importedLayout(-1722904976);
  const automatic = importedLayout(-1).source;
  const options = {
    page: { widthMm: 297, heightMm: 210, marginsMm: { top: 10, right: 10, bottom: 10, left: 10 }, scale: 1, profile: 'document' as const },
    engraving,
    trackIds: ids,
  };
  const selection = { tracks: [0, 1], range: null };
  const print = (score: model.Score) => renderPdfPages(score, selection, defaultPrintLayout(), options);
  expect(print(source)).toEqual(print(automatic));
  expect(source.defaultSystemsLayout).toBe(-1722904976);
});
