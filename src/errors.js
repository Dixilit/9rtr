/** Error yang aman dikirim ke client (status + kode + pesan jelas). */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toErrorResponse(err, { logger } = {}) {
  if (err instanceof AppError) {
    const error = { code: err.code, message: err.message };
    if (err.details !== undefined) error.details = err.details;
    return { status: err.status, body: { error } };
  }
  const message = err?.message || String(err);
  logger?.error("unhandled_error", { error: message, stack: err?.stack });
  return {
    status: 500,
    body: { error: { code: "internal_error", message: "Terjadi kesalahan internal." } },
  };
}
