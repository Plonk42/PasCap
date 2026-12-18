import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { imagesFileSchema, type ImageAsset } from '../shared/images.js';
import { forEachSerial } from '../shared/serial.js';
import type { ServiceConfig } from './config.js';
import { isNotFound, ServiceError } from './errors.js';
import { assertSourceIdentity } from './files.js';

const IMAGE_REGISTRY = 'images.json';

/**
 * Still images already listed in `<dataDir>/images.json`: JPEG originals referenced in place, never copied or
 * modified. This build reads the registry but does not register new images or rewrite it.
 */
export class ImageLibrary {
  readonly #file: string;
  readonly #images = new Map<string, ImageAsset>();

  constructor(config: Pick<ServiceConfig, 'dataDir'>) {
    this.#file = path.join(config.dataDir, IMAGE_REGISTRY);
  }

  /** Reads the registry; one this build cannot read stops the service, never replaced. */
  async initialize(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    const parsed = imagesFileSchema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error(`${IMAGE_REGISTRY} cannot be read by this version; it is left unchanged.`);
    for (const image of parsed.data.images) this.#images.set(image.id, image);
  }

  list(): ImageAsset[] {
    return [...this.#images.values()];
  }

  get(id: string): ImageAsset {
    const image = this.#images.get(id);
    if (!image) throw new ServiceError(`No image ${id} is registered.`, 404);
    return image;
  }

  /** Images whose original is no longer at its registered path, unchanged. */
  async missing(): Promise<string[]> {
    const missing: string[] = [];
    await forEachSerial(this.list(), async (image) => {
      try {
        await assertSourceIdentity(image.sourcePath, image.fingerprint);
      } catch {
        missing.push(image.id);
      }
    });
    return missing;
  }

  /** The registered original, unchanged since registration. */
  async original(id: string): Promise<ImageAsset> {
    const image = this.get(id);
    try {
      await assertSourceIdentity(image.sourcePath, image.fingerprint);
    } catch (error) {
      if (!(error instanceof ServiceError) || error.statusCode !== 409) throw error;
      throw new ServiceError(
        `${image.name} is no longer at ${image.sourcePath} as imported: restore it there, or remove it from the project.`,
        409,
      );
    }
    return image;
  }
}
