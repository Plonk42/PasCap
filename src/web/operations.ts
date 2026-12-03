import type { z } from 'zod';
import type { OperationInput, OperationName, OperationOutput } from '../shared/operations/index.js';
import { request, type RequestOptions } from './api.js';

// Every service call needs the registry: its chunk loads with the page, beside the health check, not after it.
const registry = import('../shared/operations/index.js');

/**
 * Calls a service operation with its typed input; the response is validated against its output schema.
 * The registry, with every operation's schemas and descriptions, is a chunk of its own.
 */
export async function callOperation<N extends OperationName>(
  name: N,
  input: OperationInput<N>,
  options: RequestOptions = {},
): Promise<OperationOutput<N>> {
  const { operationNamed } = await registry;
  const operation = operationNamed(name);
  // TypeScript cannot narrow the generic operation's schema to its own output type.
  const output = operation.output as unknown as z.ZodType<OperationOutput<N>>;
  return request(`/api/ops/${name}`, output, 'POST', input, {
    readOnly: operation.access === 'read',
    ...options,
  });
}
