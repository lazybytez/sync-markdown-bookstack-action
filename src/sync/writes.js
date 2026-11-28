/**
 * Creates the `perform` hook that every BookStack write goes through. Each
 * operation is reported to `onOperation` once its write succeeded. A dry run
 * skips the write and returns the existing ID, or a `planned:<source>` ID for
 * a create, so later steps can place pages into a planned chapter.
 * @param {{dryRun?: boolean, onOperation?: (operation: object) => void}} [options]
 * @returns {(operation: {status: string, kind: string, source: string, name?: string, id?: number|string}, write: () => Promise<object>) => Promise<object>}
 */
export function createWriteController({
    dryRun = false,
    onOperation = () => {},
} = {}) {
    return async (operation, write) => {
        const result = dryRun
            ? { id: operation.id ?? `planned:${operation.source}` }
            : await write();
        onOperation(operation);
        return result;
    };
}
