import type {
  deleteColorLook,
  listColorLooks,
  renameColorLook,
  saveColorLook,
} from '../../shared/operations/color-looks.js';
import type { OperationRunner } from './context.js';

export const runListColorLooks: OperationRunner<typeof listColorLooks> = async ({ colorLooks }) => ({
  looks: colorLooks.list(),
});

export const runSaveColorLook: OperationRunner<typeof saveColorLook> = async ({ colorLooks }, { name, color }) => ({
  look: await colorLooks.save(name, color),
});

export const runRenameColorLook: OperationRunner<typeof renameColorLook> = async ({ colorLooks }, { id, name }) => ({
  look: await colorLooks.rename(id, name),
});

export const runDeleteColorLook: OperationRunner<typeof deleteColorLook> = async ({ colorLooks }, { id }) => {
  await colorLooks.remove(id);
  return { id };
};
