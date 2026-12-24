# Общий стенд «Замысла»

Для локального запуска достаточно встроенной PGlite. Compose нужен для воспроизводимого стенда с отдельным PostgreSQL. База, файлы и модель хранятся в отдельных томах. Снаружи приложение принимает запросы через HTTPS-прокси на том же сервере. PostgreSQL доступен внутри сети Compose, а порт приложения привязан к loopback.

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

По умолчанию работает поиск по словам. Чтобы включить гибридный поиск, установите модель в общий том, добавьте `EMBEDDINGS=local` в файл окружения и пересоздайте приложение через `up -d --wait app`.

```bash
docker compose --env-file .env.compose run --rm --no-deps app npm run model
```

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

Первому владельцу передайте пароль приватно и удалите временный файл аккаунта из тома `data` после передачи. Остальные входят по приглашениям. MCP-клиентам передайте `https://zamysel.example.org/mcp`. Проверьте вход через браузер, приглашение второго участника и подключение MCP через внешний HTTPS-адрес. Команда `npm run demo` предназначена для локального режима.

## Обновление и резервная копия

Держите один экземпляр приложения. Для согласованной копии остановите `app`, снимите `pg_dump -Fc` из контейнера `db` и архив тома `files`. Храните их вместе с номером коммита и архивом файла окружения в защищённом месте. Том `models` можно восстановить командой установки модели. Перед обновлением сохраните копию, соберите новый образ, примените миграции и запустите приложение через `up -d --wait app`. Проверяйте `/ready` и вход по внешнему URL после каждого обновления.

## Railway через GitHub Actions

При открытии PR в `main` и при каждой отправке коммита в `main` GitHub запускает CI. Он проверяет типы, PGlite, PostgreSQL, Chromium и сборку Docker-образа. Railway собирает образ из того же Dockerfile. Перед выпуском Railway выполняет `npm run migrate` и ждёт успешного ответа `/ready`. Эти параметры заданы в `railway.toml`.

Первоначальная настройка проекта Railway выполняется один раз:

1. Создайте PostgreSQL и сервис приложения. Подключите к приложению этот репозиторий и ветку `main`. Включите **Wait for CI**. На стороне GitHub назначьте проверку **Tests and container** обязательной для слияния в `main`, если у вас есть права администратора репозитория.
2. Создайте HTTPS-адрес приложения в Railway. Задайте переменные сервиса: `ZAMYSEL_MODE=production`, `PUBLIC_URL` с точным HTTPS-адресом, `DATABASE_URL` как ссылку на приватную переменную базы, `APP_SECRET` (стабильный секрет от 32 символов) и `EMBEDDINGS=off` для минимальной конфигурации.
3. Подключите постоянный том приложения по пути `/var/lib/zamysel`. Задайте `RAILWAY_RUN_UID=0`, чтобы процесс мог писать в том Railway. База использует собственный том. На плане с одним постоянным томом полноценному стенду понадобится отдельное постоянное хранилище для одного из сервисов. Перед подключением тарифа проверьте его лимиты и стоимость.
4. После первого запуска создайте владельца командой `npm run user -- --login ivanova --name "Анна Иванова"` в контейнере приложения. Пароль передайте лично. MCP-адрес сервиса — `<PUBLIC_URL>/mcp`.

После подключения новые коммиты в `main` проходят тесты, миграции и проверку готовности без ручного запуска деплоя. Для гибридного поиска загрузите модель командой `npm run model` в работающем контейнере, задайте `EMBEDDINGS=local` и проверьте поле `search` в `/ready`.

Документация: [Wait for CI](https://docs.railway.com/deployments/github-autodeploys), [конфигурация Railway](https://docs.railway.com/config-as-code), [права тома](https://docs.railway.com/volumes).
