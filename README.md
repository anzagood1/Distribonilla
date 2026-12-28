# DistriBonilla

Sistema web de ventas e inventario para una tienda de ropa. El repositorio reúne el cliente (`frontend/`) y el servidor (`backend/`).

**¿Vas a cambiar algo?** Lee primero la [guía del equipo](docs/guia-equipo.md): son dos páginas.

## Tecnologías

- **Backend:** Python 3.11, [FastAPI](https://fastapi.tiangolo.com/), [SQLAlchemy](https://www.sqlalchemy.org/) y [Alembic](https://alembic.sqlalchemy.org/).
- **Base de datos y autenticación:** PostgreSQL y Auth de [Supabase](https://supabase.com/).
- **Frontend:** [React 19](https://react.dev/), TypeScript y [Vite](https://vite.dev/).

## Requisitos

- **Python 3.11** (la versión de Render y de las pruebas).
- **Node.js 24** (`frontend/.node-version`, la misma versión del CI).
- **Git**.
- **Docker** ([Docker Desktop](https://www.docker.com/products/docker-desktop/) en Windows y Mac), para la base local y las pruebas de PostgreSQL.

Los comandos son para PowerShell en Windows y parten de la raíz del repositorio.

## Instalación

```powershell
cd backend
py -3.11 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
cd ..\frontend
npm ci
cd ..
```

## Levantar todo en tu PC

**Para probar se usa siempre la base local, nunca la real.** No necesitas claves ni archivos `.env`.

1. Haz la instalación de arriba, solo la primera vez.
2. Abre Docker Desktop y espera a que termine de arrancar.
3. Desde la raíz del repositorio:

   ```powershell
   cd backend
   .venv\Scripts\python -m scripts.local_run
   ```

4. Cuando diga "Listo", abre <http://127.0.0.1:5173> y entra con uno de los dos accesos que muestra. La contraseña cambia cada vez.
5. Para terminar, pulsa `Ctrl+C` en esa terminal. Se apaga todo y se borra la base, con lo que hayas creado en ella.

La base tiene la misma estructura que la real y datos inventados. La primera vez descarga PostgreSQL, que queda guardado en Docker. Si guardas un cambio en `backend/app` o en `frontend/src`, se aplica solo. En Mac y Linux el comando es `.venv/bin/python -m scripts.local_run`.

## Variables de entorno

Solo hacen falta para usar los servicios reales. Para probar, usa la sección anterior.

Copia las plantillas y pide los valores al equipo. Los archivos `.env` no se suben a Git. Vite solo lee el `.env` que está en `frontend/`, no el de la raíz.

```powershell
Copy-Item .env.example frontend\.env
Copy-Item backend\.env.example backend\.env
```

| Archivo | Variable | Para qué sirve |
|---|---|---|
| `frontend/.env` | `VITE_API_URL` | Dirección del backend. Vacía: `http://127.0.0.1:8000` |
| `frontend/.env` y `backend/.env` | `VITE_SUPABASE_URL` | Dirección del proyecto de Supabase |
| `frontend/.env` y `backend/.env` | `VITE_SUPABASE_PUBLISHABLE_KEY` | Clave pública de Supabase |
| `backend/.env` | `DATABASE_URL` | Conexión a PostgreSQL |
| `backend/.env` | `CORS_ORIGINS` | Orígenes adicionales permitidos, separados por comas. En tu PC, `localhost:5173` ya está permitido; el servidor publicado no lo acepta |

`DATABASE_URL` lleva el driver `psycopg2` en el prefijo:

```text
postgresql+psycopg2://USUARIO:CLAVE@SERVIDOR:PUERTO/BASE
```

Las variables `VITE_` del frontend quedan visibles en el navegador: nunca pongas ahí claves privadas.

## Ejecutar con tus archivos `.env`

Usa los servicios que digan tus `.env`: si apuntan a la base real, lo que guardes queda en ella.

Backend, en una terminal (documentación de la API en <http://127.0.0.1:8000/docs>):

```powershell
cd backend
.venv\Scripts\python -m uvicorn app.main:app --reload
```

Frontend, en otra terminal (<http://localhost:5173>):

```powershell
cd frontend
npm run dev
```

## Base de datos

Las migraciones de `backend/alembic/versions` no crean `usuarios` ni `movimientos_inventario`, así que `alembic upgrade head` falla en una base vacía. Para tener una base completa, usa [la base local](#levantar-todo-en-tu-pc): carga `backend/scripts/local_structure.sql`, la estructura de la base real al 25 de diciembre de 2026, sin datos. Si una migración cambia la base real, actualiza también ese archivo.

No ejecutes migraciones contra la base real sin acordarlo con el equipo. Alembic usa la dirección de `backend/.env`.

## Pruebas y revisiones

Frontend:

```powershell
cd frontend
npm run lint
npm run build
npm run test:components
npm test
```

Backend. Los valores de abajo son ficticios: las pruebas no usan Supabase.

```powershell
cd backend
.venv\Scripts\python -m pip install -r requirements-ci.lock
$env:DATABASE_URL = "postgresql+psycopg2://127.0.0.1:1/distribonilla_test"
$env:VITE_SUPABASE_URL = "http://127.0.0.1:1"
$env:VITE_SUPABASE_PUBLISHABLE_KEY = "prueba"
.venv\Scripts\python -m pytest
```

Las pruebas de PostgreSQL se omiten si no hay una base desechable. Para incluirlas, en la misma terminal:

```powershell
docker run -d --rm --name distribonilla-pruebas -p 127.0.0.1:55432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=grupo511_test_local postgres:17
$env:DISTRIBONILLA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres@127.0.0.1:55432/grupo511_test_local"
.venv\Scripts\python -m pytest
docker stop distribonilla-pruebas
```

El CI revisa el estilo con el Ruff de `requirements.txt`:

```powershell
cd backend
.venv\Scripts\python -m ruff check .
.venv\Scripts\python -m ruff format --check .
```
