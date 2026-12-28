import { calendarCards } from '../apps/web/src/board/selectors';
import { cardDateLabel, initialDates, localDay, subscribeLocalDay } from '../apps/web/src/card/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateCardInputSchema } from '@tact/shared';
import type { BoardDetail, Card, Label } from '@tact/shared';
import {
  activeFilterCount,
  emptyFilter,
  filterBoard,
  matchesFilter,
  type BoardFilter,
} from '../apps/web/src/board/filters';

function withFilter(overrides: Partial<BoardFilter>): BoardFilter {
  return { ...emptyFilter, ...overrides };
}

function makeLabel(id: string, name = id): Label {
  return { id, boardId: 'board-1', name, color: '#579dff' };
}

function makeBadges(labels: Label[]): NonNullable<Card['badges']> {
  return {
    labels,
    assigneeEmail: null,
    total: 0,
    done: 0,
    comments: 0,
    attachments: 0,
  };
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    listId: 'list-1',
    title: 'Default title',
    description: '',
    completed: false,
    dueDate: null,
    assigneeId: null,
    position: 1024,
    ...overrides,
  };
}

function makeBoard(lists: BoardDetail['lists']): BoardDetail {
  return {
    id: 'board-1',
    title: 'Product Board',
    role: 'owner',
    lists,
  };
}

describe('activeFilterCount', () => {
  it('returns 0 for emptyFilter and whitespace-only keywords', () => {
    expect(activeFilterCount(emptyFilter)).toBe(0);
    expect(activeFilterCount(withFilter({ keyword: '   \t\n ' }))).toBe(0);
  });

  it('counts each active filter facet including individual labels and members', () => {
    expect(activeFilterCount(withFilter({ keyword: 'bug' }))).toBe(1);
    expect(
      activeFilterCount(
        withFilter({ labelIds: ['l1', 'l2'], noLabels: true }),
      ),
    ).toBe(3);
    expect(
      activeFilterCount(
        withFilter({ memberIds: ['u1', 'u2'], unassigned: true }),
      ),
    ).toBe(3);
    expect(activeFilterCount(withFilter({ due: 'overdue' }))).toBe(1);
    expect(
      activeFilterCount({
        keyword: '  launch  ',
        labelIds: ['l1', 'l2'],
        noLabels: true,
        memberIds: ['u1', 'u2'],
        unassigned: true,
        due: 'dueSoon',
      }),
    ).toBe(8);
  });
});

describe('matchesFilter - keyword, labels, and members', () => {
  it('matches cards with empty fields when filter is empty or keyword is whitespace-only', () => {
    const bareCard = makeCard({
      title: '',
      description: '',
      dueDate: null,
      assigneeId: null,
      assigneeIds: undefined,
      badges: undefined,
    });

    expect(matchesFilter(bareCard, emptyFilter)).toBe(true);
    expect(matchesFilter(bareCard, withFilter({ keyword: '   ' }))).toBe(true);
  });

  it('combines literal Czech keyword matching with the selected label', () => {
    const card = makeCard({
      title: 'ŘEŠENÍ [.*]+?',
      badges: makeBadges([makeLabel('bug')]),
    });
    const filter = withFilter({ keyword: ' řešení [.*]+? ', labelIds: ['bug'] });
    expect(matchesFilter(card, filter)).toBe(true);
    expect(matchesFilter(card, { ...filter, labelIds: ['other'] })).toBe(false);
    expect(matchesFilter(card, { ...filter, keyword: 'reseni' })).toBe(false);
  });

  it('matches trimmed keywords case-insensitively in title or description', () => {
    const titleCard = makeCard({ title: 'Launch Checklist', description: '' });
    const descCard = makeCard({
      title: 'Planning',
      description: 'Draft Q4 ROADMAP milestones',
    });
    const emptyTextCard = makeCard({ title: '', description: '' });

    expect(matchesFilter(titleCard, withFilter({ keyword: '  launch  ' }))).toBe(
      true,
    );
    expect(matchesFilter(descCard, withFilter({ keyword: 'roadmap' }))).toBe(
      true,
    );
    expect(matchesFilter(titleCard, withFilter({ keyword: 'billing' }))).toBe(
      false,
    );
    expect(
      matchesFilter(emptyTextCard, withFilter({ keyword: 'launch' })),
    ).toBe(false);
  });

  it('filters by labelIds and treats missing badges or empty label lists as unlabeled', () => {
    const noBadges = makeCard({ badges: undefined });
    const emptyLabels = makeCard({ badges: makeBadges([]) });
    const labeled = makeCard({ badges: makeBadges([makeLabel('l1')]) });

    const onlyUnlabeled = withFilter({ noLabels: true });
    expect(matchesFilter(noBadges, onlyUnlabeled)).toBe(true);
    expect(matchesFilter(emptyLabels, onlyUnlabeled)).toBe(true);
    expect(matchesFilter(labeled, onlyUnlabeled)).toBe(false);

    const byLabel = withFilter({ labelIds: ['l2', 'l1'] });
    expect(matchesFilter(labeled, byLabel)).toBe(true);
    expect(matchesFilter(noBadges, byLabel)).toBe(false);
    expect(matchesFilter(emptyLabels, byLabel)).toBe(false);
    expect(matchesFilter(labeled, withFilter({ labelIds: ['l2'] }))).toBe(
      false,
    );
  });

  it('uses OR semantics when combining noLabels with labelIds', () => {
    const unlabeled = makeCard({ badges: undefined });
    const matchingLabel = makeCard({ badges: makeBadges([makeLabel('l1')]) });
    const otherLabel = makeCard({ badges: makeBadges([makeLabel('l2')]) });
    const filter = withFilter({ noLabels: true, labelIds: ['l1'] });

    expect(matchesFilter(unlabeled, filter)).toBe(true);
    expect(matchesFilter(matchingLabel, filter)).toBe(true);
    expect(matchesFilter(otherLabel, filter)).toBe(false);
  });

  it('filters by assigneeIds and falls back to legacy assigneeId when assigneeIds is omitted', () => {
    const multiAssigned = makeCard({
      assigneeId: 'u1',
      assigneeIds: ['u1', 'u2'],
    });
    const legacyAssigned = makeCard({
      assigneeId: 'u1',
      assigneeIds: undefined,
    });
    const unassignedDefault = makeCard({
      assigneeId: null,
      assigneeIds: undefined,
    });
    const unassignedEmptyList = makeCard({
      assigneeId: null,
      assigneeIds: [],
    });

    expect(
      matchesFilter(multiAssigned, withFilter({ memberIds: ['u2'] })),
    ).toBe(true);
    expect(
      matchesFilter(multiAssigned, withFilter({ memberIds: ['u3'] })),
    ).toBe(false);
    expect(
      matchesFilter(multiAssigned, withFilter({ unassigned: true })),
    ).toBe(false);

    expect(
      matchesFilter(legacyAssigned, withFilter({ memberIds: ['u1'] })),
    ).toBe(true);
    expect(
      matchesFilter(legacyAssigned, withFilter({ unassigned: true })),
    ).toBe(false);

    expect(
      matchesFilter(unassignedDefault, withFilter({ unassigned: true })),
    ).toBe(true);
    expect(
      matchesFilter(unassignedEmptyList, withFilter({ unassigned: true })),
    ).toBe(true);
    expect(
      matchesFilter(unassignedDefault, withFilter({ memberIds: ['u1'] })),
    ).toBe(false);
  });

  it('uses OR semantics when combining unassigned with memberIds', () => {
    const unassigned = makeCard({ assigneeId: null, assigneeIds: [] });
    const assignedU1 = makeCard({ assigneeId: 'u1', assigneeIds: ['u1'] });
    const assignedU2 = makeCard({ assigneeId: 'u2', assigneeIds: ['u2'] });
    const filter = withFilter({ unassigned: true, memberIds: ['u1'] });

    expect(matchesFilter(unassigned, filter)).toBe(true);
    expect(matchesFilter(assignedU1, filter)).toBe(true);
    expect(matchesFilter(assignedU2, filter)).toBe(false);
  });

  it('requires every active filter group to match (AND across groups)', () => {
    const card = makeCard({
      title: 'Fix login flow',
      badges: makeBadges([makeLabel('l1')]),
      assigneeId: 'u1',
      assigneeIds: ['u1'],
      dueDate: null,
    });

    expect(
      matchesFilter(card, {
        keyword: 'login',
        labelIds: ['l1'],
        noLabels: false,
        memberIds: ['u1'],
        unassigned: false,
        due: 'noDate',
      }),
    ).toBe(true);

    expect(
      matchesFilter(card, {
        keyword: 'signup',
        labelIds: ['l1'],
        noLabels: false,
        memberIds: ['u1'],
        unassigned: false,
        due: 'noDate',
      }),
    ).toBe(false);

    expect(
      matchesFilter(card, {
        keyword: 'login',
        labelIds: ['l2'],
        noLabels: false,
        memberIds: ['u1'],
        unassigned: false,
        due: 'noDate',
      }),
    ).toBe(false);

    expect(
      matchesFilter(card, {
        keyword: 'login',
        labelIds: ['l1'],
        noLabels: false,
        memberIds: ['u2'],
        unassigned: false,
        due: 'noDate',
      }),
    ).toBe(false);

    expect(
      matchesFilter(card, {
        keyword: 'login',
        labelIds: ['l1'],
        noLabels: false,
        memberIds: ['u1'],
        unassigned: false,
        due: 'completed',
      }),
    ).toBe(false);
  });
});

describe('matchesFilter - due date filters', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [2, 29, '2026-03-29', '2026-04-05'],
    [9, 25, '2026-10-25', '2026-11-01'],
  ] as const)('refreshes at both midnights around month index %i day %i', (month, day, dueDate, weekOut) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, month, day - 1, 23, 59, 59, 999));
    const refresh = vi.fn(() => localDay());
    const unsubscribe = subscribeLocalDay(refresh);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveLastReturnedWith(dueDate);
    const card = makeCard({ dueDate });
    const overdue = withFilter({ due: 'overdue' });
    expect(matchesFilter(card, overdue)).toBe(false);
    const soon = withFilter({ due: 'dueSoon' });
    const limitCard = makeCard({ dueDate: weekOut });
    expect(matchesFilter(limitCard, soon)).toBe(true);
    // A pass started yesterday must still use yesterday's seven-day cutoff.
    const yesterday = localDay(new Date(2026, month, day - 1));
    expect(matchesFilter(limitCard, soon, yesterday)).toBe(false);

    const next = new Date(2026, month, day + 1);
    vi.advanceTimersByTime(next.getTime() - Date.now() - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(matchesFilter(card, overdue)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveLastReturnedWith(localDay(next));
    expect(matchesFilter(card, overdue)).toBe(true);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('matches completed cards regardless of dueDate', () => {
    const filter = withFilter({ due: 'completed' });

    expect(
      matchesFilter(makeCard({ completed: true, dueDate: null }), filter),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ completed: true, dueDate: '2026-01-01' }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(makeCard({ completed: false, dueDate: null }), filter),
    ).toBe(false);
    expect(
      matchesFilter(
        makeCard({ completed: false, dueDate: '2026-12-28' }),
        filter,
      ),
    ).toBe(false);
  });

  it('matches noDate only when dueDate is null', () => {
    const filter = withFilter({ due: 'noDate' });

    expect(
      matchesFilter(makeCard({ dueDate: null, completed: false }), filter),
    ).toBe(true);
    expect(
      matchesFilter(makeCard({ dueDate: null, completed: true }), filter),
    ).toBe(true);
    expect(matchesFilter(makeCard({ dueDate: '2026-12-28' }), filter)).toBe(
      false,
    );
  });

  it('matches overdue strictly before today and excludes completed or undated cards', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 28, 12, 0, 0));
    const filter = withFilter({ due: 'overdue' });

    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-27', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-28', completed: false }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-29', completed: false }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-20', completed: true }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(makeCard({ dueDate: null, completed: false }), filter),
    ).toBe(false);
  });

  it('matches dueSoon inclusively from today through 7 days out across a year rollover', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 28, 12, 0, 0));
    const filter = withFilter({ due: 'dueSoon' });

    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-27', completed: false }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-28', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2027-01-01', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2027-01-04', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2027-01-05', completed: false }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2026-12-28', completed: true }),
        filter,
      ),
    ).toBe(false);
    expect(
      matchesFilter(makeCard({ dueDate: null, completed: false }), filter),
    ).toBe(false);
  });

  it('handles leap-year February rollover in dueSoon', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2028, 1, 25, 12, 0, 0));
    const filter = withFilter({ due: 'dueSoon' });

    expect(
      matchesFilter(
        makeCard({ dueDate: '2028-02-29', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2028-03-03', completed: false }),
        filter,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        makeCard({ dueDate: '2028-03-04', completed: false }),
        filter,
      ),
    ).toBe(false);
  });
});

describe('filterBoard', () => {
  it('returns the original board reference when no filters are active', () => {
    const board = makeBoard([
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        cards: [makeCard({ id: 'c1', title: 'Alpha' })],
      },
    ]);

    expect(filterBoard(board, emptyFilter)).toBe(board);
    expect(filterBoard(board, withFilter({ keyword: '   ' }))).toBe(board);
  });

  it('filters cards per list while preserving empty lists and leaving the input unmutated', () => {
    const matchCard = makeCard({ id: 'c1', listId: 'list-1', title: 'Keep me' });
    const dropCard = makeCard({ id: 'c2', listId: 'list-1', title: 'Hide me' });
    const otherDrop = makeCard({ id: 'c3', listId: 'list-2', title: 'Other' });
    const board = makeBoard([
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        cards: [matchCard, dropCard],
      },
      {
        id: 'list-2',
        boardId: 'board-1',
        title: 'Done',
        position: 2048,
        cards: [otherDrop],
      },
    ]);

    const filtered = filterBoard(board, withFilter({ keyword: 'keep' }));

    expect(filtered).not.toBe(board);
    expect(filtered.lists.map((l) => l.id)).toEqual(['list-1', 'list-2']);
    expect(filtered.lists[0].cards.map((c) => c.id)).toEqual(['c1']);
    expect(filtered.lists[1].cards).toEqual([]);
    expect(board.lists[0].cards.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(board.lists[1].cards.map((c) => c.id)).toEqual(['c3']);
  });

  it('handles a board with no lists or already-empty lists', () => {
    const noLists = makeBoard([]);
    expect(filterBoard(noLists, withFilter({ due: 'overdue' }))).toEqual({
      ...noLists,
      lists: [],
    });

    const emptyListBoard = makeBoard([
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Backlog',
        position: 1024,
        cards: [],
      },
    ]);
    const filtered = filterBoard(
      emptyListBoard,
      withFilter({ keyword: 'anything' }),
    );
    expect(filtered.lists).toHaveLength(1);
    expect(filtered.lists[0].cards).toEqual([]);
  });
});

describe('date picker defaults', () => {
  it('keeps start-only cards undated on the due side and opens the start month', () => {
    const startDate = '2026-03-29';
    const draft = initialDates({ startDate, dueDate: null }, '2026-04-04');
    expect(draft.startDate).toBe(startDate);
    expect(draft.dueDate).toBe('');
    expect(localDay(draft.month)).toBe(startDate);
  });

  it('defaults undated cards to today and prefers an existing due date', () => {
    const today = '2026-10-25';
    expect(initialDates({ dueDate: null }, today).dueDate).toBe(today);
    const draft = initialDates({ startDate: today, dueDate: '2026-11-02' }, today);
    expect(localDay(draft.month)).toBe('2026-11-02');
  });
});

describe('Prague board rollover', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('labels start-only cards and ranges using the local year at Prague midnight', () => {
    vi.stubEnv('TZ', 'Europe/Prague');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
    const startDate = '2026-12-31';
    const dueDate = '2027-01-01';
    expect(cardDateLabel({ startDate, dueDate: null })).toBe('Starts Dec 31, 2026');
    expect(cardDateLabel({ startDate, dueDate })).toBe('Dec 31, 2026 – Jan 1');
    expect(cardDateLabel({ dueDate })).toBe('Jan 1');
    expect(cardDateLabel({ dueDate: null })).toBeNull();
  });

  it('accepts leap dates and rejects invalid dates and datetime inputs', () => {
    vi.stubEnv('TZ', 'Europe/Prague');
    for (const key of ['startDate', 'dueDate']) {
      const accepts = (value: string) => UpdateCardInputSchema.safeParse({ [key]: value }).success;
      expect(accepts('2028-02-29')).toBe(true);
      expect(accepts('2026-02-29')).toBe(false);
      expect(accepts('2026-03-29T02:30')).toBe(false);
      expect(accepts('2026-10-25T02:30:00+02:00')).toBe(false);
    }
  });

  it.each([
    ['2026-12-30T23:00:00Z', '2026-12-31', '2027-01-01', 24],
    ['2026-03-28T23:00:00Z', '2026-03-29', '2026-03-30', 23],
    ['2026-10-24T22:00:00Z', '2026-10-25', '2026-10-26', 25],
  ] as const)('updates overdue cards after %s at the next local midnight', (utc, dueDate, tomorrow, hours) => {
    vi.stubEnv('TZ', 'Europe/Prague');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(utc));
    expect(localDay()).toBe(dueDate);
    const card = makeCard({ dueDate });
    expect(matchesFilter(card, withFilter({ due: 'overdue' }))).toBe(false);
    expect(matchesFilter(card, withFilter({ due: 'dueSoon' }))).toBe(true);
    const board = makeBoard([{
      id: 'list-1', boardId: 'board-1', title: 'Todo', position: 1024, cards: [card],
    }]);
    const filter = withFilter({ due: 'overdue' });
    const refresh = vi.fn(() => filterBoard(board, filter, localDay()));
    const unsubscribe = subscribeLocalDay(refresh);
    vi.advanceTimersByTime(hours * 3600000 - 1);
    expect(refresh).not.toHaveBeenCalled();
    expect(filterBoard(board, filter).lists[0].cards).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(localDay()).toBe(tomorrow);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(calendarCards(refresh.mock.results[0].value).byDate.get(dueDate)).toEqual([card]);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });
});
