# SNIFA Sancionatorios Scraper (TypeScript)

Este proyecto es una solución robusta y estructurada en TypeScript para extraer expedientes de la sección de **Procedimientos Sancionatorios** del sitio público de SNIFA (Sistema Nacional de Información de Fiscalización Ambiental) de la SMA (Superintendencia del Medio Ambiente).

El scraper cumple estrictamente con el requisito de **no utilizar automatización de navegador** (como Puppeteer o Playwright), resolviendo el desafío mediante peticiones HTTP estructuradas y parseo del HTML de respuesta.

---

## Características Principales

1. **Sin Automatización de Navegador**: Usa peticiones directas de red mediante `fetch` (nativo en Node.js 18+) para interactuar con la API del listado (`/Sancionatorio/ObtenerResultadosGrid`) y obtener el HTML de cada ficha de expediente.
2. **TypeScript Estricto**: Todo el código fuente está tipado bajo interfaces claras y robustas (`src/types.ts`).
3. **Manejo Inteligente de Rate Limiting (429)**: SNIFA aplica bloqueos muy agresivos por IP. El scraper implementa un cliente de peticiones con reintentos con **backoff exponencial** configurable.
4. **Descarga y Nombres Descriptivos**: Extrae todos los documentos asociados a cada expediente y los descarga en formato PDF, guardándolos con un nombre descriptivo limpio (sin acentos ni caracteres extraños del sistema de archivos) y el identificador único del documento.
5. **Guardado Incremental de Estado**: Guarda el progreso expediente por expediente en `metadata.json` para que el crawling no se pierda en caso de interrupción.
6. **Registro de Fallos y Modo Reintento**: Si la descarga de un PDF falla repetidamente tras agotar los reintentos, el scraper registra el fallo en `failed_items.json` y permite reintentar **únicamente los fallos registrados** mediante una bandera específica.

---

## Estructura del Proyecto

```text
snifa-scraper/
├── src/
│   ├── types.ts          # Definiciones e interfaces de TypeScript
│   └── scraper.ts        # Lógica central del scraper y del cliente HTTP
├── tsconfig.json         # Configuración del compilador TypeScript
├── package.json          # Dependencias y scripts de ejecución
├── .gitignore            # Archivos ignorados por Git
└── README.md             # Documentación del proyecto (este archivo)
```

---

## Requisitos Previos

- **Node.js** v18.0.0 o superior (viene con soporte nativo de `fetch`).
- **npm** (administrador de paquetes de Node).

---

## Instalación

1. Clona o copia los archivos de este directorio.
2. Ejecuta el comando de instalación en la terminal para descargar las dependencias (`cheerio` y las herramientas de compilación de TypeScript):
   ```bash
   npm install
   ```

---

## Uso y Ejecución

El scraper soporta distintos modos de ejecución a través de parámetros por consola.

### 1. Ejecutar una Prueba Limitada (Recomendado)
Para comprobar el funcionamiento completo sin descargar los miles de registros del sitio, puedes limitar la cantidad de expedientes a procesar (por ejemplo, a los primeros 5):
```bash
npm run test-scrape
```
*Este comando ejecuta la lógica principal con `--limit 5`.*

Alternativamente, puedes pasar el límite que desees por argumento usando `ts-node` directamente:
```bash
npx ts-node src/scraper.ts --limit 10
```

### 2. Ejecutar Crawling Completo
Si deseas iniciar la descarga completa de la base de datos de SNIFA (3300+ registros):
```bash
npm start
```

### 3. Reintentar Únicamente Documentos o Fichas Fallidas
Si durante una descarga masiva la conexión falló o se agotaron los reintentos para algún documento, los fallos quedan registrados en `failed_items.json`. Puedes ejecutar el scraper en modo de recuperación para intentar procesar **solo** los fallos pendientes:
```bash
npx ts-node src/scraper.ts --retry-failed
```

---

## Decisiones Técnicas y de Diseño

### Manejo de Rate Limiting (HTTP 429)
El servidor de SNIFA tiene límites de peticiones muy estrictos que disparan respuestas `429 Too Many Requests`. Para mitigar y superar esto, la función `fetchWithRetry` implementa:
- **Delay base**: El scraper espera `800ms` entre cada solicitud secuencial.
- **Detección de 429**: Ante una respuesta 429, se detiene la ejecución del hilo de peticiones.
- **Backoff Exponencial**: Calcula el tiempo de espera usando la fórmula `delay = 2000 * 2^(retryCount - 1) ms`. En el 5° intento, la espera es de 32 segundos.
- **Robustez**: Si tras 5 reintentos un archivo sigue fallando, se registra en `failed_items.json` y se salta al siguiente archivo para no detener el scraper por completo.

### Estructura de Salida
1. **Metadata**: Se genera un archivo `metadata.json` con la lista de expedientes. Cada registro contiene:
   ```json
   {
     "id": "4511",
     "rol": "D-088-2026",
     "url": "https://snifa.sma.gob.cl/Sancionatorio/Ficha/4511",
     "fechaInicio": "27-05-2026",
     "fechaTermino": "",
     "estado": "En curso",
     "unidadFiscalizable": {
       "name": "Agrupación Ministerial Generación de Leones - San Bernardo",
       "url": "https://snifa.sma.gob.cl/UnidadFiscalizable/Ficha/24717",
       "comunaRegion": "San Bernardo - Región Metropolitana"
     },
     "titular": "AGRUPACIÓN MINISTERIAL GENERACIÓN DE LEONES",
     "documentos": [
       {
         "id": "2060100094517",
         "name": "Formulación de Cargos",
         "type": "Formulación de Cargos",
         "date": "27-05-2026",
         "downloadUrl": "https://snifa.sma.gob.cl/General/Descargar/2060100094517",
         "localPath": "downloads/D-088-2026/Formulacion_de_Cargos_Formulacion_de_Cargos_2060100094517.pdf"
       }
     ],
     "scrapedAt": "2026-06-08T16:40:27.123Z"
   }
   ```
2. **Descargas**: Los PDFs se guardan en la carpeta `downloads/` organizados por el código del expediente (ej. `downloads/D-088-2026/`). Los nombres se sanitizan automáticamente para eliminar caracteres ilegales en Windows/Linux y se componen como `[TipoDocumento]_[NombreDocumento]_[ID].pdf`.
