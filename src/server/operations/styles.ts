import type { createStyle, deleteStyle, listStyles } from '../../shared/operations/styles.js';
import { styleSummary } from '../../shared/styles.js';
import type { OperationRunner } from './context.js';

export const runListStyles: OperationRunner<typeof listStyles> = async ({ styles }) => ({
  styles: (await styles.list()).map(styleSummary),
});

export const runCreateStyle: OperationRunner<typeof createStyle> = async ({ styles }, { name, paths }) => ({
  style: styleSummary(await styles.create(name, paths)),
});

export const runDeleteStyle: OperationRunner<typeof deleteStyle> = async ({ styles }, { styleId }) => {
  await styles.remove(styleId);
  return { deleted: true };
};
