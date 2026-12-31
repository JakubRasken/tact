import { describe, expect, it } from 'vitest';
import { cardPreview, cardTitle, stripMarkdown } from '../apps/web/src/board/description';

describe('stripMarkdown', () => {
  it('returns an empty string for empty, whitespace-only, or markup-only inputs', () => {
    expect(stripMarkdown('')).toBe('');
    expect(stripMarkdown('   \t\n\r\n  ')).toBe('');
    expect(
      stripMarkdown(
        '# \n> \n- \n**__~~**\n![img](https://example.com/a.png)\n```\ncode\n```\n<hr>',
      ),
    ).toBe('');
  });

  it('preserves plain text and single elements while normalizing whitespace', () => {
    expect(stripMarkdown('x')).toBe('x');
    expect(stripMarkdown('Ship the v2.1 release tomorrow.')).toBe(
      'Ship the v2.1 release tomorrow.',
    );
    expect(
      stripMarkdown('  First line\n\n\tSecond   line\r\nThird line  '),
    ).toBe('First line Second line Third line');
  });

  it('strips ATX headings from H1 through H6 and respects heading boundaries', () => {
    expect(stripMarkdown('# Heading 1')).toBe('Heading 1');
    expect(stripMarkdown('## Heading 2')).toBe('Heading 2');
    expect(stripMarkdown('### Heading 3')).toBe('Heading 3');
    expect(stripMarkdown('#### Heading 4')).toBe('Heading 4');
    expect(stripMarkdown('##### Heading 5')).toBe('Heading 5');
    expect(stripMarkdown('###### Heading 6')).toBe('Heading 6');
    expect(stripMarkdown('# Title\nBody\n## Details\nMore')).toBe(
      'Title Body Details More',
    );

    // Boundary cases: 7 hashes, missing space after #, and mid-line #.
    expect(stripMarkdown('####### Too many hashes')).toBe(
      '####### Too many hashes',
    );
    expect(stripMarkdown('#hashtag')).toBe('#hashtag');
    expect(stripMarkdown('Fix issue #42 and #99')).toBe(
      'Fix issue #42 and #99',
    );
  });

  it('strips single-level blockquotes at line starts', () => {
    expect(stripMarkdown('> Quoted line')).toBe('Quoted line');
    expect(stripMarkdown('>Tight quote')).toBe('Tight quote');
    expect(stripMarkdown('> First\n> Second')).toBe('First Second');
    expect(stripMarkdown('Use a > b comparison')).toBe('Use a > b comparison');

    // Current behaviour: only a single leading '>' at column 0 is stripped.
    expect(stripMarkdown('>> Nested')).toBe('> Nested');
    expect(stripMarkdown('  > Indented')).toBe('> Indented');
  });

  it('strips unordered and ordered list markers while preserving item order and duplicates', () => {
    expect(stripMarkdown('- First\n* Second\n+ Third')).toBe(
      'First Second Third',
    );
    expect(stripMarkdown('  - Indented\n\t* Tabbed\n    + Deep')).toBe(
      'Indented Tabbed Deep',
    );
    expect(stripMarkdown('0. Zero\n1. First\n2. Second\n12. Twelfth')).toBe(
      'Zero First Second Twelfth',
    );
    expect(stripMarkdown('- Repeat\n- Middle\n- Repeat')).toBe(
      'Repeat Middle Repeat',
    );
    expect(stripMarkdown('- [x] Done\n- [ ] Pending')).toBe(
      '[x] Done [ ] Pending',
    );

    // Boundary cases: markers without trailing space or mid-line punctuation.
    expect(stripMarkdown('-compact')).toBe('-compact');
    expect(stripMarkdown('+compact')).toBe('+compact');
    expect(stripMarkdown('1.compact')).toBe('1.compact');
    expect(stripMarkdown('Release v2.0 - hotfix + patch')).toBe(
      'Release v2.0 - hotfix + patch',
    );
  });

  it('strips emphasis and strikethrough markers', () => {
    expect(stripMarkdown('**bold** and *italic*')).toBe('bold and italic');
    expect(stripMarkdown('__bold__ and _italic_')).toBe('bold and italic');
    expect(stripMarkdown('~~deprecated~~ and ***both***')).toBe(
      'deprecated and both',
    );

    // Current behaviour: emphasis stripping removes all '*', '_', and '~' globally,
    // including underscores inside snake_case identifiers.
    expect(stripMarkdown('Update user_id and max_retries')).toBe(
      'Update userid and maxretries',
    );
  });

  it('unwraps link labels and removes images before links', () => {
    expect(stripMarkdown('[Tact](https://tact.example)')).toBe('Tact');
    expect(
      stripMarkdown('See [the docs](https://tact.example/docs) for details.'),
    ).toBe('See the docs for details.');
    expect(
      stripMarkdown(
        '[Alpha](https://a.test) then [Beta](https://b.test) then [Alpha](https://c.test)',
      ),
    ).toBe('Alpha then Beta then Alpha');
    expect(stripMarkdown('Before [](https://a.test) after')).toBe(
      'Before after',
    );
    expect(stripMarkdown('[Label]()')).toBe('Label');
    expect(stripMarkdown('Check [**important**](https://a.test)')).toBe(
      'Check important',
    );

    // Images must be stripped before links so alt text does not leak as '!alt'.
    expect(
      stripMarkdown('![Architecture diagram](https://tact.example/arch.png)'),
    ).toBe('');
    expect(stripMarkdown('![](https://tact.example/pic.png)')).toBe('');
    expect(stripMarkdown('Before ![alt](img.png) after')).toBe('Before after');
    expect(
      stripMarkdown(
        '![Icon](icon.png) [Open PR](https://github.com/org/repo/pull/1)',
      ),
    ).toBe('Open PR');
    expect(stripMarkdown('One ![a](1.png) two ![b](2.png) three')).toBe(
      'One two three',
    );
  });

  it('removes fenced code blocks before unwrapping inline code', () => {
    expect(stripMarkdown('```ts\nconst x = 1;\n```')).toBe('');
    expect(stripMarkdown('Before\n```js\nconsole.log("hi");\n```\nAfter')).toBe(
      'Before After',
    );
    // Non-greedy matching must preserve prose between multiple fenced blocks.
    expect(stripMarkdown('First\n```\na\n```\nMiddle\n```\nb\n```\nLast')).toBe(
      'First Middle Last',
    );
    expect(stripMarkdown('Start `````` end')).toBe('Start end');
    // Fenced blocks are stripped before inline code so nested backticks do not leak.
    expect(stripMarkdown('Intro\n```bash\necho `secret`\n```\nOutro')).toBe(
      'Intro Outro',
    );

    expect(stripMarkdown('Run `npm test` before merging')).toBe(
      'Run npm test before merging',
    );
    expect(stripMarkdown('Compare `alpha` and `beta` outputs')).toBe(
      'Compare alpha and beta outputs',
    );
    expect(stripMarkdown('Empty `` here')).toBe('Empty here');
    expect(stripMarkdown('A lone ` backtick')).toBe('A lone ` backtick');

    // Current behaviour: emphasis stripping runs after inline-code unwrapping,
    // so underscores/asterisks inside inline code are also removed.
    expect(stripMarkdown('Call `get_item` now')).toBe('Call getitem now');

    // Current behaviour: an unclosed fenced block (e.g., from 500-char card slicing)
    // falls through to the inline-code regex, collapsing the first two backticks.
    expect(stripMarkdown('Intro\n```ts\nconst x = 1')).toBe(
      'Intro `ts const x = 1',
    );
  });

  it('strips inline HTML tags while keeping adjacent text separated', () => {
    expect(stripMarkdown('Hello <strong>bold</strong> world')).toBe(
      'Hello bold world',
    );
    expect(stripMarkdown('Line one<br/>Line two')).toBe('Line one Line two');
    expect(stripMarkdown('<a href="https://example.com">Click</a>')).toBe(
      'Click',
    );
    expect(stripMarkdown('Keep <> intact')).toBe('Keep <> intact');

    // Current behaviour: text between '<' and '>' matches the HTML tag pattern.
    expect(stripMarkdown('if a < b && c > d')).toBe('if a d');
  });

  it('produces a stable single-line preview for mixed markdown card descriptions', () => {
    const md = [
      '# Release Checklist',
      '',
      '> Ship after **QA** signs off.',
      '',
      '- Verify [staging](https://staging.example.com)',
      '- Run `npm test`',
      '![screenshot](https://example.com/shot.png)',
      '```sh',
      'npm run deploy',
      '```',
      '1. Tag <em>v1.2</em>',
      '2. Announce ~~beta~~ launch',
    ].join('\n');

    expect(stripMarkdown(md)).toBe(
      'Release Checklist Ship after QA signs off. Verify staging Run npm test Tag v1.2 Announce beta launch',
    );

    // Matches BoardCanvas.tsx card preview usage: stripMarkdown(card.description.slice(0, 500)).
    const longDescription = `## Summary\n\n${'word '.repeat(120)}TAIL_MARKER`;
    const preview = stripMarkdown(longDescription.slice(0, 500));
    expect(preview.startsWith('Summary word ')).toBe(true);
    expect(preview).not.toContain('TAIL_MARKER');
    expect(preview).toBe(preview.trim());
    expect(/\s{2,}|\n/.test(preview)).toBe(false);
  });
});

it('keeps content visible on cards with blank titles or Markdown-only previews', () => {
  expect(cardTitle({ title: ' ', description: '  **Restore queue**' })).toBe('Restore queue');
  expect(cardTitle({ title: '', description: '' })).toBe('Untitled card');
  expect(cardPreview(' '.repeat(510) + 'Next steps')).toBe('Next steps');
  expect(cardPreview('```ts\nrun()\n```')).toContain('run()');
});
