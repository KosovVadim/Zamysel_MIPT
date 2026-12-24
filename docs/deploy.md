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
