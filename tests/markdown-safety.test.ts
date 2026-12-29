// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CommentInputSchema,
  CreateCardInputSchema,
  UpdateCardInputSchema,
  type BoardDetail,
  type CardDetail,
  type Comment,
  type User,
} from '@tact/shared';
import { BoardTableView } from '../apps/web/src/board/BoardViews';
import { stripMarkdown } from '../apps/web/src/board/description';
import { CardContext, type Store } from '../apps/web/src/card/model';
import { Comments, Description } from '../apps/web/src/card/Sections';

const webSrcRoot = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/src');

const author: User = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'author@example.invalid',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function makeStore(overrides: Partial<CardDetail> = {}): Store {
  const card: CardDetail = {
    id: 'card-1',
    listId: 'list-1',
    title: 'Card title',
    description: '',
    completed: false,
    startDate: null,
    dueDate: null,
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
  const board: BoardDetail = {
    id: 'board-1',
    title: 'Board',
    role: 'owner',
    lists: [
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 1024,
        cards: [card],
      },
    ],
  };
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

function collectWebSources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectWebSources(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

let root: ReturnType<typeof createRoot>;
let markdownReady = false;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function renderDescription(description: string): Promise<HTMLElement> {
  if (!markdownReady) {
    const warmup = makeStore({ description: '**ready**' });
    await act(async () => {
      root.render(h(CardContext.Provider, { value: warmup }, h(Description)));
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      expect(document.querySelector('.markdown strong')?.textContent).toBe('ready');
    });
    markdownReady = true;
  }

  const store = makeStore({ description });
  await act(async () => {
    root.render(h(CardContext.Provider, { value: store }, h(Description)));
  });
  const container = document.querySelector<HTMLElement>('.markdown');
  expect(container).not.toBeNull();
  return container!;
}

describe('Markdown injection safety in card descriptions', () => {
  it('strips raw HTML script, iframe, svg, and style tags', async () => {
    const md = await renderDescription(
      [
        'Intro text',
        '',
        '<script>window.__tactXss = 1</script>',
        '',
        '<iframe src="javascript:alert(1)"></iframe>',
        '',
        '<svg onload="alert(1)"><script>alert(2)</script></svg>',
        '',
        '<style>body { display: none }</style>',
        '',
        'Outro **bold**',
      ].join('\n'),
    );

    expect(md.querySelector('script')).toBeNull();
    expect(md.querySelector('iframe')).toBeNull();
    expect(md.querySelector('svg')).toBeNull();
    expect(md.querySelector('style')).toBeNull();
    expect(md.textContent).not.toContain('__tactXss');
    expect(md.textContent).toContain('Intro text');
    expect(md.querySelector('strong')?.textContent).toBe('bold');
  });

  it('strips raw HTML event-handler attributes and img onerror payloads', async () => {
    const md = await renderDescription(
      [
        'Lead <img src="x" onerror="alert(1)"> and <img src=x onerror=alert(2)> plus <a href="javascript:alert(3)" onclick="alert(4)">raw</a> and <span onmouseover="alert(5)">hover</span>.',
        '',
        '<div onclick="alert(6)" onfocus="alert(7)">hidden block</div>',
      ].join('\n'),
    );

    expect(md.querySelector('img')).toBeNull();
    expect(md.querySelector('a')).toBeNull();
    expect(md.querySelector('span')).toBeNull();
    expect(md.querySelector('div')).toBeNull();

    for (const el of md.querySelectorAll('*')) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
      }
    }

    expect(md.textContent).toContain('Lead');
    expect(md.textContent).toContain('raw');
    expect(md.textContent).toContain('hover');
    expect(md.textContent).not.toContain('onerror');
    expect(md.textContent).not.toContain('onclick');
    expect(md.textContent).not.toContain('hidden block');
  });

  it('neutralizes javascript:, data:, and vbscript: link protocols across inline, obfuscated, autolink, and reference forms', async () => {
    const md = await renderDescription(
      [
        '- [js](javascript:alert(1))',
        '- [js-case](JaVaScRiPt:alert(1))',
        '- [js-entity](&#106;avascript:alert(1))',
        '- [js-tab](java&#x09;script:alert(1))',
        '- [data-b64](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
        '- [data-pct](data:text/html,%3Cscript%3Ealert(1)%3C/script%3E)',
        '- [vbs](vbscript:msgbox(1))',
        '- <javascript:alert(1)>',
        '- [ref-js][evil]',
        '',
        '[evil]: javascript:alert(1)',
      ].join('\n'),
    );

    const links = Array.from(md.querySelectorAll('a'));
    expect(links).toHaveLength(9);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('preserves safe link protocols and applies target=_blank with noopener noreferrer', async () => {
    const md = await renderDescription(
      '[Docs](https://example.com/docs) · [Mail](mailto:user@example.invalid) · [Section](#details)',
    );

    const links = Array.from(md.querySelectorAll('a')).map((a) => ({
      text: a.textContent,
      href: a.getAttribute('href'),
      target: a.getAttribute('target'),
      rel: a.getAttribute('rel'),
    }));

    expect(links).toEqual([
      {
        text: 'Docs',
        href: 'https://example.com/docs',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      {
        text: 'Mail',
        href: 'mailto:user@example.invalid',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      {
        text: 'Section',
        href: '#details',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    ]);
  });

  it('disallows all markdown images regardless of protocol', async () => {
    const md = await renderDescription(
      [
        '![js](javascript:alert(1))',
        '![data](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+)',
        '![vbs](vbscript:msgbox(1))',
        '![remote](https://example.com/pixel.png)',
        '',
        'Visible text',
      ].join('\n'),
    );

    expect(md.querySelectorAll('img')).toHaveLength(0);
    expect(md.textContent).toContain('Visible text');
  });
});

describe('Non-markdown user text surfaces and save-vs-render boundary', () => {
  it('renders card comments and card titles as escaped plain text, not HTML or markdown', () => {
    const payload =
      '<script>alert(1)</script><img src=x onerror=alert(1)> [click](javascript:alert(1)) **bold**';
    const comment: Comment = {
      id: 'comment-1',
      cardId: 'card-1',
      userId: author.id,
      email: author.email,
      body: payload,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const store = makeStore({ title: payload, comments: [comment] });

    act(() => {
      root.render(
        h(
          CardContext.Provider,
          { value: store },
          h(Comments, { hide: () => {} }),
        ),
      );
    });

    const article = document.querySelector('article');
    expect(article).not.toBeNull();
    expect(article!.querySelector('script')).toBeNull();
    expect(article!.querySelector('img')).toBeNull();
    expect(article!.querySelector('a')).toBeNull();
    expect(article!.querySelector('p strong')).toBeNull();
    expect(article!.querySelector('p')?.textContent).toBe(payload);

    act(() => {
      root.render(
        h(BoardTableView, { board: store.board, onOpenCard: () => {} }),
      );
    });

    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('a')).toBeNull();
    expect(document.querySelector('tbody button')?.textContent).toBe(payload);
  });

  it('strips raw HTML tags and dangerous link/image URLs in board card previews', () => {
    expect(stripMarkdown('<script>alert(1)</script>')).toBe('alert(1)');
    expect(stripMarkdown('<img src="x" onerror="alert(1)">')).toBe('');
    expect(stripMarkdown('<div onclick="alert(1)">Safe</div>')).toBe('Safe');
    expect(stripMarkdown('[click](javascript:void0)')).toBe('click');
    expect(stripMarkdown('[click](data:text/html,hi)')).toBe('click');
    expect(stripMarkdown('[click](vbscript:msgbox)')).toBe('click');
    expect(stripMarkdown('![x](data:image/svg+xml,payload)')).toBe('');
    expect(stripMarkdown('![x](javascript:void0)')).toBe('');
  });

  it('persists raw input verbatim on save and keeps web sources free of raw HTML sinks', () => {
    const raw = '<script>alert(1)</script> [x](javascript:alert(1))';
    expect(
      CreateCardInputSchema.parse({ title: raw, description: raw }),
    ).toEqual({ title: raw, description: raw });
    expect(UpdateCardInputSchema.parse({ description: raw })).toEqual({
      description: raw,
    });
    expect(CommentInputSchema.parse({ body: raw })).toEqual({ body: raw });

    const sectionsSource = readFileSync(
      join(webSrcRoot, 'card', 'Sections.tsx'),
      'utf8',
    );
    expect(sectionsSource).toContain('skipHtml');
    expect(sectionsSource).toContain("disallowedElements={['img']}");
    expect(sectionsSource).toContain('rel="noopener noreferrer"');
    expect(sectionsSource).not.toContain('rehype-raw');
    expect(sectionsSource).not.toContain('rehypePlugins');

    const dangerousSink =
      /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\b|insertAdjacentHTML|document\.write/;
    const sourceFiles = collectWebSources(webSrcRoot);
    expect(sourceFiles.length).toBeGreaterThan(0);
    for (const file of sourceFiles) {
      const contents = readFileSync(file, 'utf8');
      expect(contents, file).not.toMatch(dangerousSink);
    }
  });
});
