# src — раскладка по слоям

Код появится на этапах M0–M6 (см. `docs/POSTANOVKA.md`, §14). Здесь зафиксировано
**что где будет лежать** и по какому правилу слои разделены.

## Правило

| Слой | Что внутри | Чего быть не должно |
|---|---|---|
| `domain/` | чистые функции: детекторы, сегментация, сетка, оценка попадания, оси движения | Web API, DOM, `Date.now()`, `console` |
| `infrastructure/` | микрофон, воркер детекции высоты, Web Audio-граф, датчики движения | бизнес-правила |
| `application/` | режимы (`free`, `loop`, `conductor`, `parrot`, `duet`), оркестрация | DOM |
| `presentation/` | DOM, индикаторы, оверлей сетки, онбординг | детекторов, DSP |

Границы проверяет линтер (`eslint.config.js`), не договорённость.

## План файлов

```
domain/
├── audio/types.ts            PitchFrame, OnsetEvent, OnsetKind
├── audio/pitchTracker.ts     сегментация нот + сглаживание (перенос из wavecode)
├── audio/onsetDetector.ts    перенос domain/audio/transient.ts + скользящий порог
├── audio/noteMath.ts         MIDI↔Hz, cents
├── motion/types.ts           MotionAxes
├── motion/features.ts        оси из сырых данных адаптера
├── motion/mapping.ts         ось → параметр (кривые, deadzone)
├── motion/calibration.ts     нейтраль, размах, шум
├── grid/types.ts             GridSpec, ScheduledHit
├── grid/quantize.ts          удар → шаг сетки, swing
├── timing/types.ts           TimingVerdict, TapScore, TimingReport
├── timing/grade.ts           дельта, вердикт, отчёт
├── timing/tempo.ts           темп по межударным интервалам
└── control/types.ts          ControlEvent, ContinuousParam, LiveParam
util/
├── oneEuro.ts                фильтр 1 € (~50 строк, без зависимости)
├── median.ts
└── clock.ts                  аудио-часы сценария (AudioContext.currentTime)
infrastructure/
├── audio/MicCapture.ts       getUserMedia → Analyser → RAF
├── audio/pitchWorker.ts      pitchy MPM в воркере (перенос из wavecode)
├── audio/synthVoice.ts       термен-голос: periodic wave → фильтры → gain
├── audio/percussion.ts       kick/snare/hat по типу онсета
├── audio/masterBus.ts        gain → reverb → analyser(self) → destination
├── audio/reverb.ts           синтезированный импульс + ConvolverNode
├── audio/scheduler.ts        lookahead-планировщик (25 мс / 120 мс)
├── motion/deviceMotion.ts    DeviceOrientation/DeviceMotion → MotionAxes
├── motion/cameraHands.ts     MediaPipe Hand Landmarker (лениво, этап M5)
application/
├── session.ts                конечный автомат режимов
├── freeMode.ts loopMode.ts conductorMode.ts parrotMode.ts duetMode.ts
└── calibration.ts
presentation/
├── store.ts                  микро-реактивность (~40 строк, без фреймворка)
├── hud.ts                    нота, темп, попадания, положение оси
├── overlay.ts                сетка с подсветкой долей и промахов
└── onboarding.ts             первый запуск
```

## Правило времени

События детекторов несут **время аудио-часов сценария** (мс от старта
`AudioContext`), а не `performance.now()` в момент обработки. Иначе квантование
к сетке плывёт, а оценка попадания враёт на десятки миллисекунд.
