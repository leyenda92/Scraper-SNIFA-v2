export interface DocumentInfo {
  id: string; // ID único del documento en SNIFA
  name: string; // Nombre legible del documento
  type: string; // Tipo de documento (ej. Formulación de Cargos, Resolución, etc.)
  date: string; // Fecha de publicación/registro
  downloadUrl: string; // Enlace original de descarga
  localPath?: string; // Ruta de guardado en el disco local
  downloadError?: string; // Detalle del error si falló la descarga
}

export interface ExpedienteMetadata {
  id: string; // ID único del procedimiento sancionatorio (ej: "4511")
  rol: string; // Código de Expediente / Rol (ej: "D-088-2026")
  url: string; // Dirección URL de la ficha del expediente
  fechaInicio: string; // Fecha de inicio del proceso
  fechaTermino: string; // Fecha de término del proceso
  estado: string; // Estado actual (ej. "En curso", "Terminado")
  unidadFiscalizable: {
    name: string; // Nombre de la Unidad Fiscalizable
    url: string; // Enlace a la ficha de la Unidad Fiscalizable
    comunaRegion: string; // Comuna y región del proyecto
  };
  titular: string; // Nombre o razón social del titular responsable
  documentos: DocumentInfo[]; // Lista de documentos asociados
  scrapedAt: string; // Timestamp de cuándo se realizó la extracción
}

export interface FailedItem {
  expedienteId: string; // ID del expediente asociado
  rol: string; // Rol/Expediente del caso
  documentId?: string; // ID del documento fallido (si aplica)
  documentName?: string; // Nombre del documento fallido
  url: string; // Enlace de descarga o URL de ficha fallida
  error: string; // Mensaje de error capturado
  timestamp: string; // Momento exacto del fallo
}

export interface ScraperConfig {
  baseUrl: string; // Dominio raíz del sitio de SNIFA
  limit?: number; // Límite de expedientes a procesar
  batchSize: number; // Cantidad de expedientes solicitados por lote
  outputDir: string; // Carpeta raíz para almacenar las descargas
  metadataFile: string; // Archivo de almacenamiento de metadatos recopilados
  failedItemsFile: string; // Archivo de registro de elementos fallidos
  maxRetries: number; // Cantidad máxima de reintentos en errores 429
  baseDelayMs: number; // Retardo estándar entre solicitudes secuenciales
  backoffDelayMs: number; // Retardo inicial multiplicador para reintentos 429
}
