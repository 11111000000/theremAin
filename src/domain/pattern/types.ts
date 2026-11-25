/**
 * Ритм-луп: паттерн, к которому приводятся удары.
 *
 * Луп — это домен, а не звук: «шаг 5, сила 0.7» ничего не знает ни про
 * Web Audio, ни про микрофон. Инфраструктура лишь спрашивает, какие удары
 * попадают в окно планировщика, и превращает их в звук.
 */

import type { GridSpec, GridStep } from '~/domain/grid/types';

/** Один записанный удар лупа: шаг внутри лупа и сила. */
export type LoopHit = {
  /** Номер шага внутри лупа, 0…stepsInLoop−1. */
  readonly step: number;
  /** Сила удара, 0…1. */
  readonly strength: number;
};

/** Ритм-луп: сетка, длина в тактах и удары. */
export type LoopPattern = {
  readonly grid: GridSpec;
  /** Длина лупа в тактах. */
  readonly bars: number;
  /** Удары паттерна; на одном шаге — не больше одного. */
  readonly hits: readonly LoopHit[];
};

/** Результат записи удара в луп. */
export type RecordHitResult = {
  /** Луп с новым ударом. */
  readonly pattern: LoopPattern;
  /** Шаг, к которому удар привязан. */
  readonly step: GridStep;
  /** Смещение от шага со знаком, мс: минус — спешка. */
  readonly deltaMs: number;
  /** Удар в окне сетки (|Δ| ≤ 100 мс). */
  readonly inGrid: boolean;
};

/** Удар лупа, попавший в окно планировщика. */
export type ScheduledHit = {
  /** Номер шага внутри лупа. */
  readonly step: number;
  /** Время звучания в мс аудио-часов сценария. */
  readonly timeMs: number;
  /** Сила удара, 0…1. */
  readonly strength: number;
};
