import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';

/**
 * Logger del servidor GraphQL.
 *
 * En desarrollo sale en una línea legible por humanos para inspeccionar cómo DataLoader
 * agrupa las consultas a Supabase. En producción sale como JSON estructurado para logs.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
  base: undefined,
  ...(isDev
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'HH:MM:ss.l',
            ignore: 'pid,hostname',
            messageFormat: '{msg}',
          },
        },
      }
    : {}),
});
