import {
  templateBodySlots,
  templateBodyWithNames,
  validateTemplateVariableNames,
} from '@tesseract/types';

const BODY = 'Hola {{1}}, tenemos la {{2}}';
const codes = (names: string[], body: string | null = BODY, parameterFormat?: string) =>
  validateTemplateVariableNames({ body, names, parameterFormat });

describe('templateBodySlots', () => {
  it('ordena los huecos por número, que es como se mandan los valores', () => {
    expect(templateBodySlots('El {{2}}, {{1}}. Hasta el {{2}}')).toEqual(['1', '2']);
    expect(templateBodySlots('{{10}} {{9}}')).toEqual(['9', '10']);
  });

  it('con nombres respeta el orden del texto', () => {
    expect(templateBodySlots('Hola {{nombre}}, su cita es {{fecha}}')).toEqual(['nombre', 'fecha']);
  });

  it('sin texto no hay huecos', () => {
    expect(templateBodySlots(null)).toEqual([]);
  });
});

describe('validateTemplateVariableNames', () => {
  it('acepta un nombre distinto por hueco', () => {
    expect(codes(['nombre_cliente', 'modelo'])).toEqual([]);
  });

  it('rechaza nombres de más y de menos', () => {
    const mismatch = { index: null, code: 'variable_count_mismatch' };
    expect(codes(['a'])).toEqual([mismatch]);
    expect(codes(['a', 'b', 'c'])).toEqual([mismatch]);
    expect(codes(['a'], 'Sin huecos')).toEqual([mismatch]);
  });

  it('señala el nombre repetido, vacío o con caracteres que no van', () => {
    expect(codes(['dato', 'dato'])).toEqual([{ index: 1, code: 'variable_name_duplicate' }]);
    expect(codes(['', 'Precio Total'])).toEqual([
      { index: 0, code: 'variable_name_invalid' },
      { index: 1, code: 'variable_name_invalid' },
    ]);
  });

  it('sin el texto de la plantilla solo revisa los nombres', () => {
    expect(codes(['a', 'b', 'c'], null)).toEqual([]);
    expect(codes(['a', 'a'], '')).toEqual([{ index: 1, code: 'variable_name_duplicate' }]);
  });

  it('en una NAMED los nombres son los de Meta', () => {
    const body = 'Hola {{nombre}}';
    expect(codes(['nombre'], body, 'NAMED')).toEqual([]);
    expect(codes(['cliente'], body, 'NAMED')).toEqual([
      { index: 0, code: 'variable_name_locked' },
    ]);
  });
});

describe('templateBodyWithNames', () => {
  it('pone cada nombre en su hueco y deja el número donde falta', () => {
    expect(templateBodyWithNames('{{2}} para {{1}}', ['cliente', 'modelo'])).toBe(
      '{{modelo}} para {{cliente}}',
    );
    expect(templateBodyWithNames(BODY, ['cliente', ''])).toBe('Hola {{cliente}}, tenemos la {{2}}');
  });
});
