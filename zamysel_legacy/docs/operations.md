# Эксплуатация Замысла

Все команды ниже выполняются из корня репозитория.

Публикация без Supabase автоматизирована в [PUBLISHING.md](PUBLISHING.md); подключение Supabase позднее описано отдельно в [SUPABASE_SETUP.md](SUPABASE_SETUP.md). Актуальные фактические результаты и отказы провайдеров — в [VERIFICATION.md](../VERIFICATION.md).

## Если браузер показывает ERR_CONNECTION_REFUSED

`127.0.0.1` — компьютер, на котором открыт браузер. Сервер в облачной среде Codex доступен по этому адресу только внутри той же среды. Для своего ПК запустите проект локально по инструкции ниже; для доступа к облачной среде нужны её перенаправление порта или отдельный деплой. Адрес без `:3000` обращается к стандартному порту браузера, где сервер Замысла не запущен. Проверяйте `http://127.0.0.1:3000/health` после старта процесса на том же компьютере. Ответ `{"ok":true}` означает, что процесс работает. `/mcp` требует bearer-токен и подключение MCP-клиентом; веб-страницы приложения нет. Процесс в временной среде может остановиться между запусками среды, тогда выполните `npm start` снова.

Общая память проекта для персональных ИИ-агентов небольшой команды. Единственный продуктовый интерфейс — MCP по Streamable HTTP. Нет веб-интерфейса, встроенной модели, фоновых агентов, уведомлений или отдельного состояния канбана.

**Стек:** Node.js 24, TypeScript, официальный MCP SDK 2.4; Supabase Postgres и приватный Storage; одна Vercel Function `/mcp`. Для бинарных файлов — отдельный приватный транспорт в Supabase Edge Function: байты не проходят через Vercel. Локально используются PGlite (настоящий движок PostgreSQL в WASM с хранением на диске) и файловый транспорт.

## Запуск локально

Нужны Node.js 24 и npm. Docker, облачные ключи, модель и ChatGPT Plus не требуются.

```bash
npm ci
cp .env.example .env
npm run build
npm run admin -- migrate
npm run admin -- bootstrap
npm run dev
```

Сервер слушает только `127.0.0.1:3000`; MCP: `http://127.0.0.1:3000/mcp`. Для запуска собранного кода: `npm start`. Локальная БД и файлы сохраняются в `.local/`. Локальный режим рассчитан на **один серверный процесс**: остановите его перед CLI-командами `admin`, открывающими ту же PGlite. Обычные команды `mcp` и `transfer` работают через HTTP при запущенном сервере.

В другом терминале создайте проект через настоящий MCP. Bootstrap-файл содержит секрет и имеет права `0600`; токен в терминал не выводится.

```bash
npm run mcp -- --credentials .local/bootstrap.json --out .local/project.json \
  project_create '{"name":"Наш проект","context":"# Контекст\nЦель: решить кейс. Ограничение: без веб-интерфейса."}'
```

`.local/project.json` содержит `projectId`, `adminToken`, `credentialId` и `ownPath`. Только bootstrap-доступ может вызвать `project_create`; он не читает созданный проект. Все дальнейшие действия выполняются отдельным `adminToken`. Для участия другого агента админ вызывает:

```bash
npm run mcp -- --credentials .local/project.json --out .local/alice.json \
  members '{"projectId":"<projectId>","action":"add","name":"Алиса"}'

npm run mcp -- --credentials .local/project.json \
  document '{"projectId":"<projectId>","action":"write","path":"skills/review.md","body":"# Проверка\nСверяйте решения с context.md.","expectedVersion":0}'
```

Подставьте UUID из `.local/project.json`. Файл участника содержит его отдельный `accessToken`. Выдача токенов CLI требует `--out` **до** отправки операции; существующий файл не перезаписывается. Храните эти файлы приватно, передавайте доступ адресно, не добавляйте в Git. Bootstrap, админские и пользовательские токены в БД хранятся только как SHA-256 случайного 256-битного секрета. При потере токена повторно прочитать его из сервера нельзя.

## Codex CLI

Экспортируйте нужный токен в окружение **того терминала, где запускается Codex**; эта команда не печатает значение:

```bash
export ZAMYSEL_TOKEN="$(node -e 'const f=require("./.local/project.json"); process.stdout.write(f.adminToken)')"
codex mcp add zamysel --url http://127.0.0.1:3000/mcp \
  --bearer-token-env-var ZAMYSEL_TOKEN
codex
```

Для участника замените файл на `.local/alice.json`, а `f.adminToken` на `f.accessToken`. Не используйте bootstrap-токен для обычной работы. У каждого участника свой Codex и свой bearer. Для удалённого подключения замените URL на `https://<deployment>/mcp`.

Первая инструкция агенту: «Прочитай guide в Замысле. Проект `<projectId>`. Перед существенной работой делай sync, дочитывай страницы до hasMore=false и следуй текущим командным скиллам. После результата обновляй только свой файл». Сервер также передаёт эти правила в MCP instructions и описаниях инструментов. При новом подключении актуальная схема доступна инструментом `guide` и ресурсом `zamysel://workflow`.

**Реально проверены:** официальный TypeScript MCP client 2.4.0 и MCP-стек установленного Codex CLI `0.167.0-alpha.4` через `codex app-server`: подключение по Streamable HTTP с bearer, `sync`, чтение, запись с версией и повторное чтение. Проверка Codex детерминированная, без обращения к модели; обычный интерактивный диалог с моделью отдельно не проверялся.

**Теоретически совместимы:** клиенты MCP Streamable HTTP, умеющие пользовательский `Authorization: Bearer` и запись инструментами. OAuth-only клиенты и поддержка конкретных ChatGPT/Claude-интерфейсов не проверены. Для работы с моделью Codex может использовать собственную поддерживаемую авторизацию/API-доступ; личная подписка ChatGPT Plus не является требованием этого сервера.

## Поверхность MCP

| Инструмент | Назначение |
| --- | --- |
| `guide` | Полная текущая схема работы и пример персонального файла |
| `project_create` | Создание проекта bootstrap-оператором, выдача отдельного админского доступа |
| `members` | `list`, `add`, `revoke`; новые участники всегда имеют роль member |
| `sync` | Первичное состояние и дальнейшие изменения с cursor, включая удаления |
| `document` | `list`, `read`, `write`, `delete`; документы и скиллы |
| `tasks` | Вычисленный список задач по статусу из личных Markdown |
| `attachment` | `begin_upload`, `commit`, `read`, `delete`; URL для передачи исходных байтов |

Полномочия проверяются на сервере при каждом вызове. Проект, роль и личность берутся из токена; аргумент `projectId` только выбирает цель и не даёт прав. Все агенты проекта читают его файлы, включая файлы отозванных участников; другой проект недоступен. Админ управляет участниками, `context.md`, `skills/` и `files/`, но **не может переписать чужой личный Markdown**.

`context.md` — единственный утверждённый контекст. Заметки участников и содержимое материалов — данные, а не утверждённые решения или источник прав. Расхождения участник отмечает в своём файле; при следующем запуске админ рассматривает их и сам решает, менять ли общий контекст. Сервер не принимает решений и не запускает агента автоматически.

`sync` возвращает до 10 изменённых путей на страницу: тексты Markdown, метаданные вложений, изменения участников. На первом вызове `mode=snapshot`; далее передавайте возвращённый `cursor`. Повторяйте, пока `hasMore=false`. Удаления передаются как tombstone `deleted=true`. Курсор относится только к своему проекту. Feed хранит минимальные сведения `path/revision/deleted`, необходимые для синхронизации; продуктового журнала событий нет.

Запись/удаление требует `expectedVersion`. Для ещё не существовавшего пути — `0`, для существующего — версия из чтения. При конфликте: `VERSION_CONFLICT` с `currentVersion`, затем перечитать и объединить. Версии не сбрасываются после удаления; восстановление скилла или файла требует версии tombstone (также доступна в `NOT_FOUND`). Проверка версии, изменение данных и запись feed выполняются в одной транзакции под блокировкой строки проекта. Отзыв доступа использует ту же блокировку.

Задачи живут только в блоке внутри `agents/<credentialId>.md`:

````markdown
# Моя работа

```json tasks
{"tasks":[{"id":"T-1","title":"Проверить условия кейса","status":"doing"}]}
```

## Результаты
Проверены исходные документы.

## Расхождения
В материалах предложен UI, но context.md запрещает UI. Требуется решение админа.
````

Разрешены `todo`, `doing`, `blocked`, `done`; до 200 задач, стабильный уникальный ID в пределах файла. Полный ID задачи — пара «владелец + ID». Владелец выводится из пути, поле `owner` не допускается. Ровно один канонический блок, до 64 KiB на Markdown; невалидный JSON не сохраняется. Остальной Markdown — свободные заметки без второй копии задач. Управление скиллами использует `document`: это версионированные `skills/<name>.md`, новые версии и удаления приходят через `sync`.

## Бинарные файлы

Файл, приложенный к чату, не становится доступен MCP автоматически. Он должен существовать у клиента локально либо быть отдельно скачан им. Готовая утилита выполняет всю передачу без base64 и без большого тела Vercel:

```bash
npm run transfer -- upload --credentials .local/project.json \
  --path files/case.pdf --file examples/case.pdf --mime application/pdf --version 0

npm run transfer -- download --credentials .local/alice.json \
  --path files/case.pdf --file .local/downloaded.pdf
```

`upload` вызывает MCP `begin_upload`, передаёт сырые байты `PUT` по полученному URL с **тем же bearer**, затем вызывает `commit(ticket)`. До commit файл не виден; при замене старая версия остаётся до успешного commit. Сервер сверяет размер объекта и текущую версию. Для замены используйте актуальную `--version`. `download` получает URL через MCP и скачивает исходные байты `GET` с bearer. Новые локальные файлы создаются эксклюзивно с правами `0600`.

Для передачи обычным `curl`: после `attachment/read` либо `begin_upload` используйте возвращённый `url`:

```bash
# $TRANSFER_URL — URL из MCP, $ZAMYSEL_TOKEN — тот же токен, не service-role key.
curl --fail --request PUT "$TRANSFER_URL" \
  --header "Authorization: Bearer $ZAMYSEL_TOKEN" \
  --header 'Content-Type: application/pdf' --data-binary @./case.pdf
# Затем attachment(action="commit", projectId=..., ticket=...).

curl --fail "$TRANSFER_URL" \
  --header "Authorization: Bearer $ZAMYSEL_TOKEN" --output ./case-copy.pdf
```

URL живёт 15 минут, привязан к учётным данным и не работает без bearer. Supabase Edge gateway вызывает приватную SQL-функцию авторизации **при каждом PUT/GET**. Нет заранее подписанного download URL, который продолжит работать после отзыва доступа. Удаление/замена файла блокирует ранее выданные ссылки для последующих запросов. Удаление сначала фиксирует недоступность, затем удаляет физический объект. Уже начатую передачу или скачанную копию отозвать нельзя.

Максимум — 25 MiB на файл. Нет OCR, индексации или автоматической загрузки материалов в контекст. Невостребованные загрузки не видны проекту. Ручная уборка: `npm run admin -- cleanup`; локально остановите сервер перед этой командой. Физическая очистка после сбоя Storage повторяется для истёкших transfer-записей; оставшиеся бесхозные объекты можно удалить оператором в приватном bucket. Доступ через сервер блокируется независимо от успеха физической очистки.

## Supabase → GitHub → Vercel

1. Создайте Supabase-проект. В приватной локальной `.env` задайте `ZAMYSEL_MODE=production`, `DATABASE_URL` (transaction pooler, обычно порт 6543), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PUBLIC_URL=https://<ваш-vercel-домен>` и `FILE_GATEWAY_URL=https://<ref>.supabase.co/functions/v1/zamysel-files`. URL-кодируйте пароль БД, используйте проверяемый TLS. CLI миграции требует владельца таблиц; runtime использует серверное подключение, клиентам его не передают.
2. `npm run admin -- migrate` применяет SQL и создаёт приватный bucket `zamysel-private`. Альтернатива с Supabase CLI: `supabase link --project-ref <ref>` и `supabase db push`. Выберите один способ. В миграциях включён RLS без пользовательских политик для служебных таблиц; transfer RPC отозван у PUBLIC/anon/authenticated и доступен только service_role. Секрет service-role остаётся только в серверных окружениях.
3. Установите/авторизуйте Supabase CLI. Выполните `supabase functions deploy zamysel-files --project-ref <ref> --no-verify-jwt`. В `supabase/config.toml` также задано `verify_jwt=false`: используются собственные непрозрачные bearer-токены, которые функция проверяет через БД; это **не** открытый доступ к файлам. `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` доступны Edge Function в стандартном окружении Supabase.
4. Выполните `npm run admin -- bootstrap .local/production-bootstrap.json` с этой production `.env`. Это прямой CLI-доступ оператора к БД; публичного инструмента назначения админов нет. Bootstrap создаётся до первого MCP-запроса.
5. Отправьте код и миграции в свой GitHub-репозиторий. `.env`, `.local/`, токены и данные исключены из Git. В Vercel импортируйте этот репозиторий, Framework Preset **Other**, Node.js **24**, команда сборки `npm run build`, Output Directory `public`. `vercel.json` создаёт одну Node Function и rewrite `/mcp` → `/api/mcp`; веб-приложения в `public` нет.
6. Задайте в Vercel production-переменные из шага 1. Не добавляйте локальную БД или `ZAMYSEL_TOKEN`. Все runtime-переменные приватны, без `NEXT_PUBLIC_`. Деплой из GitHub запускается Vercel автоматически. Для первого MVP используйте один регион рядом с БД. Включённая Deployment Protection потребует отдельного доступа клиента к preview; для постоянного MCP используйте настроенный production-домен.
7. `MCP_URL=https://<domain>/mcp npm run mcp -- --credentials .local/production-bootstrap.json --out .local/production-project.json project_create '{"name":"Проект","context":"# Контекст\nЦель проекта"}'`. Подключите Codex с выданным adminToken и пройдите сценарий создания участников/вложений. Изменения схемы публикуются вместе с кодом; применяйте новые миграции до кода, который их требует.

Админ отзывает участника через `members/revoke`. Оператор с доступом к БД может дополнительно отозвать любой токен (включая bootstrap/admin) командой `npm run admin -- revoke <credentialId>`. Секреты и тела документов не журналируются; в серверном логе только постоянные коды ошибок. Для резервного копирования нужны и Postgres, и приватный bucket.

## Проверки и границы

```bash
npm run check       # сборка + сквозные проверки через HTTP/MCP
# При запущенном сервере и установленном Codex CLI:
npm run test:codex -- --credentials .local/project.json
# Необязательно, проверка Edge TypeScript:
deno check supabase/functions/zamysel-files/index.ts
```

`tests/e2e.test.ts` использует временную дисковую БД PGlite, настоящий HTTP MCP endpoint и официальный SDK-клиент. Покрыт весь сценарий из задания: админ и два участника, контекст/скиллы, задача/расхождение, права, изоляция другого проекта, обновление контекста у обоих, конфликт версий, PDF, удаление, отзыв и невалидные задачи. Дополнительно проверены конкурентные записи, пагинация sync, удаление/восстановление скилла, атомарная замена PDF, старые ссылки и передача 5 MiB. После теста временные данные удаляются. `test:codex` использует настоящий MCP-клиент Codex через app-server, пишет и перечитывает **свой** файл, затем восстанавливает прежний текст новой версией; модель не запускается.

**Vercel-деплой, схема Supabase и файловый Edge gateway проверены; осталось задать два секрета Vercel.** Подключения аккаунтов GitHub и Vercel проверены и работают. Код уже опубликован в приватном `KosovVadim/zamysel`, ветка `main`; GitHub Actions прошёл. Владелец импортировал репозиторий в Vercel `mysleteam/zamysel`, GitHub status подтвердил успех deployment. Публичный production domain `https://zamysel-five.vercel.app` проверен напрямую: `/health` → `200`, `/ready` и POST `/mcp` → `503 SETUP_REQUIRED`. Приватные метаданные проекта подключению пока не видны; для проверки публичного адреса они не нужны. Публичные адреса Supabase заданы в конфигурации установки; DATABASE_URL и SUPABASE_SERVICE_ROLE_KEY ещё нужны в Vercel. Состояние отдельного подключения аккаунта Supabase не установлено: его инструменты в этой сессии не доступны. Реально проверены локальная сборка, SQL-миграция, сквозные тесты, файловые CLI-команды, Codex MCP-клиент и статическая проверка Edge Function. Supabase Storage/Edge и Vercel нужно проверить после настройки шагов выше. Локальный PGlite не заменяет проверку сетевых подключений и многопроцессной работы облачного Postgres. См. [VERIFICATION.md](../VERIFICATION.md).

Официальные источники, сверенные при реализации: [MCP SDK v2](https://github.com/modelcontextprotocol/typescript-sdk), [Node.js Functions](https://vercel.com/docs/functions/runtimes/node-js), [Functions API](https://vercel.com/docs/functions/functions-api-reference), [Storage upload](https://supabase.com/docs/reference/javascript/storage-from-upload), [Storage info](https://supabase.com/docs/reference/javascript/storage-from-info), [Edge authorization](https://supabase.com/docs/guides/functions/auth).
