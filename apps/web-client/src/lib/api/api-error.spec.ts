import { getApiErrorMessage } from './api-error';

describe('getApiErrorMessage', () => {
  it('prefiere el mensaje del backend', () => {
    const error = Object.assign(new Error('Request failed'), {
      response: { data: { message: '  Telegram rechazó el token  ' } },
    });
    expect(getApiErrorMessage(error, 'fallback')).toBe('Telegram rechazó el token');
  });

  it('cae al mensaje del error y luego al fallback', () => {
    expect(getApiErrorMessage(new Error('boom'), 'fallback')).toBe('boom');
    expect(getApiErrorMessage(new Error('  '), 'fallback')).toBe('fallback');
  });
});
