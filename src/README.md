# src — раскладка по слоям

Код появляется на этапах M0–M7 (см. `docs/POSTANOVKA.md`, §14). Здесь
зафиксировано **что где лежит** и по какому правилу слои разделены.

## Правило

| Слой | Что внутри | Чего быть не должно |
|---|---|---|
| `domain/bus` | контракт источников: `InputAdapter`, `InputEvent`, `Capability` | знания о конкретных источниках |
| `domain/binding` | привязки, трансформы, разрешение конфликтов | Web API |
| `domain/params` | банк параметров: `ParamSpec`, `ParamBank` | знания о том, кто ими крутит |
| `domain/audio` | детекторы, сегментация нот, признаки, MIDI↔Гц | Web API, DOM, `Date.now()`, `console` |
| `domain/grid` | сетка и квантование удара | то же |
| `domain/timing` | темп, оценка попадания, отчёт | то же |
| `domain/util` | общие чистые помощники: фильтр 1 €, медиана | то же |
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

**Правило адаптеров:** адаптер **не знает** ни про реестр, ни про другие
адаптеры — он только объявляет свои каналы и отдаёт оси/триггеры. Наоборот:
реестр (`src/application/registry.ts`, появился в M1) сам импортирует
адаптеры и описывает их каналы, и UI редактора привязок видит адаптеров
только через реестр, а не по реализации.

## План файлов

```
main.ts                        точка входа: реестр → сессия → движок → HUD    ← уже есть
domain/
├── bus/types.ts                InputAdapter, InputEvent, Capability  ← уже есть
├── binding/types.ts            Binding, Transform, defaultTransform ← уже есть
├── binding/transform.ts        normalizeAxis, applyTransform         ← уже есть
├── binding/engine.ts           createBindingEngine, resolveConflict  ← уже есть
├── params/types.ts             ParamSpec, ParamBank, SoundPort          ← уже есть
├── params/bank.ts              банк параметров по умолчанию            ← уже есть
├── audio/types.ts              PitchFrame, OnsetEvent, OnsetKind     ← уже есть
├── audio/pitchTracker.ts       сегментация нот + сглаживание        ← уже есть
├── audio/onsetDetector.ts      флюкс по соседнему кадру + порог     ← уже есть
├── audio/noiseFloor.ts         оценка уровня шума (нижний хвост)    ← уже есть
├── audio/tune.ts               общие пороги домена (clarity)       ← уже есть
├── audio/features.ts           вибрато, дыхание, тембр (центроид)   ← уже есть
├── audio/noteMath.ts           MIDI↔Hz, cents, имя ноты              ← уже есть
├── grid/types.ts               GridSpec, GridStep, QuantizeResult    ← уже есть
├── grid/quantize.ts            удар → шаг сетки, swing                ← уже есть
├── timing/types.ts             TimingVerdict, TapScore, TimingReport ← уже есть
├── timing/grade.ts             дельта, вердикт, отчёт                 ← уже есть
├── timing/tempo.ts             темп по межударным интервалам          ← уже есть
└── util/
    ├── oneEuro.ts              фильтр 1 € (~50 строк, без зависимости) ← уже есть
    └── median.ts                                                     ← уже есть
infrastructure/
├── adapters/micAdapter.ts        микрофон → pitch, pitchFast, level, centroid,
│                                 breath, vibrato, vibratoRate, удары, нота ← уже есть
├── adapters/cameraAdapter.ts      MediaPipe: руки, лицо, тело (лениво, этап M4)
├── adapters/motionAdapter.ts      наклон, поворот, встряхивание
├── adapters/pointerAdapter.ts     касание, мышь, давление
├── adapters/keysAdapter.ts        клавиатура, скорость набора
├── adapters/gamepadAdapter.ts     оси и кнопки геймпада
├── adapters/midiAdapter.ts        MIDI-вход
├── audio/capture.ts            getUserMedia → Analyser → RAF, спектр в дБ         ← уже есть
├── audio/micAudioContext.ts    контекст микрофона: prime/discard (iOS)          ← уже есть
├── audio/pitchCore.ts          сторона воркера: pitchy MPM, порог clarity        ← уже есть
├── audio/pitchWorker.ts        pitchy MPM в воркере (перенос из wavecode)       ← уже есть
├── audio/synthVoice.ts         термен-голос: periodic wave → фильтры → gain    ← уже есть
├── audio/masterBus.ts          gain → реверб/задержка → pan → mid/side → analyser ← уже есть
├── audio/reverb.ts             синтезированный импульс + ConvolverNode           ← уже есть
├── audio/ramp.ts               общие рампы параметров (без щелчков)            ← уже есть
├── audio/engine.ts             звуковой контекст + порт SoundPort для приложения ← уже есть
├── audio/testing/              mock Web Audio-графа для тестов                   ← уже есть
├── audio/percussion.ts         kick/snare/hat по типу онсета
└── audio/scheduler.ts          lookahead-планировщик (25 мс / 120 мс)
application/
├── session.ts                  сессия и оркестрация: события → привязки → звук  ← уже есть
├── registry.ts                 реестр адаптеров: id, название, каналы + привязки по умолчанию ← уже есть
├── profiles.ts                 профили: сохранение, экспорт, импорт
├── freeMode.ts loopMode.ts conductorMode.ts parrotMode.ts duetMode.ts
└── calibration.ts
presentation/
├── store.ts                    микро-реактивность (~40 строк, без фреймворка)   ← уже есть
├── hud.ts                      индикатор: нота, уровень, кнопка, журнал         ← уже есть
├── overlay.ts                  сетка с подсветкой долей и промахов
├── bindings.ts                 редактор привязок: источник → параметр
└── onboarding.ts               первый запуск
```

«← уже есть» — файл написан и покрыт тестами. Отдельного файла теста нет у
`audio/ramp.ts` (её проверяют тесты голоса и шины) и у `audio/testing/`
(это общий mock графа для тестов инфраструктуры). Остальное — план: этапы
M1…M7 по `docs/POSTANOVKA.md` §14.

## Правило времени

События детекторов несут **время аудио-часов сценария** (мс от старта
`AudioContext`), а не `performance.now()` в момент обработки. Иначе квантование
к сетке плывёт, а оценка попадания враёт на десятки миллисекунд.
