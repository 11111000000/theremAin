import { describe, expect, it } from 'vitest';

import { calibrationView, CALIBRATION_SECONDS } from '~/presentation/calibration';

const base = {
  phase: 'idle' as const,
  samples: 0,
  elapsedMs: 0,
  range: null,
  currentRange: null,
  micOn: true,
};

describe('представление калибровки', () => {
  it('без калибровки — приглашение и кнопка', () => {
    const view = calibrationView(base);
    expect(view.statusText).toContain('150…2500 Гц');
    expect(view.buttonText).toBe('Калибровать высоту');
    expect(view.action).toBe('start');
    expect(view.secondaryText).toBeNull();
  });

  it('калибровка есть — показан диапазон и сброс', () => {
    const view = calibrationView({ ...base, currentRange: { minHz: 180, maxHz: 760 } });
    expect(view.statusText).toContain('180…760 Гц');
    expect(view.secondaryText).toBe('Сбросить калибровку');
  });

  it('сбор идёт — обратный отсчёт и прогресс', () => {
    const view = calibrationView({ ...base, phase: 'collecting', elapsedMs: 3000, samples: 42 });
    expect(view.statusText).toContain('5 с');
    expect(view.progress).toBeCloseTo(3000 / (CALIBRATION_SECONDS * 1000), 2);
    expect(view.buttonText).toBe('Отменить');
  });

  it('микрофон выключен — честная подсказка', () => {
    const view = calibrationView({ ...base, phase: 'collecting', micOn: false });
    expect(view.statusText).toContain('Включите микрофон');
  });

  it('результат — новый диапазон и кнопка применения', () => {
    const view = calibrationView({ ...base, phase: 'result', range: { minHz: 200, maxHz: 900 } });
    expect(view.statusText).toContain('200…900 Гц');
    expect(view.action).toBe('apply');
    expect(view.secondaryText).toBe('Отмена');
  });

  it('замеров не хватило — «попробуйте ещё раз»', () => {
    const view = calibrationView({ ...base, phase: 'result', range: null });
    expect(view.statusText).toContain('Замеров не хватило');
  });
});
