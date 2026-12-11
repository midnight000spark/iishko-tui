type Stage = "settings" | "config" | "catalog" | "schema" | "plan" | "write"

const MESSAGES: Record<Stage, string> = {
  settings: "Не удалось сохранить выбранный ранг или настройки во внутреннем хранилище OpenCode. Обновление остановлено до записи моделей. Проверьте доступность хранилища настроек OpenCode и повторите выбор.",
  config: "Не удалось проверить локальную конфигурацию. Проверьте права доступа и формат файла: providers.<id>.settings.baseURL должен явно указывать на https://api.reformboss.com/v1 (или https://reformboss.com/v1), а models — находиться в том же файле. Исключите конфликтующие project/inline-настройки; для другого файла задайте абсолютный configPath.",
  catalog: "Не удалось получить пригодные для обновления публичные данные каталога reformboss.com. Возможны недоступность сайта, сетевой отказ, неверный формат или устаревшие данные. Проверьте доступность сайта и повторите позже. Проверьте также страницу /pricing. Изменения моделей не записаны; менять baseURL провайдера по этой ошибке не нужно.",
  schema: "Не удалось загрузить или применить официальную схему OpenCode/models.dev. Возможны сетевой отказ, изменение схемы или несоответствие локального конфига. Изменения моделей не записаны. Проверьте доступность источников и соответствие конфигурации схеме.",
  plan: "Не удалось подготовить безопасный предпросмотр обновления. Изменения моделей не записаны. Создайте новый предпросмотр; при повторении сообщите об ошибке подготовки плагина.",
  write: "Не удалось завершить безопасную запись локального конфига. Файл мог измениться, блокировка могла быть занята или проверка доступа могла отказать. Если запись уже началась, проверьте файл и бэкап перед повтором. Если процесс OpenCode ранее аварийно завершился, убедитесь в отсутствии активного обновления и удалите зависший файл *.iishko.lock рядом с конфигом. Создайте новый предпросмотр; не обходите проверки.",
}

class StageFailure extends Error {
  constructor(readonly stage: Stage) { super("operation stage failed") }
}

export function isStageFailure(error: unknown): boolean {
  return error instanceof StageFailure
}

/** Only fixed local labels cross this boundary, never arbitrary error text or causes. */
export async function atStage<Value>(stage: Stage, operation: () => Value | Promise<Value>): Promise<Value> {
  try { return await operation() } catch (error) {
    if (error instanceof StageFailure) throw error
    throw new StageFailure(stage)
  }
}

export function failureMessage(error: unknown): string {
  const message = error instanceof StageFailure ? MESSAGES[error.stage]
    : "Не удалось завершить операцию интерфейса плагина. Повторите команду; при повторении сообщите, какое окно было открыто."
  return `${message} Содержимое конфига и текст системных ошибок не выводятся.`
}
