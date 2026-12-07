/**
 * Космос за инструментом: звёздное поле.
 *
 * Инструмент — про звук и пространство, и фон «просто тёмный» эту идею
 * не держит. Поле рисуется один canvas'ом: ~140 звёзд с параллаксом и
 * мерцанием — дешевле, чем сотня DOM-узлов с анимацией, и не грузит
 * кадры, которые нужны сцене.
 *
 * Чистая функция `starField` детерминирована от seed (домен без
 * Math.random — и фон проверяем тем же правилом): один seed — одно небо.
 */

/** Звезда на небе: доли экрана. */
export type Star = {
  readonly x: number;
  readonly y: number;
  /** Радиус, px. */
  readonly r: number;
  /** Мерцание: фаза и скорость. */
  readonly phase: number;
  readonly speed: number;
  /** Параллакс: дальние звёзды медленнее. */
  readonly depth: number;
  readonly warm: boolean;
};

/** Следующее псевдослучайное число LCG (как в генераторе фраз). */
const nextRandom = (state: number): number =>
  (state * 1664525 + 1013904223) % 2147483648;

/** Сколько звёзд на небе: больше — шум, меньше — пусто. */
export const STAR_COUNT = 140;

/** Небо по seed: координаты в долях, радиусы в px. */
export const starField = (seed: number, count = STAR_COUNT): readonly Star[] => {
  let random = Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) % 2147483647 : 0;
  const stars: Star[] = [];
  for (let i = 0; i < count; i += 1) {
    random = nextRandom(random);
    const x = (random % 1000) / 1000;
    random = nextRandom(random);
    const y = (random % 1000) / 1000;
    random = nextRandom(random);
    const depth = (random % 100) / 100;
    random = nextRandom(random);
    const warm = random % 2 === 0;
    stars.push({
      x,
      y,
      r: 0.6 + depth * 1.6,
      phase: (i / count) * Math.PI * 2,
      speed: 0.4 + depth * 1.2,
      depth,
      warm,
    });
  }
  return stars;
};

export type CosmosOptions = {
  /** Seed неба: один seed — одно и то же небо (тесты, воспроизводимость). */
  readonly seed?: number;
};

export type Cosmos = {
  readonly element: HTMLElement;
  readonly destroy: () => void;
};

/** Создать звёздное небо за приложением. */
export const createCosmos = (options?: CosmosOptions): Cosmos => {
  const stars = starField(options?.seed ?? 20261207);
  const canvas = document.createElement('canvas');
  canvas.className = 'cosmos';

  const ctx = canvas.getContext('2d');
  let frame: number | null = null;
  /** Время анимации, мс: идёт от загрузки, не от аудио-часов. */
  let timeMs = 0;
  let lastFrameMs: number | null = null;

  const resize = (): void => {
    if (ctx === null) return;
    const dpr = Math.min(globalThis.devicePixelRatio ?? 1, 2);
    canvas.width = Math.round(globalThis.innerWidth * dpr);
    canvas.height = Math.round(globalThis.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const draw = (): void => {
    if (ctx === null) return;
    const width = globalThis.innerWidth;
    const height = globalThis.innerHeight;
    ctx.clearRect(0, 0, width, height);

    // Туманности: два холодных пятна по углам. Рисуются каждый кадр
    // радиально-градиентной заливкой — дешевле некуда.
    const nebula = (x: number, y: number, radius: number, color: string): void => {
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, 'rgba(7, 8, 15, 0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    };
    nebula(width * 0.12, height * 0.1, Math.max(width, height) * 0.5, 'rgba(64, 56, 140, 0.16)');
    nebula(width * 0.92, height * 0.85, Math.max(width, height) * 0.45, 'rgba(24, 90, 120, 0.12)');

    for (const star of stars) {
      // Параллакс: дальние звёзды почти стоят, близкие медленно плывут.
      const driftX = (timeMs / 1000) * 2.4 * (0.2 + star.depth);
      const x = ((star.x + driftX / 1000) % 1) * width;
      const y = star.y * height;
      const twinkle = 0.55 + 0.45 * Math.sin(star.phase + (timeMs / 1000) * star.speed);
      ctx.globalAlpha = twinkle * (0.35 + star.depth * 0.65);
      ctx.fillStyle = star.warm ? '#ffe9c8' : '#cfe8ff';
      ctx.beginPath();
      ctx.arc(x, y, star.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  const animate = (nowMs: number): void => {
    if (lastFrameMs !== null) timeMs += Math.min(nowMs - lastFrameMs, 100);
    lastFrameMs = nowMs;
    draw();
    frame = requestAnimationFrame(animate);
  };

  const onResize = (): void => {
    resize();
    draw();
  };

  if (ctx !== null && typeof requestAnimationFrame === 'function') {
    resize();
    globalThis.addEventListener('resize', onResize);
    frame = requestAnimationFrame(animate);
  }

  return {
    element: canvas,
    destroy: () => {
      if (frame !== null) cancelAnimationFrame(frame);
      globalThis.removeEventListener('resize', onResize);
    },
  };
};
