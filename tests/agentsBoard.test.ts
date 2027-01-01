// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OverviewSchema, type Overview } from '@tact/shared';
import Agents from '../apps/web/src/Agents';

const at = '2026-03-29T12:00:00Z';

function makeTask(
  id: string,
  title: string,
  status: string,
  minuteOffset: number,
) {
  const ts = new Date(Date.UTC(2026, 2, 1, 0, minuteOffset)).toISOString();
  return {
    id,
    repo: 'team/project',
    title,
    agent: 'codex',
    risk: 'low',
    status,
    updated_at: ts,
    completed_at: status === 'done' ? ts : null,
  };
}

function getColumn(label: string) {
  const section = document.querySelector<HTMLElement>(
    `section[aria-label="${label}"]`,
  );
  if (!section) throw new Error(`Missing column ${label}`);
  return section;
}

function titlesIn(section: HTMLElement) {
  return Array.from(section.querySelectorAll('article h4'), (el) =>
    el.textContent?.trim(),
  );
}

function headerCount(section: HTMLElement) {
  const badge = section.querySelector('h3 + span');
  return badge?.textContent?.trim();
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  vi.unstubAllGlobals();
  client.clear();
  container.remove();
});

async function mountAgents(data: Overview) {
  client.setQueryData(['agents'], data);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, null, createElement(Agents)),
      ),
    );
  });
}

it('expands shipped tasks in batches, collapses back to recent 20, and keeps counts accurate', async () => {
  const shipped = Array.from({ length: 45 }, (_, i) =>
    makeTask(`s-${i + 1}`, `Ship #${i + 1}`, 'done', i),
  );
  const data = OverviewSchema.parse({
    generated_at: at,
    runners: [],
    tasks: shipped,
  });

  await mountAgents(data);

  const col = getColumn('Shipped');
  expect(headerCount(col)).toBe('45');
  expect(titlesIn(col)).toHaveLength(20);
  expect(titlesIn(col)[0]).toBe('Ship #45');
  expect(titlesIn(col)[19]).toBe('Ship #26');
  expect(col.textContent).toContain('Showing 20 of 45');
  expect(
    col.querySelector('button[aria-label^="Collapse Shipped"]'),
  ).toBeNull();

  const more1 = col.querySelector<HTMLButtonElement>(
    'button[aria-label="Show 20 more in Shipped"]',
  );
  expect(more1).not.toBeNull();

  await act(async () => {
    more1!.click();
  });

  expect(headerCount(col)).toBe('45');
  expect(titlesIn(col)).toHaveLength(40);
  expect(titlesIn(col)[0]).toBe('Ship #45');
  expect(titlesIn(col)[39]).toBe('Ship #6');
  expect(col.textContent).toContain('Showing 40 of 45');
  expect(
    col.querySelector('button[aria-label="Show 5 more in Shipped"]'),
  ).not.toBeNull();
  expect(
    col.querySelector('button[aria-label="Collapse Shipped to 20 tasks"]'),
  ).not.toBeNull();

  const more2 = col.querySelector<HTMLButtonElement>(
    'button[aria-label="Show 5 more in Shipped"]',
  );
  await act(async () => {
    more2!.click();
  });

  expect(headerCount(col)).toBe('45');
  expect(titlesIn(col)).toHaveLength(45);
  expect(titlesIn(col)[44]).toBe('Ship #1');
  expect(col.textContent).toContain('Showing all 45');
  expect(
    col.querySelector('button[aria-label^="Show "]'),
  ).toBeNull();

  const collapse = col.querySelector<HTMLButtonElement>(
    'button[aria-label="Collapse Shipped to 20 tasks"]',
  );
  expect(collapse).not.toBeNull();
  await act(async () => {
    collapse!.click();
  });

  expect(headerCount(col)).toBe('45');
  expect(titlesIn(col)).toHaveLength(20);
  expect(titlesIn(col)[0]).toBe('Ship #45');
  expect(titlesIn(col)[19]).toBe('Ship #26');
  expect(col.textContent).toContain('Showing 20 of 45');
  expect(
    col.querySelector('button[aria-label^="Collapse Shipped"]'),
  ).toBeNull();
});

it('limits other long columns independently without reordering active queues', async () => {
  const todo = Array.from({ length: 24 }, (_, i) =>
    makeTask(`t-${i + 1}`, `Todo #${i + 1}`, 'approved', i),
  );
  const ready = Array.from({ length: 22 }, (_, i) =>
    makeTask(`r-${i + 1}`, `Ready #${i + 1}`, 'queued', i),
  );
  const shipped = Array.from({ length: 25 }, (_, i) =>
    makeTask(`s-${i + 1}`, `Ship #${i + 1}`, 'done', i),
  );
  const working = [makeTask('w-1', 'Work #1', 'running', 1)];

  await mountAgents(
    OverviewSchema.parse({
      generated_at: at,
      runners: [],
      tasks: [...todo, ...ready, ...shipped, ...working],
    }),
  );

  const todoCol = getColumn('Todo');
  const readyCol = getColumn('Ready-Approve');
  const workingCol = getColumn('Working');
  const shippedCol = getColumn('Shipped');

  expect(headerCount(todoCol)).toBe('24');
  expect(titlesIn(todoCol)).toHaveLength(20);
  expect(titlesIn(todoCol)[0]).toBe('Todo #1');
  expect(titlesIn(todoCol)[19]).toBe('Todo #20');

  expect(headerCount(readyCol)).toBe('22');
  expect(titlesIn(readyCol)).toHaveLength(20);
  expect(titlesIn(readyCol)[0]).toBe('Ready #1');

  expect(headerCount(workingCol)).toBe('1');
  expect(workingCol.querySelector('button[aria-label^="Show "]')).toBeNull();

  expect(headerCount(shippedCol)).toBe('25');
  expect(titlesIn(shippedCol)).toHaveLength(20);
  expect(titlesIn(shippedCol)[0]).toBe('Ship #25');

  await act(async () => {
    todoCol
      .querySelector<HTMLButtonElement>('button[aria-label="Show 4 more in Todo"]')!
      .click();
  });

  expect(titlesIn(todoCol)).toHaveLength(24);
  expect(titlesIn(todoCol)[23]).toBe('Todo #24');
  expect(titlesIn(shippedCol)).toHaveLength(20);
  expect(titlesIn(readyCol)).toHaveLength(20);

  await act(async () => {
    todoCol
      .querySelector<HTMLButtonElement>('button[aria-label="Collapse Todo to 20 tasks"]')!
      .click();
  });

  expect(titlesIn(todoCol)).toHaveLength(20);
  expect(headerCount(todoCol)).toBe('24');
});

it('keeps counts and controls consistent across live query updates', async () => {
  const initialShipped = Array.from({ length: 45 }, (_, i) =>
    makeTask(`s-${i + 1}`, `Ship #${i + 1}`, 'done', i),
  );
  const nextShipped = [
    ...initialShipped,
    makeTask('s-46', 'Ship #46', 'done', 46),
  ];
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ generated_at: at, runners: [], tasks: nextShipped }),
    )
    .mockResolvedValueOnce(
      Response.json({
        generated_at: at,
        runners: [],
        tasks: initialShipped.slice(0, 10),
      }),
    );
  vi.stubGlobal('fetch', fetchMock);

  await mountAgents(
    OverviewSchema.parse({
      generated_at: at,
      runners: [],
      tasks: initialShipped,
    }),
  );

  const col = getColumn('Shipped');
  await act(async () => {
    col
      .querySelector<HTMLButtonElement>('button[aria-label="Show 20 more in Shipped"]')!
      .click();
  });
  expect(titlesIn(col)).toHaveLength(40);

  const refresh = Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Refresh'),
  );
  expect(refresh).toBeDefined();

  // Live refresh adds one newer shipped task; expansion stays at 40 and count updates to 46.
  await act(async () => {
    refresh!.click();
    await vi.waitFor(() => {
      expect(headerCount(col)).toBe('46');
    });
  });

  expect(titlesIn(col)).toHaveLength(40);
  expect(titlesIn(col)[0]).toBe('Ship #46');
  expect(col.textContent).toContain('Showing 40 of 46');

  // If the column later shrinks to <= 20 tasks, pagination controls disappear cleanly.
  await act(async () => {
    refresh!.click();
    await vi.waitFor(() => {
      expect(headerCount(col)).toBe('10');
    });
  });

  expect(titlesIn(col)).toHaveLength(10);
  expect(col.querySelector('button[aria-label^="Show "]')).toBeNull();
  expect(col.querySelector('button[aria-label^="Collapse "]')).toBeNull();
});
