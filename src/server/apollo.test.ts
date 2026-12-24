import { describe, expect, it } from 'vitest';
import { formatGraphQLError, PUBLIC_INTERNAL_ERROR_MESSAGE } from './apollo';

describe('formatGraphQLError', () => {
  it('enmascara errores internos de Postgres/infraestructura en producción', () => {
    const formatted = formatGraphQLError(
      {
        message: '(ENOTFOUND) tenant/user postgres.secretref not found',
        path: ['medications'],
        extensions: { code: 'INTERNAL_SERVER_ERROR', stacktrace: ['at socket'] },
      },
      new Error('db unreachable'),
      true,
    );

    expect(formatted.message).toBe(PUBLIC_INTERNAL_ERROR_MESSAGE);
    expect(formatted.message).not.toContain('postgres.');
    expect(formatted.path).toEqual(['medications']);
    expect(formatted.extensions).toEqual({ code: 'INTERNAL_SERVER_ERROR' });
  });

  it('preserva errores de validación del cliente en producción', () => {
    const formatted = formatGraphQLError(
      {
        message: 'Field "invalidField" is not defined on type "Query".',
        extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
      },
      new Error('validation'),
      true,
    );

    expect(formatted.message).toContain('invalidField');
    expect(formatted.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');
  });

  it('preserva el detalle del error en desarrollo para depuración', () => {
    const formatted = formatGraphQLError(
      {
        message: 'relation "missing" does not exist',
        extensions: { code: 'INTERNAL_SERVER_ERROR' },
      },
      new Error('missing'),
      false,
    );

    expect(formatted.message).toBe('relation "missing" does not exist');
  });
});
