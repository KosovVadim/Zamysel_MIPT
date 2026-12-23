# Подключение Supabase после публикации

## Текущий проект уже подготовлен

Агент применил миграции в существующем Supabase `zamysel` (`jdhxysmxfucamlrwqwst`), создал шесть приватных таблиц с RLS, bucket `zamysel-private` и развернул `zamysel-files`. Миграции в репозитории переименованы в соответствии с реальными версиями из истории Supabase: повторять создание схемы не требуется. Первоначальный bootstrap-доступ оператора сохранён в приватном `.local/production-bootstrap.json` текущей рабочей среды; токен в Git и чат не попадал.

Известные публичные адреса подставляются сервером автоматически:

- Supabase: `https://jdhxysmxfucamlrwqwst.supabase.co`.
- Файловая функция: `https://jdhxysmxfucamlrwqwst.supabase.co/functions/v1/zamysel-files`.
- MCP: `https://zamysel-five.vercel.app/mcp`.

**Осталось только в Vercel → zamysel → Settings → Environment Variables → Production добавить два секрета и выполнить Redeploy:**

| Имя | Откуда взять |
| --- | --- |
| `DATABASE_URL` | Supabase → Connect → Transaction pooler, порт 6543; подставить пароль БД и URL-кодировать специальные символы |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → API Keys → legacy `service_role` (серверный ключ) |

Доступные инструменты Supabase не возвращают пароль БД/service-role key. Vercel API текущего подключения отклоняет чтение и запись env нового проекта с 404, хотя сам публичный деплой работает. Секреты не запрашиваются в чате; их нужно сохранить непосредственно в настройках сервера либо предоставить агенту защищённую конфигурацию вне чата. После настройки `npm run check:cloud` должен подтвердить `/ready = 200`, `/mcp` без токена = 401. Затем можно создавать рабочий проект через MCP с выданным bootstrap.

Оставшаяся часть документа — полная инструкция для новой установки или переноса, не список уже выполненных действий.

## Что уже готово без Supabase

В репозитории реализованы MCP, авторизация, изоляция проектов, версии, синхронизация, задачи, скиллы, транспорт файлов, миграции и тесты. Облачная точка входа стартует без ключей:

| Запрос | До подключения Supabase | После настройки и миграции |
| --- | --- | --- |
| `GET /` или `/health` | `200`, `state=setup_required` | `200`, `state=configured` |
| `GET /ready` | `503 SETUP_REQUIRED` | `200`, если соединение и схема БД доступны |
| `/mcp` | `503 SETUP_REQUIRED`, данные не принимаются | MCP с обязательным bearer; без токена `401` |

`/health` подтверждает запуск приложения, а не доступность БД. Там видны только имена недостающих переменных, без значений. Бизнес-операции до настройки заблокированы; временной БД на Vercel нет. Веб-интерфейс не создаётся.

## 1. Создать ресурсы и локальную приватную конфигурацию

Создайте Supabase-проект. В его настройках возьмите transaction pooler connection string (обычно порт 6543), URL API и серверный service-role key. Они нужны только вам, локальной CLI и Vercel runtime; не отправляйте их в чат и не добавляйте в Git.

Скопируйте `.env.example` в `.env`, задайте:

```dotenv
ZAMYSEL_MODE=production
PUBLIC_URL=https://zamysel-five.vercel.app
DATABASE_URL=postgresql://<user>:<url-encoded-password>@<pooler-host>:6543/postgres
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<server-secret>
FILE_GATEWAY_URL=https://<ref>.supabase.co/functions/v1/zamysel-files
```

Подтверждённый production domain — `https://zamysel-five.vercel.app`. При смене домена проверьте Vercel → `zamysel` → Settings → Domains; файл `.local/deployment.json`, если публикация выполнена CLI, содержит URL последнего деплоя. `PUBLIC_URL` — origin без `/mcp`.

## 2. Применить схему и развернуть файловый транспорт

```bash
npm ci
npm run admin -- migrate
```

Команда применяет обе SQL-миграции: приватные таблицы/RLS и приватный bucket `zamysel-private`. Альтернативный способ — Supabase CLI `supabase link --project-ref <ref>` и `supabase db push`; выберите один способ миграции.

Авторизуйте свою Supabase CLI и выполните из корня репозитория:

```bash
supabase functions deploy zamysel-files --project-ref <ref> --no-verify-jwt
```

Gateway проверяет собственный отзываемый bearer-токен через БД при каждом PUT/GET. Флаг не открывает файлы публично. `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` предоставляются стандартным окружением Edge Function. Байты идут напрямую через Supabase, не через Vercel.

## 3. Настроить уже опубликованный Vercel-проект

В Vercel → `mysleteam` → `zamysel` → Settings → Environment Variables добавьте:

| Имя | Тип | Среда |
| --- | --- | --- |
| `DATABASE_URL` | Secret / Sensitive | Production |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret / Sensitive | Production |
| `SUPABASE_URL` | Config | Production |
| `FILE_GATEWAY_URL` | Config | Production |
| `PUBLIC_URL` | Config | Production, постоянный origin |
| `ZAMYSEL_MODE` | Config, `production` | Production |

После изменения переменных выполните Redeploy. Для Preview используйте отдельные тестовые ресурсы, если они нужны; production secrets туда не копируются автоматически.

```bash
npm run check:cloud -- https://zamysel-five.vercel.app
```

Ожидается `200` на `/ready`, а обращение к `/mcp` без токена — `401`. Ошибка `DEPENDENCY_UNAVAILABLE` означает, что нужно проверить соединение, TLS, пароль и миграцию; ответ не раскрывает секреты. Проверка `/ready` относится к БД и схеме; реальные загрузки проверяются следующими командами.

## 4. Выпустить bootstrap и подключить админа

С production `.env` на своём компьютере:

```bash
npm run admin -- bootstrap .local/production-bootstrap.json
```

Задайте `MCP_URL=https://<домен>/mcp` в окружении терминала. Bash: `export MCP_URL=...`; PowerShell: `$env:MCP_URL="https://<домен>/mcp"`.

```bash
npm run mcp -- --credentials .local/production-bootstrap.json --out .local/production-project.json project_create '{"name":"Наш проект","context":"# Контекст\nЦель проекта"}'
```

В PowerShell при проблемах с передачей JSON используйте файл/кавычки по синтаксису вашей оболочки; для подключения через Codex сам JSON в терминале не требуется. Bootstrap можно подключить к Codex как bearer, поручить ему `project_create`, сохранить выданный adminToken приватно и переключить подключение на него.

Для админского подключения в PowerShell:

```powershell
$env:ZAMYSEL_TOKEN = (Get-Content .local/production-project.json -Raw | ConvertFrom-Json).adminToken
codex mcp add zamysel --url https://<домен>/mcp --bearer-token-env-var ZAMYSEL_TOKEN
codex
```

Скажите агенту прочитать `guide` и выполнить `sync` с projectId из `.local/production-project.json`. Добавьте двух участников инструментом `members`.

## 5. Проверить исходные байты файла

С тем же `MCP_URL`:

```bash
npm run transfer -- upload --credentials .local/production-project.json --path files/case.pdf --file examples/case.pdf --version 0
npm run transfer -- download --credentials .local/production-project.json --path files/case.pdf --file .local/cloud-copy.pdf
npm run test:codex -- --credentials .local/production-project.json
```

Повторите исходный приёмочный сценарий для двух участников: права на чужие документы, общий контекст, stale write, удаление PDF и отзыв доступа. Вся логика уже проверена локально; фактическую конфигурацию вашего нового Supabase проверяет этот облачный прогон.
