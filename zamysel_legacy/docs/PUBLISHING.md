# Публикация без Supabase

Цель публикации задана в `deploy.config.json`: приватный `KosovVadim/zamysel`, Vercel team `mysleteam`, проект `zamysel`, Node.js 24. Скрипт не создаёт Supabase и не загружает локальные токены/данные. `.vercelignore` исключает `.local`, `.env`, временные файлы и исходные вложения чата.

## Одна команда

На компьютере с Node.js 24, Git, GitHub CLI (`gh`) и своей рабочей авторизацией Vercel CLI:

```bash
npm ci
npm run publish:cloud -- --plan
npm run publish:cloud
```

`--plan` выводит конкретные аккаунт, команду, имя проекта и действия, ничего не меняет. Публикация сначала проверяет учётные записи и чистый коммит `main`, затем выполняет все тесты, создаёт приватный репозиторий при необходимости, отправляет код без force push, создаёт/проверяет Vercel-проект, связывает Git и делает production deploy. Vercel CLI закреплён на `65.16.0`. При несовпадении существующих remote/команды/репозитория скрипт останавливается и не перенастраивает чужой проект.

Авторизация до запуска, если CLI ещё не настроены:

```bash
gh auth login
npm exec --yes --package=vercel@65.16.0 -- vercel login
```

Секреты вводятся в штатный процесс авторизации провайдера, не в аргументы скрипта и не в чат. Подключение приложения в Codex и авторизация CLI могут иметь разные права.

После успеха `.local/deployment.json` содержит URL, commit и идентификаторы. Автоматический `check:cloud` подтверждает `200 /health` и ожидаемое `503 SETUP_REQUIRED` на `/ready`/`/mcp`, пока Supabase не настроен. Это рабочий деплой с заблокированными бизнес-операциями, без подмены хранилища временной памятью.

CI в `.github/workflows/ci.yml` проверяет сборку, E2E и Edge TypeScript на push/PR; actions закреплены на commit SHA. Git-интеграция Vercel обеспечивает последующие автоматические деплои. Сам publish-скрипт выполняет локальные проверки до первой публикации; отдельный платный механизм Vercel Deployment Checks не включается.

## Текущее размещение

Репозиторий создан владельцем: [KosovVadim/zamysel](https://github.com/KosovVadim/zamysel), приватный, `main`. Код загружен и GitHub Actions прошёл. Создавать репозиторий повторно не требуется.

Владелец импортировал проект в [Vercel mysleteam/zamysel](https://vercel.com/mysleteam/zamysel). GitHub status подтверждает успешный деплой `e979aa1`. Build `npm run build`, Install `npm ci`, Output `public`, Node.js 24 заданы проектом. Схема Supabase и Edge gateway уже развёрнуты. Осталось задать два секрета Vercel: DATABASE_URL и SUPABASE_SERVICE_ROLE_KEY. Публичный production domain — `https://zamysel-five.vercel.app`; на нём проверены `/` и `/health` (`200`), `/ready` и POST `/mcp` (`503 SETUP_REQUIRED`). `npm run check:cloud` проверяет домен из `deploy.config.json`, если URL не передан явно и нет локального deployment-файла. Защита Vercel не менялась: публичный production domain работает напрямую, а сгенерированный адрес команды остаётся защищённым. Приватные метаданные проекта через подключение Vercel всё ещё недоступны.

## Если подключение провайдера запрещает создание

В этой сессии 14 ноября 2026 подтверждено чтение GitHub/Vercel, но создание новых ресурсов было отклонено:

- GitHub GraphQL `createRepository` и REST `POST /user/repos`: `403 Resource not accessible by integration`.
- Vercel `POST /v11/projects` в `team_KexbqDOy5eKf6szLwweFUFDS`: `403 You don't have permission to create the project`.
- Vercel inline production deployment (`POST /v13/deployments`) также отклонён с `403` при автоматическом создании проекта.
- Предложенный провайдером запасной путь Vercel CLI не имел своей авторизации и потребовал обычный login; новая авторизация в этой сессии не выполнялась.

Это ограничения конкретных операций подключений, а не отсутствие аккаунтов. Скрипт готов к выполнению с учётными данными, разрешающими создание. Существующие проекты пользователя не заменялись и не использовались для другого приложения.

Если репозиторий/проект создаются вручную, используйте имена и команду из `deploy.config.json`, затем снова выполните `npm run publish:cloud`: он умеет продолжить с существующими ресурсами. Не включайте и не меняйте ничего в Supabase на этом этапе.

После публикации единственный функциональный шаг — [подключение Supabase](SUPABASE_SETUP.md).
