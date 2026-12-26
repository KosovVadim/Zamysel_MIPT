# Общий стенд «Замысла»

Для локального запуска достаточно встроенной PGlite. Compose нужен для воспроизводимого стенда с отдельным PostgreSQL. База и файлы хранятся в отдельных томах, модель поиска входит в образ. Снаружи приложение принимает запросы через HTTPS-прокси на том же сервере. PostgreSQL доступен внутри сети Compose, а порт приложения привязан к loopback.

## Локальный прогон с PostgreSQL

Создайте отдельный файл переменных с правами 600. Не записывайте пароль в репозиторий.

```bash
umask 077
cat > .env.compose <<EOF_ENV
ZAMYSEL_DB_PASSWORD=$(openssl rand -hex 24)
ZAMYSEL_HTTP_PORT=43128
PUBLIC_URL=http://localhost:43128
EOF_ENV

docker compose --env-file .env.compose up -d --wait --build
docker compose --env-file .env.compose run --rm app npm run demo
curl --fail http://localhost:43128/ready
```

Команда демо печатает путь к JSON с логинами. Он доступен в сервисе `app` по адресу `/var/lib/zamysel/data/demo-accounts.json`. Для пилота сотрудник открывает карточку задачи, добавляет связанные записи через «Связать с контекстом» и передаёт сводку или ссылку коллеге с доступом к проекту.

Поиск по смыслу включён сразу: модель скачивается при сборке образа. Процессу нужно около 700 МБ памяти. Если её мало, задайте `EMBEDDINGS=off`, останется поиск по словам. Поле `search` в `/ready` показывает `hybrid` или `words`, во втором случае `searchOff` называет причину.

## Командный стенд по HTTPS

На сервере с Docker и Compose назначьте домен и направьте его DNS на сервер. Установите HTTPS-прокси Caddy на том же сервере. Пример Caddyfile для выбранного домена

```caddyfile
zamysel.example.org {
    reverse_proxy 127.0.0.1:43128
}
```

В файле окружения стенда задайте `ZAMYSEL_MODE=production`, `PUBLIC_URL=https://zamysel.example.org`, `ZAMYSEL_HTTP_PORT=43128`, отдельный URL-безопасный `ZAMYSEL_DB_PASSWORD` и стабильный `APP_SECRET` длиной от 32 символов. Для обоих секретов подходит вывод `openssl rand -hex 32`. Храните файл с правами 600. Для выделенного стенда заведите отдельное имя проекта Compose, чтобы его тома были изолированы от демо.

```bash
docker compose -p zamysel-team --env-file .env.team up -d --wait db
docker compose -p zamysel-team --env-file .env.team build app
docker compose -p zamysel-team --env-file .env.team run --rm app npm run migrate
docker compose -p zamysel-team --env-file .env.team up -d --wait app
docker compose -p zamysel-team --env-file .env.team exec app npm run user -- --login ivanova --name "Анна Иванова"
curl --fail https://zamysel.example.org/ready
```

Первому владельцу передайте пароль приватно и удалите временный файл аккаунта из тома `data` после передачи. Остальные могут зарегистрироваться на экране входа и вступить в командный проект по приглашению. MCP-клиентам передайте `https://zamysel.example.org/mcp`. Проверьте вход через браузер, приглашение второго участника и подключение MCP через внешний HTTPS-адрес. Команда `npm run demo` предназначена для локального режима.

## Обновление и резервная копия

Держите один экземпляр приложения. Для согласованной копии остановите `app`, снимите `pg_dump -Fc` из контейнера `db` и архив тома `files`. Храните их вместе с номером коммита и архивом файла окружения в защищённом месте. Перед обновлением сохраните копию, соберите новый образ, примените миграции и запустите приложение через `up -d --wait app`. Проверяйте `/ready` и вход по внешнему URL после каждого обновления.

## Railway через GitHub Actions

При каждом push в `main` и при ручном запуске **CI → Run workflow** на `main` GitHub Actions проверяет типы, PGlite, PostgreSQL, Chromium и сборку Docker. Задание **Deploy to Railway** запускается только после успеха **Tests and container**. Для pull request выполняются только проверки. Повтор старого запуска не откатывает приложение. Перед отправкой GitHub сверяет SHA с текущей вершиной `main`.

1. Создайте PostgreSQL и отдельный сервис приложения в постоянном окружении Railway. Для этого способа публикации используйте пустой сервис с загрузкой через CLI. Чтобы не запускать два деплоя одного коммита, отключите автоматическую публикацию напрямую из GitHub в настройках Railway, если она была включена.
2. Создайте HTTPS-адрес приложения в Railway. Задайте переменные сервиса: `ZAMYSEL_MODE=production`, `PUBLIC_URL` с точным HTTPS-адресом, `DATABASE_URL` как ссылку на приватную переменную базы, `APP_SECRET` (стабильный секрет от 32 символов) и `EMBEDDINGS=local`. Сервису нужно не меньше 1 ГБ памяти. Не задавайте `MODELS_DIR`: модель уже лежит в образе.
3. Подключите постоянный том приложения по пути `/var/lib/zamysel`. Задайте `RAILWAY_RUN_UID=0`, чтобы процесс мог писать в том Railway. База использует собственный том. На плане с одним постоянным томом полноценному стенду понадобится отдельное постоянное хранилище для одного из сервисов. Перед подключением тарифа проверьте его лимиты и стоимость.
4. В Railway создайте Project Token для этого окружения. В GitHub откройте **Settings → Secrets and variables → Actions**. Сначала сохраните токен в [секрете репозитория](https://github.com/KosovVadim/Zamysel_MIPT/settings/secrets/actions) `RAILWAY_TOKEN`. Затем задайте [переменную репозитория](https://github.com/KosovVadim/Zamysel_MIPT/settings/variables/actions) `RAILWAY_SERVICE_ID` со значением ID сервиса приложения. Пока ID не задан, GitHub пропускает деплой с предупреждением. Если ID задан, а токена нет, деплой завершится ошибкой.
5. Для первой выкладки откройте [CI](https://github.com/KosovVadim/Zamysel_MIPT/actions/workflows/ci.yml), выберите **Run workflow** и ветку `main`. Проверьте результат задания **Deploy to Railway** и ответ `GET /ready`. Railway собирает Dockerfile из файлов проверенного коммита, выполняет `npm run migrate` и проверяет `/ready` по правилам `railway.toml`.
6. После первого запуска создайте владельца командой `npm run user -- --login ivanova --name "Анна Иванова"` в контейнере приложения. Пароль передайте лично. MCP-адрес сервиса — `<PUBLIC_URL>/mcp`.

После подключения новые коммиты в `main` проходят тесты, миграции и проверку готовности без ручного запуска деплоя. Проверьте в `/ready`, что `search` равен `hybrid`. Если там `words`, причину называет `searchOff`: `EMBEDDINGS=off` меняется в переменных сервиса. После включения записи, созданные раньше, доиндексируются сами, остаток виден в `queue.pending`.

Если сервис связан с репозиторием напрямую, Railway публикует без подтверждения только коммиты людей, чей GitHub привязан к Railway. Остальные ждут кнопки **Approve** в карточке сервиса, и стенд отстаёт от `main`. Варианты: подтвердить деплой, привязать GitHub автора к Railway или задать `RAILWAY_SERVICE_ID` из шага 4, тогда публикует GitHub Actions.

Документация: [Railway CLI в CI](https://docs.railway.com/cli/deploying), [конфигурация Railway](https://docs.railway.com/config-as-code), [права тома](https://docs.railway.com/volumes).

## Вход через GitHub и Google

В настройках OAuth-приложения GitHub или веб-клиента Google укажите точный адрес возврата от `PUBLIC_URL` приложения. Для теста и production удобно использовать разные OAuth-клиенты.

| Провайдер | Адрес возврата | Переменные сервиса приложения |
| --- | --- | --- |
| GitHub | `<PUBLIC_URL>/auth/social/github/callback` | `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET` |
| Google | `<PUBLIC_URL>/auth/social/google/callback` | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` |

Кнопка входа появляется при наличии обоих значений провайдера. Храните секреты в переменных Railway. После выкладки откройте форму входа в отдельном сеансе, проверьте вход новым и возвращающимся пользователем, создание собственного проекта и вступление по приглашению.

Первый вход через провайдера создаёт личную учётную запись с пустым списком проектов. Пользователь может создать свой проект или принять приглашение. GitHub и Google идентифицируют аккаунты по своим постоянным идентификаторам. Для существующей учётной записи с паролем сохраняется прежний вход.

[Создание OAuth-приложения GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) · [Настройка OpenID Connect Google](https://developers.google.com/identity/openid-connect/openid-connect)
