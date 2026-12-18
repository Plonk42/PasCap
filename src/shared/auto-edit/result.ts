import { z } from 'zod';
import { briefSchema } from '../assistant-session.js';
import { described } from '../described.js';
import { frameSchema, idSchema } from '../model.js';
import { autoEditChoicesSchema } from './options.js';
import { autoEditReportSchema } from './report.js';

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function currentChoices(value: unknown): unknown {
  const choices = record(value);
  return choices?.grade === 'match' ? { ...choices, grade: 'auto' } : value;
}

function currentResult(value: unknown): unknown {
  const result = record(value);
  if (!result) return value;
  const report = record(result.report);
  if (!report) return { ...result, choices: currentChoices(result.choices) };
  const grade = record(report.grade);
  let currentGrade = grade;
  if (grade) {
    const { hero: _hero, style: _style, ...rest } = grade;
    currentGrade = { ...rest, choice: grade.choice === 'match' ? 'auto' : grade.choice };
  }
  return {
    ...result,
    choices: currentChoices(result.choices),
    report: {
      ...report,
      choices: currentChoices(report.choices),
      ...(currentGrade && { grade: currentGrade }),
    },
  };
}

/** What an editor auto edit makes: a copy of the project, or a new version of the project for the editor to take. */
export const AUTO_EDIT_TARGETS = ['copy', 'project'] as const;

/** A finished editor auto edit, kept by the service for the editor to open and show. */
export const autoEditResultSchema = z.preprocess(
  currentResult,
  z
    .object({
      id: described(idSchema, 'The job that made it.'),
      createdAt: z.string(),
      sourceProjectId: idSchema,
      sourceRevision: frameSchema,
      into: z.enum(AUTO_EDIT_TARGETS),
      projectId: described(idSchema, 'The project holding the cut: the new copy, or the project itself.'),
      brief: briefSchema,
      choices: autoEditChoicesSchema,
      report: autoEditReportSchema,
      document: described(
        z.unknown().nullable(),
        'With into project: the project with the cut, which the editor applies as one Undo step; null for a copy.',
      ),
    })
    .strict(),
);
export type AutoEditResult = z.infer<typeof autoEditResultSchema>;
