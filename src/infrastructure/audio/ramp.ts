/**
 * Рампы параметров звука: как параметр меняется, чтобы не было щелчка.
 *
 * Почему это отдельный файл
 * -------------------------
 * Правило «резкая правка слышна как щелчок» касается всего графа: голоса,
 * шины, микса. Если у каждого узла будет своя копия рампы, они разойдутся
 * (кто-то посчитает постоянную времени в миллисекундах, кто-то в секундах) —
 * и щелчок вернётся ровно там, где его не ждут.
 *
 * Два способа рампы
 * -----------------
 * Линейная (`linearRampToValueAtTime`) — для высоты: она слышна как
 * «перебор» частоты, и линейный ход по частоте звучит ровнее, чем
 * экспоненциальный подход к цели.
 *
 * Экспоненциальная (`setTargetAtTime`) — для всего остального: громкости,
 * среза, резонанса, панорамы. Подход к цели плавный и незаметный, а
 * `timeConstant = rampMs / 3` означает «доходим до цели примерно за три
 * постоянных времени», то есть рампа в миллисекундах означает то же самое,
 * что и её длина.
 */

/**
 * Линейная рампа.
 *
 * `rampMs = 0` — мгновенно: значение ставится сразу, без рампы.
 */
export const rampLinear = (
  param: AudioParam,
  value: number,
  rampMs: number,
  now: number,
): void => {
  param.cancelScheduledValues(now);
  if (rampMs <= 0) {
    param.setValueAtTime(value, now);
    return;
  }
  // Опора для рампы: без неё линейная рампа стартует от нуля, и параметр
  // прыгал бы вниз в начале каждой правки.
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + rampMs / 1000);
};

/**
 * Экспоненциальная рампа.
 *
 * `rampMs = 0` — мгновенно: значение ставится сразу, без рампы.
 */
export const rampTarget = (
  param: AudioParam,
  value: number,
  rampMs: number,
  now: number,
): void => {
  param.cancelScheduledValues(now);
  if (rampMs <= 0) {
    param.setValueAtTime(value, now);
    return;
  }
  param.setTargetAtTime(value, now, rampMs / 3 / 1000);
};
