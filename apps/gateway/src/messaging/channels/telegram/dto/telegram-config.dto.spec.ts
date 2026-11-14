import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateTelegramConfigDto } from './create-config.dto';
import { UpdateTelegramConfigDto } from './update-config.dto';

describe('CreateTelegramConfigDto', () => {
  const errorsFor = (body: unknown) => validate(plainToInstance(CreateTelegramConfigDto, body));

  it('acepta solo el botToken', async () => {
    expect(await errorsFor({ botToken: '1:abc' })).toHaveLength(0);
  });

  it('acepta todos los campos', async () => {
    expect(
      await errorsFor({ botToken: '1:abc', workflowId: 'wf', displayName: 'Bot', description: 'nota' }),
    ).toHaveLength(0);
  });

  it.each([{}, { botToken: '' }, { botToken: 123 }, { botToken: null }])('rechaza botToken inválido %j', async (b) => {
    expect(await errorsFor(b)).not.toHaveLength(0);
  });

  it.each([{ workflowId: 1 }, { displayName: 1 }, { description: {} }])('rechaza tipos incorrectos %j', async (extra) => {
    expect(await errorsFor({ botToken: '1:abc', ...extra })).not.toHaveLength(0);
  });
});

describe('UpdateTelegramConfigDto', () => {
  const errorsFor = (body: unknown) => validate(plainToInstance(UpdateTelegramConfigDto, body));

  it.each([{}, { displayName: 'x' }, { workflowId: null }, { workflowId: 'wf' }, { botToken: '' }, { botToken: '1:abc' }])(
    'acepta %j',
    async (b) => {
      expect(await errorsFor(b)).toHaveLength(0);
    },
  );

  it.each([{ displayName: 1 }, { description: true }, { workflowId: 5 }, { botToken: 9 }])('rechaza %j', async (b) => {
    expect(await errorsFor(b)).not.toHaveLength(0);
  });
});
