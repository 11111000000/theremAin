import { describe, expect, it } from 'vitest';

import {
  fieldMarker,
  noteY,
  patchRows,
  playheadX,
  spectrumCurve,
  stageLayout,
  stepX,
} from '~/presentation/stage';
import { createRegistry } from '~/application/registry';
import { createDefaultParamBank } from '~/domain/params/bank';

describe('сцена', () => {
  const layout = stageLayout(720, 320);

  it('раскладка: поле слева, таймлайн справа, без наложения', () => {
    expect(layout.field.x).toBe(0);
    expect(layout.timeline.x).toBeGreaterThan(layout.field.width);
    expect(layout.timeline.width).toBeGreaterThan(0);
  });

  it('нота выше — точка выше на экране', () => {
    const low = fieldMarker(55, 0, layout.field, { min: 50, max: 100 });
    const high = fieldMarker(85, 0, layout.field, { min: 50, max: 100 });
    expect(high.y).toBeLessThan(low.y);
  });

  it('громкость двигает точку вправо', () => {
    const quiet = fieldMarker(70, 0.1, layout.field, { min: 50, max: 100 });
    const loud = fieldMarker(70, 0.9, layout.field, { min: 50, max: 100 });
    expect(loud.x).toBeGreaterThan(quiet.x);
  });

  it('без ноты точка не «горит»', () => {
    expect(fieldMarker(null, 0.5, layout.field, { min: 50, max: 100 }).active).toBe(false);
    expect(fieldMarker(70, 0.5, layout.field, { min: 50, max: 100 }).active).toBe(true);
  });

  it('шаги таймлайна идут слева направо', () => {
    const first = stepX(0, 32, layout.timeline);
    const last = stepX(31, 32, layout.timeline);
    expect(first).toBeLessThan(last);
    expect(last).toBeLessThanOrEqual(layout.timeline.x + layout.timeline.width);
  });

  it('Y ноты совпадает с Y точки: гармония и голос на одном поле', () => {
    expect(noteY(70, layout.field, { min: 50, max: 100 }))
      .toBeCloseTo(fieldMarker(70, 0, layout.field, { min: 50, max: 100 }).y, 6);
  });

  it('спектр рисуется линией: пик выше тишины', () => {
    const bounds = { x: 0, y: 0, width: 200, height: 100 };
    const quiet = spectrumCurve(new Array(64).fill(0), bounds);
    const loud = spectrumCurve(new Array(64).fill(255), bounds);

    expect(quiet.length).toBeGreaterThan(1);
    expect(loud[0]!.y).toBeLessThan(quiet[0]!.y);
    // Точки идут слева направо.
    expect(loud[0]!.x).toBeLessThan(loud[loud.length - 1]!.x);
  });

  it('пустой спектр — пустая линия', () => {
    expect(spectrumCurve([], { x: 0, y: 0, width: 100, height: 100 })).toEqual([]);
  });

  it('бегунок идёт от начала к концу цикла', () => {
    const start = playheadX(0, 4000, layout.timeline);
    const mid = playheadX(2000, 4000, layout.timeline);
    const end = playheadX(4000, 4000, layout.timeline);
    expect(start).toBeLessThan(mid);
    expect(mid).toBeLessThan(end);
  });
});

describe('патч источник → параметр', () => {
  const registry = createRegistry();
  const params = createDefaultParamBank();

  it('строки патча строятся по включённым привязкам', () => {
    const rows = patchRows(registry, params, new Map());
    expect(rows.length).toBeGreaterThan(0);
    const pitch = rows.find((row) => row.from === 'mic.pitchFast');
    expect(pitch?.to).toBe('Высота голоса');
    expect(pitch?.isAction).toBe(false);
  });

  it('живое значение параметра попадает в строку', () => {
    const rows = patchRows(registry, params, new Map([['voice.pitch', 0.42]]));
    expect(rows.find((row) => row.from === 'mic.pitchFast')?.value).toBe(0.42);
    expect(rows.find((row) => row.from === 'mic.centroid')?.value).toBeNull();
  });

  it('триггерная привязка помечена отдельным типом строки', () => {
    const rows = patchRows(registry, params, new Map());
    const action = rows.find((row) => row.isAction);
    expect(action?.from).toBe('mic.hit');
    expect(action?.to).toBe('перкуссия');
  });
});
