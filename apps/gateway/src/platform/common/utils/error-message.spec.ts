import { AxiosError, AxiosHeaders } from 'axios';
import {
  describeError,
  errorMessage,
  httpErrorDetail,
  oauthErrorDescription,
} from './error-message';

const axiosError = (data: unknown) =>
  new AxiosError('Request failed with status code 400', '400', undefined, undefined, {
    status: 400,
    statusText: 'Bad Request',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data,
  });

describe('error-message', () => {
  describe('describeError', () => {
    it('un AggregateError sin mensaje muestra los errores que agrupa', () => {
      const refused = (address: string) =>
        Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: 'ECONNREFUSED' });
      const error = new AggregateError([refused('::1:443'), refused('127.0.0.1:443')], '');

      expect(errorMessage(error)).toBe('');
      expect(describeError(error)).toBe(
        'AggregateError (Error: connect ECONNREFUSED ::1:443 [ECONNREFUSED]; ' +
          'Error: connect ECONNREFUSED 127.0.0.1:443 [ECONNREFUSED])',
      );
    });

    it('sigue la causa de `fetch failed`', () => {
      const error = new TypeError('fetch failed', {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }),
      });
      expect(describeError(error)).toBe(
        'TypeError: fetch failed — causa: Error: getaddrinfo ENOTFOUND x [ENOTFOUND]',
      );
    });

    it('no se pierde con valores que no son Error ni con causas cíclicas', () => {
      expect(describeError('')).toBe('(error vacío)');
      // Un objeto lanzado no se serializa: podría traer credenciales.
      expect(describeError({ token: 'secreto' })).toBe('(valor lanzado de tipo object)');

      const loop = new Error('a') as Error & { cause?: unknown };
      loop.cause = loop;
      expect(describeError(loop)).toContain('Error: a — causa: Error: a');
    });
  });

  it('errorMessage lee Error, string y cae al fallback', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('texto')).toBe('texto');
    expect(errorMessage({ raro: true })).toBe('Unknown error');
    expect(errorMessage(null, 'otro')).toBe('otro');
  });

  it('httpErrorDetail prefiere el cuerpo de la respuesta', () => {
    expect(httpErrorDetail(axiosError({ error: 'invalid number' }))).toBe(
      '{"error":"invalid number"}',
    );
    expect(httpErrorDetail(new Error('sin respuesta'))).toBe('sin respuesta');
  });

  it('oauthErrorDescription prefiere error_description', () => {
    expect(oauthErrorDescription(axiosError({ error_description: 'Bad Request' }))).toBe(
      'Bad Request',
    );
    expect(oauthErrorDescription(axiosError({}))).toBe('Request failed with status code 400');
  });
});
