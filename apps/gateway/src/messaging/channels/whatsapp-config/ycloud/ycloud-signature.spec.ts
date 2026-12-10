import * as crypto from 'crypto';
import { verifyYCloudSignature } from './ycloud-signature';

const SECRET = 'whsec_test';

/** Header válido para el payload dado, como lo arma YCloud. */
const signHeader = (payload: string, timestamp: string, key: 's' | 'v1' = 's', secret = SECRET) => {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  return `t=${timestamp},${key}=${signature}`;
};

const nowSeconds = () => `${Math.floor(Date.now() / 1000)}`;

describe('verifyYCloudSignature', () => {
  const payload = '{"a":1}';

  it('acepta una firma válida', () => {
    expect(verifyYCloudSignature(payload, signHeader(payload, nowSeconds()), [SECRET])).toEqual({
      valid: true,
    });
  });

  it('acepta la firma tanto en s= como en v1=', () => {
    expect(
      verifyYCloudSignature(payload, signHeader(payload, nowSeconds(), 'v1'), [SECRET]).valid,
    ).toBe(true);
  });

  it('acepta timestamps en segundos y en milisegundos', () => {
    expect(
      verifyYCloudSignature(payload, signHeader(payload, `${Date.now()}`), [SECRET]).valid,
    ).toBe(true);
  });

  it('acepta la firma de cualquiera de los secretos (un secreto por endpoint)', () => {
    const header = signHeader(payload, nowSeconds(), 's', 'whsec_partner');
    expect(verifyYCloudSignature(payload, header, ['whsec_partner', SECRET]).valid).toBe(true);
    expect(verifyYCloudSignature(payload, header, [undefined, SECRET])).toEqual({
      valid: false,
      reason: 'mismatch',
    });
  });

  it('rechaza un body alterado', () => {
    const header = signHeader(payload, nowSeconds());
    expect(verifyYCloudSignature(`${payload} `, header, [SECRET])).toEqual({
      valid: false,
      reason: 'mismatch',
    });
  });

  it('rechaza firmas viejas para cerrar la ventana de replay', () => {
    const old = `${Math.floor(Date.now() / 1000) - 3600}`;
    expect(verifyYCloudSignature(payload, signHeader(payload, old), [SECRET])).toEqual({
      valid: false,
      reason: 'stale',
    });
  });

  it.each([
    ['sin separadores', 'garbage'],
    ['solo timestamp', 't=123'],
    ['solo firma', 's=abc'],
    ['timestamp no numérico', 't=abc,s=def'],
  ])('devuelve malformed sin lanzar con %s', (_label, header) => {
    expect(verifyYCloudSignature('x', header, [SECRET])).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('devuelve missing sin header o sin secretos', () => {
    expect(verifyYCloudSignature('x', '', [SECRET])).toEqual({ valid: false, reason: 'missing' });
    expect(verifyYCloudSignature('x', 't=1,s=a', [undefined, ''])).toEqual({
      valid: false,
      reason: 'missing',
    });
  });
});
