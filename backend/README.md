# Домовёнок — семейная система справедливого распределения уборки

Приватный сайт для семьи: честное распределение общих задач по дому с баллами,
фото-отчётами, проверяющим, условными заявками и автозадачей «Убрать снег»
по прогнозу погоды (Верхнее Валуево, проверка раз в 4 часа).

Своя комната каждого в систему не входит — это личная ответственность.

## Состав

- `frontend/` — React + Vite, деплоится на GitHub Pages
- `backend/` — Node.js без фреймворков (единственная зависимость — `pg`), деплоится на Render
- БД — Postgres на Supabase (бесплатный тариф), фото — Supabase Storage (public bucket `photos`)

## Архитектура баллов

- Исполнитель: `base_points × оценка проверяющего / 5` (округление)
- Проверяющий дня: 1 балл (за выставление оценок)
- Начальник условной задачи: 50% от итога (организация)
- Просроченное к вечеру → «пропущено», 0 баллов
- Назначения: свободные в нужные часы люди с наименьшей суммой баллов за 30 дней
- Записи старше 30 дней удаляются автоматически

## Локальный запуск бэкенда

```bash
cd backend
cp .env.example .env   # задай FAMILY_TOKEN
npm install
npm run dev            # http://localhost:7100, данные в ./data (JSON-режим)
```

## Деплой (бесплатно)

1. **Supabase**: проект → SQL: ничего создавать не нужно (таблицы создаются сами).
   Settings → Database: `DATABASE_URL`. Settings → API: `service_role` ключ →
   `SUPABASE_SERVICE_ROLE_KEY`. Storage → new public bucket `photos`.
2. **Render**: New → Web Service из этого репо, root `backend/`,
   build `npm install`, start `npm start`, env-переменные из `.env.example`
   плюс `ALLOWED_ORIGINS=https://<твой-логин>.github.io`.
3. **GitHub Pages**: Settings → Pages → GitHub Actions. Секрет `VITE_API_BASE_URL` = URL Render.

## API

Все `/api/*` (кроме `/api/health`) требуют header `X-Family-Token`.
Контракт полностью описан в `backend/src/server.js` (маршруты в одном месте).
