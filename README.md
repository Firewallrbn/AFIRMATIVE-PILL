[![Patrón: CQRS](https://img.shields.io/badge/Patr%C3%B3n-CQRS-6f42c1.svg)](#cómo-se-aplicó-cqrs)
[![API: GraphQL (Apollo)](https://img.shields.io/badge/API-GraphQL_%2B_Apollo-E10098.svg)](#schema-graphql)
[![Framework: Next.js 16](https://img.shields.io/badge/Framework-Next.js_16-000000.svg)](#stack)
[![Datos: Supabase PostgreSQL](https://img.shields.io/badge/Datos-Supabase_PostgreSQL-3ECF8E.svg)](#modelo-de-datos)
[![Deploy: Vercel](https://img.shields.io/badge/Deploy-Vercel-000000.svg)](https://afirmative-pill.vercel.app)

# Afirmative Pill

Plataforma de e-commerce farmacéutico diseñada con **GraphQL (Zero-REST)**, **CQRS con
outbox transaccional**, **mitigación de N+1 con DataLoader** y **actualizaciones en tiempo
real por SSE** sobre Next.js 16, Apollo Server 5 y Supabase (PostgreSQL).

A diferencia de un e-commerce genérico, dispensar **medicamentos** impone dos invariantes
de negocio estrictas: **nunca se emite una orden que contenga fármacos controlados sin
fórmula médica adjunta**, y **nunca se vende inventario inexistente bajo concurrencia**.
Toda la arquitectura del repositorio está organizada alrededor de esas garantías.

| Recurso | Enlace |
|---|---|
| **Demo en vivo** | https://afirmative-pill.vercel.app |
| **Endpoint GraphQL (Apollo Sandbox)** | https://afirmative-pill.vercel.app/graphql |

### Aspectos clave de ingeniería

- **CQRS real y verificable:** separación física de código (`query-side/` vs
  `command-side/`), contratos GraphQL orientados a intención y tablas distintas para
  lectura desnormalizada y escritura normalizada.
- **Concurrencia y atomicidad en SQL:** reserva de inventario con `SELECT … FOR UPDATE`
  en orden ascendente (prevención de deadlocks), descuento condicional atómico
  (`WHERE stock >= cantidad`) e idempotencia por clave.
- **N+1 eliminado y medido (42 → 4 consultas SQL):** 10 DataLoaders instanciados por
  request con instrumentación en `AsyncLocalStorage` para auditar el costo SQL de cada
  operación.
- **Consistencia eventual explícita:** patrón Outbox + projector asíncrono con
  `waitUntil`, contrato `ProjectionFreshness` (`SYNCING` / `UP_TO_DATE`) y notificaciones
  push vía PostgreSQL `LISTEN/NOTIFY` → GraphQL Subscriptions sobre SSE.
- **Arquitectura 100% GraphQL (Zero-REST):** toda la comunicación del cliente (queries,
  mutations y subscriptions) pasa por un único endpoint `/graphql`, con RLS deny-all en
  Supabase.

### Capturas

**Inicio:** portada enfocada en acceso rápido al catálogo y al seguimiento de pedidos en
tiempo real.

![Página de inicio de Afirmative Pill](docs/capturas/inicio.png)

**Catálogo:** vista condensada (nombre, presentación, categoría y precio) con búsqueda
full-text en español, filtro por fórmula médica y facetas dinámicas por categoría
terapéutica.

![Catálogo de medicamentos con filtros](docs/capturas/catalogo.png)

---

## Tabla de contenido

- [Arquitectura](#arquitectura)
- [Cómo se aplicó CQRS](#cómo-se-aplicó-cqrs)
- [Cómo se mitigó el problema N+1](#cómo-se-mitigó-el-problema-n1)
- [Arquitectura Zero-REST](#arquitectura-zero-rest)
- [Consistencia eventual y tiempo real](#consistencia-eventual-y-tiempo-real)
- [Schema GraphQL](#schema-graphql)
- [Modelo de datos](#modelo-de-datos)
- [Puesta en marcha](#puesta-en-marcha)
- [Verificación y pruebas](#verificación-y-pruebas)
- [Decisiones de arquitectura](#decisiones-de-arquitectura)
- [Estructura del repositorio](#estructura-del-repositorio)
- [Evolución hacia producción](#evolución-hacia-producción)

---

## Arquitectura

![Diagrama de arquitectura: navegador, servidor GraphQL con lados de comando y consulta, y Supabase](docs/arquitectura.png)

<sub>Fuente editable en Mermaid: [`docs/arquitectura.mmd`](docs/arquitectura.mmd).</sub>

**Principio central:** los flujos de lectura y de escritura nunca comparten tablas. El
único puente entre ambos lados es el outbox transaccional `domain_events`, procesado de
forma asíncrona para actualizar las proyecciones de lectura y notificar a los clientes
suscritos.

### Stack

| Capa | Tecnología |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, Apollo Client 4, Tailwind CSS v4 |
| Transporte | GraphQL sobre HTTP (queries/mutations) y SSE (subscriptions) en `/graphql` |
| Backend | Apollo Server 5 integrado como Route Handler vía `@as-integrations/next` |
| Batching | DataLoader (10 loaders instanciados por request) |
| Persistencia | Supabase PostgreSQL con driver `postgres` (`postgres.js`) sobre Session Pooler |
| Observabilidad y tests | Pino, `AsyncLocalStorage`, Vitest |
| Despliegue | Vercel (Fluid Compute, runtime Node.js) |

---

## Cómo se aplicó CQRS

La segregación está materializada en la estructura de carpetas, en el esquema relacional y
en el contrato GraphQL.

### Separación técnica

| | Query side | Command side |
|---|---|---|
| Carpeta | `src/server/query-side/` | `src/server/command-side/` |
| Operaciones | `Query` | `Mutation` |
| Tablas | `medication_catalog_projection`, `order_projection` | `medications`, `carts`, `orders`, `order_items`, `prescriptions`, `stock_reservations` |
| SQL permitido | solo `SELECT` | `INSERT` / `UPDATE` / `DELETE` en transacciones |
| Forma de los datos | desnormalizada, optimizada por vista | normalizada, una tabla por entidad |

### Comandos basados en intención, no CRUD

```graphql
createCart(patientId: ID!): CartPayload!
addMedicationToCart(input: AddMedicationToCartInput!): CartPayload!
attachPrescriptionToCart(input: AttachPrescriptionInput!): CartPayload!
placeOrder(input: PlaceOrderInput!): PlaceOrderPayload!
approveOrder(orderId: ID!): OrderPayload!
dispatchOrder(orderId: ID!): OrderPayload!
cancelOrder(orderId: ID!, reason: NonEmptyString!): OrderPayload!
```

No existe un `updateCart` ni un `saveOrder` genérico. **Adjuntar una fórmula médica** es un
acto de dominio distinto a **agregar un medicamento**: ocurren en momentos distintos y
disparan validaciones independientes.

### Invariantes en un módulo de dominio puro

[`src/server/command-side/domain/invariants.ts`](src/server/command-side/domain/invariants.ts)
no depende de Postgres, GraphQL ni HTTP; concentra únicamente las reglas del negocio:

```ts
checkPrescription(lines, prescription)  // INVARIANTE 1: control de fórmula médica
checkStock(lines)                       // INVARIANTE 2: disponibilidad de inventario
canTransition(from, to)                 // máquina de estados válida de una orden
```

Esto permite verificarlas de forma aislada y determinista:
[15 pruebas unitarias](src/server/command-side/domain/invariants.test.ts) se ejecutan con
`npm test` en menos de un segundo, sin base de datos.

### Atomicidad garantizada por el motor de base de datos

El descuento de inventario aplica la guarda **dentro** del propio `UPDATE`:

```sql
update public.medications
   set stock = stock - $cantidad
 where id = $id
   and stock >= $cantidad
returning stock
```

Si entre la validación inicial y el commit otra transacción consume las últimas unidades,
la sentencia afecta **0 filas** y el comando revierte con `OutOfStockError`. Además, las
filas de `medications` se bloquean con `FOR UPDATE` en orden ascendente de `id` para evitar
deadlocks entre pedidos concurrentes que compartan medicamentos.

### Errores de negocio tipados en el payload

Un medicamento agotado o una receta faltante son resultados esperados del dominio, no
errores 500 de transporte. Por eso forman parte del contrato de respuesta:

```graphql
type PlaceOrderPayload {
  order: OrderProjection
  errors: [CommandError!]!     # interfaz con 5 tipos concretos
}
```

El cliente discrimina con fragments (`... on OutOfStockError { available }`) y presenta el
contexto exacto al usuario sin depender de códigos de error genéricos.

Más detalle técnico en [`docs/cqrs.md`](docs/cqrs.md).

---

## Cómo se mitigó el problema N+1

### El problema

Al listar 20 medicamentos con su categoría terapéutica y el conteo de productos por
categoría:

```graphql
query CatalogoAnidado {
  medications(first: 20) {
    totalCount
    edges { node { id name price category { id name medicationCount } } }
  }
}
```

Sin batching, GraphQL ejecuta el resolver de `category` por cada medicamento y el de
`medicationCount` por cada categoría devuelta:

```
 1  SELECT de la página
 1  SELECT del total
20  SELECT … WHERE id = $1   (categoría de cada medicamento)
20  SELECT … WHERE id = $1   (conteo de cada categoría)
───
42 consultas SQL para renderizar una sola grilla
```

### La solución

Los resolvers anidados delegan la lectura a un **DataLoader**, que agrupa y deduplica todas
las claves solicitadas en el mismo tick del event loop en una sola sentencia
`WHERE id = ANY($1)`.

```ts
// src/server/query-side/resolvers.ts
MedicationSummary: {
  category: (parent, _args, ctx) => ctx.loaders.categoryById.load(parent.categoryId),
}
```

### Resultado medido

Salida real del servidor para la query anterior:

```
[dataloader] categoryById: 11 clave(s) agrupada(s) en 1 consulta SQL
[dataloader] medicationCountByCategoryId: 11 clave(s) agrupada(s) en 1 consulta SQL
[graphql] CatalogoAnidado resuelta con 4 consulta(s) SQL
```

**De 42 a 4 consultas SQL.** Para 20 medicamentos que comparten 11 categorías, DataLoader
deduplica las claves antes de consultar a PostgreSQL.

### Los 10 DataLoaders

| Loader | Consulta agrupada | Resuelve |
|---|---|---|
| `medicationById` | `medication_catalog_projection WHERE medication_id = ANY($1)` | `Query.medication`, ítems de orden y de carrito |
| `categoryById` | `categories WHERE id = ANY($1)` | `MedicationSummary.category`, `Medication.category` |
| `laboratoryById` | `laboratories WHERE id = ANY($1)` | `Medication.laboratory` |
| `activeIngredientById` | `active_ingredients WHERE id = ANY($1)` | `Medication.activeIngredient` |
| `medicationCountByCategoryId` | `GROUP BY category_id` | `Category.medicationCount` |
| `relatedMedications` | `row_number() OVER (PARTITION BY category_id)` | `Medication.relatedMedications` |
| `medicationsByLaboratoryId` | `row_number() OVER (PARTITION BY laboratory_id)` | `Laboratory.medications` |
| `orderById` | `order_projection WHERE order_id = ANY($1)` | `Query.order` |
| `orderHasPendingEvents` | `domain_events WHERE processed_at IS NULL` | `OrderProjection.freshness` |
| `cartItemsByCartId` | `cart_items JOIN medications WHERE cart_id = ANY($1)` | `Cart.items`, `Cart.subtotal`, `Cart.requiresPrescription` |

### Garantías de implementación

1. **Instanciación por request** en [`src/server/context.ts`](src/server/context.ts), nunca
   a nivel de módulo: evita filtrar caché de stock entre peticiones de distintos pacientes.
2. **Alineación estricta de resultados:** toda función batch indexa con `indexBy`/`groupBy`
   para devolver el arreglo en el mismo orden y longitud que las claves recibidas (ya que
   PostgreSQL no garantiza orden en `ANY($1)`).
3. **Auditoría continua de SQL:** un plugin de Apollo Server combinado con
   `AsyncLocalStorage` registra al final de cada operación cuántas consultas SQL ejecutó,
   haciendo evidente cualquier regresión de N+1.

---

## Arquitectura Zero-REST

Toda la superficie de red de la aplicación converge en un único endpoint GraphQL, sin rutas
REST auxiliares ni llamadas `fetch` ad-hoc desde componentes:

| Verificación | Resultado |
|---|---|
| Route Handlers en Next.js | **1**: `src/app/graphql/route.ts` |
| Llamadas `fetch()` o `axios` fuera de Apollo | **0** |
| Queries y Mutations | `POST /graphql` (`application/json`) |
| Subscriptions en tiempo real | `POST /graphql` (`accept: text/event-stream`) |

```bash
# Auditoría reproducible
find src/app -name "route.ts"                                                          # -> solo src/app/graphql/route.ts
grep -rnE "(^|[^a-zA-Z])fetch\(|axios" src/app src/components src/lib --exclude-dir=apollo  # -> vacío
```

En la base de datos, todas las tablas tienen **Row-Level Security (RLS) habilitada sin
políticas públicas** (deny-all), de modo que la API PostgREST de Supabase no expone datos y
el único punto de entrada es el servidor GraphQL.

---

## Consistencia eventual y tiempo real

En un sistema CQRS con proyecciones asíncronas existe una pregunta clave de experiencia de
usuario: **¿qué ve el paciente mientras su pedido termina de consolidarse o el stock se
sincroniza?**

En Afirmative Pill el sistema **muestra el pedido de inmediato e indica explícitamente que
se está consolidando**, evitando tanto pantallas vacías ("pedido no encontrado") como datos
obsoletos presentados como definitivos.

### Flujo de eventos

```
placeOrder
  │
  ├─ BEGIN ─ descuenta stock ─ crea orden ─ inserta OrderPlaced en domain_events ─ COMMIT
  │
  ├─→ responde de inmediato con freshness: SYNCING
  │
  └─→ waitUntil(drainOutbox())   ← se ejecuta tras enviar la respuesta HTTP
         │
         └─ actualiza order_projection ─ trigger pg_notify ─ push por SSE al cliente
```

### Contrato explícito de frescura

```graphql
enum ProjectionFreshness { UP_TO_DATE  SYNCING }

type OrderProjection {
  freshness: ProjectionFreshness!   # indica si quedan eventos pendientes en el outbox
  version: Int!                     # número de actualizaciones proyectadas
}
```

`freshness` consulta los eventos pendientes del outbox mediante `orderHasPendingEvents`
(batched con DataLoader).

### Experiencia en el cliente

1. Al confirmar la compra, el servidor responde inmediatamente con `freshness: SYNCING`.
2. La pantalla de seguimiento muestra el pedido junto a un indicador de sincronización.
3. Cuando el projector actualiza `order_projection`, el trigger emite `NOTIFY` y la
   subscription SSE empuja el estado consolidado (`UP_TO_DATE`, `version: 1`) sin recargas
   ni polling.

La variable `PROJECTION_DELAY_MS` (configurable; `1200` ms en demo, `0` en producción de
baja latencia) permite observar la transición `SYNCING → UP_TO_DATE` en vivo.

### Excepciones documentadas de read-your-writes

- **`Query.cart`** lee directamente el write model porque es el borrador privado del
  paciente y requiere consistencia inmediata al agregar o quitar ítems.
- **`Query.order`** hace fallback al write model únicamente mientras la proyección aún no
  alcanza al comando, declarando `freshness: SYNCING` y disparando el drenado del outbox en
  segundo plano como red de seguridad.

---

## Schema GraphQL

El contrato completo está ensamblado en [`schema.graphql`](schema.graphql) (543 líneas, 51
tipos) a partir de cuatro módulos SDL:

| Módulo | Responsabilidad |
|---|---|
| `src/server/schema/scalars.graphql` | `DateTime`, `Date`, `Money`, `PositiveInt`, `NonEmptyString`, `URL` |
| `src/server/schema/catalog.graphql` | Catálogo, facetas dinámicas, paginación por cursor (read side) |
| `src/server/schema/ordering.graphql` | Carrito, órdenes, recetas y errores de dominio (write side) |
| `src/server/schema/root.graphql` | `Query`, `Mutation`, `Subscription` |

### Validación en el borde con scalars personalizados

| Scalar | Garantía |
|---|---|
| `Money` | Rechaza montos negativos y normaliza `numeric(12,2)` de PostgreSQL a entero COP. |
| `PositiveInt` | Impide cantidades `<= 0` antes de llegar al dominio. |
| `NonEmptyString` | Rechaza cadenas vacías o solo espacios en campos obligatorios. |
| `URL` | Exige URLs absolutas válidas para el soporte documental de fórmulas médicas. |
| `Date` / `DateTime` | Estandariza el intercambio de fechas ISO. |

### Prevención de over-fetching

```graphql
type MedicationSummary {        # vista de grilla: 9 campos ligeros
  id  sku  name  dosage  presentation  price
  requiresPrescription  inStock  category
}

type Medication {               # vista de detalle: añade ficha clínica y relaciones
  …  stock  description
  activeIngredient  laboratory  category  relatedMedications
}
```

Renderizar el catálogo nunca descarga descripciones clínicas ni relaciones completas que
solo se necesitan en la ficha individual.

---

## Modelo de datos

### Write model (normalizado)

```
laboratories        active_ingredients      categories
        ↘                   ↓                  ↙
                     medications
                          ↑
carts ─ cart_items ────────┤
        prescriptions      │
orders ─ order_items ──────┤
        stock_reservations ┘
```

### Read model (proyecciones desnormalizadas)

| Tabla | Vista servida | Estrategia |
|---|---|---|
| `medication_catalog_projection` | Catálogo y detalle | 17 columnas planas + `search_vector tsvector` generado. Cero `JOIN`. |
| `order_projection` | Seguimiento e historial | Ítems embebidos en `jsonb`. Un solo `SELECT` por clave primaria. |

### Outbox e índices

- **`domain_events`** con índice parcial sobre `processed_at IS NULL` para mantener el
  escaneo de eventos pendientes acotado al tamaño de la cola activa.
- **`GIN` sobre `search_vector`** para búsqueda full-text en español (raíces y acentos).
- **`GIN` con `gin_trgm_ops`** sobre el nombre comercial para tolerar subcadenas y errores
  tipográficos.
- **Índices B-tree** en todas las claves foráneas consultadas por los DataLoaders con
  `= ANY($1)`, más índice parcial para `in_stock`.

Plan de ejecución verificado para búsqueda full-text:

```
Bitmap Index Scan on medication_catalog_search_idx
  Index Cond: (search_vector @@ '''antibiot'' & ''respiratori'''::tsquery)
Execution Time: 0.172 ms
```

### Dataset

El seed inicial en [`db/seed/medications.csv`](db/seed/) carga 50 medicamentos
normalizados en 16 laboratorios, 14 categorías terapéuticas y 50 principios activos (27 con
fórmula médica y 23 de venta libre).

---

## Puesta en marcha

### Requisitos

- Node.js 20 o superior
- Una instancia PostgreSQL (local o proyecto en Supabase)

### 1. Clonar e instalar dependencias

```bash
git clone https://github.com/Firewallrbn/AFIRMATIVE-PILL.git
cd AFIRMATIVE-PILL
npm install
```

### 2. Configurar variables de entorno

Copia [`.env.example`](.env.example) a `.env.local` y completa tus credenciales:

```bash
DATABASE_URL="postgresql://postgres.<project_ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
DIRECT_URL="postgresql://postgres.<project_ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
PROJECTION_DELAY_MS=1200
PG_POOL_MAX=3
LOG_LEVEL=debug
```

Ambas variables apuntan al **Session pooler** de Supabase (puerto `5432`). `DIRECT_URL` se
utiliza tanto en migraciones (`npm run db:setup`) como en la conexión dedicada para
`LISTEN/NOTIFY` de las GraphQL Subscriptions.

> **Notas operativas con Supabase + `postgres.js`:**
> - **Usar Session pooler (`5432`) y no Transaction pooler (`6543`):** en pruebas de carga
>   aislando el driver, el modo transacción dejó consultas colgadas bajo concurrencia
>   (23/36) frente a 0/36 en modo sesión.
> - **Configurar *Pool Size* en 40** en Supabase ▸ Database Settings ▸ *Connection pooling*
>   para absorber múltiples instancias serverless sin alcanzar `EMAXCONNSESSION`.
> - Si la contraseña contiene `@ : / ? # [ ] %`, debe codificarse en porcentaje
>   (`%` → `%25`).

### 3. Crear el esquema y cargar el dataset

```bash
npm run db:setup
```

Ejecuta de forma idempotente las 5 migraciones de `db/migrations/` y carga el catálogo
inicial.

### 4. Iniciar en desarrollo

```bash
npm run dev
```

- Aplicación web: http://localhost:3000
- Apollo Sandbox / GraphQL: http://localhost:3000/graphql

### Scripts disponibles

| Comando | Descripción |
|---|---|
| `npm run dev` | Ensambla el schema SDL e inicia Next.js en desarrollo |
| `npm run build` | Ensambla el schema SDL y genera el build de producción |
| `npm run schema` | Regenera `schema.graphql` desde `src/server/schema/*.graphql` |
| `npm run db:setup` | Aplica migraciones y carga el seed idempotente |
| `npm test` | Ejecuta las pruebas unitarias de invariantes del dominio (Vitest) |
| `npm run typecheck` | Verificación estricta de tipos (`tsc --noEmit`) |
| `npm run lint` | Análisis estático con ESLint |
| `node scripts/e2e-flow.mjs` | Recorrido E2E completo contra un servidor en ejecución |

### Despliegue en Vercel

```bash
vercel link
vercel env add DATABASE_URL production
vercel env add DIRECT_URL production
vercel deploy --prod
```

El proyecto usa [`vercel.ts`](vercel.ts) junto con los exports de segmento en
`src/app/graphql/route.ts` (`runtime = 'nodejs'`, `maxDuration = 300`) para soportar
sockets TCP hacia PostgreSQL y mantener abiertas las subscriptions SSE.

---

## Verificación y pruebas

### Pruebas unitarias de invariantes

```bash
npm test
```

Valida sin infraestructura externa el control de fórmulas médicas, stock exacto en casos
límite, transiciones legales del ciclo de vida de órdenes y cálculo de totales (15 tests).

### Recorrido E2E de negocio

```bash
npm run dev                    # en una terminal
node scripts/e2e-flow.mjs      # en otra terminal
```

Verifica contra PostgreSQL el flujo completo de catálogo, carrito, receta, orden,
consistencia eventual, máquina de estados, control de stock e idempotencia:

```
✓ rechazado con PRESCRIPTION_REQUIRED — medicamentos señalados: Alprazolam Calmpill
✓ fórmula adjunta — estado PENDING_VALIDATION
✓ orden emitida — estado PENDING_APPROVAL, freshness SYNCING
✓ la proyección alcanzó al comando: freshness=UP_TO_DATE version=1
✓ rechazado con INVALID_STATE (APPROVED → APPROVED)
✓ rechazado con OUT_OF_STOCK — pidió 166, había 116
✓ devolvió la MISMA orden, no creó una nueva
```

### Trazabilidad de DataLoader

Con `LOG_LEVEL=debug`, la consola del servidor imprime el resumen por lote y por operación:

```
[dataloader] categoryById: 11 clave(s) agrupada(s) en 1 consulta SQL
[graphql] CatalogMedications resuelta con 4 consulta(s) SQL
```

---

## Decisiones de arquitectura

| Decisión | Justificación |
|---|---|
| **Monolito modular frente a federación** | `query-side` y `command-side` ya operan como contextos desacoplados que pueden extraerse a subgraphs sin cambiar el contrato, evitando la sobrecarga operativa prematura de múltiples servicios. |
| **Aplicación unificada en Next.js** | Un solo despliegue, sin CORS ni múltiples URLs; frontend (`src/app/`) y backend (`src/server/`) mantienen frontera estricta en `src/app/graphql/route.ts`. |
| **`postgres.js` frente a `supabase-js`** | Permite control directo sobre `= ANY($1)` en DataLoaders, transacciones explícitas (`BEGIN/COMMIT`), `FOR UPDATE` y `LISTEN/NOTIFY` sin pasar por PostgREST. |
| **SSE en `/graphql` frente a WebSockets** | Compatible nativamente con funciones serverless en Vercel, comparte la misma URL y preserva intacto el contrato `type Subscription`. |
| **Outbox transaccional frente a Event Sourcing completo** | Entrega consistencia eventual real, auditable y resiliente sin el costo de reconstruir agregados completos a partir de logs de eventos. |
| **Invariantes en TypeScript + guarda atómica en SQL** | Reglas de dominio testeables en memoria y en milisegundos, manteniendo la atomicidad definitiva en el motor (`UPDATE … WHERE stock >= cantidad`). |
| **Carrito como agregado del servidor** | Evita desincronización entre estado local del navegador y el servidor en un dominio donde los ítems determinan si se exige receta médica. |
| **Session pooler (`5432`) + `prepare: false`** | Estabilidad verificada bajo concurrencia con `postgres.js`, conservando compatibilidad para migrar a transaction poolers si cambia el driver. |
| **RLS activa sin políticas (deny-all)** | Cierra por completo el acceso directo desde claves públicas de Supabase; todo el tráfico queda mediado por la capa GraphQL. |

---

## Estructura del repositorio

```
AFIRMATIVE-PILL/
├── schema.graphql                  ← contrato GraphQL completo (generado)
├── db/
│   ├── migrations/                 ← 5 migraciones SQL versionadas
│   └── seed/                       ← dataset normalizado de 50 medicamentos
├── docs/
│   ├── arquitectura.mmd / .png     ← diagrama de arquitectura (fuente e imagen)
│   ├── capturas/                   ← capturas de la aplicación
│   └── cqrs.md                     ← diseño detallado de comandos, eventos y proyecciones
├── scripts/
│   ├── build-schema.mjs            ← ensamblador del schema SDL
│   ├── db-setup.mts                ← migraciones y carga inicial idempotente
│   └── e2e-flow.mjs                ← prueba E2E del flujo completo de dominio
└── src/
    ├── app/                        ← App Router (UI + único endpoint de red)
    │   ├── page.tsx                    portada y catálogo
    │   ├── medicamentos/[id]/          ficha clínica del medicamento
    │   ├── carrito/                    carrito y adjunto de fórmula médica
    │   ├── ordenes/                    historial y seguimiento en tiempo real
    │   └── graphql/route.ts        ← único endpoint HTTP/SSE
    ├── components/                 ← componentes de interfaz
    ├── lib/apollo/                 ← ApolloProvider, links HTTP/SSE y typePolicies
    ├── graphql/operations.ts       ← operaciones GraphQL tipadas del cliente
    └── server/                     ← backend GraphQL
        ├── schema/                     SDL modular y scalars personalizados
        ├── loaders/                    10 DataLoaders por request
        ├── query-side/                 lecturas sobre proyecciones (solo SELECT)
        ├── command-side/               comandos, transacciones e invariantes
        ├── projections/                projector del outbox transaccional
        └── subscriptions/              LISTEN/NOTIFY → SSE
```

---

## Evolución hacia producción

Siguientes pasos técnicos identificados para escalar el sistema a un entorno clínico real:

- **Autenticación y autorización por paciente:** sustituir el encabezado de demostración
  `x-patient-id` por autenticación GraphQL (JWT verificado en contexto) y políticas RLS por
  identidad.
- **Worker dedicado para proyecciones:** desacoplar `drainOutbox()` de `waitUntil` hacia un
  consumidor independiente sobre cola o cron para absorber picos de escritura.
- **Almacenamiento y validación documental de recetas:** subir soportes de fórmula médica a
  object storage privado con URLs firmadas y verificación contra registro médico.
- **Extracción a subgraphs federados:** separar `catalog` y `ordering` detrás de un Apollo
  Router cuando los volúmenes de lectura y escritura requieran escalado independiente.
