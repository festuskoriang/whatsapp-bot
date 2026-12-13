export class AppError extends Error {
  constructor(message, { status = 400, code = 'APP_ERROR', details } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function httpError(status, message, code, details) {
  return new AppError(message, { status, code, details });
}
