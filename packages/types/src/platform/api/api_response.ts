export interface ApiResponse<T = any> {
  success: boolean;
  data: T | null;
  message?: string;
  errors?: string[];
  statusCode?: number;
  timestamp?: string;
}

/**
 * Respuesta paginada por cursor. Es la única forma que devuelven los endpoints paginados por
 * cursor, y la que `CursorPager` consume en el front — los campos coinciden 1:1 con sus props.
 */
export interface PaginatedResponse<T> {
  items: T[];
  nextPageAvailable: boolean;
  nextCursor: string | null;
  prevCursor: string | null;
  pageSize: number;
}

export class ApiResponseBuilder<T = any> {
  private response: ApiResponse<T>;
  constructor() {
    this.response = {
      success: true,
      data: null,
      timestamp: new Date().toISOString(),
    };
  }

  setSuccess(success: boolean): ApiResponseBuilder<T> {
    this.response.success = success;
    return this;
  }
  setData(data: T): ApiResponseBuilder<T> {
    this.response.data = data;
    return this;
  }
  setMessage(message: string): ApiResponseBuilder<T> {
    this.response.message = message;
    return this;
  }
  setErrors(errors: string[]): ApiResponseBuilder<T> {
    this.response.errors = errors;
    return this;
  }
  /**
   * Fija el status HTTP y deriva `success` de él (< 400). Antes `success` arrancaba en
   * `true` y solo cambiaba con `setSuccess(false)`, así que una respuesta 4xx/5xx armada
   * solo con `setStatusCode` salía con `success: true`. Un `setSuccess` posterior sigue
   * pudiendo sobrescribirlo.
   */
  setStatusCode(statusCode: number): ApiResponseBuilder<T> {
    this.response.statusCode = statusCode;
    this.response.success = statusCode < 400;
    return this;
  }
  build(): ApiResponse<T> {
    return this.response;
  }
}
