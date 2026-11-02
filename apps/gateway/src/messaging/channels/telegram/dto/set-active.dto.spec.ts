import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { SetTelegramActiveDto } from './set-active.dto';

describe('SetTelegramActiveDto', () => {
  const errorsFor = (body: unknown) => validate(plainToInstance(SetTelegramActiveDto, body));

  it.each([true, false])('acepta %s', async (isActive) => {
    expect(await errorsFor({ isActive })).toHaveLength(0);
  });

  it.each([{}, { isActive: 'true' }, { isActive: 1 }, { isActive: null }])(
    'rechaza %j',
    async (body) => {
      expect(await errorsFor(body)).not.toHaveLength(0);
    },
  );
});
