# Guía del equipo

Lo mínimo para agregar algo sin romper lo demás. Los comandos están en el [README](../README.md).

## 1. Prueba siempre en tu PC

Sigue [Levantar todo en tu PC](../README.md#levantar-todo-en-tu-pc). Tienes una base con datos inventados y dos accesos, uno de administrador y otro de empleado. **Nunca pruebes en la base real:** un movimiento registrado ahí no se puede borrar.

## 2. De la rama al PR

1. Parte de `main` al día, desde la raíz del repositorio:

   ```powershell
   git switch main
   git pull
   git switch -c feat/mi-cambio
   ```

2. Haz el cambio con su prueba y corre [las revisiones del README](../README.md#pruebas-y-revisiones).
3. Haz commit, sube tu rama a GitHub y abre el PR hacia `main`.
4. Espera los 4 checks en verde: `Frontend - Lint and Build`, `Backend - Ruff`, `Tests and SonarCloud Analysis` y `Cloudflare Pages`.
5. Une con **Create a merge commit**, no con *Squash* ni *Rebase*. Al unir a `main`, la web se publica sola con Cloudflare. Si cambiaste `backend/`, el servidor también se publica solo.

## 3. Dónde va cada cosa

**Una pantalla** (ejemplo: el historial). Rutas dentro de `frontend/`:

| Qué | Dónde |
|---|---|
| La pantalla | `src/pages/ProductKardex.tsx` |
| Su dirección | `src/App.tsx`, dentro de `<Route element={<AppShell />}>` |
| Su botón en el menú | `sections`, en `src/components/AppShell.tsx`, y su prueba, `tests/components/app-shell.test.tsx` |
| Llamadas y tipos | `src/services/productService.ts` y `src/types/product.ts` |
| La prueba | `tests/components/product-kardex.test.tsx` |

`AppShell` ya pone el encabezado, el menú y `<main>`: no los repitas. Para leer datos usa `useAuthorizedInventoryRead`, y `ReadNotice` para avisar si algo falla.

**Una ruta del servidor** (ejemplo: las salidas). Rutas dentro de `backend/`:

| Qué | Dónde |
|---|---|
| La ruta | `app/api/endpoints/inventory_exits.py` |
| Su registro | `app/main.py`, con `include_router` |
| Lo que valida | `app/schemas/inventory_exits.py` |
| La lógica | `app/services/inventory_writes.py` |
| Las pruebas | `tests/test_inventory_exits.py` y `tests/test_inventory_exits_postgres.py` |

## 4. Reglas que no se rompen

- **El stock solo cambia con un movimiento.** Al guardarlo, la base ajusta `stock_actual` sola. No lo cambies desde tu código.
- **Los movimientos no se editan ni se borran.** La base lo impide. Un error se corrige con otro movimiento.
- **Cada envío que crea algo lleva una clave** en `Idempotency-Key`. Si se repite por mala conexión, no se duplica. Usa la misma clave al reintentar y una nueva para otro envío.
- **Los permisos se revisan en el servidor.** Toda ruta con datos pide un usuario activo con `get_current_user`. Si es solo para administradores, usa `require_admin`, como `PUT /items/{item_id}`. Ocultar un botón no protege nada.

## 5. Antes de hacer ventas

**No uses las funciones `registrar_venta` ni `anular_venta` de la base: fallan siempre.** No llenan `stock_anterior` ni `stock_resultante`, que son obligatorios. Configurar `iva_porcentaje` no lo arregla.

Hazlo en el servidor, en una sola transacción y en este orden. Los archivos están en `backend/app/`:

1. Revisa la sesión con `get_current_user` y los datos con `SaleCreate`.
2. Llama a `lock_key` (`services/inventory_writes.py`): dos envíos con la misma clave esperan su turno.
3. Busca la clave en `idempotency_keys`, como `create_with_opening` (`crud/crud_item.py`). Mismo usuario, ruta y datos: devuelve lo guardado. Si algo cambia: 409.
4. Bloquea los productos con `lock_products` (`services/sale_stock.py`) y rechaza los inexistentes o inactivos.
5. Busca el cliente y el `iva_porcentaje` de `configuracion`. Calcula en el servidor y rechaza la venta si no coincide con `total_esperado`.
6. Guarda la venta, haz `db.flush()`, guarda las líneas y llama a `discount_stock`: crea una salida por línea.
7. Guarda el comprobante y la clave. Un solo `db.commit()` al final; si algo falla, `db.rollback()`.

- **Guarda la clave de una venta con vencimiento en 2100.** Entradas y salidas permiten reutilizar una clave vencida, y eso repetiría la venta.
- **Redondeo:** `Decimal` con `ROUND_HALF_UP` escrito, y el IVA una sola vez, sobre la suma de líneas gravadas. $10.30 con 15 % da $11.85; con el redondeo por defecto de Python da $11.84.
- **No llames a la ruta de salidas manuales para vender:** no une la salida con la venta.
- **Para anular,** crea una entrada por línea con `flush_movement`.
- **Reportes:** cuenta solo ventas `completada` y usa `services/local_dates.py`, no la vista `v_ventas_por_dia`, que agrupa en UTC.

**Falta decidir en equipo:**

- **Cómo conservar el comprobante igual** si después cambia el producto o el cliente. Propuesta: una columna opcional `comprobantes.contenido`, de tipo `jsonb`.
- **Cómo recibe la pantalla el porcentaje de IVA.** Hoy ninguna ruta lo entrega.
- **El pago a crédito.** La base lo acepta; `SaleCreate` no.

## 6. La rama `Pantalla_venta`

Unida a `main` da conflictos y no compila. Para arreglarla:

1. En esa rama, trae `main` y quédate con su versión de los tres archivos en conflicto:

   ```powershell
   git switch Pantalla_venta
   git pull
   git merge origin/main
   git checkout --theirs frontend/src/App.tsx frontend/src/pages/HomePage.tsx frontend/src/types/product.ts
   ```

2. En `App.tsx`, importa `SalesPage` y agrega `<Route path="/ventas" element={<SalesPage />} />` debajo de la de `/home`. Agrega Ventas a `sections`, en `AppShell.tsx`, y a su prueba, `app-shell.test.tsx`.
3. En `SalesPage.tsx`, la línea 40 no compila: `getProducts()` ahora necesita la sesión. Borra las líneas 28, 30, 31 y 35 a 50, y pon esto debajo de `reloadKey` (el filtro quita los inactivos):

   ```tsx
   const { status, data } = useAuthorizedInventoryRead(useInventoryAuthorization(), getProducts, reloadKey);
   const products = useMemo(() => data?.filter((product) => product.activo) ?? [], [data]);
   ```
4. En el mismo archivo, cambia los avisos de carga y error (líneas 99 a 118) por `ReadNotice`, como en `ProductKardex.tsx`. Quita el encabezado (líneas 162 a 178), cambia `<main>` por `<div>` y borra lo que quede sin usar.
5. En `sales-page.test.tsx`, abre la pantalla con una sesión y un router, como hace `tests/components/workspace.tsx`. Agrega `activo: true` a los productos de prueba y quita la prueba de los botones del encabezado.
6. Corre las revisiones y termina la unión con `git add -A` y `git commit`.

El IVA de 15 % está fijo en `salesTotals.ts`. Debe venir del servidor.
