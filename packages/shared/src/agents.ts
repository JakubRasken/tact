import { z } from 'zod';
const timestamp = z.string().datetime({ offset: true });
// Strip all fields outside the view, including task results and future hub metadata.
export const OverviewSchema = z.object({
  generated_at: timestamp,
  runners: z.array(
    z.object({
      name: z.string(),
      last_heartbeat_at: timestamp,
      stale: z.boolean(),
      current_task_id: z.string().nullable().default(null),
      quota_stale: z.boolean().nullish(),
      quota_checked_at: timestamp.nullable().default(null),
      quota: z
        .array(
          z.object({
            provider: z.string(),
            group: z
              .string()
              .nullable()
              .default('')
              .transform((v) => v ?? ''),
            window: z
              .string()
              .nullable()
              .default('')
              .transform((v) => v ?? ''),
            remaining_percent: z.number().min(0).max(100),
            reset_at: timestamp.nullable().default(null),
          }),
        )
        .nullable()
        .default([])
        .transform((v) => v ?? []),
    }),
  ),
  tasks: z.array(
    z.object({
      id: z.string(),
      repo: z.string(),
      title: z.string().nullish().transform((v) => v?.trim() || ''),
      description: z.string().trim().nullish().catch(undefined),
      prompt_summary: z.string().trim().nullish().catch(undefined),
      created_at: timestamp.nullish().catch(undefined),
      completed_at: timestamp.nullish().catch(undefined),
      agent: z.string(),
      profile: z.string().nullish(),
      risk: z.string(),
      status: z.string(),
      claimed_at: timestamp.nullable().default(null),
      updated_at: timestamp,
      additions: z.number().int().nonnegative().nullish().catch(undefined),
      deletions: z.number().int().nonnegative().nullish().catch(undefined),
      pr_url: z.string().nullable().default(null),
    }),
  ),
});
export type Overview = z.infer<typeof OverviewSchema>;
