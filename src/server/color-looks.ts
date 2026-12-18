import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  colorLookNameSchema,
  colorLooksFileSchema,
  MAX_SAVED_COLOR_LOOKS,
  savedColorLookSchema,
  type SavedColorLook,
} from '../shared/color-looks.js';
import type { ColorSettings } from '../shared/color.js';
import type { ServiceConfig } from './config.js';
import { isNotFound, ServiceError } from './errors.js';
import { atomicWrite, SerialWriter } from './storage.js';

export const COLOR_LOOK_REGISTRY = 'color-looks.json';

/** Reusable named snapshots of ordinary Color settings; projects never refer to this registry. */
export class ColorLookLibrary {
  readonly #file: string;
  readonly #writer = new SerialWriter();
  #looks: SavedColorLook[] = [];

  constructor(config: Pick<ServiceConfig, 'dataDir'>) {
    this.#file = path.join(config.dataDir, COLOR_LOOK_REGISTRY);
  }

  async initialize(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }

    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`${COLOR_LOOK_REGISTRY} cannot be read by this version; it is left unchanged.`);
    }
    const parsed = colorLooksFileSchema.safeParse(value);
    if (!parsed.success)
      throw new Error(`${COLOR_LOOK_REGISTRY} cannot be read by this version; it is left unchanged.`);
    this.#looks = parsed.data.looks;
  }

  list(): SavedColorLook[] {
    return structuredClone(this.#looks);
  }

  get(id: string): SavedColorLook {
    const look = this.#looks.find((item) => item.id === id);
    if (!look) throw new ServiceError(`No saved Color look ${id} is registered.`, 404);
    return structuredClone(look);
  }

  async save(name: string, color: ColorSettings): Promise<SavedColorLook> {
    const look = savedColorLookSchema.parse({ id: randomUUID(), name: colorLookNameSchema.parse(name), color });
    return this.#writer.run(async () => {
      this.#assertAvailableName(look.name);
      if (this.#looks.length >= MAX_SAVED_COLOR_LOOKS)
        throw new ServiceError(
          `The saved-look limit of ${MAX_SAVED_COLOR_LOOKS} has been reached. Delete a look before saving another.`,
          409,
        );
      const next = [...this.#looks, look];
      await this.#write(next);
      this.#looks = next;
      return structuredClone(look);
    });
  }

  async rename(id: string, name: string): Promise<SavedColorLook> {
    const validName = colorLookNameSchema.parse(name);
    return this.#writer.run(async () => {
      const index = this.#looks.findIndex((look) => look.id === id);
      if (index < 0) throw new ServiceError(`No saved Color look ${id} is registered.`, 404);
      this.#assertAvailableName(validName, id);
      const next = this.#looks.map((look, position) => (position === index ? { ...look, name: validName } : look));
      await this.#write(next);
      this.#looks = next;
      return structuredClone(next[index]!);
    });
  }

  async remove(id: string): Promise<void> {
    await this.#writer.run(async () => {
      if (!this.#looks.some((look) => look.id === id))
        throw new ServiceError(`No saved Color look ${id} is registered.`, 404);
      const next = this.#looks.filter((look) => look.id !== id);
      await this.#write(next);
      this.#looks = next;
    });
  }

  #assertAvailableName(name: string, exceptId?: string): void {
    if (this.#looks.some((look) => look.id !== exceptId && look.name.toLowerCase() === name.toLowerCase()))
      throw new ServiceError(`A saved Color look named "${name}" already exists. Choose another name.`, 409);
  }

  async #write(looks: SavedColorLook[]): Promise<void> {
    const file = colorLooksFileSchema.parse({ version: 1, looks });
    await atomicWrite(this.#file, `${JSON.stringify(file, null, 2)}\n`);
  }
}
