import { ApolloServer } from '@apollo/server';
import type { GraphQLFormattedError } from 'graphql';
import type { GraphQLContext } from './context';
import { schema } from './schema';
import { logger } from './shared/logger';
import { currentScope } from './shared/db';

/**
 * Instancia de Apollo Server.
 *
 * Cacheada en `globalThis` porque en Fluid Compute la misma instancia de la función
 * atiende varias invocaciones: reconstruir y revalidar el schema en cada request sería
 * puro desperdicio.
 */

const globalForApollo = globalThis as unknown as {
  __afirmativePillApollo?: ApolloServer<GraphQLContext>;
};

const SAFE_CLIENT_ERROR_CODES = new Set([
  'GRAPHQL_PARSE_FAILED',
  'GRAPHQL_VALIDATION_FAILED',
  'BAD_USER_INPUT',
  'PERSISTED_QUERY_NOT_FOUND',
  'PERSISTED_QUERY_NOT_SUPPORTED',
  'OPERATION_RESOLUTION_FAILURE',
]);

export const PUBLIC_INTERNAL_ERROR_MESSAGE =
  'No pudimos procesar la solicitud en este momento. Intenta de nuevo en unos instantes.';

/**
 * Enmascara errores internos en producción para no filtrar credenciales, nombres de
 * tablas, `project_ref` ni trazas de PostgreSQL hacia el cliente.
 */
export function formatGraphQLError(
  formattedError: GraphQLFormattedError,
  error: unknown,
  isProduction = process.env.NODE_ENV === 'production',
): GraphQLFormattedError {
  const code = formattedError.extensions?.code;
  const isSafeClientError = typeof code === 'string' && SAFE_CLIENT_ERROR_CODES.has(code);

  if (isProduction && !isSafeClientError) {
    logger.error(
      {
        requestId: currentScope()?.requestId,
        code: code ?? 'INTERNAL_SERVER_ERROR',
        path: formattedError.path,
        err: error,
      },
      '[graphql] error interno enmascarado en respuesta de producción',
    );
    return {
      message: PUBLIC_INTERNAL_ERROR_MESSAGE,
      locations: formattedError.locations,
      path: formattedError.path,
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    };
  }

  return formattedError;
}

function createServer() {
  return new ApolloServer<GraphQLContext>({
    schema,
    // Introspección habilitada para explorar el contrato en vivo desde Apollo Sandbox.
    introspection: true,
    includeStacktraceInErrorResponses: process.env.NODE_ENV !== 'production',
    formatError: (formattedError, error) => formatGraphQLError(formattedError, error),
    plugins: [
      {
        /**
         * Plugin de observabilidad del N+1.
         *
         * Cierra cada operación informando cuántas consultas SQL costó, haciendo visible
         * cualquier regresión de batching en la consola del servidor.
         */
        async requestDidStart(requestContext) {
          const startedAt = Date.now();
          const operation = requestContext.request.operationName ?? 'anónima';

          return {
            async willSendResponse() {
              const scope = currentScope();
              logger.info(
                {
                  requestId: scope?.requestId,
                  operation,
                  sqlQueries: scope?.sqlCount ?? 0,
                  ms: Date.now() - startedAt,
                },
                `[graphql] ${operation} resuelta con ${scope?.sqlCount ?? 0} consulta(s) SQL`,
              );
            },
          };
        },
      },
    ],
  });
}

export function apolloServer(): ApolloServer<GraphQLContext> {
  // En desarrollo NO se cachea: el schema se reconstruye en cada recarga del módulo.
  // Si se cacheara, al editar un `.graphql` el HMR recargaría el código pero seguiría
  // sirviendo el schema viejo, y los cambios del contrato parecerían no aplicarse.
  if (process.env.NODE_ENV !== 'production') return createServer();

  if (!globalForApollo.__afirmativePillApollo) {
    globalForApollo.__afirmativePillApollo = createServer();
  }
  return globalForApollo.__afirmativePillApollo;
}
