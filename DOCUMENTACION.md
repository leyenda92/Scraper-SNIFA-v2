# Documentación Detallada del Proyecto: Scraper SNIFA

Este documento detalla la estructura, el propósito de cada archivo y el flujo paso a paso de ejecución del scraper en TypeScript desarrollado para la sección "Procedimientos Sancionatorios" de la Superintendencia del Medio Ambiente (SMA) de Chile.

---

## 1. Estructura de Directorios y Archivos

A continuación se presenta el árbol de archivos del proyecto y la explicación de qué hace cada uno de ellos:

```text
snifa-scraper/
├── src/
│   ├── types.ts          # Interfaces y contratos de tipos de TypeScript.
│   └── scraper.ts        # Código fuente principal de ejecución del scraper.
├── dist/                 # Carpeta autogenerada con el código JavaScript compilado.
├── downloads/            # Carpeta autogenerada donde se guardan los PDFs organizados.
├── tsconfig.json         # Configuración del compilador de TypeScript (tsc).
├── package.json          # Metadatos del proyecto, dependencias y comandos npm.
├── package-lock.json     # Registro detallado de versiones de dependencias instaladas.
├── .gitignore            # Indica a Git qué archivos omitir del control de versiones.
├── metadata.json         # Base de datos en JSON con la metadata de expedientes descargados.
├── failed_items.json     # Registro en JSON de PDFs o páginas que fallaron en su descarga.
├── DOCUMENTACION.md      # Flujo lógico paso a paso y explicación del proyecto (este archivo).
└── README.md             # Instrucciones de instalación y puesta en marcha del proyecto.
```

### Explicación Archivo por Archivo:

* **`src/types.ts`**: Contiene la definición de los datos estructurados. Define la interfaz de cómo se guardarán los metadatos de los expedientes (`ExpedienteMetadata`), la información de cada archivo PDF (`DocumentInfo`), la estructura de los fallos (`FailedItem`) y la configuración general (`ScraperConfig`).
* **`src/scraper.ts`**: El núcleo de la lógica. Contiene la interacción con la API de SNIFA, las rutinas de análisis (parsing) con cheerio, el control de rate limit mediante backoff exponencial y el sistema de reintentos e incrementalidad.
* **`tsconfig.json`**: Configura al compilador TypeScript. Especifica que el código se compilará a un estándar moderno de Javascript (ES2022) utilizando módulos estándar de Node.js (CommonJS) y que los resultados irán a la carpeta `dist/`.
* **`package.json`**: Registra los datos del proyecto, especifica que se necesita `cheerio` como dependencia y utilidades de TypeScript en desarrollo. Además, define comandos rápidos como `npm run build` (compilar) y `npm start` (iniciar scraper completo) y `npm run test-scrape` (iniciar prueba).
* **`.gitignore`**: Asegura que archivos temporales, dependencias pesadas (`node_modules`), compilaciones (`dist`) y descargas grandes (`downloads`) no se suban accidentalmente a tu repositorio público de GitHub.
* **`metadata.json`**: Actúa como base de datos local. Almacena la información de todos los expedientes procesados correctamente. Permite que el scraper continúe donde se quedó si se detiene la consola.
* **`failed_items.json`**: Guarda los registros detallados de cualquier PDF que el servidor haya rechazado descargar tras agotar los 5 reintentos. Esto permite el modo inteligente de reintento (`--retry-failed`).

---

## 2. Flujo de Ejecución Paso a Paso

El funcionamiento lógico y operativo del scraper se realiza a través de las siguientes etapas sucesivas:

```mermaid
graph TD
    A[Inicio: Cargar Configuraciones] --> B[Leer metadata.json y failed_items.json]
    B --> C{¿Modo --retry-failed?}
    C -- Sí --> D[Procesar únicamente fallos en cola]
    C -- No --> E[POST a ObtenerResultadosGrid para total de registros]
    E --> F[Iterar Páginas de Expedientes Lote por Lote]
    F --> G[Analizar Ficha con Cheerio]
    G --> H{¿Ya procesado y sin errores?}
    H -- Sí --> I[Omitir Expediente]
    H -- No --> J[Solicitud GET a Ficha de Expediente]
    J --> K[Parsear Metadatos del Expediente]
    K --> L[Leer Tabla de Documentos Asociados]
    L --> M[Iterar y Descargar cada PDF]
    M --> N{¿Error 429 Rate Limit?}
    N -- Sí --> O[Esperar Backoff Exponencial y Reintentar]
    N -- No --> P[Guardar PDF y Actualizar metadata.json]
    O --> Q{¿Máximo de Intentos Superado?}
    Q -- Sí --> R[Guardar en failed_items.json e ir al siguiente]
    Q -- No --> M
```

### Explicación Detallada de las Etapas:

#### Paso 1: Inicialización y Carga de Estado
1. El programa inicia leyendo las configuraciones establecidas (URL base, reintentos máximos, retardo entre llamadas, carpetas de salida).
2. Lee los argumentos pasados en la consola (`--limit` para limitar a un número de expedientes, `--retry-failed` para modo de recuperación).
3. Carga el estado guardado de ejecuciones previas: lee `metadata.json` (registros exitosos) y `failed_items.json` (registros con error) si existen en la raíz.

#### Paso 2: Consulta del Total de Registros (API Grid)
1. Envía una petición `POST` codificada como formulario (`x-www-form-urlencoded`) a `https://snifa.sma.gob.cl/Sancionatorio/ObtenerResultadosGrid`.
2. Esta petición imita los parámetros internos de DataTables de jQuery (`draw`, `start`, `length`, filtros vacíos).
3. Del objeto JSON de respuesta extrae la variable `recordsTotal` (ej. `3368`), que indica cuántos expedientes existen en total.

#### Paso 3: Bucle de Paginación e Iteración del Listado
1. Mediante un bucle `while` se recorre el total de expedientes dividiéndolos en páginas según el tamaño del lote (lote por defecto de `50` registros).
2. Para cada página, solicita la lista correspondiente al servidor de SNIFA mediante el endpoint del Grid.
3. Se recorren las filas recibidas. Cada fila contiene la información tabular básica y el enlace HTML a la ficha (ej. `<span></span><a href='/Sancionatorio/Ficha/4511'>Ver detalles</a>`).
4. Utilizando `cheerio` se analiza el HTML de ese enlace y se extrae el identificador único del expediente (ej. `4511`).

#### Paso 4: Comprobación de Omitidos
1. Antes de iniciar la descarga pesada, el scraper verifica si el identificador ya existe en la lista guardada de `metadata.json`.
2. Comprueba además si no tiene documentos marcados como pendientes en la cola de errores.
3. Si ya existe y no tiene fallos, imprime un mensaje de omisión (`already processed. Skipping.`) y pasa inmediatamente al siguiente registro de la fila. Esto optimiza el consumo de red drásticamente.

#### Paso 5: Solicitud e Inspección de la Ficha
1. Envía una petición HTTP `GET` a la dirección de la ficha individual: `https://snifa.sma.gob.cl/Sancionatorio/Ficha/[ID]`.
2. Al recibir el HTML de la ficha, inicializa `cheerio` para estructurar el árbol de nodos DOM.
3. Se realiza la extracción de metadatos utilizando selectores específicos:
   - **Rol**: Limpiando la cabecera `<h3>` que contiene "Expediente:".
   - **Fechas y Estado**: Leyendo las etiquetas `<h4>` que contienen "Fecha Inicio", "Fecha Término" y "Estado".
   - **Unidad Fiscalizable**: Localizando el bloque correspondiente para leer el enlace de la ficha de la UF y la comuna/región.
   - **Titular**: Obteniendo el texto dentro de la lista asociada a la empresa titular.
4. Identifica la tabla de documentos de la ficha y recupera sus filas para obtener el nombre del documento, su tipo (ej. "Formulación de Cargos"), fecha de subida e ID de descarga en SNIFA (`/General/Descargar/[DocID]`).

#### Paso 6: Descarga e Inyección de PDFs con Backoff Exponencial
1. Para cada documento encontrado, se calcula una ruta de archivo descriptiva y sanitizada:
   - Limpia caracteres no permitidos en sistemas de archivos (como acentos, barras, comillas).
   - Genera una carpeta para el expediente (ej. `downloads/D-088-2026/`) si no existe.
2. Descarga el buffer binario del PDF llamando a `https://snifa.sma.gob.cl/General/Descargar/[DocID]`.
3. **Control Anti-Bloqueo (Rate Limiting)**:
   - Cada llamada HTTP pasa por una función controladora `fetchWithRetry`.
   - Si la petición falla o el servidor responde con código `429 Too Many Requests`, el hilo de ejecución se pausa temporalmente.
   - El tiempo de pausa se multiplica exponencialmente con cada intento: 1er intento espera `2s`, 2do espera `4s`, 3er espera `8s`, 4to espera `16s`, y el 5to espera `32s`.
   - Si la descarga se completa en uno de los intentos, se guarda el archivo en el disco y se remueve de los registros de fallos.
   - Si agota los 5 reintentos y sigue fallando, guarda un reporte detallado en `failed_items.json` con el error correspondiente y continúa con el siguiente documento del expediente para no bloquear el funcionamiento global.

#### Paso 7: Guardado Incremental de Progreso
1. Tras descargar todos los documentos de una ficha, actualiza la metadata del expediente agregando el listado final de sus PDFs descargados con sus rutas locales relativas.
2. Guarda de manera incremental el estado modificado sobrescribiendo en disco los archivos `metadata.json` y `failed_items.json`.
3. Pausa la ejecución del scraper durante `800ms` (política de cortesía configurable) antes de solicitar el siguiente expediente al listado.
