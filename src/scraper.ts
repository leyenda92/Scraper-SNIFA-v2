import * as fs from 'fs';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { DocumentInfo, ExpedienteMetadata, FailedItem, ScraperConfig } from './types';

// Configuración por defecto del scraper
const DEFAULT_CONFIG: ScraperConfig = {
  baseUrl: 'https://snifa.sma.gob.cl',
  batchSize: 50, // Tamaño del lote/página para las solicitudes del listado
  outputDir: path.join(__dirname, '../downloads'),
  metadataFile: path.join(__dirname, '../metadata.json'),
  failedItemsFile: path.join(__dirname, '../failed_items.json'),
  maxRetries: 5,
  baseDelayMs: 800, // Retardo estándar entre solicitudes secuenciales (política de cortesía)
  backoffDelayMs: 2000, // Retardo inicial para el backoff exponencial de errores 429
};

// Estado global
let config: ScraperConfig = { ...DEFAULT_CONFIG };
let metadataList: ExpedienteMetadata[] = [];
let failedItemsList: FailedItem[] = [];

/**
 * Función auxiliar para pausar la ejecución un tiempo determinado en milisegundos
 */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Limpia y normaliza los nombres de archivo eliminando acentos y caracteres no permitidos
 */
function sanitizeFilename(name: string): string {
  return name
    .normalize('NFD') // Descompone caracteres con acento (ej. ó -> o + acento)
    .replace(/[\u0300-\u036f]/g, '') // Elimina los caracteres de acento
    .replace(/[^a-zA-Z0-9\s-_]/g, '') // Remueve cualquier carácter que no sea letra, número, espacio, guion o guion bajo
    .trim()
    .replace(/\s+/g, '_'); // Reemplaza espacios por guiones bajos
}

/**
 * Carga el estado guardado previamente (metadata y fallos) desde los archivos JSON
 */
function loadState() {
  if (fs.existsSync(config.metadataFile)) {
    try {
      metadataList = JSON.parse(fs.readFileSync(config.metadataFile, 'utf-8'));
      console.log(`Se cargaron ${metadataList.length} expedientes existentes desde metadata.json`);
    } catch (e) {
      console.error('Error al cargar metadata.json, iniciando desde cero:', (e as Error).message);
    }
  }

  if (fs.existsSync(config.failedItemsFile)) {
    try {
      failedItemsList = JSON.parse(fs.readFileSync(config.failedItemsFile, 'utf-8'));
      console.log(`Se cargaron ${failedItemsList.length} elementos fallidos existentes desde failed_items.json`);
    } catch (e) {
      console.error('Error al cargar failed_items.json, iniciando desde cero:', (e as Error).message);
    }
  }
}

/**
 * Guarda el estado actual en disco (metadata y lista de fallos)
 */
function saveState() {
  // Asegurar que la carpeta de destino existe
  const metaDir = path.dirname(config.metadataFile);
  if (!fs.existsSync(metaDir)) {
    fs.mkdirSync(metaDir, { recursive: true });
  }

  fs.writeFileSync(config.metadataFile, JSON.stringify(metadataList, null, 2), 'utf-8');
  fs.writeFileSync(config.failedItemsFile, JSON.stringify(failedItemsList, null, 2), 'utf-8');
}

/**
 * Wrapper de peticiones HTTP (fetch) con reintentos y backoff exponencial para errores 429
 */
async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  customRetries: number = config.maxRetries
): Promise<Response> {
  let attempt = 0;
  
  // Configura las cabeceras simulando un navegador real
  const headers = new Headers(options.headers || {});
  if (!headers.has('User-Agent')) {
    headers.set(
      'User-Agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );
  }
  options.headers = headers;

  while (attempt <= customRetries) {
    try {
      const response = await fetch(url, options);

      if (response.status === 429) {
        attempt++;
        if (attempt > customRetries) {
          throw new Error(`Límite de peticiones superado (429). Máximo de reintentos (${customRetries}) alcanzado.`);
        }
        
        // Calcula retardo de backoff exponencial: base * 2^intento
        const delay = config.backoffDelayMs * Math.pow(2, attempt - 1);
        console.warn(`[429 Too Many Requests] Límite de peticiones alcanzado en ${url}. Reintentando intento ${attempt}/${customRetries} en ${delay}ms...`);
        await sleep(delay);
        continue;
      }

      if (!response.ok) {
        throw new Error(`Error HTTP! Estado: ${response.status} ${response.statusText}`);
      }

      return response;
    } catch (error) {
      if (attempt >= customRetries) {
        throw error;
      }
      attempt++;
      const delay = config.backoffDelayMs * Math.pow(2, attempt - 1);
      console.warn(`[Error de Red/Petición] ${url}: ${(error as Error).message}. Reintentando intento ${attempt}/${customRetries} en ${delay}ms...`);
      await sleep(delay);
    }
  }

  throw new Error(`Fallo al solicitar ${url} tras ${customRetries} intentos.`);
}

/**
 * Registra un fallo en la lista de elementos fallidos, evitando duplicados
 */
function logFailure(item: FailedItem) {
  const isDuplicate = failedItemsList.some(
    (f) =>
      f.url === item.url &&
      f.expedienteId === item.expedienteId &&
      f.documentId === item.documentId
  );
  if (!isDuplicate) {
    failedItemsList.push(item);
  }
}

/**
 * Remueve un fallo registrado (por ejemplo, si se descarga exitosamente después)
 */
function removeFailure(expedienteId: string, documentId?: string) {
  failedItemsList = failedItemsList.filter(
    (f) => !(f.expedienteId === expedienteId && f.documentId === documentId)
  );
}

/**
 * Realiza la solicitud POST al listado de resultados (Grid) de SNIFA
 */
async function fetchGridPage(start: number, length: number): Promise<{ recordsTotal: number; data: string[][] }> {
  const url = `${config.baseUrl}/Sancionatorio/ObtenerResultadosGrid`;

  const params = new URLSearchParams();
  params.append('draw', '1');
  params.append('start', start.toString());
  params.append('length', length.toString());
  params.append('nombre', '');
  params.append('expediente', '');
  params.append('categoria', '');
  params.append('ddlRegion', '');
  params.append('ddlComuna', '');

  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  const json = await response.json() as { draw: number; recordsTotal: number; recordsFiltered: number; data: string[][] };
  return {
    recordsTotal: json.recordsTotal,
    data: json.data,
  };
}

/**
 * Analiza una Ficha individual de expediente y descarga sus PDFs asociados
 */
async function processFicha(id: string, gridRol: string, gridEstado: string): Promise<ExpedienteMetadata | null> {
  const fichaUrl = `${config.baseUrl}/Sancionatorio/Ficha/${id}`;
  console.log(`\nProcesando expediente ID: ${id} | Rol: ${gridRol}`);

  try {
    const response = await fetchWithRetry(fichaUrl);
    const html = await response.text();
    const $ = cheerio.load(html);

    // 1. Extrae el número de expediente/Rol del encabezado H3
    const h3Text = $('h3:contains("Expediente:")').text().trim();
    const rol = h3Text.replace('Expediente:', '').trim() || gridRol;

    // 2. Fechas e inicio
    const fechaInicio = $('h4:contains("Fecha Inicio") i').text().trim();
    const fechaTermino = $('h4:contains("Fecha Término") i').text().trim();
    const estado = $('h4:contains("Estado") i').text().trim() || gridEstado;

    // 3. Unidad fiscalizable
    const ufBlock = $('h4:contains("Unidad fiscalizable")').first().parent();
    const ufAnchor = ufBlock.find('a[href*="/UnidadFiscalizable/Ficha/"]');
    const ufName = ufAnchor.text().trim();
    const ufUrl = ufAnchor.attr('href') ? `${config.baseUrl}${ufAnchor.attr('href')}` : '';
    
    // La ubicación se encuentra en el texto del <li>, posterior al salto de línea <br>
    let comunaRegion = '';
    const ufLi = ufBlock.find('ul li').first();
    if (ufLi.length > 0) {
      const liHtml = ufLi.html() || '';
      const parts = liHtml.split('<br>');
      if (parts.length > 1) {
        comunaRegion = cheerio.load(parts[1]).text().trim();
      }
    }

    // 4. Empresa Titular
    const titularBlock = $('h4:contains("Titular")').first().parent();
    const titular = titularBlock.find('ul li').text().replace(/\s+/g, ' ').trim();

    // 5. Tabla de Documentos Asociados
    const documents: DocumentInfo[] = [];
    const docTable = $('table').filter((_, tableEl) => {
      const headersText = $(tableEl).find('th').text();
      return headersText.includes('Nombre Documento') && headersText.includes('Link');
    }).first();

    if (docTable.length > 0) {
      docTable.find('tbody tr').each((_, trEl) => {
        const tds = $(trEl).find('td');
        if (tds.length >= 5) {
          const docName = $(tds[1]).text().trim();
          const docType = $(tds[2]).text().trim();
          const docDate = $(tds[3]).text().trim();
          const docAnchor = $(tds[4]).find('a');
          const href = docAnchor.attr('href') || '';
          
          // Formato del enlace: /General/Descargar/2060100094517
          const downloadUrl = href.startsWith('http') ? href : `${config.baseUrl}${href}`;
          const match = href.match(/\/General\/Descargar\/(\d+)/);
          const docId = match ? match[1] : `doc_${Math.random().toString(36).substring(2, 9)}`;

          documents.push({
            id: docId,
            name: docName,
            type: docType,
            date: docDate,
            downloadUrl,
          });
        }
      });
    }

    console.log(`Se encontraron ${documents.length} documentos asociados.`);

    // Construye el objeto de metadatos del expediente
    const metadata: ExpedienteMetadata = {
      id,
      rol,
      url: fichaUrl,
      fechaInicio,
      fechaTermino,
      estado,
      unidadFiscalizable: {
        name: ufName,
        url: ufUrl,
        comunaRegion,
      },
      titular,
      documentos: [],
      scrapedAt: new Date().toISOString(),
    };

    // Descarga de cada archivo PDF asociado
    const expedienteFolder = path.join(config.outputDir, sanitizeFilename(rol));

    for (const doc of documents) {
      const sanitizedName = sanitizeFilename(`${doc.type}_${doc.name}`);
      const shortName = sanitizedName.substring(0, 100); // Evitar nombres de archivo demasiado largos
      const filename = `${shortName}_${doc.id}.pdf`;
      const localPath = path.join(expedienteFolder, filename);

      console.log(`Descargando: ${doc.name} (ID: ${doc.id}) -> ${filename}`);

      try {
        // Asegura que la carpeta del expediente existe
        if (!fs.existsSync(expedienteFolder)) {
          fs.mkdirSync(expedienteFolder, { recursive: true });
        }

        // Descarga el archivo binario
        const fileResponse = await fetchWithRetry(doc.downloadUrl);
        const arrayBuffer = await fileResponse.arrayBuffer();
        fs.writeFileSync(localPath, Buffer.from(arrayBuffer));

        doc.localPath = path.relative(path.join(__dirname, '..'), localPath);
        removeFailure(id, doc.id); // Limpia fallos anteriores en este documento si ahora funciona
        console.log(`PDF descargado con éxito.`);
      } catch (err) {
        const errMsg = (err as Error).message;
        console.error(`Fallo al descargar el documento ${doc.id}: ${errMsg}`);
        doc.downloadError = errMsg;

        logFailure({
          expedienteId: id,
          rol,
          documentId: doc.id,
          documentName: doc.name,
          url: doc.downloadUrl,
          error: errMsg,
          timestamp: new Date().toISOString(),
        });
      }

      metadata.documentos.push(doc);
      // Pequeño retardo entre descargas para reducir la carga en el servidor
      await sleep(config.baseDelayMs);
    }

    // Remueve fallos generales del expediente si se parseó correctamente
    removeFailure(id);

    return metadata;
  } catch (err) {
    const errMsg = (err as Error).message;
    console.error(`Fallo al procesar la Ficha ID ${id}: ${errMsg}`);
    
    logFailure({
      expedienteId: id,
      rol: gridRol,
      url: fichaUrl,
      error: errMsg,
      timestamp: new Date().toISOString(),
    });

    return null;
  }
}

/**
 * Bucle de control e inicio del Scraper
 */
async function runScraper() {
  console.log('=== Iniciando Scraper de SNIFA ===');
  loadState();

  // Parseo de argumentos de línea de comandos (CLI)
  const args = process.argv.slice(2);
  let limit = config.limit;
  let retryOnly = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--limit' && i + 1 < args.length) {
      limit = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === '--retry-failed') {
      retryOnly = true;
    } else if (args[i] === '--help') {
      console.log(`
Opciones de línea de comandos del Scraper SNIFA:
  --limit <número>       Procesar únicamente una cantidad limitada de expedientes
  --retry-failed         Intentar descargar/procesar únicamente los elementos fallidos
  --help                 Mostrar esta ayuda en consola
      `);
      process.exit(0);
    }
  }

  // Ejecución en modo de reintento exclusivo de fallos
  if (retryOnly) {
    console.log(`\n=== Modo de Reintento de Fallos: Procesando ${failedItemsList.length} elementos fallidos ===`);
    if (failedItemsList.length === 0) {
      console.log('No se encontraron elementos fallidos. Saliendo.');
      return;
    }

    const failedItemsCopy = [...failedItemsList];
    for (const item of failedItemsCopy) {
      console.log(`\nReintentando elemento para Expediente ID ${item.expedienteId} (Rol: ${item.rol})`);
      
      if (item.documentId) {
        // Reintenta la descarga del documento PDF específico
        const expedienteFolder = path.join(config.outputDir, sanitizeFilename(item.rol));
        const sanitizedName = sanitizeFilename(item.documentName || 'documento');
        const filename = `${sanitizedName.substring(0, 100)}_${item.documentId}.pdf`;
        const localPath = path.join(expedienteFolder, filename);

        try {
          if (!fs.existsSync(expedienteFolder)) {
            fs.mkdirSync(expedienteFolder, { recursive: true });
          }

          console.log(`Descargando: ${item.documentName} (ID: ${item.documentId}) -> ${filename}`);
          const fileResponse = await fetchWithRetry(item.url);
          const arrayBuffer = await fileResponse.arrayBuffer();
          fs.writeFileSync(localPath, Buffer.from(arrayBuffer));

          console.log(`PDF descargado con éxito.`);
          
          // Actualiza la ruta local del archivo en metadata.json
          const expMeta = metadataList.find(m => m.id === item.expedienteId);
          if (expMeta) {
            const docInfo = expMeta.documentos.find(d => d.id === item.documentId);
            if (docInfo) {
              docInfo.localPath = path.relative(path.join(__dirname, '..'), localPath);
              delete docInfo.downloadError;
            }
          }

          removeFailure(item.expedienteId, item.documentId);
          saveState();
        } catch (err) {
          console.error(`El reintento volvió a fallar para el documento ${item.documentId}: ${(err as Error).message}`);
        }
      } else {
        // Reintenta procesar la ficha completa que había fallado
        const meta = await processFicha(item.expedienteId, item.rol, 'En curso');
        if (meta) {
          metadataList = metadataList.filter(m => m.id !== item.expedienteId);
          metadataList.push(meta);
          saveState();
        }
      }
      await sleep(config.baseDelayMs);
    }
    
    console.log(`\n=== Reintento Finalizado. Fallos restantes en cola: ${failedItemsList.length} ===`);
    return;
  }

  // Ejecución en modo de rastreo (crawling) estándar
  try {
    console.log('Obteniendo página del listado para consultar el total de registros...');
    const initialGrid = await fetchGridPage(0, 5);
    const totalRecords = initialGrid.recordsTotal;
    console.log(`Total de expedientes en la base de datos de SNIFA: ${totalRecords}`);

    const maxRecords = limit !== undefined ? Math.min(limit, totalRecords) : totalRecords;
    console.log(`Iniciando rastreo. Registros seleccionados para procesar: ${maxRecords}`);

    let processedCount = 0;
    let gridOffset = 0;

    while (processedCount < maxRecords) {
      const itemsToFetch = Math.min(config.batchSize, maxRecords - processedCount);
      console.log(`\nObteniendo página del listado en el índice ${gridOffset} (cantidad: ${itemsToFetch})...`);

      const gridPage = await fetchGridPage(gridOffset, itemsToFetch);
      
      if (!gridPage.data || gridPage.data.length === 0) {
        console.log('No se devolvieron más registros del listado. Finalizando rastreo.');
        break;
      }

      for (const row of gridPage.data) {
        if (processedCount >= maxRecords) break;

        const rol = row[1];
        const estado = row[6];
        const detailHtml = row[7]; // Ej: <span></span><a href='/Sancionatorio/Ficha/4511'>Ver detalles</a>

        // Parsea el link para extraer el ID
        const $ = cheerio.load(detailHtml);
        const href = $('a').attr('href') || '';
        const idMatch = href.match(/\/Sancionatorio\/Ficha\/(\d+)/);

        if (!idMatch) {
          console.error(`No se pudo extraer el ID del expediente desde el enlace: ${href}`);
          processedCount++;
          continue;
        }

        const id = idMatch[1];

        // Omite si ya existe en la metadata local y no tiene errores de descarga
        const existingMeta = metadataList.find(m => m.id === id);
        const hasFailures = failedItemsList.some(f => f.expedienteId === id);
        
        if (existingMeta && !hasFailures) {
          console.log(`El expediente ID ${id} (Rol: ${rol}) ya fue procesado y no tiene errores. Omitiendo.`);
          processedCount++;
          continue;
        }

        // Procesa la ficha y descarga sus documentos
        const meta = await processFicha(id, rol, estado);
        
        if (meta) {
          metadataList = metadataList.filter(m => m.id !== id);
          metadataList.push(meta);
        }

        // Guarda el estado actual periódicamente
        saveState();

        processedCount++;
        
        // Espera de cortesía antes del siguiente expediente
        await sleep(config.baseDelayMs);
      }

      gridOffset += itemsToFetch;
    }

    console.log(`\n=== ¡Rastreo completado! Se procesaron ${processedCount} registros. ===`);
    console.log(`Expedientes procesados con éxito: ${metadataList.length}`);
    console.log(`Errores/fallos pendientes: ${failedItemsList.length}`);

  } catch (err) {
    console.error('Error fatal durante el rastreo del scraper:', err);
  } finally {
    saveState();
  }
}

// Ejecuta el scraper
runScraper();
