/**
 * Largest investment backup document, in UTF-8 bytes. Export refuses anything larger and
 * import rejects it too, so every exported backup can be restored.
 */
export const MAX_INVESTMENT_BACKUP_BYTES = 4 * 1024 * 1024
