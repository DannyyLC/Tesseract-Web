import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DatasetTokenService } from '@/automation/datasets/core/dataset-token.service';
import {
  TemplateImageAccessGuard,
  TemplateImageTokenService,
  templateImageClaimsOf,
} from '../../templates/template-image-token.service';
import { TemplateHeaderImageController } from './template-header-image.controller';

const CLAIMS = { organizationId: 'org-1', workflowId: 'wf-1', whatsAppConfigId: 'wac-1' };
const TEMPLATE = '11111111-1111-4111-8111-111111111111';
const IMAGE = {
  datasetId: 'ds-1',
  recordId: 'r-1',
  fieldKey: 'foto',
  imageId: 'img-1',
  caption: 'Foto',
};

describe('TemplateHeaderImageController', () => {
  const prisma = { whatsAppTemplate: { findFirst: jest.fn() } };
  const datasetImages = { resolveReference: jest.fn(), signedUrl: jest.fn() };
  const templateImages = { signedUrl: jest.fn() };
  const controller = new TemplateHeaderImageController(
    prisma as any,
    datasetImages as any,
    templateImages as any,
  );
  const request = { templateImageClaims: CLAIMS } as any;

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({ headerImageId: 'predeterminada' });
  });

  it('sin imagen indicada firma la predeterminada, por una hora', async () => {
    templateImages.signedUrl.mockResolvedValue('https://gcs/predeterminada');

    await expect(controller.headerImage(request, { templateId: TEMPLATE })).resolves.toEqual({
      link: 'https://gcs/predeterminada',
    });
    expect(templateImages.signedUrl).toHaveBeenCalledWith('wac-1', 'predeterminada', 3600);
    expect(datasetImages.resolveReference).not.toHaveBeenCalled();
  });

  it('con fila y columna firma la del catálogo, con el alcance del token', async () => {
    datasetImages.resolveReference.mockResolvedValue(IMAGE);
    datasetImages.signedUrl.mockResolvedValue('https://gcs/catalogo');
    const image = { recordId: 'r-1', field: 'foto' };

    await expect(controller.headerImage(request, { templateId: TEMPLATE, image })).resolves.toEqual(
      { link: 'https://gcs/catalogo' },
    );
    expect(datasetImages.resolveReference).toHaveBeenCalledWith('org-1', 'wf-1', image);
    expect(datasetImages.signedUrl).toHaveBeenCalledWith(IMAGE, 'org-1', 3600);
  });

  it('una imagen que no existe falla: no se cambia por la predeterminada sin avisar', async () => {
    datasetImages.resolveReference.mockRejectedValue(new Error('Esa fila no tiene imagen'));

    await expect(
      controller.headerImage(request, {
        templateId: TEMPLATE,
        image: { recordId: 'r-1', field: 'foto' },
      }),
    ).rejects.toThrow('Esa fila no tiene imagen');
    expect(templateImages.signedUrl).not.toHaveBeenCalled();
  });

  it('solo plantillas con imagen, activas y del número que nombra el token', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValue(null);

    await expect(controller.headerImage(request, { templateId: TEMPLATE })).rejects.toThrow(
      /no lleva imagen/,
    );
    expect(prisma.whatsAppTemplate.findFirst.mock.calls[0][0].where).toMatchObject({
      id: TEMPLATE,
      whatsAppConfigId: 'wac-1',
      isActive: true,
      headerFormat: 'IMAGE',
    });
  });
});

describe('TemplateImageTokenService', () => {
  const config = { get: () => 'secreto-de-prueba' };
  const jwt = new JwtService({});
  const tokens = new TemplateImageTokenService(jwt, config as any);
  const guard = new TemplateImageAccessGuard(tokens);
  const contextWith = (request: unknown) =>
    ({ switchToHttp: () => ({ getRequest: () => request }) }) as any;

  it('el alcance sale del token', async () => {
    const request: any = {
      headers: { authorization: `Bearer ${await tokens.sign(CLAIMS, 60)}` },
    };

    expect(guard.canActivate(contextWith(request))).toBe(true);
    expect(templateImageClaimsOf(request)).toMatchObject(CLAIMS);
  });

  it('no acepta un token de consulta de catálogo aunque use el mismo secreto, ni al revés', async () => {
    const datasetTokens = new DatasetTokenService(jwt, config as any);
    const datasetToken = await datasetTokens.sign(
      { organizationId: 'org-1', datasetId: 'ds-1', workflowId: 'wf-1' },
      60,
    );

    expect(() => tokens.verify(datasetToken)).toThrow(UnauthorizedException);
    const imageToken = await tokens.sign(CLAIMS, 60);
    expect(() => datasetTokens.verify(imageToken)).toThrow(UnauthorizedException);
  });

  it('sin token, o en una ruta sin guard, se rechaza', () => {
    expect(() => guard.canActivate(contextWith({ headers: {} }))).toThrow(UnauthorizedException);
    expect(() => templateImageClaimsOf({} as any)).toThrow(UnauthorizedException);
  });
});
