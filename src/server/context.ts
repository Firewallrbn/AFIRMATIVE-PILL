import { createLoaders, type Loaders } from '@/server/loaders';

/**
 * Contexto de ejecución de GraphQL.
 *
 * Se construye UNA VEZ POR REQUEST. Su razón de ser es el ciclo de vida de los
 * DataLoaders: viven exactamente lo que vive la petición y mueren con ella (caché por
 * request). Así se agrupan lecturas dentro de una operación sin compartir jamás vista de
 * inventario entre pacientes.
 */
export type GraphQLContext = {
  requestId: string;
  loaders: Loaders;
  /**
   * Paciente que ejecuta la operación. En un sistema con autenticación saldría de un JWT
   * verificado; acá llega por cabecera para mantener la demo simple bajo Zero-REST.
   */
  patientId: string;
};

export const DEMO_PATIENT_ID = 'paciente-demo';

export function createContext(request?: Request): GraphQLContext {
  const requestId =
    request?.headers.get('x-request-id') ??
    (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));

  return {
    requestId,
    loaders: createLoaders(),
    patientId: request?.headers.get('x-patient-id') ?? DEMO_PATIENT_ID,
  };
}
