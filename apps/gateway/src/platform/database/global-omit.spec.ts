import { Prisma } from '@prisma/client';
import { GLOBAL_OMIT } from './prisma.service';

/** Nombres de columna que delatan un secreto. `twoFactorEnabled` no lo es: es un sí o no. */
const SECRET = /password|secret|token|googleId|lastUsedStep/i;

describe('GLOBAL_OMIT', () => {
  it('omite toda columna sensible de User, también las que se agreguen después', () => {
    const sensitive = Object.values(Prisma.UserScalarFieldEnum).filter((field) =>
      SECRET.test(field),
    );

    expect(sensitive).toContain('password');
    expect(Object.keys(GLOBAL_OMIT.user)).toEqual(expect.arrayContaining(sensitive));
  });
});
