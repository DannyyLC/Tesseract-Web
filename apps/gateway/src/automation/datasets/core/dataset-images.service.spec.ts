import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { DatasetImagesService, detectImageFormat, isImageId } from './dataset-images.service';

const ORG = 'org-1';
const WORKFLOW = 'wf-1';
const DATASET = '11111111-1111-4111-8111-111111111111';
const RECORD = '22222222-2222-4222-8222-222222222222';
const IMAGE = '33333333-3333-4333-8333-333333333333';

describe('DatasetImagesService', () => {
  const storage = {
    upload: jest.fn(),
    download: jest.fn(),
    createReadStream: jest.fn(),
    getSignedUrl: jest.fn(),
    delete: jest.fn(),
    deletePrefix: jest.fn(),
    copy: jest.fn(),
    list: jest.fn(),
  };
  const prisma = {
    dataset: { findMany: jest.fn() },
    datasetRecord: { findMany: jest.fn(), findFirst: jest.fn() },
  };
  const config = { get: jest.fn().mockReturnValue('bucket-test') };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };

  const service = new DatasetImagesService(
    storage as any,
    prisma as any,
    config as any,
    logger as any,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    config.get.mockReturnValue('bucket-test');
  });

  describe('process — lo que se guarda nunca es el archivo original', () => {
    const png = (width: number, height: number, alpha = false) =>
      sharp({
        create: {
          width,
          height,
          channels: alpha ? 4 : 3,
          background: alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 200, g: 10, b: 10 },
        },
      })
        .png()
        .toBuffer();

    it('convierte a JPEG y reduce al lado máximo de la plataforma', async () => {
      const output = await service.process(await png(3200, 1600));
      const metadata = await sharp(output).metadata();

      expect(metadata.format).toBe('jpeg');
      expect(metadata.width).toBe(1600);
      expect(metadata.height).toBe(800);
    });

    it('no agranda una imagen chica', async () => {
      const metadata = await sharp(await service.process(await png(300, 200))).metadata();
      expect([metadata.width, metadata.height]).toEqual([300, 200]);
    });

    it('lo transparente de un PNG queda blanco, no negro', async () => {
      const output = await service.process(await png(10, 10, true));
      const { data } = await sharp(output).raw().toBuffer({ resolveWithObject: true });
      expect(data[0]).toBeGreaterThan(240);
    });

    it('descarta los metadatos del original (EXIF con la ubicación de la foto)', async () => {
      const withExif = await sharp(await png(50, 50))
        .jpeg()
        .withExif({ IFD0: { Copyright: 'secreto', ImageDescription: 'GPS aquí' } })
        .toBuffer();
      expect((await sharp(withExif).metadata()).exif).toBeDefined();

      const output = await service.process(withExif);
      expect((await sharp(output).metadata()).exif).toBeUndefined();
    });

    it('rechaza lo que no es una imagen aunque se llame .jpg', async () => {
      await expect(service.process(Buffer.from('<svg onload="alert(1)"></svg>'))).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.process(Buffer.from('%PDF-1.7 algo'))).rejects.toThrow(
        /JPG, PNG o WebP/,
      );
    });

    it('rechaza una imagen que declara más píxeles de los que se pueden abrir sin riesgo', async () => {
      // 8000 × 8000 = 64 MP, por encima del tope de 50 MP. Comprimida pesa casi nada: es justo el
      // archivo pequeño que, abierto, ocuparía cientos de MB.
      const huge = await sharp({
        create: { width: 8000, height: 8000, channels: 3, background: { r: 0, g: 0, b: 0 } },
      })
        .png({ compressionLevel: 9 })
        .toBuffer();

      await expect(service.process(huge)).rejects.toThrow(/megapíxeles/);
    });

    it('rechaza un archivo con la firma de JPEG pero dañado', async () => {
      await expect(
        service.process(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)])),
      ).rejects.toThrow(/dañada|JPG, PNG o WebP/);
    });
  });

  describe('detectImageFormat', () => {
    it('reconoce los tres formatos por sus primeros bytes', async () => {
      const base = sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } });
      expect(detectImageFormat(await base.clone().jpeg().toBuffer())).toBe('jpeg');
      expect(detectImageFormat(await base.clone().png().toBuffer())).toBe('png');
      expect(detectImageFormat(await base.clone().webp().toBuffer())).toBe('webp');
      expect(detectImageFormat(Buffer.from('GIF89a'))).toBeNull();
    });
  });

  describe('rutas', () => {
    it('nunca arma una ruta con un id que no tenga forma de id', () => {
      expect(isImageId(IMAGE)).toBe(true);
      expect(isImageId('../../otra-org/foto')).toBe(false);
      expect(() => service.openStream(ORG, DATASET, RECORD, '../x')).toThrow();
    });

    it('cuelga cada imagen de su organización, catálogo y fila', async () => {
      storage.getSignedUrl.mockResolvedValue('https://firmada');

      await service.signedUrl({ datasetId: DATASET, recordId: RECORD, imageId: IMAGE }, ORG);

      expect(storage.getSignedUrl).toHaveBeenCalledWith(
        'bucket-test',
        `datasets/${ORG}/${DATASET}/${RECORD}/${IMAGE}.jpg`,
        900,
      );
    });
  });

  describe('resolveOutbound — lo que pide el agente se revalida entero', () => {
    const fields = [
      { key: 'nombre', label: 'Nombre', type: 'text', order: 0 },
      { key: 'foto', label: 'Foto', type: 'image', order: 1 },
    ];
    const ref = (overrides: Record<string, unknown> = {}) => ({
      dataset_id: DATASET,
      record_id: RECORD,
      field: 'foto',
      ...overrides,
    });

    beforeEach(() => {
      prisma.dataset.findMany.mockResolvedValue([{ id: DATASET, fields }]);
      prisma.datasetRecord.findMany.mockResolvedValue([
        { id: RECORD, datasetId: DATASET, data: { nombre: 'Hilux 2024', foto: IMAGE } },
      ]);
    });

    it('devuelve la imagen con un texto que dice qué era', async () => {
      await expect(service.resolveOutbound(ORG, WORKFLOW, [ref()])).resolves.toEqual([
        {
          datasetId: DATASET,
          recordId: RECORD,
          fieldKey: 'foto',
          imageId: IMAGE,
          caption: 'Foto · Hilux 2024',
        },
      ]);
    });

    it('solo busca catálogos de esta organización y conectados a este workflow', async () => {
      await service.resolveOutbound(ORG, WORKFLOW, [ref()]);

      expect(prisma.dataset.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: ORG,
            deletedAt: null,
            workflows: { some: { id: WORKFLOW } },
          }),
        }),
      );
    });

    it('descarta un catálogo que no pasó el filtro (de otra organización o no conectado)', async () => {
      prisma.dataset.findMany.mockResolvedValue([]);
      prisma.datasetRecord.findMany.mockResolvedValue([]);

      await expect(service.resolveOutbound(ORG, WORKFLOW, [ref()])).resolves.toEqual([]);
    });

    it('descarta una fila que pertenece a otro catálogo', async () => {
      prisma.datasetRecord.findMany.mockResolvedValue([
        { id: RECORD, datasetId: '44444444-4444-4444-8444-444444444444', data: { foto: IMAGE } },
      ]);

      await expect(service.resolveOutbound(ORG, WORKFLOW, [ref()])).resolves.toEqual([]);
    });

    it('descarta columnas que no son de imagen y celdas sin imagen', async () => {
      prisma.datasetRecord.findMany.mockResolvedValue([
        { id: RECORD, datasetId: DATASET, data: { nombre: IMAGE, foto: null } },
      ]);

      await expect(
        service.resolveOutbound(ORG, WORKFLOW, [ref(), ref({ field: 'nombre' })]),
      ).resolves.toEqual([]);
    });

    it('ignora basura, repetidos y lo que pase de cinco', async () => {
      const many = Array.from({ length: 8 }, (_, index) =>
        ref({ record_id: `2222222${index}-2222-4222-8222-222222222222` }),
      );

      await service.resolveOutbound(ORG, WORKFLOW, [
        'texto',
        { dataset_id: '../x', record_id: RECORD, field: 'foto' },
        ref(),
        ref(),
        ...many,
      ]);

      const asked = prisma.datasetRecord.findMany.mock.calls[0][0].where.id.in as string[];
      expect(asked).toHaveLength(5);
      expect(new Set(asked).size).toBe(5);
    });

    it('sin nada válido no consulta la base', async () => {
      await expect(service.resolveOutbound(ORG, WORKFLOW, 'no es lista')).resolves.toEqual([]);
      await expect(service.resolveOutbound(ORG, WORKFLOW, [])).resolves.toEqual([]);
      expect(prisma.dataset.findMany).not.toHaveBeenCalled();
    });
  });

  describe('resolveReference — la imagen que el agente elige por fila y columna', () => {
    const fields = [
      { key: 'nombre', label: 'Nombre', type: 'text', order: 0 },
      { key: 'foto', label: 'Foto', type: 'image', order: 1 },
      { key: 'vieja', label: 'Vieja', type: 'image', order: 2, deletedAt: '2026-01-01' },
    ];
    const givenRecord = (data: Record<string, unknown> | null) =>
      prisma.datasetRecord.findFirst.mockResolvedValue(
        data && { id: RECORD, datasetId: DATASET, data, dataset: { fields } },
      );
    const resolve = (field = 'foto', recordId = RECORD) =>
      service.resolveReference(ORG, WORKFLOW, { recordId, field });

    it('deduce el catálogo de la fila y lo exige de esta organización y conectado al workflow', async () => {
      givenRecord({ nombre: 'Hilux', foto: IMAGE });

      await expect(resolve()).resolves.toEqual({
        datasetId: DATASET,
        recordId: RECORD,
        fieldKey: 'foto',
        imageId: IMAGE,
        caption: 'Foto · Hilux',
      });
      expect(prisma.datasetRecord.findFirst.mock.calls[0][0].where).toEqual({
        id: RECORD,
        dataset: {
          organizationId: ORG,
          deletedAt: null,
          workflows: { some: { id: WORKFLOW } },
        },
      });
    });

    it('una URL o cualquier otra cosa que no sea un id ni siquiera llega a la base', async () => {
      await expect(resolve('foto', 'https://ejemplo.com/foto.jpg')).rejects.toThrow(
        /No existe esa fila/,
      );
      expect(prisma.datasetRecord.findFirst).not.toHaveBeenCalled();
    });

    it('cada falla dice qué corregir', async () => {
      givenRecord(null);
      await expect(resolve()).rejects.toThrow(/No existe esa fila/);

      givenRecord({ nombre: 'Hilux', foto: IMAGE, vieja: IMAGE });
      await expect(resolve('nombre')).rejects.toThrow('Columnas de imagen: foto');
      // Una columna borrada conserva su valor en la fila, pero ya no existe para nadie.
      await expect(resolve('vieja')).rejects.toThrow('Columnas de imagen: foto');

      givenRecord({ nombre: 'Hilux', foto: null });
      await expect(resolve()).rejects.toThrow('Esa fila no tiene imagen en "Foto"');
    });

    it('hasCatalogImages solo cuenta columnas de imagen vigentes', async () => {
      prisma.dataset.findMany.mockResolvedValue([{ fields: [fields[0], fields[2]] }]);
      await expect(service.hasCatalogImages(ORG, WORKFLOW)).resolves.toBe(false);
      prisma.dataset.findMany.mockResolvedValue([{ fields: [fields[0]] }, { fields }]);
      await expect(service.hasCatalogImages(ORG, WORKFLOW)).resolves.toBe(true);
    });
  });

  describe('importación', () => {
    it('rechaza una importación caducada', async () => {
      storage.download.mockResolvedValue(
        Buffer.from(
          JSON.stringify({ createdAt: Date.now() - 3 * 60 * 60 * 1000, names: ['a.jpg'] }),
        ),
      );

      await expect(service.readImport(ORG, DATASET, IMAGE)).rejects.toThrow(/caducó/);
    });

    it('no acepta un id de importación que no tenga forma de id', async () => {
      await expect(service.readImport(ORG, DATASET, '../../otra')).rejects.toThrow(
        BadRequestException,
      );
      expect(storage.download).not.toHaveBeenCalled();
    });

    it('lee qué imágenes ya se subieron por su posición', async () => {
      const prefix = `staging/${ORG}/${DATASET}/${IMAGE}/`;
      storage.list.mockResolvedValue([
        `${prefix}manifest.json`,
        `${prefix}0.jpg`,
        `${prefix}3.jpg`,
      ]);

      await expect(service.stagedIndexes(ORG, DATASET, IMAGE)).resolves.toEqual(new Set([0, 3]));
    });
  });
});
