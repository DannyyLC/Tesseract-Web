import { ApiResponseBuilder } from '@tesseract/types';

describe('ApiResponseBuilder.setStatusCode', () => {
  it('sin status, success arranca en true', () => {
    expect(new ApiResponseBuilder().build().success).toBe(true);
  });

  it.each([200, 201, 204, 302])('status %i deja success en true', (code) => {
    expect(new ApiResponseBuilder().setStatusCode(code).build().success).toBe(true);
  });

  it.each([400, 401, 403, 404, 409, 429, 500, 503])('status %i pone success en false', (code) => {
    const body = new ApiResponseBuilder().setStatusCode(code).setData(null).setMessage('x').build();
    expect(body.success).toBe(false);
    expect(body.statusCode).toBe(code);
  });

  it('un setSuccess posterior sigue prevaleciendo', () => {
    expect(new ApiResponseBuilder().setStatusCode(400).setSuccess(true).build().success).toBe(true);
    expect(new ApiResponseBuilder().setStatusCode(200).setSuccess(false).build().success).toBe(false);
  });

  it('setStatusCode después de un setSuccess(true) corrige un status de error', () => {
    expect(new ApiResponseBuilder().setSuccess(true).setStatusCode(500).build().success).toBe(false);
  });
});
