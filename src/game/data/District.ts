/**
 * District/campaign level data extracted from SOTKI build assets
 * (`vendor/sotki-build-assets/art-2M_5c9Va.js`).
 *
 * This is content/data groundwork for a future campaign mode in CHIPS.
 * Referenced disc/desk/map assets may not all exist in this project yet.
 */

export type DistrictMode = 'bat' | 'throw';
export type DistrictBotLevel = 'easy' | 'normal' | 'hard';
export type DistrictDesk = 'sill' | 'wood' | 'yard' | 'market' | 'garage' | 'site';

export type DistrictExtraGoal =
  | { kind: 'margin'; n: number }
  | { kind: 'shot'; n: number }
  | { kind: 'clean' };

export interface DistrictExtra {
  goal: DistrictExtraGoal;
  disc: string;
}

export interface DistrictLevel {
  n: number;
  chapter: number;
  title: string;
  boss: string;
  line: string;
  mode: DistrictMode;
  stackSize: number;
  botLevel: DistrictBotLevel;
  /** Minimum score margin required for win (1 = just win). */
  margin: number;
  disc: string;
  desk: DistrictDesk;
  extra?: DistrictExtra[];
}

const margin = (n: number): DistrictExtraGoal => ({ kind: 'margin', n });
const shot = (n: number): DistrictExtraGoal => ({ kind: 'shot', n });
const clean: DistrictExtraGoal = { kind: 'clean' };
const extra = (goal: DistrictExtraGoal, disc: string): DistrictExtra => ({ goal, disc });

export const DISTRICT_LEVELS: readonly DistrictLevel[] = [
  { n: 1, chapter: 1, title: 'Подъезд', boss: 'Мелкий Тимка', line: 'Тут мой подоконник. Сыграем на маленькой стопке?', mode: 'bat', stackSize: 6, botLevel: 'easy', margin: 1, disc: 'district-1', desk: 'sill' },
  { n: 2, chapter: 1, title: 'Школа', boss: 'Отличница Лиза', line: 'Биту оставь в портфеле — бьём без неё.', mode: 'throw', stackSize: 10, botLevel: 'easy', margin: 1, disc: 'district-2', desk: 'wood' },
  { n: 3, chapter: 1, title: 'Двор', boss: 'Вратарь Гоша', line: 'Мимо меня ещё никто не пробивал.', mode: 'bat', stackSize: 10, botLevel: 'normal', margin: 1, disc: 'district-3', desk: 'yard' },
  { n: 4, chapter: 1, title: 'Рынок', boss: 'Коммерсант Жора', line: 'Ничья — не сделка. Обойди меня на три фишки.', mode: 'bat', stackSize: 10, botLevel: 'normal', margin: 3, disc: 'district-4', desk: 'market' },
  { n: 5, chapter: 1, title: 'Гаражи', boss: 'Механик Серый', line: 'У нас стопка побольше — по семь с каждого.', mode: 'bat', stackSize: 14, botLevel: 'normal', margin: 1, disc: 'district-5', desk: 'garage' },
  { n: 6, chapter: 1, title: 'Стройка', boss: 'Король района Стас', line: 'Весь район мой. Пока.', mode: 'bat', stackSize: 10, botLevel: 'hard', margin: 1, disc: 'district-6', desk: 'site' },

  { n: 7, chapter: 2, title: 'Платформа', boss: 'Контролёр Валя', line: 'Билетик предъявляем! Нет билета — бросаем без биты.', mode: 'throw', stackSize: 10, botLevel: 'normal', margin: 1, disc: 'gorod-valya', desk: 'site', extra: [extra(margin(3), 'gorod-train'), extra(shot(3), 'gorod-punch')] },
  { n: 8, chapter: 2, title: 'Дачи', boss: 'Дед Палыч', line: 'На моих сотках по-честному: обходи на две.', mode: 'bat', stackSize: 10, botLevel: 'normal', margin: 2, disc: 'gorod-palych', desk: 'yard', extra: [extra(margin(4), 'gorod-can'), extra(clean, 'gorod-panama')] },
  { n: 9, chapter: 2, title: 'Речка', boss: 'Спасатель Макс', line: 'Стопка большая, как река. Не утони.', mode: 'bat', stackSize: 14, botLevel: 'normal', margin: 1, disc: 'gorod-max', desk: 'wood', extra: [extra(margin(4), 'gorod-jetty'), extra(shot(4), 'gorod-lifebuoy')] },
  { n: 10, chapter: 2, title: 'Пионерлагерь', boss: 'Вожатая Ира', line: 'Отряд, равняйсь! Кто промажет — дежурит у костра.', mode: 'bat', stackSize: 10, botLevel: 'hard', margin: 1, disc: 'gorod-ira', desk: 'yard', extra: [extra(margin(3), 'gorod-bugle'), extra(clean, 'gorod-campfire')] },
  { n: 11, chapter: 2, title: 'Заброшка', boss: 'Призрак Шуруп', line: 'Тут темно. Стопка маленькая — а ошибиться легко.', mode: 'bat', stackSize: 6, botLevel: 'hard', margin: 1, disc: 'gorod-shurup', desk: 'site', extra: [extra(margin(2), 'gorod-flashlight'), extra(shot(3), 'gorod-graffiti')] },
  { n: 12, chapter: 2, title: 'Депо', boss: 'Бригадир Михалыч', line: 'Депо моё, город мой. Обойди на три — тогда поговорим.', mode: 'bat', stackSize: 14, botLevel: 'hard', margin: 3, disc: 'absolute-gorod-mihalych', desk: 'garage', extra: [extra(margin(5), 'gorod-semaphore'), extra(clean, 'gorod-key')] },

  { n: 13, chapter: 3, title: 'Вход', boss: 'Смотрительница Зоя Петровна', line: 'Руками не трогать! Только битой.', mode: 'bat', stackSize: 10, botLevel: 'normal', margin: 1, disc: 'olymp-hermes', desk: 'wood', extra: [extra(margin(3), 'olymp-satyr'), extra(shot(3), 'olymp-nymph')] },
  { n: 14, chapter: 3, title: 'Зал амфор', boss: 'Экскурсовод Артур', line: 'Амфоры хрупкие — бросаем аккуратно, без биты.', mode: 'throw', stackSize: 10, botLevel: 'normal', margin: 1, disc: 'olymp-artemis', desk: 'wood', extra: [extra(margin(3), 'olymp-amphora'), extra(clean, 'olymp-lyre')] },
  { n: 15, chapter: 3, title: 'Олимп', boss: 'Ожившая статуя Атлет', line: 'Я стоял тут три тысячи лет. Дай размяться.', mode: 'bat', stackSize: 14, botLevel: 'hard', margin: 1, disc: 'olymp-pegasus', desk: 'wood', extra: [extra(margin(4), 'olymp-laurel'), extra(shot(4), 'olymp-owl')] },
  { n: 16, chapter: 3, title: 'Лабиринт', boss: 'Сторож Лабиринта', line: 'Отсюда так просто не выходят. Обойди на две.', mode: 'bat', stackSize: 10, botLevel: 'hard', margin: 2, disc: 'olymp-minotaur', desk: 'wood', extra: [extra(margin(4), 'olymp-cyclops'), extra(clean, 'olymp-centaur')] },
  { n: 17, chapter: 3, title: 'Подземное царство', boss: 'Перевозчик', line: 'Плата за переправу — фишками. Без биты.', mode: 'throw', stackSize: 14, botLevel: 'hard', margin: 2, disc: 'olymp-cerberus', desk: 'wood', extra: [extra(margin(5), 'olymp-harpy'), extra(shot(3), 'olymp-medusa')] },
  { n: 18, chapter: 3, title: 'Сокровищница', boss: 'Хранитель Олимпа', line: 'Молнии у меня свои. Обойди на три — если сможешь.', mode: 'bat', stackSize: 14, botLevel: 'hard', margin: 3, disc: 'olymp-poseidon', desk: 'wood', extra: [extra(margin(6), 'olymp-trident'), extra(clean, 'olymp-athena')] },
] as const;

export function getDistrictLevel(n: number): DistrictLevel | undefined {
  return DISTRICT_LEVELS[n - 1];
}

export function districtLevelsByChapter(chapter: number): DistrictLevel[] {
  return DISTRICT_LEVELS.filter((l) => l.chapter === chapter);
}

export function isDistrictLevelWon(level: DistrictLevel, playerScore: number, botScore: number): boolean {
  return playerScore - botScore >= level.margin;
}

export function describeDistrictExtraGoal(goal: DistrictExtraGoal): string {
  switch (goal.kind) {
    case 'margin': return `обойди на ${goal.n}`;
    case 'shot': return `победи за ${goal.n} ход(а/ов)`;
    case 'clean': return 'чистая победа';
    default: return '';
  }
}
