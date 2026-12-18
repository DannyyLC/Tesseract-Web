import { BadRequestException } from '@nestjs/common';
import { DatasetField } from '@tesseract/types';
import { Logger } from 'winston';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { PrismaService } from '../../../platform/database/prisma.service';
import { DatasetImagesService } from './dataset-images.service';
import { DatasetQueryService } from './dataset-query.service';
import { DatasetsService } from './datasets.service';

/**
 * Lo que se protege aquí es el recálculo masivo de las columnas calculadas: cuándo se dispara,
 * cuándo NO, y que la transacción esté configurada para sobrevivir a un catálogo grande.
 *
 * Es la parte del diseño donde un error no se nota: el schema queda guardado igual, y lo único que
 * pasa es que las filas conservan valores que ya no corresponden a la fórmula vigente.
 */
describe('DatasetsService', () => {
  const ORG_ID = 'org-1';
  const DATASET_ID = 'ds-1';

  const field = (
    overrides: Partial<DatasetField> & Pick<DatasetField, 'key' | 'type'>,
  ): DatasetField => ({
    label: overrides.key,
    order: 0,
    ...overrides,
  });

  const PRECIO_BASE = field({ key: 'precio_base', type: 'number', order: 0 });
  const PORCENTAJE = field({ key: 'porcentaje', type: 'number', order: 1 });
  const PRECIO_FINAL = field({
    key: 'precio_final',
    type: 'number',
    order: 2,
    formula: 'precio_base * (1 + porcentaje / 100)',
  });

  const mockTx: any = {
    dataset: { update: jest.fn() },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
  };

  const mockPrismaService: any = {
    $queryRaw: jest.fn(),
    dataset: { findFirst: jest.fn(), update: jest.fn() },
    datasetRecord: {
      count: jest.fn(),
      createMany: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    organization: { findUnique: jest.fn() },
    tenantTool: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
  };

  const mockQueryService: any = { search: jest.fn(), fieldValues: jest.fn() };
  const mockImagesService = {
    process: jest.fn(),
    store: jest.fn(),
    deleteImage: jest.fn(),
    deleteForRecords: jest.fn(),
    deleteForDataset: jest.fn(),
    createImport: jest.fn(),
    readImport: jest.fn(),
    stage: jest.fn(),
    stagedIndexes: jest.fn(),
    promote: jest.fn(),
    discardImport: jest.fn(),
  };
  const mockEmailService: any = { sendServiceRequestEmail: jest.fn() };
  const mockLogger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  let service: DatasetsService;

  /** El dataset tal como lo devuelve `loadOwned`. */
  const datasetWith = (fields: DatasetField[]) => ({
    id: DATASET_ID,
    organizationId: ORG_ID,
    name: 'Vehículos',
    description: null,
    fields,
    workflows: [],
    _count: { records: 0 },
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  /** Las filas que devuelve el paginado por keyset, seguidas de la página vacía que corta el bucle. */
  const givenRecords = (...pages: { id: string; data: Record<string, unknown> }[][]) => {
    pages.forEach((page) => mockTx.$queryRaw.mockResolvedValueOnce(page));
    mockTx.$queryRaw.mockResolvedValue([]);
  };

  /** Los parches jsonb que viajaron en el UPDATE, ya deserializados. */
  const patchesSent = (): Record<string, unknown>[] =>
    mockTx.$executeRaw.mock.calls.flatMap((call: any[]) =>
      (call[0].values as unknown[])
        .filter((value): value is string => typeof value === 'string' && value.startsWith('{'))
        .map((value) => JSON.parse(value)),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrismaService.$transaction.mockImplementation((arg: any) =>
      typeof arg === 'function' ? arg(mockTx) : Promise.all(arg),
    );
    service = new DatasetsService(
      mockPrismaService as PrismaService,
      mockQueryService as DatasetQueryService,
      mockImagesService as unknown as DatasetImagesService,
      mockEmailService as EmailService,
      mockLogger as Logger,
    );
  });

  describe('updateFields — cuándo se recalcula', () => {
    it('no recalcula nada si ninguna fórmula cambió', async () => {
      const fields = [PRECIO_BASE, PORCENTAJE, PRECIO_FINAL];
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith(fields));

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, label: 'Precio final (IVA)' }, // solo cambia el label
      ]);

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockTx.$executeRaw).not.toHaveBeenCalled();
      expect(mockPrismaService.dataset.update).toHaveBeenCalled();
    });

    it('recalcula cuando se edita la fórmula', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords([{ id: 'r1', data: { precio_base: 100, porcentaje: 10 } }]);

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: 'precio_base * 2' },
      ]);

      expect(patchesSent()).toEqual([{ precio_final: 200 }]);
    });

    it('recalcula cuando se agrega una fórmula a una columna que no la tenía', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, { ...PRECIO_FINAL, formula: undefined }]),
      );
      givenRecords([{ id: 'r1', data: { precio_base: 100, porcentaje: 10, precio_final: 999 } }]);

      await service.updateFields(ORG_ID, DATASET_ID, [PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]);

      expect(patchesSent()).toEqual([{ precio_final: 110 }]);
    });

    /**
     * Quitar la fórmula convierte la columna en un número que se captura a mano; los últimos valores
     * calculados son justo lo que el cliente querrá seguir viendo. Recalcular aquí los vaciaría.
     */
    it('NO recalcula cuando se quita la fórmula', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: undefined },
      ]);

      expect(mockTx.$executeRaw).not.toHaveBeenCalled();
    });

    /**
     * La decisión de producto es que borrar una dependencia se permite y la calculada queda vacía.
     * Para que eso sea cierto en las filas que ya existen, hay que recalcular.
     */
    it('recalcula cuando se borra una columna de la que depende una fórmula', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords([{ id: 'r1', data: { precio_base: 100, porcentaje: 10, precio_final: 110 } }]);

      // Se manda el schema sin `porcentaje`: mergeFields lo marca como borrado.
      await service.updateFields(ORG_ID, DATASET_ID, [PRECIO_BASE, PRECIO_FINAL]);

      expect(patchesSent()).toEqual([{ precio_final: null }]);
    });

    it('propaga en cascada a las fórmulas que dependen de otra fórmula', async () => {
      const base = field({ key: 'base', type: 'number', order: 0 });
      const conIva = field({ key: 'con_iva', type: 'number', order: 1, formula: 'base * 1.16' });
      const conEnvio = field({
        key: 'con_envio',
        type: 'number',
        order: 2,
        formula: 'con_iva + 500',
      });

      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([base, conIva, conEnvio]));
      givenRecords([{ id: 'r1', data: { base: 1000, con_iva: 1, con_envio: 1 } }]);

      await service.updateFields(ORG_ID, DATASET_ID, [
        base,
        { ...conIva, formula: 'base * 1.2' },
        conEnvio,
      ]);

      // `con_envio` se recalcula con el `con_iva` recién obtenido (1200), no con el que traía la fila.
      expect(patchesSent()).toEqual([{ con_iva: 1200, con_envio: 1700 }]);
    });
  });

  describe('updateFields — cómo escribe', () => {
    it('sube el timeout de la transacción muy por encima de los 5 s por defecto de Prisma', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords([{ id: 'r1', data: { precio_base: 100, porcentaje: 10 } }]);

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: 'precio_base * 3' },
      ]);

      const [, options] = mockPrismaService.$transaction.mock.calls[0];

      expect(options.timeout).toBeGreaterThan(60_000);
    });

    it('escribe por lotes: 2 500 filas son 3 UPDATE, no 2 500', async () => {
      const rows = (from: number, count: number) =>
        Array.from({ length: count }, (_, index) => ({
          id: `r${String(from + index).padStart(5, '0')}`,
          data: { precio_base: 100, porcentaje: 10 },
        }));

      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords(rows(0, 1000), rows(1000, 1000), rows(2000, 500));

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: 'precio_base * 3' },
      ]);

      expect(mockTx.$executeRaw).toHaveBeenCalledTimes(3);
    });

    /**
     * `data` tiene un índice GIN, así que cada UPDATE reescribe su entrada. Saltarse las filas cuyo
     * resultado no cambió es la mayor economía disponible en un recálculo.
     */
    it('no toca las filas cuyo valor calculado no cambió', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords([
        { id: 'r1', data: { precio_base: 100, porcentaje: 10, precio_final: 300 } }, // ya vale lo nuevo
        { id: 'r2', data: { precio_base: 200, porcentaje: 10, precio_final: 1 } },
      ]);

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: 'precio_base * 3' },
      ]);

      expect(patchesSent()).toEqual([{ precio_final: 600 }]);
    });

    it('deja en null la fila que no se puede evaluar, sin abortar el lote', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );
      givenRecords([
        // Sin precio base y con un valor calculado viejo: el resultado nuevo es null y hay que
        // escribirlo, porque dejar el viejo sería cotizar un precio que ya no sale de ninguna parte.
        { id: 'r1', data: { precio_base: null, porcentaje: 10, precio_final: 110 } },
        { id: 'r2', data: { precio_base: 100, porcentaje: 10 } },
      ]);

      await service.updateFields(ORG_ID, DATASET_ID, [
        PRECIO_BASE,
        PORCENTAJE,
        { ...PRECIO_FINAL, formula: 'precio_base * 3' },
      ]);

      expect(patchesSent()).toEqual([{ precio_final: null }, { precio_final: 300 }]);
    });
  });

  describe('commitImport sin imágenes', () => {
    beforeEach(() => {
      mockPrismaService.organization.findUnique.mockResolvedValue({
        plan: 'FREE',
        customMaxDatasets: null,
        customMaxDatasetRows: -1,
      });
      mockPrismaService.datasetRecord.count.mockResolvedValue(0);
      mockPrismaService.datasetRecord.createMany.mockResolvedValue({ count: 1 });
    });

    it('rechaza un CSV cuyas únicas coincidencias son columnas calculadas', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );

      // Sin excluir las calculadas del mapeo, este archivo pasaría el filtro e importaría filas
      // enteramente vacías: `precio_final` no se captura nunca.
      await expect(service.commitImport(ORG_ID, DATASET_ID, 'precio_final\n123')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('ignora la columna calculada del archivo y guarda el valor de la fórmula', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(
        datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
      );

      const result = await service.commitImport(
        ORG_ID,
        DATASET_ID,
        'precio_base,porcentaje,precio_final\n100,10,999999',
      );

      expect(result.imported).toBe(1);
      expect(mockPrismaService.datasetRecord.createMany).toHaveBeenCalledWith({
        data: [
          {
            // El id se genera antes de guardar: de él cuelgan las imágenes de la fila.
            id: expect.any(String),
            datasetId: DATASET_ID,
            data: { precio_base: 100, porcentaje: 10, precio_final: 110 },
          },
        ],
      });
    });

    it('acepta el encabezado con otras mayúsculas y espacios en el borde', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE, PORCENTAJE]));

      const result = await service.commitImport(
        ORG_ID,
        DATASET_ID,
        '  Precio_Base , PORCENTAJE \n100,10',
      );

      expect(result.imported).toBe(1);
      expect(result.ignoredColumns).toEqual([]);
    });

    it('reporta la columna que no coincide en vez de descartarla en silencio', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE, PORCENTAJE]));

      // "precio base" con espacio no es `precio_base`: se ignora, y el cliente tiene que enterarse
      // o se queda con una importación "exitosa" que dejó la columna vacía.
      const result = await service.commitImport(
        ORG_ID,
        DATASET_ID,
        'precio base,porcentaje\n100,10',
      );

      expect(result.imported).toBe(1);
      expect(result.ignoredColumns).toEqual(['precio base']);
    });

    it('rechaza un archivo que no es texto plano por su formato, no por sus encabezados', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));

      // Un .xlsx llega como el mojibake de leer un zip. Sin el corte por formato, el mensaje
      // hablaría de columnas que no coinciden y mandaría a revisar el encabezado equivocado.
      await expect(
        service.commitImport(ORG_ID, DATASET_ID, 'PK\x03\x04algo-binario-aqui'),
      ).rejects.toThrow(/no parece un CSV de texto/);
    });
  });

  describe('columnas de imagen', () => {
    const NOMBRE = field({ key: 'nombre', type: 'text', order: 0, label: 'Nombre' });
    const FOTO = field({ key: 'foto', type: 'image', order: 1, label: 'Foto' });
    const IMAGE_ID = '33333333-3333-4333-8333-333333333333';
    const IMPORT_ID = '55555555-5555-4555-8555-555555555555';

    beforeEach(() => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([NOMBRE, FOTO]));
      mockPrismaService.organization.findUnique.mockResolvedValue({
        plan: 'FREE',
        customMaxDatasets: null,
        customMaxDatasetRows: -1,
      });
      mockPrismaService.datasetRecord.count.mockResolvedValue(0);
      mockPrismaService.datasetRecord.createMany.mockResolvedValue({ count: 1 });
    });

    it('al crear una fila ignora lo que venga en la celda de imagen', async () => {
      mockPrismaService.datasetRecord.create.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'r1',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );

      await service.createRecord(ORG_ID, DATASET_ID, { nombre: 'Hilux', foto: IMAGE_ID });

      // Si se aceptara, cualquiera podría apuntar su celda a la imagen de otra fila.
      expect(mockPrismaService.datasetRecord.create.mock.calls[0][0].data.data).toEqual({
        nombre: 'Hilux',
      });
    });

    it('al editar una fila conserva su imagen aunque el formulario mande otra cosa', async () => {
      mockPrismaService.datasetRecord.findFirst.mockResolvedValue({
        id: 'r1',
        data: { nombre: 'Hilux', foto: IMAGE_ID },
      });
      mockPrismaService.datasetRecord.update.mockImplementation(({ data }: any) =>
        Promise.resolve({
          id: 'r1',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );

      await service.updateRecord(ORG_ID, DATASET_ID, 'r1', { nombre: 'Hilux 2025', foto: 'otra' });

      expect(mockPrismaService.datasetRecord.update.mock.calls[0][0].data.data).toEqual({
        nombre: 'Hilux 2025',
        foto: IMAGE_ID,
      });
    });

    describe('descripción de la imagen', () => {
      const givenRow = (data: Record<string, unknown>) => {
        mockPrismaService.datasetRecord.findFirst.mockResolvedValue({ id: 'r1', data });
        mockPrismaService.datasetRecord.update.mockImplementation(({ data: saved }: any) =>
          Promise.resolve({ id: 'r1', ...saved, createdAt: new Date(), updatedAt: new Date() }),
        );
      };
      const written = () => mockPrismaService.datasetRecord.update.mock.calls[0][0].data.data;

      it('no guarda una imagen sin descripción, ni llega a procesar el archivo', async () => {
        for (const description of [undefined, '', '   ', 'x'.repeat(301)]) {
          await expect(
            service.setRecordImage(ORG_ID, DATASET_ID, 'r1', 'foto', Buffer.from('x'), description),
          ).rejects.toThrow(/descripción/);
        }
        expect(mockImagesService.process).not.toHaveBeenCalled();
      });

      it('guarda la imagen y su descripción en la misma sentencia', async () => {
        givenRow({ nombre: 'Hilux' });
        mockImagesService.process.mockResolvedValue(Buffer.from('jpeg'));
        mockImagesService.store.mockResolvedValue(IMAGE_ID);
        mockPrismaService.$queryRaw.mockResolvedValue([
          { id: 'r1', data: {}, createdAt: new Date(), updatedAt: new Date() },
        ]);

        await service.setRecordImage(
          ORG_ID,
          DATASET_ID,
          'r1',
          'foto',
          Buffer.from('x'),
          '  Pickup blanca  ',
        );

        expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.$queryRaw.mock.calls[0][0].values).toEqual(
          expect.arrayContaining(['foto', IMAGE_ID, '_desc_foto', 'Pickup blanca']),
        );
      });

      it('se corrige al editar la fila, sin volver a subir la foto', async () => {
        givenRow({ nombre: 'Hilux', foto: IMAGE_ID, _desc_foto: 'Pickup' });

        await service.updateRecord(ORG_ID, DATASET_ID, 'r1', {
          nombre: 'Hilux',
          _desc_foto: ' Pickup blanca ',
        });

        expect(written()).toEqual({
          nombre: 'Hilux',
          foto: IMAGE_ID,
          _desc_foto: 'Pickup blanca',
        });
      });

      it('se conserva si la edición no la menciona', async () => {
        givenRow({ nombre: 'Hilux', foto: IMAGE_ID, _desc_foto: 'Pickup' });

        await service.updateRecord(ORG_ID, DATASET_ID, 'r1', { nombre: 'Hilux 2025' });

        expect(written()).toEqual({ nombre: 'Hilux 2025', foto: IMAGE_ID, _desc_foto: 'Pickup' });
      });

      it('no se puede borrar mientras la imagen siga ahí, ni describir una celda vacía', async () => {
        givenRow({ nombre: 'Hilux', foto: IMAGE_ID, _desc_foto: 'Pickup' });
        await expect(
          service.updateRecord(ORG_ID, DATASET_ID, 'r1', { nombre: 'Hilux', _desc_foto: '' }),
        ).rejects.toThrow(/Escribe la descripción/);

        givenRow({ nombre: 'Hilux', foto: null });
        await expect(
          service.updateRecord(ORG_ID, DATASET_ID, 'r1', { nombre: 'Hilux', _desc_foto: 'Algo' }),
        ).rejects.toThrow(/no tiene una imagen/);
        expect(mockPrismaService.datasetRecord.update).not.toHaveBeenCalled();
      });

      it('una imagen vieja sin descripción no impide editar el resto de la fila', async () => {
        givenRow({ nombre: 'Hilux', foto: IMAGE_ID });

        await service.updateRecord(ORG_ID, DATASET_ID, 'r1', {
          nombre: 'Hilux 2025',
          _desc_foto: '',
        });

        expect(written()).toEqual({ nombre: 'Hilux 2025', foto: IMAGE_ID });
      });

      it('el detalle cuenta las imágenes a las que les falta', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([{ count: BigInt(2) }]);
        await expect(service.getById(ORG_ID, DATASET_ID)).resolves.toMatchObject({
          imagesWithoutDescription: 2,
        });
      });
    });

    it('la exportación lleva la descripción junto a la imagen y vuelve a importarse igual', async () => {
      mockPrismaService.datasetRecord.findMany.mockResolvedValueOnce([
        { id: 'r1', data: { nombre: 'Hilux', foto: IMAGE_ID, _desc_foto: 'Pickup, blanca' } },
        { id: 'r2', data: { nombre: 'Ranger', foto: null } },
      ]);
      const { chunks } = await service.exportCsv(ORG_ID, DATASET_ID);
      let csv = '';
      for await (const chunk of chunks) csv += chunk;

      expect(csv).toBe(
        '\uFEFFNombre,Foto,Foto (descripción)\r\n' +
          `Hilux,${IMAGE_ID}.jpg,"Pickup, blanca"\r\n` +
          'Ranger,,\r\n',
      );

      mockImagesService.readImport.mockResolvedValue([`${IMAGE_ID}.jpg`]);
      mockImagesService.stagedIndexes.mockResolvedValue(new Set([0]));
      mockImagesService.promote.mockResolvedValue(IMAGE_ID);

      const result = await service.commitImport(ORG_ID, DATASET_ID, csv, IMPORT_ID);

      expect(result).toMatchObject({ imported: 2, failed: 0, ignoredColumns: [] });
      expect(
        mockPrismaService.datasetRecord.createMany.mock.calls[0][0].data.map(
          (row: any) => row.data,
        ),
      ).toEqual([
        { nombre: 'Hilux', foto: IMAGE_ID, _desc_foto: 'Pickup, blanca' },
        { nombre: 'Ranger' },
      ]);
    });

    it('vaciar el catálogo borra también sus imágenes', async () => {
      mockPrismaService.datasetRecord.deleteMany.mockResolvedValue({ count: 3 });

      await service.clearRecords(ORG_ID, DATASET_ID);

      expect(mockImagesService.deleteForDataset).toHaveBeenCalledWith(ORG_ID, DATASET_ID);
    });

    it('un catálogo sin columnas de imagen no toca el almacenamiento al vaciarse', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([NOMBRE]));
      mockPrismaService.datasetRecord.deleteMany.mockResolvedValue({ count: 3 });

      await service.clearRecords(ORG_ID, DATASET_ID);

      expect(mockImagesService.deleteForDataset).not.toHaveBeenCalled();
    });

    describe('importación', () => {
      const csv =
        'Nombre,Foto,Foto (descripción)\n' +
        'Hilux,hilux.jpg,Pickup blanca de frente\n' +
        'Ranger,imagenes/RANGER.JPG,"Pickup roja, doble cabina"\n' +
        'Tacoma,falta.jpg,Pickup negra\n' +
        'Sierra,,\n';

      it('revisa antes de subir: qué archivos pedir y qué celdas no se van a poder llenar', async () => {
        mockImagesService.createImport.mockResolvedValue(IMPORT_ID);

        const result = await service.prepareImport(ORG_ID, DATASET_ID, csv, [
          { name: 'imagenes/hilux.jpg', size: 1000 },
          { name: 'imagenes/ranger.jpg', size: 2000 },
          { name: 'imagenes/no-se-usa.jpg', size: 10 },
        ]);

        expect(result.validRows).toBe(4);
        // Solo lo que nombra una celda; lo demás del paquete nunca sale del navegador.
        expect(result.imagesToUpload).toEqual(['hilux.jpg', 'ranger.jpg']);
        expect(mockImagesService.createImport).toHaveBeenCalledWith(ORG_ID, DATASET_ID, [
          'hilux.jpg',
          'ranger.jpg',
        ]);
        expect(result.imageIssues).toEqual([
          { row: 4, column: 'Foto', name: 'falta.jpg', message: 'No viene en el paquete' },
        ]);
        // Nada se guarda en este paso.
        expect(mockPrismaService.datasetRecord.createMany).not.toHaveBeenCalled();
      });

      it('avisa antes de subir lo que pesa de más', async () => {
        const result = await service.prepareImport(
          ORG_ID,
          DATASET_ID,
          'Nombre,Foto,Foto (descripción)\nHilux,a.jpg,Pickup blanca\n',
          [{ name: 'a.jpg', size: 11 * 1024 * 1024 }],
        );

        expect(result.imagesToUpload).toEqual([]);
        expect(result.importId).toBeNull();
        expect(result.imageIssues[0].message).toMatch(/10 MB/);
      });

      it('una imagen sin descripción no se acepta y se dice antes de subir nada', async () => {
        const result = await service.prepareImport(
          ORG_ID,
          DATASET_ID,
          'Nombre,Foto,Foto (descripción)\n' +
            'Hilux,a.jpg,\n' +
            `Ranger,b.jpg,${'x'.repeat(301)}\n` +
            'Tacoma,c.jpg,\n',
          [
            { name: 'a.jpg', size: 10 },
            { name: 'b.jpg', size: 10 },
          ],
        );

        // Las filas sí entran: lo que se rechaza es la imagen.
        expect(result.validRows).toBe(3);
        expect(result.imagesToUpload).toEqual([]);
        expect(result.importId).toBeNull();
        expect(result.imageIssues).toEqual([
          {
            row: 2,
            column: 'Foto',
            name: 'a.jpg',
            message: 'Agrega una descripción para importar esta imagen',
          },
          {
            row: 3,
            column: 'Foto',
            name: 'b.jpg',
            message: 'La descripción tiene 301 caracteres y el máximo es 300',
          },
          {
            row: 4,
            column: 'Foto',
            name: 'c.jpg',
            message: 'No viene en el paquete. Agrega una descripción para importar esta imagen',
          },
        ]);
      });

      it('al confirmar vuelve a rechazar la imagen sin descripción aunque ya se haya subido', async () => {
        mockImagesService.readImport.mockResolvedValue(['hilux.jpg']);
        mockImagesService.stagedIndexes.mockResolvedValue(new Set([0]));

        const result = await service.commitImport(
          ORG_ID,
          DATASET_ID,
          'Nombre,Foto\nHilux,hilux.jpg\n',
          IMPORT_ID,
        );

        expect(mockImagesService.promote).not.toHaveBeenCalled();
        expect(mockPrismaService.datasetRecord.createMany.mock.calls[0][0].data[0].data).toEqual({
          nombre: 'Hilux',
        });
        expect(result.images?.issues[0].message).toMatch(/Agrega una descripción/);
      });

      it('revisa el límite de filas antes de que se suba una sola imagen', async () => {
        mockPrismaService.organization.findUnique.mockResolvedValue({
          plan: 'FREE',
          customMaxDatasets: null,
          customMaxDatasetRows: 2,
        });

        await expect(
          service.prepareImport(ORG_ID, DATASET_ID, csv, [{ name: 'hilux.jpg', size: 10 }]),
        ).rejects.toThrow(/permite 2 filas/);
        expect(mockImagesService.createImport).not.toHaveBeenCalled();
      });

      it('no acepta un archivo que la importación no pidió', async () => {
        mockImagesService.readImport.mockResolvedValue(['hilux.jpg']);

        await expect(
          service.uploadImportImage(ORG_ID, DATASET_ID, IMPORT_ID, 'otro.jpg', Buffer.from('x')),
        ).rejects.toThrow(/no forma parte/);
        expect(mockImagesService.process).not.toHaveBeenCalled();
      });

      it('sube a la espera, ya procesada, en la posición que le dio el manifiesto', async () => {
        mockImagesService.readImport.mockResolvedValue(['hilux.jpg', 'ranger.jpg']);
        mockImagesService.process.mockResolvedValue(Buffer.from('jpeg'));

        await service.uploadImportImage(
          ORG_ID,
          DATASET_ID,
          '66666666-6666-4666-8666-666666666666',
          'imagenes/Ranger.jpg',
          Buffer.from('original'),
        );

        expect(mockImagesService.stage).toHaveBeenCalledWith(
          ORG_ID,
          DATASET_ID,
          '66666666-6666-4666-8666-666666666666',
          1,
          Buffer.from('jpeg'),
        );
      });

      it('al confirmar: copia lo que sí llegó, deja vacío y reporta lo demás, y guarda todo junto', async () => {
        mockImagesService.readImport.mockResolvedValue(['hilux.jpg', 'ranger.jpg']);
        // ranger.jpg no pasó la revisión al subir: no está en la espera.
        mockImagesService.stagedIndexes.mockResolvedValue(new Set([0]));
        mockImagesService.promote.mockResolvedValue(IMAGE_ID);

        const result = await service.commitImport(ORG_ID, DATASET_ID, csv, IMPORT_ID);

        const rows = mockPrismaService.datasetRecord.createMany.mock.calls[0][0].data;
        expect(rows).toHaveLength(4);
        expect(rows[0].data).toEqual({
          nombre: 'Hilux',
          foto: IMAGE_ID,
          _desc_foto: 'Pickup blanca de frente',
        });
        expect(rows[1].data).toEqual({ nombre: 'Ranger' });
        // La imagen cuelga de la fila que se va a crear: el id se generó antes de copiar.
        expect(mockImagesService.promote).toHaveBeenCalledWith(
          ORG_ID,
          DATASET_ID,
          IMPORT_ID,
          0,
          rows[0].id,
        );
        expect(result.imported).toBe(4);
        expect(result.images).toEqual({
          imported: 1,
          failed: 2,
          issues: [
            expect.objectContaining({
              row: 3,
              name: 'imagenes/RANGER.JPG',
              message: expect.stringMatching(/No se pudo subir/),
            }),
            expect.objectContaining({
              row: 4,
              name: 'falta.jpg',
              message: 'No viene en el paquete',
            }),
          ],
        });
        expect(mockImagesService.discardImport).toHaveBeenCalledWith(ORG_ID, DATASET_ID, IMPORT_ID);
      });

      it('si la base falla al guardar, borra las imágenes ya copiadas', async () => {
        mockImagesService.readImport.mockResolvedValue(['hilux.jpg']);
        mockImagesService.stagedIndexes.mockResolvedValue(new Set([0]));
        mockImagesService.promote.mockResolvedValue(IMAGE_ID);
        mockPrismaService.datasetRecord.createMany.mockRejectedValue(new Error('base caída'));

        await expect(service.commitImport(ORG_ID, DATASET_ID, csv, IMPORT_ID)).rejects.toThrow(
          'base caída',
        );

        const rowId = mockImagesService.promote.mock.calls[0][4];
        expect(mockImagesService.deleteForRecords).toHaveBeenCalledWith(ORG_ID, DATASET_ID, [
          rowId,
        ]);
      });

      it('un CSV solo (sin paquete) importa las filas y reporta las imágenes que nombra', async () => {
        const result = await service.commitImport(
          ORG_ID,
          DATASET_ID,
          'Nombre,Foto\nHilux,hilux.jpg\n',
        );

        expect(mockImagesService.readImport).not.toHaveBeenCalled();
        expect(result.imported).toBe(1);
        expect(result.images?.failed).toBe(1);
      });
    });
  });

  describe('deleteRecords — borrado en lote', () => {
    it('acota el borrado al dataset, no solo a los ids recibidos', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.datasetRecord.deleteMany.mockResolvedValue({ count: 2 });

      const result = await service.deleteRecords(ORG_ID, DATASET_ID, ['r1', 'r2']);

      // Sin el `datasetId` en el where, mandar ids de otro catálogo de la misma organización
      // bastaría para borrar sus filas desde esta pantalla.
      expect(mockPrismaService.datasetRecord.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['r1', 'r2'] }, datasetId: DATASET_ID },
      });
      expect(result).toEqual({ deleted: 2 });
    });

    it('no falla cuando las filas ya no existen', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.datasetRecord.deleteMany.mockResolvedValue({ count: 0 });

      // Otra pestaña ya las borró. Eso no es un error de quien pidió el borrado: devolver 404 aquí
      // mostraría un fallo en la UI justo después de una operación que hizo lo que debía.
      await expect(service.deleteRecords(ORG_ID, DATASET_ID, ['r1'])).resolves.toEqual({
        deleted: 0,
      });
    });
  });

  /**
   * El borrado lógico es el punto donde el dataset y su tool se separan, y donde es fácil marcar
   * una y olvidar la otra: la relación con el workflow no la limpia `deletedAt`.
   */
  describe('updateMeta — renombrar', () => {
    it('renombra también la tool del catálogo para que Integraciones no muestre el nombre viejo', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.tenantTool.findFirst
        .mockResolvedValueOnce({ id: 'tt-1' }) // la tool del dataset
        .mockResolvedValueOnce(null); // ningún choque de nombre

      await service.updateMeta(ORG_ID, DATASET_ID, { name: '  Simuladores  ' });

      expect(mockPrismaService.dataset.update).toHaveBeenCalledWith({
        where: { id: DATASET_ID },
        data: { name: 'Simuladores' },
      });
      expect(mockPrismaService.tenantTool.update).toHaveBeenCalledWith({
        where: { id: 'tt-1' },
        data: { displayName: 'Datos: Simuladores' },
      });
    });

    it('no toca la tool si solo cambia la descripción o el nombre queda igual', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));

      await service.updateMeta(ORG_ID, DATASET_ID, { description: 'Nueva' });
      await service.updateMeta(ORG_ID, DATASET_ID, { name: 'Vehículos' });

      expect(mockPrismaService.tenantTool.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.tenantTool.update).not.toHaveBeenCalled();
    });

    it('no rompe si el catálogo nunca se conectó (no tiene tool)', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.tenantTool.findFirst.mockResolvedValueOnce(null);

      await service.updateMeta(ORG_ID, DATASET_ID, { name: 'Otro' });

      expect(mockPrismaService.tenantTool.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('desenlaza del workflow la tool del dataset, no solo la marca borrada', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.tenantTool.findMany.mockResolvedValue([{ id: 'tt-1' }]);

      await service.remove(ORG_ID, DATASET_ID);

      const [{ data }] = mockPrismaService.tenantTool.update.mock.calls[0];

      expect(data.deletedAt).toBeInstanceOf(Date);
      // Sin este `set: []` la fila de `WorkflowToTenantTool` sobrevive al borrado, el tool muerto
      // sigue viajando en el payload del agente con la config a medias —sin `fields`, sin token—
      // y el runtime lo descarta: el agente se queda sin catálogo y sin explicación.
      expect(data.workflows).toEqual({ set: [] });
    });

    it('no rompe cuando el dataset nunca se enlazó a un workflow', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.tenantTool.findMany.mockResolvedValue([]);

      await service.remove(ORG_ID, DATASET_ID);

      expect(mockPrismaService.tenantTool.update).not.toHaveBeenCalled();
      expect(mockPrismaService.dataset.update).toHaveBeenCalled();
    });
  });

  /**
   * Candado de la decisión de diseño: una columna calculada es `type: 'number'`. Si dejara de
   * serlo, el motor de consultas ordenaría los precios como texto y el servicio de agentes dejaría
   * de ofrecer el filtro por rango, ambos en silencio.
   */
  it('una columna calculada llega a la búsqueda como número', async () => {
    mockPrismaService.dataset.findFirst.mockResolvedValue(
      datasetWith([PRECIO_BASE, PORCENTAJE, PRECIO_FINAL]),
    );
    mockQueryService.search.mockResolvedValue({ total: 0, items: [] });

    await service.search(ORG_ID, DATASET_ID, { limit: 10 });

    const [, fields] = mockQueryService.search.mock.calls[0];

    expect(fields.find((f: DatasetField) => f.key === 'precio_final').type).toBe('number');
  });

  describe('listRecords — barra de búsqueda', () => {
    it('con query delega al motor de búsqueda (mismo resultado que vería el agente)', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockQueryService.search.mockResolvedValue({ total: 1, items: [{ id: 'r1', data: {} }] });

      const result = await service.listRecords(ORG_ID, DATASET_ID, 50, 0, '  toyota  ');

      // El query se manda recortado; delega en el mismo DatasetQueryService.search() que usa
      // el agente, así que el resultado nunca puede divergir del que el bot vería.
      expect(mockQueryService.search).toHaveBeenCalledWith(
        DATASET_ID,
        expect.any(Array),
        expect.objectContaining({ query: 'toyota', limit: 50, offset: 0 }),
      );
      expect(result).toEqual({ total: 1, items: [{ id: 'r1', data: {} }] });
      expect(mockPrismaService.datasetRecord.count).not.toHaveBeenCalled();
    });

    it('sin query (o solo espacios) sigue el camino plano de siempre', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockPrismaService.datasetRecord.count.mockResolvedValue(0);
      mockPrismaService.datasetRecord.findMany.mockResolvedValue([]);

      await service.listRecords(ORG_ID, DATASET_ID, 50, 0, '   ');

      expect(mockQueryService.search).not.toHaveBeenCalled();
      expect(mockPrismaService.datasetRecord.count).toHaveBeenCalled();
    });

    it('con filtros u orden también delega al motor de búsqueda', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      mockQueryService.search.mockResolvedValue({ total: 0, items: [] });

      const filters = JSON.stringify({
        select: { marca: ['Toyota'], basura: 'no-es-lista' },
        range: { precio_base: { min: 100 } },
      });
      await service.listRecords(ORG_ID, DATASET_ID, 20, 40, undefined, filters, '-precio_base');

      expect(mockQueryService.search).toHaveBeenCalledWith(
        DATASET_ID,
        expect.any(Array),
        expect.objectContaining({
          select: { marca: ['Toyota'] },
          range: { precio_base: { min: 100, max: undefined } },
          sortBy: '-precio_base',
          limit: 20,
          offset: 40,
        }),
      );
    });

    it('filtros que no son JSON se rechazan con 400', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));

      await expect(
        service.listRecords(ORG_ID, DATASET_ID, 50, 0, undefined, '{no json'),
      ).rejects.toThrow('filters no es JSON válido');
    });
  });

  describe('exportCsv', () => {
    const collect = async (chunks: AsyncGenerator<string>) => {
      let text = '';
      for await (const chunk of chunks) text += chunk;
      return text;
    };

    it('exporta encabezados visibles, valores calculados y BOM, y vuelve a importarse', async () => {
      const dataset = datasetWith([
        { ...PRECIO_BASE, label: 'Precio base' },
        { ...PORCENTAJE, label: 'Porcentaje' },
        { ...PRECIO_FINAL, label: 'Precio final' },
      ]);
      mockPrismaService.dataset.findFirst.mockResolvedValue(dataset);
      mockPrismaService.datasetRecord.findMany.mockResolvedValueOnce([
        { id: 'r1', data: { precio_base: 100, porcentaje: 10, precio_final: 110 } },
        { id: 'r2', data: { precio_base: 200, porcentaje: null, precio_final: null } },
      ]);

      const { name, chunks } = await service.exportCsv(ORG_ID, DATASET_ID);
      const csv = await collect(chunks);

      expect(name).toBe('Vehículos');
      expect(csv).toBe('\uFEFFPrecio base,Porcentaje,Precio final\r\n100,10,110\r\n200,,\r\n');
      // Ida y vuelta: el archivo exportado entra tal cual y la calculada se recalcula.
      mockPrismaService.organization.findUnique.mockResolvedValue({
        plan: 'FREE',
        customMaxDatasets: null,
        customMaxDatasetRows: -1,
      });
      mockPrismaService.datasetRecord.count.mockResolvedValue(0);
      mockPrismaService.datasetRecord.createMany.mockResolvedValue({ count: 2 });

      const result = await service.commitImport(ORG_ID, DATASET_ID, csv);

      expect(result).toMatchObject({ imported: 2, failed: 0, ignoredColumns: [] });
      expect(mockPrismaService.datasetRecord.createMany.mock.calls[0][0].data[0].data).toEqual({
        precio_base: 100,
        porcentaje: 10,
        precio_final: 110,
      });
    });

    it('lee por lotes con cursor estable hasta agotar las filas', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(datasetWith([PRECIO_BASE]));
      const batch = Array.from({ length: 1000 }, (_, index) => ({
        id: `r${index}`,
        data: { precio_base: index },
      }));
      mockPrismaService.datasetRecord.findMany
        .mockResolvedValueOnce(batch)
        .mockResolvedValueOnce([{ id: 'ultimo', data: { precio_base: 1 } }]);

      const { chunks } = await service.exportCsv(ORG_ID, DATASET_ID);
      const lines = (await collect(chunks)).trimEnd().split('\r\n');

      expect(lines).toHaveLength(1 + 1000 + 1);
      const calls = mockPrismaService.datasetRecord.findMany.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[0][0]).toMatchObject({
        where: { datasetId: DATASET_ID },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 1000,
      });
      expect(calls[1][0]).toMatchObject({ cursor: { id: 'r999' }, skip: 1 });
    });

    it('no exporta un dataset de otra organización', async () => {
      mockPrismaService.dataset.findFirst.mockResolvedValue(null);
      await expect(service.exportCsv(ORG_ID, DATASET_ID)).rejects.toThrow('Dataset no encontrado');
    });
  });
});
