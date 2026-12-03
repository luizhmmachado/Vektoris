export interface LogContext {
  [key: string]: unknown;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
}

export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export function createConsoleLogger(prefix = '[vektoris]'): Logger {
  return {
    debug: (message, context) => console.debug(prefix, message, context ?? ''),
    info: (message, context) => console.info(prefix, message, context ?? ''),
    warn: (message, context) => console.warn(prefix, message, context ?? ''),
    error: (message, context) => console.error(prefix, message, context ?? ''),
  };
}
