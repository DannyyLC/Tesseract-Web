import { isValidTelegramBotToken } from './telegram-bot-token';

describe('isValidTelegramBotToken', () => {
  it.each([
    '123456789:ABCdefGhIJKlmNoPQRstuVwxYZ1234567890',
    '1:a',
    '987654321:AAFf-_09',
  ])('acepta %s', (token) => {
    expect(isValidTelegramBotToken(token)).toBe(true);
  });

  it.each([
    '',
    '123456789',
    ':ABCdef',
    'abc:ABCdef',
    '123456789:',
    '123456789:ABC def',
    '123456789:ABC@def',
    ' 123456789:ABCdef',
    '123456789:ABCdef ',
  ])('rechaza %j', (token) => {
    expect(isValidTelegramBotToken(token)).toBe(false);
  });
});
