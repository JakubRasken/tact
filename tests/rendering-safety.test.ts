// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OverviewSchema,
  type Attachment,
  type Board,
  type BoardDetail,
  type CardDetail,
  type ChecklistGroup,
  type ChecklistItem,
  type Comment,
  type Label,
  type User,
} from '@tact/shared';
import { safeName } from '../apps/api/src/routes/attachments';
import Agents from '../apps/web/src/Agents';
import BoardCanvas from '../apps/web/src/board/BoardCanvas';
import { BoardCalendarView, BoardTableView } from '../apps/web/src/board/BoardViews';
import { Chip } from '../apps/web/src/card/Badges';
import CardDialog from '../apps/web/src/card/CardDialog';
import { CardContext, localDay, type Store } from '../apps/web/src/card/model';
import { Checklists, Comments, Description, Files } from '../apps/web/src/card/Sections';
import { ArchiveDrawer, ArchivedBoardsModal } from '../apps/web/src/components/ArchiveDrawer';
import { Editor } from '../apps/web/src/components/Editor';
import { Search } from '../apps/web/src/components/Search';
import { Sidebar } from '../apps/web/src/components/Sidebar';

const webSrcRoot = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/src');

const HOSTILE_HTML =
  '"><script>window.__tactXss=1</script><img src=x onerror="alert(1)"><svg/onload=alert(2)>';
const HOSTILE_ATTR = '" onmouseover="alert(1)" autofocus onfocus="alert(2)';
const HOSTILE_CSS_URL = 'url("https://attacker.example/exfil.png")';
const HOSTILE_CSS_BREAKOUT = 'red; background-image: url("https://attacker.example/exfil.png")';

const CZECH_TEXT =
  'Příliš žluťoučký kůň úpěl ďábelské ódy — Řešení & plán "Q1" \'27';
const CZECH_WITH_ANGLES = 'Úkol <č. 42> & "ověření" pro Žluťoučký tým';

const author: User = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'jakub@example.invalid',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function assertInertDom(container: HTMLElement) {
  expect(container.querySelector('script')).toBeNull();
  expect(container.querySelector('iframe')).toBeNull();
  expect(container.querySelector('object')).toBeNull();
  expect(container.querySelector('embed')).toBeNull();
  for (const el of container.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      expect(name.startsWith('on'), `event handler attribute ${attr.name} on <${el.tagName}>`).toBe(false);
    }
    const href = el.getAttribute('href');
    if (href !== null) {
      expect(href.trim().toLowerCase()).not.toMatch(/^(javascript|data|vbscript|file|blob):/);
    }
    const src = el.getAttribute('src');
    if (src !== null) {
      expect(src.trim().toLowerCase()).not.toMatch(/^(javascript|data|vbscript|file|blob):/);
    }
    const style = el.getAttribute('style') ?? '';
    expect(style.toLowerCase()).not.toContain('url(');
    expect(style.toLowerCase()).not.toContain('attacker.example');
  }
}

function assertNotDoubleEscaped(text: string | null | undefined) {
  expect(text ?? '').not.toMatch(/&(?:amp|lt|gt|quot|#39|#x27);/);
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}

function makeCardDetail(overrides: Partial<CardDetail> = {}): CardDetail {
  return {
    id: 'card-1',
    listId: 'list-1',
    title: 'Card title',
    description: '',
    completed: false,
    startDate: null,
    dueDate: localDay(),
    assigneeId: null,
    assigneeIds: [],
    coverColor: null,
    coverAttachmentId: null,
    position: 1024,
    labels: [],
    availableLabels: [],
    members: [{ id: author.id, email: author.email }],
    checklists: [],
    checklist: [],
    comments: [],
    attachments: [],
    ...overrides,
  };
}

function makeBoard(overrides: Partial<BoardDetail> = {}, cardOverrides: Partial<CardDetail> = {}): BoardDetail {
  const card = makeCardDetail(cardOverrides);
  return {
    id: 'board-1',
    title: 'Board title',
    description: '',
    role: 'owner',
    lists: [
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'List title',
        position: 1024,
        cards: [card],
      },
    ],
    ...overrides,
  };
}

function makeStore(cardOverrides: Partial<CardDetail> = {}, boardOverrides: Partial<BoardDetail> = {}): Store {
  const card = makeCardDetail(cardOverrides);
  const board = makeBoard(boardOverrides, cardOverrides);
  return {
    card,
    board,
    boardId: board.id,
    user: author,
    pending: false,
    write: async () => true,
    patch: async () => true,
    open: () => {},
    dismiss: () => {},
    attach: () => {},
    notify: () => {},
    confirm: () => {},
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let markdownReady = false;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { escape: (id: string) => id });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderMarkdownDescription(description: string): Promise<HTMLElement> {
  if (!markdownReady) {
    const warmup = makeStore({ description: '**ready**' });
    await act(async () => {
      root.render(h(CardContext.Provider, { value: warmup }, h(Description)));
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(container.querySelector('.markdown strong')?.textContent).toBe('ready');
    });
    markdownReady = true;
  }

  const store = makeStore({ description });
  await act(async () => {
    root.render(h(CardContext.Provider, { value: store }, h(Description)));
  });
  const md = container.querySelector<HTMLElement>('.markdown');
  expect(md).not.toBeNull();
  return md!;
}

describe('CSS color style sink hardening', () => {
  it('blocks CSS url() and property-breakout payloads in label.color and card.coverColor while preserving valid hex colors', async () => {
    const hostileLabel: Label = {
      id: 'lbl-hostile',
      boardId: 'board-1',
      name: HOSTILE_ATTR,
      color: HOSTILE_CSS_URL,
    };
    const validLabel: Label = {
      id: 'lbl-valid',
      boardId: 'board-1',
      name: CZECH_TEXT,
      color: '#4bce97',
    };

    act(() => {
      root.render(h('div', null, h(Chip, { label: hostileLabel }), h(Chip, { label: validLabel })));
    });

    assertInertDom(container);
    const chips = container.querySelectorAll<HTMLElement>('span');
    expect(chips).toHaveLength(2);
    expect(chips[0].style.backgroundImage).toBe('');
    expect(chips[0].style.backgroundColor).toBe('');
    expect(chips[0].textContent).toBe(HOSTILE_ATTR);
    expect(chips[0].getAttribute('title')).toBe(HOSTILE_ATTR);
    expect(chips[1].style.backgroundColor).toBe('rgb(75, 206, 151)');
    expect(chips[1].textContent).toBe(CZECH_TEXT);
    assertNotDoubleEscaped(chips[1].textContent);

    // BoardCanvas, BoardTableView, BoardCalendarView, and CardDialog coverColor
    const boardWithHostileCover = makeBoard(
      { title: HOSTILE_HTML },
      {
        title: HOSTILE_HTML,
        description: HOSTILE_HTML,
        coverColor: HOSTILE_CSS_BREAKOUT,
        badges: {
          labels: [hostileLabel],
          assigneeEmail: null,
          assignees: [],
          total: 0,
          done: 0,
          comments: 0,
          attachments: 0,
        },
      },
    );

    const queryClient = makeQueryClient();
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: queryClient },
          h(BoardCanvas, {
            board: boardWithHostileCover,
            onOpenCard: () => {},
            onError: () => {},
            onEdit: () => {},
          }),
        ),
      );
    });
    assertInertDom(container);
    expect(container.querySelectorAll('img')).toHaveLength(0);

    act(() => {
      root.render(
        h(BoardTableView, {
          board: boardWithHostileCover,
          onOpenCard: () => {},
        }),
      );
    });
    assertInertDom(container);

    act(() => {
      root.render(
        h(BoardCalendarView, {
          board: boardWithHostileCover,
          onOpenCard: () => {},
        }),
      );
    });
    assertInertDom(container);

    const cardDetail = makeCardDetail({
      title: HOSTILE_HTML,
      coverColor: HOSTILE_CSS_URL,
      labels: [hostileLabel],
      availableLabels: [hostileLabel],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(cardDetail)));
    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(CardDialog, {
            board: boardWithHostileCover,
            card: cardDetail,
            user: author,
            close: () => {},
          }),
        ),
      );
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container.querySelector('dialog h2')?.textContent).toBe(HOSTILE_HTML);
    });
    assertInertDom(container);
  });
});

describe('Markdown and link URL rendering safety', () => {
  it('neutralizes obfuscated dangerous URL protocols and attribute-breakout link titles', async () => {
    const md = await renderMarkdownDescription(
      [
        '- [hex-js](&#x6a;avascript:alert(1))',
        '- [colon-entity](javascript&colon;alert(1))',
        '- [nl-js](java&#x0a;script:alert(1))',
        '- [cr-js](java&#x0d;script:alert(1))',
        '- [ctrl-js](&#x01;javascript:alert(1))',
        '- [space-js](&#x20;javascript:alert(1))',
        '- [comment-js](javascript://%0aalert(1))',
        '- [file](file:///etc/passwd)',
        '- [blob](blob:https://example.com/uuid)',
        '- [svg-data](data:image/svg+xml,%3Csvg%20onload=alert(1)%3E)',
        '- [svg-data-raw](data:image/svg+xml,<svg onload=alert(1)>)',
        '- [attr-breakout](https://example.com/safe "x\\" onmouseover=\\"alert(1)")',
      ].join('\n'),
    );

    assertInertDom(container);
    expect(md.querySelector('svg')).toBeNull();
    const links = Array.from(md.querySelectorAll('a'));
    expect(links).toHaveLength(11);
    for (const link of links.slice(0, 10)) {
      expect(link.getAttribute('href')).toBe('');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
    const safeLink = links[10];
    expect(safeLink.getAttribute('href')).toBe('https://example.com/safe');
    expect(safeLink.getAttribute('onmouseover')).toBeNull();
    expect(safeLink.getAttribute('title')).toBeNull();
  });

  it('renders normal Czech text with diacritics and punctuation cleanly without double-escaping', async () => {
    const md = await renderMarkdownDescription(
      [
        `## ${CZECH_TEXT}`,
        '',
        `Odkaz na [dokumentaci & poznámky](https://example.com/cz) a kód \`${CZECH_WITH_ANGLES}\`.`,
      ].join('\n'),
    );

    assertInertDom(container);
    expect(md.querySelector('h2')?.textContent).toBe(CZECH_TEXT);
    assertNotDoubleEscaped(md.querySelector('h2')?.textContent);
    expect(md.querySelector('a')?.textContent).toBe('dokumentaci & poznámky');
    expect(md.querySelector('a')?.getAttribute('href')).toBe('https://example.com/cz');
    expect(md.querySelector('code')?.textContent).toBe(CZECH_WITH_ANGLES);
    assertNotDoubleEscaped(md.textContent);
  });
});

describe('All user-controlled text and URL surfaces', () => {
  it('renders hostile payloads inert across checklists, attachments, comments, sidebar, editor, search, and archive views', async () => {
    const group: ChecklistGroup = {
      id: 'grp-1',
      cardId: 'card-1',
      title: HOSTILE_HTML,
      position: 1,
    };
    const item: ChecklistItem = {
      id: 'chk-1',
      cardId: 'card-1',
      checklistId: 'grp-1',
      title: HOSTILE_ATTR,
      completed: false,
      position: 1,
    };
    const attachment: Attachment = {
      id: 'att-1',
      cardId: 'card-1',
      userId: author.id,
      filename: `${HOSTILE_HTML}.pdf`,
      size: 2048,
      createdAt: '2026-01-01T00:00:00.000Z',
      contentType: 'application/pdf',
    };
    const imageAttachment: Attachment = {
      id: 'att-2',
      cardId: 'card-1',
      userId: author.id,
      filename: `${HOSTILE_ATTR}.png`,
      size: 4096,
      createdAt: '2026-01-01T00:00:00.000Z',
      contentType: 'image/png',
    };
    const comment: Comment = {
      id: 'com-1',
      cardId: 'card-1',
      userId: author.id,
      email: author.email,
      body: `${HOSTILE_HTML} ${HOSTILE_ATTR} [x](javascript:alert(1))`,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const store = makeStore({
      checklists: [group],
      checklist: [item],
      attachments: [attachment, imageAttachment],
      comments: [comment],
    });

    act(() => {
      root.render(
        h(
          CardContext.Provider,
          { value: store },
          h('div', null, h(Checklists), h(Files), h(Comments, { hide: () => {} })),
        ),
      );
    });

    assertInertDom(container);
    expect(container.textContent).toContain(HOSTILE_HTML);
    expect(container.textContent).toContain(HOSTILE_ATTR);
    const downloadLinks = container.querySelectorAll<HTMLAnchorElement>('a[download]');
    expect(downloadLinks).toHaveLength(2);
    expect(downloadLinks[0].getAttribute('href')).toBe('/api/attachments/att-1/download');
    expect(downloadLinks[0].getAttribute('download')).toBe(`${HOSTILE_HTML}.pdf`);
    expect(downloadLinks[1].getAttribute('href')).toBe('/api/attachments/att-2/download');
    expect(downloadLinks[1].getAttribute('download')).toBe(`${HOSTILE_ATTR}.png`);
    const previewImgs = container.querySelectorAll<HTMLImageElement>('img');
    expect(previewImgs).toHaveLength(1);
    expect(previewImgs[0].getAttribute('src')).toBe('/api/attachments/att-2/preview');

    // Sidebar with hostile board names
    const hostileBoards: Board[] = [
      { id: 'b-1', title: HOSTILE_HTML, role: 'owner', starred: true },
      { id: 'b-2', title: HOSTILE_ATTR, role: 'member' },
    ];
    act(() => {
      root.render(
        h(
          MemoryRouter,
          { initialEntries: ['/boards/b-1'] },
          h(Sidebar, {
            boards: hostileBoards,
            activeBoardId: 'b-1',
            email: author.email,
            drawerOpen: false,
            onCloseDrawer: () => {},
            onOpenSearch: () => {},
            onCreateBoard: () => {},
          }),
        ),
      );
    });
    assertInertDom(container);
    expect(container.textContent).toContain(HOSTILE_HTML);
    expect(container.textContent).toContain(HOSTILE_ATTR);

    // Editor archive confirmation for hostile board title
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(Editor, {
            edit: { kind: 'board', item: hostileBoards[0], archive: true },
            boardId: 'b-1',
            close: () => {},
            go: () => {},
          }),
        ),
      );
    });
    assertInertDom(container);
    expect(container.querySelector('.archive-title')?.textContent).toBe(HOSTILE_HTML);

    // ArchiveDrawer & ArchivedBoardsModal with hostile board/list/card titles
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/boards/b-1/archived') {
          return Response.json({
            lists: [{ id: 'l-1', boardId: 'b-1', title: HOSTILE_ATTR, position: 1024 }],
            cards: [
              {
                ...makeCardDetail({ id: 'c-arch', title: HOSTILE_HTML }),
                listTitle: HOSTILE_ATTR,
              },
            ],
          });
        }
        if (url === '/api/boards?archived=true') {
          return Response.json([{ id: 'b-arch', title: HOSTILE_HTML, role: 'owner' }]);
        }
        if (url.startsWith('/api/search?')) {
          return Response.json({
            results: [
              {
                id: 'c-1',
                title: HOSTILE_HTML,
                boardId: 'b-1',
                boardTitle: HOSTILE_ATTR,
                listTitle: HOSTILE_HTML,
              },
            ],
            nextOffset: null,
          });
        }
        throw new Error(`Unexpected fetch ${url}`);
      }),
    );

    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(ArchiveDrawer, { boardId: 'b-1', close: () => {} }),
        ),
      );
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain(HOSTILE_HTML);
    });
    assertInertDom(container);

    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(ArchivedBoardsModal, { close: () => {}, exportBoard: () => {} }),
        ),
      );
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain(HOSTILE_HTML);
    });
    assertInertDom(container);

    // Search results with hostile card/board/list titles
    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(MemoryRouter, null, h(Search, { close: () => {} })),
        ),
      );
    });
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        searchInput!,
        'test',
      );
      searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await vi.waitFor(() => {
      expect(container.querySelector('a strong')?.textContent).toBe(HOSTILE_HTML);
    });
    assertInertDom(container);
  });

  it('rejects javascript:, data:, and http: pr_url values on Agents while allowing https: URLs and Czech text', async () => {
    const at = '2026-03-29T12:00:00Z';
    const data = OverviewSchema.parse({
      generated_at: at,
      runners: [],
      tasks: [
        {
          id: 't-js',
          repo: HOSTILE_HTML,
          title: HOSTILE_ATTR,
          description: HOSTILE_HTML,
          agent: 'codex',
          risk: 'low',
          status: 'done',
          updated_at: at,
          completed_at: at,
          pr_url: 'javascript:alert(1)',
        },
        {
          id: 't-data',
          repo: 'team/tact',
          title: 'Data URI PR',
          agent: 'codex',
          risk: 'low',
          status: 'done',
          updated_at: at,
          completed_at: at,
          pr_url: 'data:text/html,<script>alert(1)</script>',
        },
        {
          id: 't-http',
          repo: 'team/tact',
          title: 'Insecure HTTP PR',
          agent: 'codex',
          risk: 'low',
          status: 'done',
          updated_at: at,
          completed_at: at,
          pr_url: 'http://example.com/pr/1',
        },
        {
          id: 't-cz',
          repo: 'team/tact',
          title: CZECH_TEXT,
          description: CZECH_WITH_ANGLES,
          agent: 'codex',
          risk: 'low',
          status: 'done',
          updated_at: at,
          completed_at: at,
          pr_url: 'https://github.com/org/repo/pull/123',
        },
      ],
    });

    const queryClient = makeQueryClient();
    queryClient.setQueryData(['agents'], data);
    await act(async () => {
      root.render(
        h(
          QueryClientProvider,
          { client: queryClient },
          h(MemoryRouter, null, h(Agents)),
        ),
      );
    });

    assertInertDom(container);
    const prLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>('article a'));
    expect(prLinks).toHaveLength(1);
    expect(prLinks[0].getAttribute('href')).toBe('https://github.com/org/repo/pull/123');
    expect(prLinks[0].getAttribute('target')).toBe('_blank');
    expect(prLinks[0].getAttribute('rel')).toContain('noreferrer');
    expect(container.textContent).toContain(CZECH_TEXT);
    expect(container.textContent).toContain(CZECH_WITH_ANGLES);
    assertNotDoubleEscaped(container.textContent);
  });

  it('preserves Czech diacritics and punctuation verbatim without double-escaping across board, card, checklist, attachment, and comment surfaces', () => {
    const czechLabel: Label = {
      id: 'lbl-cz',
      boardId: 'board-cz',
      name: 'Řešení & prioritní úkol',
      color: '#579dff',
    };
    const czechCard = makeCardDetail({
      id: 'card-cz',
      listId: 'list-cz',
      title: CZECH_WITH_ANGLES,
      description: CZECH_TEXT,
      dueDate: localDay(),
      coverColor: '#355e4b',
      labels: [czechLabel],
      availableLabels: [czechLabel],
      badges: {
        labels: [czechLabel],
        assigneeEmail: author.email,
        assignees: [{ id: author.id, email: author.email }],
        total: 1,
        done: 0,
        comments: 1,
        attachments: 1,
      },
      checklists: [
        { id: 'grp-cz', cardId: 'card-cz', title: 'Kontrolní seznam — fáze 1', position: 1 },
      ],
      checklist: [
        {
          id: 'item-cz',
          cardId: 'card-cz',
          checklistId: 'grp-cz',
          title: CZECH_WITH_ANGLES,
          completed: false,
          position: 1,
        },
      ],
      comments: [
        {
          id: 'com-cz',
          cardId: 'card-cz',
          userId: author.id,
          email: author.email,
          body: `${CZECH_TEXT}\n${CZECH_WITH_ANGLES}`,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      attachments: [
        {
          id: 'att-cz',
          cardId: 'card-cz',
          userId: author.id,
          filename: safeName('Příliš žluťoučký kůň & zpráva.pdf'),
          size: 1024,
          createdAt: '2026-01-01T00:00:00.000Z',
          contentType: 'application/pdf',
        },
      ],
    });
    const czechBoard: BoardDetail = {
      id: 'board-cz',
      title: CZECH_TEXT,
      description: CZECH_WITH_ANGLES,
      role: 'owner',
      lists: [
        {
          id: 'list-cz',
          boardId: 'board-cz',
          title: 'Rozpracováno — běžný týden',
          position: 1024,
          cards: [czechCard],
        },
      ],
    };

    // BoardCanvas
    act(() => {
      root.render(
        h(
          QueryClientProvider,
          { client: makeQueryClient() },
          h(BoardCanvas, {
            board: czechBoard,
            onOpenCard: () => {},
            onError: () => {},
            onEdit: () => {},
          }),
        ),
      );
    });
    expect(container.textContent).toContain('Rozpracováno — běžný týden');
    expect(container.textContent).toContain(CZECH_WITH_ANGLES);
    expect(container.textContent).toContain('Řešení & prioritní úkol');
    assertNotDoubleEscaped(container.textContent);

    // Table & Calendar views
    act(() => {
      root.render(h(BoardTableView, { board: czechBoard, onOpenCard: () => {} }));
    });
    expect(container.textContent).toContain(CZECH_WITH_ANGLES);
    expect(container.textContent).toContain('Rozpracováno — běžný týden');
    assertNotDoubleEscaped(container.textContent);

    act(() => {
      root.render(h(BoardCalendarView, { board: czechBoard, onOpenCard: () => {} }));
    });
    expect(container.textContent).toContain(CZECH_WITH_ANGLES);
    assertNotDoubleEscaped(container.textContent);

    // Checklists, Files, Comments
    const store = makeStore(czechCard, czechBoard);
    act(() => {
      root.render(
        h(
          CardContext.Provider,
          { value: store },
          h('div', null, h(Checklists), h(Files), h(Comments, { hide: () => {} })),
        ),
      );
    });
    expect(container.textContent).toContain('Kontrolní seznam — fáze 1');
    expect(container.textContent).toContain(CZECH_WITH_ANGLES);
    expect(container.textContent).toContain('Příliš žluťoučký kůň & zpráva.pdf');
    expect(container.textContent).toContain(CZECH_TEXT);
    assertNotDoubleEscaped(container.textContent);

    // Server-side safeName preserves Czech diacritics while neutralizing HTML/header characters
    expect(safeName('Příliš žluťoučký kůň.pdf')).toBe('Příliš žluťoučký kůň.pdf');
    expect(safeName('../"><script>alert(1)</script>.txt')).not.toMatch(/[<>:"/\\|?*]/);
  });

  it('keeps web sources free of raw HTML/eval sinks and CSS background shorthand on dynamic colors', () => {
    function collectSources(dir: string): string[] {
      const files: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...collectSources(fullPath));
        } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
          files.push(fullPath);
        }
      }
      return files;
    }

    const rawSink =
      /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\b|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\s*\(/;
    const dynamicBackgroundShorthand =
      /style=\{\{\s*background:\s*(?:label\.color|card\.coverColor)\b/;

    const files = collectSources(webSrcRoot);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const contents = readFileSync(file, 'utf8');
      expect(contents, file).not.toMatch(rawSink);
      expect(contents, file).not.toMatch(dynamicBackgroundShorthand);
    }
  });
});
