const initialize = jest.fn();
const encrypt = jest.fn();
const decrypt = jest.fn();

jest.mock('@google-cloud/kms', () => ({
  KeyManagementServiceClient: jest.fn().mockImplementation(() => ({
    initialize,
    encrypt,
    decrypt,
    cryptoKeyPath: () => 'projects/p/locations/global/keyRings/r/cryptoKeys/k',
  })),
}));

import { KmsService } from './kms.service';

describe('KmsService', () => {
  let service: KmsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new KmsService();
    service.onModuleInit();
  });

  it('inicializa el cliente antes de cifrar, dentro del try', async () => {
    initialize.mockResolvedValue(undefined);
    encrypt.mockResolvedValue([{ ciphertext: Buffer.from('cifrado') }]);

    await expect(service.encrypt('hola', 'user:1:twoFactorSecret')).resolves.toBe(
      Buffer.from('cifrado').toString('base64'),
    );
    expect(initialize.mock.invocationCallOrder[0]).toBeLessThan(encrypt.mock.invocationCallOrder[0]);
  });

  it('si no hay credenciales, falla con un error atrapable y no llama a encrypt', async () => {
    initialize.mockRejectedValue(new Error('Could not load the default credentials'));

    await expect(service.encrypt('hola')).rejects.toThrow('Encryption failed');
    await expect(service.decrypt('Y2lmcmFkbw==')).rejects.toThrow('Decryption failed');
    expect(encrypt).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
  });
});
