import { describe, expect, it } from 'vitest';
import {
  AddMemberSchema,
  ApiErrorSchema,
  ChangeRoleSchema,
  ChecklistGroupInputSchema,
  ChecklistInputSchema,
  ChecklistUpdateSchema,
  CommentInputSchema,
  CopyCardInputSchema,
  CopyListInputSchema,
  CreateBoardInputSchema,
  CreateCardInputSchema,
  CreateListInputSchema,
  LabelInputSchema,
  MoveCardInputSchema,
  MoveListCardsInputSchema,
  MoveListInputSchema,
  RoleSchema,
  SearchQuerySchema,
  SortListInputSchema,
  StarBoardSchema,
  UpdateBoardInputSchema,
  UpdateCardInputSchema,
  UpdateListInputSchema,
  UserSchema,
  type ApiError,
} from '@tact/shared';
import { validationError, type Ctx } from '../apps/api/src/lib/http';

type ValidationZodError = Parameters<typeof validationError>[1];

interface SafeParseable<T = unknown> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: ValidationZodError };
}

function expectValid<T>(schema: SafeParseable<T>, value: unknown): T {
  const result = schema.safeParse(value);
  expect(result.success).toBe(true);
  if (!result.success) throw result.error;
  return result.data;
}

async function expectValidationEnvelope(
  schema: SafeParseable,
  value: unknown,
): Promise<ApiError['error'] & { fields: Record<string, string[]> }> {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  if (result.success) {
    throw new Error(`Expected validation failure for ${JSON.stringify(value)}`);
  }

  const ctx = {
    json: (body: unknown, status?: number) => Response.json(body, { status }),
  } as unknown as Ctx;
  const response = validationError(ctx, result.error);
  expect(response.status).toBe(400);

  const raw: unknown = await response.json();
  const envelope = ApiErrorSchema.safeParse(raw);
  expect(envelope.success).toBe(true);
  if (!envelope.success) throw envelope.error;

  expect(envelope.data.error.code).toBe('VALIDATION_ERROR');
  expect(envelope.data.error.message).toBe('Invalid input.');
  expect(envelope.data.error.fields).toBeDefined();

  return envelope.data.error as ApiError['error'] & {
    fields: Record<string, string[]>;
  };
}

describe('Title and description validation limits', () => {
  it('trims titles and enforces 1-200 character boundaries across board, list, and card creation', async () => {
    const exactAscii = 'a'.repeat(200);
    const exactCzech = 'ě'.repeat(200);
    // Surrogate-pair emoji count as 2 UTF-16 code units each in JS string length.
    const exactEmoji = '😀'.repeat(100);

    const schemas: readonly SafeParseable[] = [
      CreateBoardInputSchema,
      CreateListInputSchema,
      CreateCardInputSchema,
    ];
    for (const schema of schemas) {
      expect(expectValid(schema, { title: 'x' })).toEqual({ title: 'x' });
      expect(expectValid(schema, { title: '  \tProject Alpha\n  ' })).toEqual({
        title: 'Project Alpha',
      });
      expect(
        expectValid(schema, { title: `  ${exactAscii}  ` }),
      ).toEqual({ title: exactAscii });
      expect(expectValid(schema, { title: exactCzech })).toEqual({
        title: exactCzech,
      });
      expect(expectValid(schema, { title: exactEmoji })).toEqual({
        title: exactEmoji,
      });
      expect(
        expectValid(schema, { title: '  Příliš žluťoučký kůň  ' }),
      ).toEqual({ title: 'Příliš žluťoučký kůň' });

      for (const empty of ['', ' ', '\t\n\r ']) {
        const err = await expectValidationEnvelope(schema, { title: empty });
        expect(err.fields.title).toEqual(['Title is required.']);
      }

      for (const tooLong of [
        'a'.repeat(201),
        'ě'.repeat(201),
        '😀'.repeat(101),
        'a'.repeat(10_000),
      ]) {
        const err = await expectValidationEnvelope(schema, { title: tooLong });
        expect(err.fields.title).toEqual([
          'Title must be 200 characters or fewer.',
        ]);
      }
    }
  });

  it('preserves description whitespace and enforces the 20000 character cap', async () => {
    const exactLimit = 'd'.repeat(20_000);
    const exactCzech = 'č'.repeat(20_000);
    const exactEmoji = '😀'.repeat(10_000);

    const schemas: readonly SafeParseable[] = [
      CreateBoardInputSchema,
      CreateCardInputSchema,
    ];
    for (const schema of schemas) {
      expect(expectValid(schema, { title: 'Card' })).toEqual({ title: 'Card' });
      expect(
        expectValid(schema, { title: 'Card', description: '' }),
      ).toEqual({ title: 'Card', description: '' });
      expect(
        expectValid(schema, {
          title: 'Card',
          description: '  leading and trailing\n  ',
        }),
      ).toEqual({
        title: 'Card',
        description: '  leading and trailing\n  ',
      });
      expect(
        expectValid(schema, { title: 'Card', description: exactLimit }),
      ).toEqual({ title: 'Card', description: exactLimit });
      expect(
        expectValid(schema, { title: 'Card', description: exactCzech }),
      ).toEqual({ title: 'Card', description: exactCzech });
      expect(
        expectValid(schema, { title: 'Card', description: exactEmoji }),
      ).toEqual({ title: 'Card', description: exactEmoji });

      for (const tooLong of [
        'd'.repeat(20_001),
        'č'.repeat(20_001),
        '😀'.repeat(10_001),
        'd'.repeat(50_000),
      ]) {
        const err = await expectValidationEnvelope(schema, {
          title: 'Card',
          description: tooLong,
        });
        expect(err.fields.description).toEqual([
          'Description must be 20000 characters or fewer.',
        ]);
      }

      for (const badDesc of [null, 42, false, [], {}]) {
        const err = await expectValidationEnvelope(schema, {
          title: 'Card',
          description: badDesc,
        });
        expect(err.fields.description?.length).toBeGreaterThan(0);
      }
    }
  });

  it('rejects non-string titles and non-object JSON payloads', async () => {
    for (const badTitle of [null, 123, true, [], {}]) {
      const err = await expectValidationEnvelope(CreateCardInputSchema, {
        title: badTitle,
      });
      expect(err.fields.title?.length).toBeGreaterThan(0);
    }

    const missing = await expectValidationEnvelope(CreateCardInputSchema, {});
    expect(missing.fields.title?.length).toBeGreaterThan(0);

    for (const badRoot of [null, 'title', 42, true, []]) {
      const err = await expectValidationEnvelope(CreateCardInputSchema, badRoot);
      expect(err.fields._?.length).toBeGreaterThan(0);
    }
  });

  it('enforces strict unknown-key rejection on card creation while stripping unknown keys on board and list creation', async () => {
    const strictErr = await expectValidationEnvelope(CreateCardInputSchema, {
      title: 'Card',
      extra: 'unexpected',
    });
    expect(strictErr.fields._?.length).toBeGreaterThan(0);

    expect(
      expectValid(CreateBoardInputSchema, {
        title: 'Board',
        extra: 'stripped',
      }),
    ).toEqual({ title: 'Board' });
    expect(
      expectValid(CreateListInputSchema, {
        title: 'List',
        extra: 'stripped',
      }),
    ).toEqual({ title: 'List' });
  });
});

describe('Board and list update, star, sort, copy, and move schemas', () => {
  it('requires at least one valid change on UpdateBoardInputSchema and rejects archived=false', async () => {
    expect(expectValid(UpdateBoardInputSchema, { title: '  Renamed  ' })).toEqual(
      { title: 'Renamed' },
    );
    expect(expectValid(UpdateBoardInputSchema, { description: '' })).toEqual({
      description: '',
    });
    expect(expectValid(UpdateBoardInputSchema, { archived: true })).toEqual({
      archived: true,
    });

    const emptyErr = await expectValidationEnvelope(UpdateBoardInputSchema, {});
    expect(emptyErr.fields._).toEqual([
      'Provide a title, description, or set archived to true.',
    ]);

    for (const badArchived of [false, 'true', 1, null]) {
      const err = await expectValidationEnvelope(UpdateBoardInputSchema, {
        archived: badArchived,
      });
      expect(err.fields.archived?.length).toBeGreaterThan(0);
    }

    const longDescErr = await expectValidationEnvelope(UpdateBoardInputSchema, {
      description: 'x'.repeat(20_001),
    });
    expect(longDescErr.fields.description).toEqual([
      'Description must be 20000 characters or fewer.',
    ]);
  });

  it('requires at least one valid change on UpdateListInputSchema', async () => {
    expect(expectValid(UpdateListInputSchema, { title: '  Doing  ' })).toEqual({
      title: 'Doing',
    });
    expect(expectValid(UpdateListInputSchema, { archived: true })).toEqual({
      archived: true,
    });

    const emptyErr = await expectValidationEnvelope(UpdateListInputSchema, {});
    expect(emptyErr.fields._).toEqual([
      'Provide a title or set archived to true.',
    ]);

    const badArchive = await expectValidationEnvelope(UpdateListInputSchema, {
      archived: false,
    });
    expect(badArchive.fields.archived?.length).toBeGreaterThan(0);

    const blankTitle = await expectValidationEnvelope(UpdateListInputSchema, {
      title: '   ',
    });
    expect(blankTitle.fields.title).toEqual(['Title is required.']);
  });

  it('validates StarBoardSchema as a strict boolean payload', async () => {
    expect(expectValid(StarBoardSchema, { starred: true })).toEqual({
      starred: true,
    });
    expect(expectValid(StarBoardSchema, { starred: false })).toEqual({
      starred: false,
    });

    for (const bad of ['true', 'false', 1, 0, null]) {
      const err = await expectValidationEnvelope(StarBoardSchema, {
        starred: bad,
      });
      expect(err.fields.starred?.length).toBeGreaterThan(0);
    }

    const extra = await expectValidationEnvelope(StarBoardSchema, {
      starred: true,
      extra: 1,
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });

  it('validates SortListInputSchema enum values strictly', async () => {
    for (const by of ['dueDate', 'title', 'newest', 'oldest'] as const) {
      expect(expectValid(SortListInputSchema, { by })).toEqual({ by });
    }

    for (const bad of ['duedate', 'TITLE', 'created', '', null, 0]) {
      const err = await expectValidationEnvelope(SortListInputSchema, {
        by: bad,
      });
      expect(err.fields.by?.length).toBeGreaterThan(0);
    }

    const extra = await expectValidationEnvelope(SortListInputSchema, {
      by: 'title',
      direction: 'asc',
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });

  it('validates CopyListInputSchema, MoveListInputSchema, and MoveListCardsInputSchema', async () => {
    expect(expectValid(CopyListInputSchema, {})).toEqual({});
    expect(expectValid(CopyListInputSchema, { title: '  Sprint 2  ' })).toEqual({
      title: 'Sprint 2',
    });
    expect(
      (await expectValidationEnvelope(CopyListInputSchema, { title: '' })).fields
        .title,
    ).toEqual(['Title is required.']);
    expect(
      (
        await expectValidationEnvelope(CopyListInputSchema, {
          title: 'a'.repeat(201),
        })
      ).fields.title,
    ).toEqual(['Title must be 200 characters or fewer.']);
    expect(
      (await expectValidationEnvelope(CopyListInputSchema, { extra: true }))
        .fields._?.length,
    ).toBeGreaterThan(0);

    expect(
      expectValid(MoveListInputSchema, {
        previousListId: null,
        nextListId: null,
      }),
    ).toEqual({ previousListId: null, nextListId: null });
    expect(
      expectValid(MoveListInputSchema, {
        previousListId: 'list-1',
        nextListId: 'list-2',
      }),
    ).toEqual({ previousListId: 'list-1', nextListId: 'list-2' });

    for (const badMove of [
      { previousListId: '', nextListId: null },
      { previousListId: null, nextListId: '' },
      { previousListId: 123, nextListId: null },
      { previousListId: null },
    ]) {
      const err = await expectValidationEnvelope(MoveListInputSchema, badMove);
      expect(Object.keys(err.fields).length).toBeGreaterThan(0);
    }

    expect(
      expectValid(MoveListCardsInputSchema, { targetListId: 'list-2' }),
    ).toEqual({ targetListId: 'list-2' });
    for (const badTarget of ['', null, 42]) {
      const err = await expectValidationEnvelope(MoveListCardsInputSchema, {
        targetListId: badTarget,
      });
      expect(err.fields.targetListId?.length).toBeGreaterThan(0);
    }
    expect(
      (
        await expectValidationEnvelope(MoveListCardsInputSchema, {
          targetListId: 'list-2',
          extra: true,
        })
      ).fields._?.length,
    ).toBeGreaterThan(0);
  });
});

describe('Card update, move, and copy schemas', () => {
  const validUuid = '550e8400-e29b-41d4-a716-446655440000';

  it('requires at least one mutation field besides expectedUpdatedAt', async () => {
    const emptyErr = await expectValidationEnvelope(UpdateCardInputSchema, {});
    expect(emptyErr.fields._).toEqual(['No changes supplied.']);

    const versionOnlyErr = await expectValidationEnvelope(
      UpdateCardInputSchema,
      { expectedUpdatedAt: '2026-12-29T12:00:00.000Z' },
    );
    expect(versionOnlyErr.fields._).toEqual(['No changes supplied.']);

    expect(
      expectValid(UpdateCardInputSchema, {
        expectedUpdatedAt: '2026-12-29T12:00:00Z',
        title: '  Updated  ',
      }),
    ).toEqual({
      expectedUpdatedAt: '2026-12-29T12:00:00Z',
      title: 'Updated',
    });
  });

  it('validates expectedUpdatedAt as a UTC ISO datetime', async () => {
    expect(
      expectValid(UpdateCardInputSchema, {
        expectedUpdatedAt: '2026-12-29T12:34:56.789Z',
        completed: true,
      }),
    ).toEqual({
      expectedUpdatedAt: '2026-12-29T12:34:56.789Z',
      completed: true,
    });

    for (const badTimestamp of [
      '2026-12-29T12:34:56+01:00',
      '2026-12-29T12:34:56',
      '2026-12-29T12:34Z',
      '2026-12-29',
      '2026-02-29T12:00:00Z',
      '',
      null,
      123,
    ]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        expectedUpdatedAt: badTimestamp,
        completed: true,
      });
      expect(err.fields.expectedUpdatedAt?.length).toBeGreaterThan(0);
    }
  });

  it('validates assigneeId, dates, coverColor, coverAttachmentId, completed, archived, and strict keys', async () => {
    expect(
      expectValid(UpdateCardInputSchema, {
        assigneeId: validUuid.toUpperCase(),
        startDate: '2026-12-01',
        dueDate: '2026-12-31',
        coverColor: '#355e4B',
        coverAttachmentId: 'att-1',
        completed: false,
      }),
    ).toEqual({
      assigneeId: validUuid.toUpperCase(),
      startDate: '2026-12-01',
      dueDate: '2026-12-31',
      coverColor: '#355e4B',
      coverAttachmentId: 'att-1',
      completed: false,
    });

    expect(
      expectValid(UpdateCardInputSchema, {
        assigneeId: null,
        startDate: null,
        dueDate: null,
        coverColor: null,
        coverAttachmentId: null,
      }),
    ).toEqual({
      assigneeId: null,
      startDate: null,
      dueDate: null,
      coverColor: null,
      coverAttachmentId: null,
    });

    for (const badAssignee of [
      '',
      'not-a-uuid',
      // Invalid version nibble (9) and invalid variant nibble (0).
      '550e8400-e29b-91d4-a716-446655440000',
      '550e8400-e29b-41d4-0716-446655440000',
      123,
    ]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        assigneeId: badAssignee,
      });
      expect(err.fields.assigneeId?.length).toBeGreaterThan(0);
    }

    for (const key of ['startDate', 'dueDate'] as const) {
      for (const badDate of ['', '2026-13-01', '2026-1-5', 20261229, true]) {
        const err = await expectValidationEnvelope(UpdateCardInputSchema, {
          [key]: badDate,
        });
        expect(err.fields[key]?.length).toBeGreaterThan(0);
      }
    }

    for (const badColor of [
      '',
      '#fff',
      '#12345',
      '#1234567',
      '#123456ff',
      '579dff',
      '#gggggg',
      123456,
    ]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        coverColor: badColor,
      });
      expect(err.fields.coverColor?.length).toBeGreaterThan(0);
    }

    for (const badCoverAtt of ['', 123, true]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        coverAttachmentId: badCoverAtt,
      });
      expect(err.fields.coverAttachmentId?.length).toBeGreaterThan(0);
    }

    for (const badCompleted of ['true', 1, null]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        completed: badCompleted,
      });
      expect(err.fields.completed?.length).toBeGreaterThan(0);
    }

    for (const badArchived of [false, 'true', null]) {
      const err = await expectValidationEnvelope(UpdateCardInputSchema, {
        archived: badArchived,
      });
      expect(err.fields.archived?.length).toBeGreaterThan(0);
    }

    const extraErr = await expectValidationEnvelope(UpdateCardInputSchema, {
      title: 'Valid',
      listId: 'list-2',
    });
    expect(extraErr.fields._?.length).toBeGreaterThan(0);
  });

  it('validates MoveCardInputSchema and CopyCardInputSchema', async () => {
    expect(
      expectValid(MoveCardInputSchema, {
        listId: 'list-1',
        previousCardId: null,
        nextCardId: 'card-2',
      }),
    ).toEqual({
      listId: 'list-1',
      previousCardId: null,
      nextCardId: 'card-2',
    });

    for (const badMove of [
      { listId: '', previousCardId: null, nextCardId: null },
      { listId: null, previousCardId: null, nextCardId: null },
      { listId: 'list-1', previousCardId: '', nextCardId: null },
      { listId: 'list-1', previousCardId: null, nextCardId: '' },
      { listId: 1, previousCardId: null, nextCardId: null },
    ]) {
      const err = await expectValidationEnvelope(MoveCardInputSchema, badMove);
      expect(Object.keys(err.fields).length).toBeGreaterThan(0);
    }

    expect(expectValid(CopyCardInputSchema, {})).toEqual({});
    expect(
      expectValid(CopyCardInputSchema, {
        title: '  Copy  ',
        listId: 'list-2',
      }),
    ).toEqual({ title: 'Copy', listId: 'list-2' });

    for (const badCopy of [
      { listId: '' },
      { listId: null },
      { title: '   ' },
      { title: 'x'.repeat(201) },
      { title: 'Copy', extra: true },
    ]) {
      const err = await expectValidationEnvelope(CopyCardInputSchema, badCopy);
      expect(Object.keys(err.fields).length).toBeGreaterThan(0);
    }
  });
});

describe('Role, membership, and user validation', () => {
  it('validates RoleSchema and ChangeRoleSchema strictly', async () => {
    expect(expectValid(RoleSchema, 'owner')).toBe('owner');
    expect(expectValid(RoleSchema, 'member')).toBe('member');
    expect(expectValid(ChangeRoleSchema, { role: 'owner' })).toEqual({
      role: 'owner',
    });
    expect(expectValid(ChangeRoleSchema, { role: 'member' })).toEqual({
      role: 'member',
    });

    for (const badRole of ['admin', 'Owner', 'MEMBER', '', null, 1]) {
      expect(RoleSchema.safeParse(badRole).success).toBe(false);
      const err = await expectValidationEnvelope(ChangeRoleSchema, {
        role: badRole,
      });
      expect(err.fields.role?.length).toBeGreaterThan(0);
    }

    const extra = await expectValidationEnvelope(ChangeRoleSchema, {
      role: 'member',
      extra: true,
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });

  it('normalizes email, defaults role, and enforces the 254-character limit on AddMemberSchema', async () => {
    expect(
      expectValid(AddMemberSchema, { email: '  Alice.Dev+1@Example.COM  ' }),
    ).toEqual({
      email: 'alice.dev+1@example.com',
      role: 'member',
    });

    expect(
      expectValid(AddMemberSchema, {
        email: 'owner@example.com',
        role: 'owner',
      }),
    ).toEqual({
      email: 'owner@example.com',
      role: 'owner',
    });

    // 242 + "@example.com" (12) = 254 characters exactly; whitespace trims before max(254).
    const maxEmail = `${'a'.repeat(242)}@example.com`;
    expect(maxEmail).toHaveLength(254);
    expect(
      expectValid(AddMemberSchema, { email: `  ${maxEmail.toUpperCase()}  ` }),
    ).toEqual({
      email: maxEmail,
      role: 'member',
    });

    const overMaxEmail = `${'a'.repeat(243)}@example.com`;
    expect(overMaxEmail).toHaveLength(255);
    const overErr = await expectValidationEnvelope(AddMemberSchema, {
      email: overMaxEmail,
    });
    expect(overErr.fields.email?.length).toBeGreaterThan(0);

    for (const badEmail of [
      '',
      '   ',
      'plain',
      'a@b',
      'a@b.c',
      'a@.com',
      'a..b@example.com',
      'a b@example.com',
      'uživatel@example.com',
      null,
      123,
    ]) {
      const err = await expectValidationEnvelope(AddMemberSchema, {
        email: badEmail,
      });
      expect(err.fields.email?.length).toBeGreaterThan(0);
    }

    const badRole = await expectValidationEnvelope(AddMemberSchema, {
      email: 'user@example.com',
      role: 'admin',
    });
    expect(badRole.fields.role?.length).toBeGreaterThan(0);

    const extra = await expectValidationEnvelope(AddMemberSchema, {
      email: 'user@example.com',
      extra: true,
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });

  it('validates UserSchema fields', () => {
    const validUser = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      email: 'user@example.com',
      createdAt: '2026-12-29T12:00:00.000Z',
    };
    expect(expectValid(UserSchema, validUser)).toEqual(validUser);
    expect(
      UserSchema.safeParse({ ...validUser, id: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      UserSchema.safeParse({ ...validUser, email: 'not-an-email' }).success,
    ).toBe(false);
    expect(
      UserSchema.safeParse({ ...validUser, createdAt: '2026-12-29' }).success,
    ).toBe(false);
  });
});

describe('Labels, checklists, and comments validation', () => {
  it('enforces label name 1-64 limits, hex color format, and strict keys', async () => {
    const exact64 = 'n'.repeat(64);
    const exactEmoji = '😀'.repeat(32);

    expect(
      expectValid(LabelInputSchema, { name: '  Urgent  ', color: '#f87462' }),
    ).toEqual({ name: 'Urgent', color: '#f87462' });
    expect(
      expectValid(LabelInputSchema, { name: `  ${exact64}  `, color: '#00AAff' }),
    ).toEqual({ name: exact64, color: '#00AAff' });
    expect(
      expectValid(LabelInputSchema, { name: 'Štítek', color: '#000000' }),
    ).toEqual({ name: 'Štítek', color: '#000000' });
    expect(
      expectValid(LabelInputSchema, { name: exactEmoji, color: '#ffffff' }),
    ).toEqual({ name: exactEmoji, color: '#ffffff' });

    for (const badName of [
      '',
      '   ',
      'n'.repeat(65),
      '😀'.repeat(33),
      null,
      42,
    ]) {
      const err = await expectValidationEnvelope(LabelInputSchema, {
        name: badName,
        color: '#579dff',
      });
      expect(err.fields.name?.length).toBeGreaterThan(0);
    }

    for (const badColor of [
      '',
      '#abc',
      '#12345',
      '#1234567',
      '579dff',
      '#zzzzzz',
      null,
      123,
    ]) {
      const err = await expectValidationEnvelope(LabelInputSchema, {
        name: 'Bug',
        color: badColor,
      });
      expect(err.fields.color?.length).toBeGreaterThan(0);
    }

    const extra = await expectValidationEnvelope(LabelInputSchema, {
      name: 'Bug',
      color: '#579dff',
      boardId: 'board-1',
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });

  it('validates ChecklistGroupInputSchema, ChecklistInputSchema, and ChecklistUpdateSchema', async () => {
    expect(
      expectValid(ChecklistGroupInputSchema, { title: '  QA  ' }),
    ).toEqual({ title: 'QA' });
    expect(
      (
        await expectValidationEnvelope(ChecklistGroupInputSchema, {
          title: '   ',
        })
      ).fields.title,
    ).toEqual(['Title is required.']);
    expect(
      (
        await expectValidationEnvelope(ChecklistGroupInputSchema, {
          title: 'QA',
          extra: 1,
        })
      ).fields._?.length,
    ).toBeGreaterThan(0);

    expect(
      expectValid(ChecklistInputSchema, { title: '  Step 1  ' }),
    ).toEqual({ title: 'Step 1' });
    expect(
      expectValid(ChecklistInputSchema, { title: 'Step 1', checklistId: null }),
    ).toEqual({ title: 'Step 1', checklistId: null });
    expect(
      expectValid(ChecklistInputSchema, {
        title: 'Step 1',
        checklistId: 'grp-1',
      }),
    ).toEqual({ title: 'Step 1', checklistId: 'grp-1' });

    for (const badChecklistId of ['', 123, true]) {
      const err = await expectValidationEnvelope(ChecklistInputSchema, {
        title: 'Step 1',
        checklistId: badChecklistId,
      });
      expect(err.fields.checklistId?.length).toBeGreaterThan(0);
    }

    expect(
      expectValid(ChecklistUpdateSchema, { title: '  Step 1  ' }),
    ).toEqual({ title: 'Step 1' });
    expect(
      expectValid(ChecklistUpdateSchema, { completed: true }),
    ).toEqual({ completed: true });
    expect(
      expectValid(ChecklistUpdateSchema, {
        title: 'Step 1',
        completed: false,
      }),
    ).toEqual({ title: 'Step 1', completed: false });

    const emptyUpdate = await expectValidationEnvelope(
      ChecklistUpdateSchema,
      {},
    );
    expect(emptyUpdate.fields._?.length).toBeGreaterThan(0);

    for (const badCompleted of ['true', 1, null]) {
      const err = await expectValidationEnvelope(ChecklistUpdateSchema, {
        completed: badCompleted,
      });
      expect(err.fields.completed?.length).toBeGreaterThan(0);
    }

    const extraUpdate = await expectValidationEnvelope(ChecklistUpdateSchema, {
      completed: true,
      extra: true,
    });
    expect(extraUpdate.fields._?.length).toBeGreaterThan(0);
  });

  it('enforces comment trimming, unicode/length boundaries, types, and strict keys', async () => {
    const exact5000 = 'c'.repeat(5000);
    const exactEmoji = '😀'.repeat(2500);

    expect(expectValid(CommentInputSchema, { body: 'x' })).toEqual({
      body: 'x',
    });
    expect(
      expectValid(CommentInputSchema, { body: `  ${exact5000}  ` }),
    ).toEqual({ body: exact5000 });
    expect(
      expectValid(CommentInputSchema, { body: '  Příliš žluťoučký kůň  ' }),
    ).toEqual({ body: 'Příliš žluťoučký kůň' });
    expect(expectValid(CommentInputSchema, { body: exactEmoji })).toEqual({
      body: exactEmoji,
    });

    for (const badBody of [
      '😀'.repeat(2501),
      'c'.repeat(20_000),
      null,
      123,
      true,
      [],
      {},
    ]) {
      const err = await expectValidationEnvelope(CommentInputSchema, {
        body: badBody,
      });
      expect(err.fields.body?.length).toBeGreaterThan(0);
    }

    const missing = await expectValidationEnvelope(CommentInputSchema, {});
    expect(missing.fields.body?.length).toBeGreaterThan(0);

    const extra = await expectValidationEnvelope(CommentInputSchema, {
      body: 'Looks good',
      extra: true,
    });
    expect(extra.fields._?.length).toBeGreaterThan(0);
  });
});

describe('SearchQuerySchema boundaries and offset coercion', () => {
  it('trims q, enforces 1-200 character limits, and coerces valid query offsets', () => {
    const exact200 = 'q'.repeat(200);

    expect(expectValid(SearchQuerySchema, { q: '  Řešení  ' })).toEqual({
      q: 'Řešení',
      offset: 0,
    });
    expect(
      expectValid(SearchQuerySchema, { q: `  ${exact200}  `, offset: '0' }),
    ).toEqual({
      q: exact200,
      offset: 0,
    });
    expect(
      expectValid(SearchQuerySchema, { q: 'bug', offset: '50' }),
    ).toEqual({
      q: 'bug',
      offset: 50,
    });
    // Coercion via Number('') produces 0 for an empty query parameter.
    expect(expectValid(SearchQuerySchema, { q: 'bug', offset: '' })).toEqual({
      q: 'bug',
      offset: 0,
    });
    expect(
      expectValid(SearchQuerySchema, {
        q: 'bug',
        offset: String(Number.MAX_SAFE_INTEGER),
      }),
    ).toEqual({
      q: 'bug',
      offset: Number.MAX_SAFE_INTEGER,
    });
  });

  it('rejects missing/non-string q and fractional, non-finite, or unsafe offsets', async () => {
    const missingQ = await expectValidationEnvelope(SearchQuerySchema, {});
    expect(missingQ.fields.q?.length).toBeGreaterThan(0);

    const nonStringQ = await expectValidationEnvelope(SearchQuerySchema, {
      q: 123,
    });
    expect(nonStringQ.fields.q?.length).toBeGreaterThan(0);

    for (const badOffset of [
      '1.5',
      '-0.1',
      'Infinity',
      '-Infinity',
      'NaN',
      '12px',
      String(Number.MAX_SAFE_INTEGER + 1),
    ]) {
      const err = await expectValidationEnvelope(SearchQuerySchema, {
        q: 'bug',
        offset: badOffset,
      });
      expect(err.fields.offset?.length).toBeGreaterThan(0);
    }
  });
});

describe('Documented ApiErrorSchema and validationError envelope shape', () => {
  it('collects multiple field errors into a single documented VALIDATION_ERROR envelope', async () => {
    const err = await expectValidationEnvelope(LabelInputSchema, {
      name: '   ',
      color: 'blue',
    });
    expect(Object.keys(err.fields).sort()).toEqual(['color', 'name']);
    expect(err.fields.name.length).toBeGreaterThan(0);
    expect(err.fields.color.length).toBeGreaterThan(0);
  });

  it('accepts documented ApiError payloads with or without fields and rejects malformed shapes', () => {
    expect(
      expectValid(ApiErrorSchema, {
        error: { code: 'NOT_FOUND', message: 'Not found.' },
      }),
    ).toEqual({
      error: { code: 'NOT_FOUND', message: 'Not found.' },
    });

    expect(
      expectValid(ApiErrorSchema, {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid input.',
          fields: { title: ['Title is required.'] },
        },
      }),
    ).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input.',
        fields: { title: ['Title is required.'] },
      },
    });

    for (const malformed of [
      {},
      { error: {} },
      { error: { code: 'VALIDATION_ERROR' } },
      { error: { code: 400, message: 'Bad' } },
      { error: { code: 'VALIDATION_ERROR', message: 'Bad', fields: 'title' } },
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Bad',
          fields: { title: 'Title is required.' },
        },
      },
    ]) {
      expect(ApiErrorSchema.safeParse(malformed).success).toBe(false);
    }
  });
});
