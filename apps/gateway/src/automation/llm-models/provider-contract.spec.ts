import { join } from 'path';
import * as protoLoader from '@grpc/proto-loader';
import { LLM_PROVIDERS, PROVIDER_PARAMS, type ProviderParamType } from '@tesseract/types';

/**
 * El contrato de parámetros vive dos veces: `PROVIDER_PARAMS` (lo valida el gateway y lo
 * muestra el panel) y los mensajes del proto (lo que viaja al motor). Si se desalinean, un
 * parámetro validado no llega o llega uno sin validar. Esta prueba los mantiene iguales.
 */
describe('contrato de parámetros por proveedor ↔ proto', () => {
  const definition = protoLoader.loadSync(
    join(__dirname, '../../../../../packages/contracts/proto/agents/v1/agents.proto'),
    { keepCase: true },
  );

  const PROTO_MESSAGE: Record<(typeof LLM_PROVIDERS)[number], string> = {
    openai: 'OpenAIParams',
    anthropic: 'AnthropicParams',
    google: 'GoogleParams',
  };
  const PROTO_TYPE: Record<string, ProviderParamType> = {
    TYPE_STRING: 'string',
    TYPE_BOOL: 'boolean',
  };

  /** Campos de un mensaje del proto como `{ nombre: tipo }`. */
  // `string`: un tipo del proto que el contrato no conoce queda con su nombre crudo.
  const protoFields = (message: string): Record<string, string> => {
    const type = definition[`tesseract.agents.v1.${message}`] as unknown as {
      type: { field: { name: string; type: string }[] };
    };
    return Object.fromEntries(type.type.field.map((f) => [f.name, PROTO_TYPE[f.type] ?? f.type]));
  };

  it.each(LLM_PROVIDERS.map((p) => [p]))('%s: mismos campos y tipos', (provider) => {
    const contract = Object.fromEntries(
      Object.entries(PROVIDER_PARAMS[provider]).map(([name, spec]) => [name, spec.type]),
    );

    expect(protoFields(PROTO_MESSAGE[provider])).toEqual(contract);
  });

  it('el oneof provider_params tiene un campo por proveedor, con su nombre', () => {
    const agentConfig = definition['tesseract.agents.v1.AgentConfig'] as unknown as {
      type: {
        field: { name: string; typeName: string; oneofIndex: number }[];
        oneofDecl: { name: string }[];
      };
    };
    // proto-loader pone oneofIndex 0 por default a todos los campos: se filtra por el índice
    // real del oneof (el 0 puede ser el sintético de un `optional`, como `_temperature`).
    const index = agentConfig.type.oneofDecl.findIndex((o) => o.name === 'provider_params');
    const oneofFields = agentConfig.type.field
      .filter((f) => f.oneofIndex === index)
      .map((f) => [f.name, f.typeName]);

    expect(Object.fromEntries(oneofFields)).toEqual(
      Object.fromEntries(LLM_PROVIDERS.map((p) => [p, PROTO_MESSAGE[p]])),
    );
  });
});
