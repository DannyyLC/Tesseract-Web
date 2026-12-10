import {
  DATASET_EXPORT_CSV_NAME,
  DATASET_EXPORT_IMAGES_DIR,
  DatasetImportFileInfo,
  normalizeDatasetImageName,
} from '@tesseract/types';

/**
 * Lo que trae un paquete de importación: el CSV y las imágenes de `imagenes/`.
 *
 * Las imágenes no se leen al abrir el paquete. De cada una se guarda el nombre, el tamaño y cómo
 * leerla; el contenido se saca solo cuando le toca subirse, de una en una. Así un paquete de
 * cientos de fotos no ocupa su peso en la memoria del navegador.
 */
export interface ImportPackage {
  /** Nombre del CSV, sin carpetas. */
  csvName: string;
  csv: string;
  /** Imágenes por nombre normalizado (ver `normalizeDatasetImageName`). */
  images: Map<string, PackageImage>;
  /** Para cerrar el ZIP al terminar. */
  close: () => Promise<void>;
}

export interface PackageImage {
  size: number;
  read: () => Promise<Blob>;
}

export type ImportPackageProblem =
  | { kind: 'noCsv' }
  | { kind: 'manyCsv'; names: string[] }
  | { kind: 'unreadableZip' }
  | { kind: 'unsupported'; fileName: string };

export class ImportPackageError extends Error {
  constructor(readonly problem: ImportPackageProblem) {
    super(problem.kind);
  }
}

/** Un archivo del paquete con su ruta relativa (`carpeta/imagenes/foto.jpg`). */
interface PackageEntry {
  path: string;
  size: number;
  read: () => Promise<Blob>;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirName = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const isCsv = (path: string) => /\.csv$/i.test(path);

/**
 * Archivos que el sistema operativo mete solo (`__MACOSX/`, `.DS_Store`, `._foto.jpg`). Nunca son
 * del cliente, y contarlos haría creer que el paquete trae dos CSV o fotos repetidas.
 */
const isSystemFile = (path: string) =>
  path.split('/').some((part) => part === '__MACOSX' || part.startsWith('.'));

/**
 * Elige el CSV del paquete y las imágenes que lo acompañan.
 *
 * El CSV puede venir en la raíz o dentro de una carpeta (descomprimir y volver a comprimir suele
 * agregar una). Si hay varios, gana `datos.csv`, que es el nombre que pone la exportación; si
 * ninguno se llama así y hay más de uno, no se adivina.
 *
 * Las imágenes se buscan solo en `imagenes/`, junto al CSV, sin subcarpetas: es la misma regla que
 * aplica el Gateway al empatar celdas con archivos. Si dos se llaman igual salvo por mayúsculas,
 * cuenta la primera, igual que allá.
 */
async function fromEntries(
  entries: PackageEntry[],
  close: () => Promise<void>,
): Promise<ImportPackage> {
  const files = entries.filter((entry) => !isSystemFile(entry.path));
  const csvFiles = files.filter((entry) => isCsv(entry.path));

  const named = csvFiles.filter(
    (entry) => baseName(entry.path).toLowerCase() === DATASET_EXPORT_CSV_NAME,
  );
  const candidates = named.length > 0 ? named : csvFiles;
  // El más cercano a la raíz: si alguien guardó una copia vieja en una subcarpeta, no es esa.
  const shallowest = Math.min(...candidates.map((entry) => entry.path.split('/').length));
  const chosen = candidates.filter((entry) => entry.path.split('/').length === shallowest);

  if (chosen.length === 0) throw new ImportPackageError({ kind: 'noCsv' });
  if (chosen.length > 1) {
    throw new ImportPackageError({
      kind: 'manyCsv',
      names: chosen.map((entry) => baseName(entry.path)),
    });
  }

  const csvEntry = chosen[0];
  const imagesDir = `${dirName(csvEntry.path)}${DATASET_EXPORT_IMAGES_DIR}/`.toLowerCase();

  const images = new Map<string, PackageImage>();
  for (const entry of files) {
    if (!entry.path.toLowerCase().startsWith(imagesDir)) continue;
    const name = normalizeDatasetImageName(entry.path.slice(imagesDir.length));
    if (name && !images.has(name)) {
      images.set(name, { size: entry.size, read: entry.read });
    }
  }

  const csv = await (await csvEntry.read()).text();
  return { csvName: baseName(csvEntry.path), csv, images, close };
}

/** Lo que se elige con el selector o se suelta en la zona: un CSV, un ZIP o una carpeta. */
export async function openImportPackage(files: File[]): Promise<ImportPackage> {
  const noop = async () => {};

  // Una carpeta llega como muchos archivos, cada uno con su ruta relativa.
  if (files.length > 1 || (files[0] && files[0].webkitRelativePath)) {
    return fromEntries(
      files.map((file) => ({
        path: file.webkitRelativePath || file.name,
        size: file.size,
        read: async () => file,
      })),
      noop,
    );
  }

  const file = files[0];
  if (!file) throw new ImportPackageError({ kind: 'noCsv' });

  if (isCsv(file.name)) {
    return {
      csvName: file.name,
      csv: await file.text(),
      images: new Map(),
      close: noop,
    };
  }

  if (/\.zip$/i.test(file.name)) {
    return openZip(file);
  }

  throw new ImportPackageError({ kind: 'unsupported', fileName: file.name });
}

/**
 * El ZIP se lee por su índice: abrirlo no descomprime nada. Cada imagen se extrae cuando le toca
 * subirse. Sin web workers: la descompresión usa el `DecompressionStream` del navegador y las
 * imágenes de una exportación van sin comprimir, así que casi no hay trabajo que repartir.
 */
async function openZip(file: File): Promise<ImportPackage> {
  const { BlobReader, BlobWriter, ZipReader, configure } = await import('@zip.js/zip.js');
  configure({ useWebWorkers: false });

  const reader = new ZipReader(new BlobReader(file));
  try {
    const entries = await reader.getEntries();
    return await fromEntries(
      entries
        .filter((entry) => !entry.directory)
        .map((entry) => ({
          path: entry.filename.replace(/\\/g, '/'),
          size: entry.uncompressedSize,
          read: async () => {
            if (entry.directory) throw new Error('directory');
            return entry.getData(new BlobWriter());
          },
        })),
      () => reader.close(),
    );
  } catch (error) {
    await reader.close().catch(() => undefined);
    if (error instanceof ImportPackageError) throw error;
    throw new ImportPackageError({ kind: 'unreadableZip' });
  }
}

/** Nombres y tamaños de las imágenes, que es lo único que necesita la revisión del Gateway. */
export function packageFileInfo(pkg: ImportPackage): DatasetImportFileInfo[] {
  return [...pkg.images.entries()].map(([name, image]) => ({ name, size: image.size }));
}

/**
 * Los archivos de lo que se soltó en la zona, incluida una carpeta entera. `dataTransfer.files`
 * no entra a las carpetas: hay que recorrerlas con la API de entradas del navegador. A cada archivo
 * se le pone su ruta relativa, igual que hace el selector de carpetas.
 */
export async function filesFromDrop(dataTransfer: DataTransfer): Promise<File[]> {
  const entries = [...dataTransfer.items]
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => !!entry);

  if (!entries.some((entry) => entry.isDirectory)) {
    return [...dataTransfer.files];
  }

  const collected: { file: File; path: string }[] = [];

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      collected.push({ file, path: `${prefix}${entry.name}` });
      return;
    }

    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // `readEntries` entrega por tandas (100 en Chrome): se llama hasta que vuelva vacío.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
    }
  };

  for (const entry of entries) await walk(entry, '');

  return collected.map(({ file, path }) => {
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
}
