import { describe, expect, it } from 'vitest';

import { createRecorder } from '~/application/capture';

const channels = (values: Record<string, number>): ReadonlyMap<string, number> =>
  new Map(Object.entries(values));

describe('recorder — журнал данных рук', () => {
  it('до старта сэмплы не пишутся', () => {
    const recorder = createRecorder();
    recorder.sample(1000, channels({ 'left.height': 0.5 }), 69);
    expect(recorder.exportJson()).toContain('"samples": []');
  });

  it('интервал прореживает: чаще 50 мс сэмплов не бывает', () => {
    const recorder = createRecorder();
    recorder.start(1000);
    recorder.sample(1010, channels({ 'left.height': 0.1 }), 60);
    recorder.sample(1020, channels({ 'left.height': 0.2 }), 61);
    recorder.sample(1060, channels({ 'left.height': 0.3 }), 62);

    const json = JSON.parse(recorder.exportJson()) as {
      samples: { tMs: number; leftHeight: number }[];
    };
    expect(json.samples.map((sample) => sample.tMs)).toEqual([10, 60]);
    expect(json.samples[0]).toMatchObject({ leftHeight: 0.1 });
  });

  it('каналы рук и итоговая нота попадают в сэмпл', () => {
    const recorder = createRecorder();
    recorder.start(0);
    recorder.sample(
      100,
      channels({
        'left.height': 0.25,
        'left.stop': 0.25,
        'right.openness': 0.6,
        'right.bowSpeed': 0.3,
        'right.x': 0.4,
      }),
      66.4,
    );

    const json = JSON.parse(recorder.exportJson()) as {
      samples: {
        tMs: number;
        leftHeight: number;
        leftStop: number;
        rightOpenness: number;
        rightSpeed: number;
        rightX: number;
        pitch: number | null;
      }[];
    };
    expect(json.samples[0]).toEqual({
      tMs: 100,
      leftHeight: 0.25,
      leftStop: 1,
      rightOpenness: 0.6,
      rightSpeed: 0.3,
      rightX: 0.4,
      pitch: 66.4,
    });
  });

  it('нота без значения пишется как null', () => {
    const recorder = createRecorder();
    recorder.start(0);
    recorder.sample(100, channels({ 'left.height': 0.5 }), null);
    const json = JSON.parse(recorder.exportJson()) as {
      samples: { pitch: number | null }[];
    };
    expect(json.samples[0]?.pitch).toBeNull();
  });

  it('журнал ограничен: старые сэмплы вытесняются', () => {
    const recorder = createRecorder({ maxSamples: 3, sampleIntervalMs: 10 });
    recorder.start(0);
    for (let i = 0; i < 10; i += 1) recorder.sample(i * 50, channels({}), null);
    const json = JSON.parse(recorder.exportJson()) as { samples: unknown[] };
    expect(json.samples).toHaveLength(3);
  });

  it('stop останавливает запись и фиксирует длительность', () => {
    const recorder = createRecorder();
    recorder.start(1000);
    recorder.sample(1100, channels({ 'left.height': 0.2 }), 60);
    recorder.stop();
    recorder.sample(2000, channels({ 'left.height': 0.9 }), 80);

    expect(recorder.recording()).toBe(false);
    expect(recorder.durationMs()).toBe(100);
    const json = JSON.parse(recorder.exportJson()) as { samples: unknown[] };
    expect(json.samples).toHaveLength(1);
  });
});
