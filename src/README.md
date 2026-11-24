# src — раскладка по слоям

Код появляется на этапах M0–M7 (см. `docs/POSTANOVKA.md`, §14). Здесь
зафиксировано **что где лежит** и по какому правилу слои разделены.

## Правило

| Слой | Что внутри | Чего быть не должно |
|---|---|---|
| `domain/bus` | контракт источников: `InputAdapter`, `InputEvent`, `Capability` | знания о конкретных источниках |
| `domain/binding` | привязки, трансформы, разрешение конфликтов | Web API |
| `domain/params` | банк параметров: `ParamSpec`, `ParamBank` | знания о том, кто ими крутит |
| `domain/audio` | детекторы, сегментация, сетка, оценка попадания | Web API, DOM, `Date.now()`, `console` |
| `infrastructure/adapters` | микрофон, камера, датчики, касание, клавиатура, геймпад, MIDI — каждый отдельным файлом | бизнес-правила, знание о параметрах |
| `infrastructure/audio` | Web Audio-граф, планировщик, воркер детекции высоты | бизнес-правила |
| `application` | режимы, оркестрация, реестр адаптеров и привязок | DOM, Web Audio-объекты |
| `presentation` | DOM, индикаторы, оверлей, редактор привязок | детекторов, DSP |

Границы проверяет линтер (`eslint.config.js`), не договорённость.

**Правило чистоты домена** тоже проверяется линтером: в `src/domain/**`
запрещены `Date.now()`, `performance.now()`, `Math.random()`, браузерные
глобалы (`window`, `document`, `navigator`, `AudioContext`, …) и `console`.
Время в домен приходит аргументом (мс аудио-часов сценария) — иначе два
прогона дали бы разный результат, и квантование «плыло» бы.

**Правило адаптеров:** конкретный адаптер импортирует только реестр —
`src/application/registry.ts`. UI редактора привязок тоже видит адаптеров
через реестр, по описаниям каналов, а не по реализации.

## План файлов

```
domain/
├── bus/types.ts                InputAdapter, InputEvent, Capability  ← уже есть
├── binding/types.ts            Binding, Transform, defaultTransform ← уже есть
├── params/types.ts             ParamSpec, ParamBank                ← уже есть
├── audio/types.ts              PitchFrame, OnsetEvent, OnsetKind
├── audio/pitchTracker.ts       сегментация нот + сглаживание (перенос из wavecode)
├── audio/onsetDetector.ts      перенос domain/audio/transient.ts + скользящий порог
├── audio/noiseFloor.ts         оценка уровня шума (нижний хвост распределения)
├── audio/tune.ts               общие пороги домена (clarity)
├── audio/features.ts           вибрато, дыхание, тембр (центроид)
├── audio/noteMath.ts           MIDI↔Hz, cents
├── grid/types.ts               GridSpec, GridStep, QuantizeResult
├── grid/quantize.ts            удар → шаг сетки, swing
├── timing/types.ts             TimingVerdict, TapScore, TimingReport
├── timing/grade.ts             дельта, вердикт, отчёт
├── timing/tempo.ts             темп по межударным интервалам
└── control/types.ts            ControlEvent, ContinuousParam, LiveParam
util/
├── oneEuro.ts                  фильтр 1 € (~50 строк, без зависимости)
├── median.ts
└── clock.ts                    аудио-часы сценария (AudioContext.currentTime)
infrastructure/
├── adapters/micAdapter.ts        микрофон → pitch, level, удары, вибрато, дыхание
├── adapters/cameraAdapter.ts      MediaPipe: руки, лицо, тело (лениво, этап M4)
├── adapters/motionAdapter.ts      наклон, поворот, встряхивание
├── adapters/pointerAdapter.ts     касание, мышь, давление
├── adapters/keysAdapter.ts        клавиатура, скорость набора
├── adapters/gamepadAdapter.ts     оси и кнопки геймпада
├── adapters/midiAdapter.ts        MIDI-вход
├── audio/capture.ts            getUserMedia → Analyser → RAF, спектр в дБ
├── audio/micAudioContext.ts    контекст микрофона: prime/discard (iOS)
├── audio/pitchCore.ts          сторона воркера: pitchy MPM, порог clarity
├── audio/pitchWorker.ts        pitchy MPM в воркере (перенос из wavecode)
├── audio/synthVoice.ts         термен-голос: periodic wave → фильтры → gain
├── audio/percussion.ts         kick/snare/hat по типу онсета
├── audio/masterBus.ts          gain → reverb → analyser(self) → destination
├── audio/reverb.ts             синтезированный импульс + ConvolverNode
└── audio/scheduler.ts          lookahead-планировщик (25 мс / 120 мс)
application/
├── session.ts                  конечный автомат режимов
├── registry.ts                 реестр адаптеров: id, название, каналы
├── profiles.ts                 профили: сохранение, экспорт, импорт
├── freeMode.ts loopMode.ts conductorMode.ts parrotMode.ts duetMode.ts
└── calibration.ts
presentation/
├── store.ts                    микро-реактивность (~40 строк, без фреймворка)
├── hud.ts                      нота, темп, попадания, положение осей
├── overlay.ts                  сетка с подсветкой долей и промахов
├── bindings.ts                 редактор привязок: источник → параметр
└── onboarding.ts               первый запуск
```

## Правило времени

События детекторов несут **время аудио-часов сценария** (мс от старта
`AudioContext`), а не `performance.now()` в момент обработки. Иначе квантование
к сетке плывёт, а оценка попадания враёт на десятки миллисекунд.
