import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateRemoteTemplateDto, toTemplateDraft } from './remote-template.dto';

const base = {
  name: 'recordatorio',
  language: 'es_MX',
  category: 'UTILITY',
  body: 'Hola {{1}}.',
  variables: [{ name: 'nombre', example: 'Ana' }],
};

/** Igual que el `ValidationPipe` global: `whitelist` + `forbidNonWhitelisted`. */
async function errorsOf(payload: unknown) {
  const dto = plainToInstance(CreateRemoteTemplateDto, payload);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((error) => error.property);
}

describe('CreateRemoteTemplateDto', () => {
  it('acepta un borrador con botones de los tres tipos', async () => {
    await expect(
      errorsOf({
        ...base,
        buttons: [
          { type: 'QUICK_REPLY', text: 'Sí' },
          { type: 'URL', text: 'Ver', url: 'https://example.com' },
          { type: 'PHONE_NUMBER', text: 'Llamar', phoneNumber: '+525511111111' },
        ],
      }),
    ).resolves.toEqual([]);
  });

  it('rechaza la categoría AUTHENTICATION y un tipo de botón desconocido', async () => {
    await expect(errorsOf({ ...base, category: 'AUTHENTICATION' })).resolves.toEqual(['category']);
    await expect(errorsOf({ ...base, buttons: [{ type: 'OTP', text: 'x' }] })).resolves.toEqual(['buttons']);
  });

  it('rechaza un botón URL sin url y campos que no existen', async () => {
    await expect(errorsOf({ ...base, buttons: [{ type: 'URL', text: 'Ver' }] })).resolves.toEqual(['buttons']);
    await expect(
      errorsOf({ ...base, variables: [{ name: 'nombre', example: 'Ana', extra: 1 }] }),
    ).resolves.toEqual(['variables']);
    await expect(errorsOf({ ...base, parameter_format: 'NAMED' })).resolves.toEqual(['parameter_format']);
  });

  it('toTemplateDraft arma la unión de botones por tipo', () => {
    const dto = plainToInstance(CreateRemoteTemplateDto, {
      ...base,
      buttons: [
        { type: 'URL', text: 'Ver', url: 'https://example.com' },
        { type: 'QUICK_REPLY', text: 'Sí' },
      ],
    });
    expect(toTemplateDraft(dto).buttons).toEqual([
      { type: 'URL', text: 'Ver', url: 'https://example.com' },
      { type: 'QUICK_REPLY', text: 'Sí' },
    ]);
  });
});
