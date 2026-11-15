/**
 * `sakuban theme`: how a theme gets into Sakuban from outside it. An agent in another program
 * (Claude Code, Codex, a chat harness) runs this for the author; so can the author.
 *
 *   sakuban theme guide                          how to write a theme
 *   sakuban theme show                           the theme chosen here and the themes available
 *   sakuban theme check <file.json>              whether a file would be accepted, with its contrast figures
 *   sakuban theme set <id | file.json> [--id x]  use a theme; a file is published first
 *   sakuban theme clear                          forget the choice made here
 *
 * It works on the author's Sakuban folder directly, whether or not Sakuban is running. The agents
 * Sakuban itself starts are there to build what the specification says, not to restyle the
 * application, so the commands that change anything refuse to run inside a run.
 *
 * Whoever runs it may act on what it prints without reading closely, so it is strict about what
 * it is asked: an option it does not know, or an argument too many, is an error before anything
 * is written, never something to ignore.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BUILT_IN_THEME_IDS,
  CONTRAST_MINIMUMS,
  MARK_MINIMUM,
  PAGE_SURFACES,
  SELECTION_MINIMUM,
  STATUS_COLORS,
  STATUS_ROLES,
  SYSTEM_THEME,
  THEME_NAME_MAX_LENGTH,
  THEME_ROLES,
  THEME_ROLE_NOTES,
  THEME_TEMPLATES,
  checkThemeFile,
  isPublishableThemeId,
  plainText,
  serializeThemeFile,
  type ContrastFinding,
  type ThemeCheck,
} from '../src/core/theme.ts';
import {
  MAX_THEME_FILE_BYTES,
  ThemeError,
  clearThemeSelection,
  publishTheme,
  readPublishedThemes,
  readSmallFile,
  readThemeSelection,
  sakubanHome,
  selectTheme,
  themesDir,
} from './themes.ts';

export interface ThemeCommandIo {
  env: NodeJS.ProcessEnv;
  cwd: string;
  out(text: string): void;
  err(text: string): void;
}

const UNDO = `To undo: sakuban theme set ${SYSTEM_THEME}`;
const WHEN = 'Sakuban takes it up the next time its window is opened or brought to the front.';
const USAGE = [
  'sakuban theme guide                          how to write a theme',
  'sakuban theme show                           the theme chosen here and the themes available',
  'sakuban theme check <file.json>              whether a file would be accepted, with its contrast figures',
  'sakuban theme set <id | file.json> [--id x]  use a theme; a file is published first',
  'sakuban theme clear                          forget the choice made here',
];

/** Everything an agent needs to write a theme, since it cannot see the result. */
export function themeGuide(home: string): string {
  const roles = THEME_ROLES.map((role) => `  ${role.padEnd(13)} ${THEME_ROLE_NOTES[role]}`);
  const status = (appearance: 'light' | 'dark') => STATUS_ROLES.map((role) => `${role} ${STATUS_COLORS[appearance][role]}`).join(', ');
  const { body, link, other, faint } = CONTRAST_MINIMUMS;
  return [
    'Sakuban themes',
    '',
    'A theme is a JSON file with a name, an appearance and one hex colour for each role.',
    'Change Sakuban\'s look only when the person you are working for asks for it.',
    '',
    'Steps',
    '  1. Copy one of the two complete themes below into a file, for example nightfall.json.',
    '  2. Change the colours. Keep the appearance that matches: "light" for light surfaces, "dark" for dark ones.',
    '  3. sakuban theme check nightfall.json     says whether it is accepted and prints its contrast figures',
    '  4. sakuban theme set nightfall.json       publishes it as "nightfall" and chooses it',
    `  ${WHEN}`,
    '  You cannot see the result: go by the contrast figures, then ask how it looks.',
    `  ${UNDO}`,
    '',
    'Roles (every one is required)',
    ...roles,
    '',
    'Limits',
    '  - Colours are "#rgb" or "#rrggbb". Nothing else is accepted: no names, rgb(), variables or transparency.',
    '  - A theme carries colours only. It cannot add CSS, fonts, shadows or images.',
    `  - "name" is at most ${THEME_NAME_MAX_LENGTH} characters. The id is the filename: lower-case letters, digits and hyphens.`,
    '  - Text must stay readable. A theme is refused when any of these is below its minimum contrast:',
    `      on ${PAGE_SURFACES.join(', ')}:`,
    `        ink ${body.plain}:1, accent-ink ${link.plain}:1, ink-2 ${other.plain}:1, ink-3 ${faint.plain}:1, accent ${MARK_MINIMUM}:1`,
    '      on chrome:',
    `        chrome-ink ${body.plain}:1, chrome-ink-2 ${other.plain}:1, chrome-ink-3 ${faint.plain}:1, ink-3 ${faint.plain}:1, accent ${MARK_MINIMUM}:1`,
    '      on the surfaces Sakuban blends from those (diff highlights, the selection, hover, the cards of the Columns view):',
    `        ink and chrome-ink ${body.blended}:1, everything else ${faint.blended}:1, and ${SELECTION_MINIMUM}:1 for text while the reader has it selected`,
    '    So keep the surfaces close to each other and every text colour well away from all of them.',
    '  - The colours for succeeded, warning, failed and information are not part of a theme, so that',
    `    they always mean the same thing. They are held to ${other.plain}:1 on every named surface and ${other.blended}:1 on every blended one:`,
    `      light: ${status('light')}`,
    `      dark:  ${status('dark')}`,
    '  - "appearance" has to be the true one: "light" when the page is lighter than its text.',
    '  - A reader can swap the accent for emerald, violet or amber. Those are held to the same minimums on your surfaces.',
    '  - The text on a primary button is chosen for you: white or black, whichever reads better on the accent.',
    '',
    'A complete light theme',
    serializeThemeFile(THEME_TEMPLATES.light).trimEnd(),
    '',
    'A complete dark theme',
    serializeThemeFile(THEME_TEMPLATES.dark).trimEnd(),
    '',
    `Published themes are kept in ${themesDir(home)}`,
    `Built-in themes: ${[SYSTEM_THEME, ...BUILT_IN_THEME_IDS].join(', ')} (sakuban theme set <name>)`,
    '',
  ].join('\n');
}

const ratio = (value: number): string => (Math.floor(value * 100) / 100).toFixed(2);
const closeness = (finding: ContrastFinding): number => finding.ratio / finding.min;
const cell = (finding: ContrastFinding | undefined): string => (finding ? `${ratio(finding.ratio)}${finding.verdict === 'refused' ? '!' : ' '}` : '').padStart(9);

/** The figures an agent goes by: a table for the named surfaces, and the worst of the blended ones. */
function contrastReport(findings: ContrastFinding[]): string[] {
  const plain = findings.filter((finding) => !finding.blended);
  const surfaces: readonly string[] = PAGE_SURFACES;
  const rows = [...new Set(plain.filter((finding) => surfaces.includes(finding.on)).map((finding) => finding.text))];
  const width = Math.max(...rows.map((text) => text.length)) + 1;
  const lines = [
    'Contrast on the surfaces the theme names (minimum in brackets, ! marks a figure below it):',
    `  ${''.padEnd(width + 7)}${surfaces.map((surface) => surface.padStart(9)).join('')}`,
    ...rows.map((text) => {
      const across = surfaces.map((surface) => plain.find((finding) => finding.text === text && finding.on === surface));
      return `  ${text.padEnd(width)}${`[${across.find(Boolean)?.min}]`.padEnd(7)}${across.map(cell).join('')}`;
    }),
  ];
  const elsewhere = plain.filter((finding) => !surfaces.includes(finding.on));
  for (const on of [...new Set(elsewhere.map((finding) => finding.on))]) {
    const items = elsewhere.filter((finding) => finding.on === on).map((finding) => `${finding.text} ${ratio(finding.ratio)}${finding.verdict === 'refused' ? '!' : ''} [${finding.min}]`);
    lines.push(`  on ${on}: ${items.join(', ')}`);
  }

  const blended = findings.filter((finding) => finding.blended);
  const failed = blended.filter((finding) => finding.verdict === 'refused').sort((a, b) => closeness(a) - closeness(b));
  lines.push('Contrast on the surfaces Sakuban blends from those (diff highlights, the selection, hover, Columns cards):');
  if (failed.length === 0) {
    const tightest = [...blended].sort((a, b) => closeness(a) - closeness(b))[0];
    lines.push(`  all ${blended.length} pairings meet their minimum. Closest: ${tightest.text} on ${tightest.on}, ${ratio(tightest.ratio)} [${tightest.min}]`);
  } else {
    lines.push(`  ${failed.length} of ${blended.length} pairings are below their minimum. The worst:`);
    for (const finding of failed.slice(0, 8)) lines.push(`    ${finding.text} on ${finding.on}: ${ratio(finding.ratio)}! [${finding.min}]`);
  }
  return lines;
}

function contrastSummary(findings: ContrastFinding[]): string {
  const tightest = [...findings].sort((a, b) => closeness(a) - closeness(b))[0];
  return `All ${findings.length} pairings of text and surface meet their minimum contrast. Closest to its minimum: ${tightest.text} on ${tightest.on}, ${ratio(tightest.ratio)}:1 (minimum ${tightest.min}:1).`;
}

/** Reads and checks a theme file someone named on the command line. */
function checkFile(path: string): ThemeCheck {
  const text = readSmallFile(path, MAX_THEME_FILE_BYTES);
  if (text === null) throw new ThemeError(`${path} is not a readable text file of at most ${MAX_THEME_FILE_BYTES} bytes.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's own message quotes the text around the mistake, and this may not be a theme file.
    throw new ThemeError(`${path} is not valid JSON.`);
  }
  return checkThemeFile(parsed);
}

interface Asked {
  command: string | null;
  /** The one thing a command is about: a file or an id. */
  target: string | null;
  id: string | null;
}

/** What was asked, or an error. Nothing is guessed and nothing is skipped over. */
function parse(args: string[]): Asked {
  const [command, ...rest] = args;
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') return { command: null, target: null, id: null };
  if (!['guide', 'show', 'check', 'set', 'clear'].includes(command)) {
    throw new ThemeError(`There is no "sakuban theme ${command}". Try: guide, show, check, set, clear.`);
  }
  const targets: string[] = [];
  let id: string | null = null;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (arg === '--id') {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('-')) throw new ThemeError('--id needs a value: the id to publish the file under. Nothing was changed.');
      if (id !== null) throw new ThemeError('--id was given twice. Nothing was changed.');
      id = value;
      index++;
    } else if (arg.startsWith('-')) {
      throw new ThemeError(`"${arg}" is not an option of sakuban theme. Nothing was changed.`);
    } else {
      targets.push(arg);
    }
  }
  const wants = command === 'check' || command === 'set' ? 1 : 0;
  if (targets.length > wants) {
    throw new ThemeError(`sakuban theme ${command} takes ${wants === 0 ? 'no argument' : 'one argument'} and was given ${targets.length}. Nothing was changed.`);
  }
  if (targets.length < wants) {
    throw new ThemeError(command === 'check' ? 'Name the file to check: sakuban theme check <file.json>' : 'Name a theme or a theme file: sakuban theme set <id | file.json>');
  }
  const target = targets[0] ?? null;
  if (id !== null && !(command === 'set' && target !== null && target.toLowerCase().endsWith('.json'))) {
    throw new ThemeError('--id names the theme a file is published as. It has no meaning without a file to set. Nothing was changed.');
  }
  return { command, target, id };
}

export function runThemeCommand(args: string[], io: ThemeCommandIo): number {
  const home = sakubanHome(io.env);
  // Names of files and arguments are not ours: nothing printed may carry a control sequence to a terminal.
  const out = (text: string) => io.out(plainText(text));
  const err = (text: string) => io.err(plainText(text));

  const refuse = (path: string, check: ThemeCheck): number => {
    err(`${path} is not accepted:`);
    for (const error of check.errors) err(`  - ${error}`);
    if (check.contrast.length > 0) for (const line of contrastReport(check.contrast)) err(line);
    err('Run `sakuban theme guide` for the format.');
    return 1;
  };

  try {
    const { command, target, id: idOption } = parse(args);

    if (command === null) {
      out(`${USAGE.join('\n')}\n`);
      return 0;
    }

    if (command === 'guide') {
      out(themeGuide(home));
      return 0;
    }

    if (command === 'show') {
      const selection = readThemeSelection(home);
      const folder = readPublishedThemes(home);
      const lines = [
        `Chosen here: ${selection ? selection.theme : 'nothing (each window keeps its own choice)'}`,
        `Built-in:    ${[SYSTEM_THEME, ...BUILT_IN_THEME_IDS].join(', ')}`,
        `Published in ${themesDir(home)}:`,
        ...(folder.themes.length > 0 ? folder.themes.map((theme) => `  ${theme.id.padEnd(24)} ${theme.appearance.padEnd(6)} ${theme.name}`) : ['  none']),
      ];
      if (folder.refused.length > 0) {
        lines.push('Not usable:');
        for (const refused of folder.refused) lines.push(`  ${refused.file}`, ...refused.errors.map((error) => `    - ${error}`));
      }
      lines.push('A window shows the theme chosen here once; a choice made in its Appearance menu afterwards stands.', '');
      out(lines.join('\n'));
      return 0;
    }

    if (command === 'check') {
      const path = resolve(io.cwd, target!);
      const check = checkFile(path);
      if (!check.theme) return refuse(path, check);
      out([`${path} is accepted as "${check.theme.name}" (${check.theme.appearance}).`, ...contrastReport(check.contrast), ...check.warnings.map((warning) => `Note: ${warning}`), ''].join('\n'));
      return 0;
    }

    // Everything from here on changes something.
    if (io.env.SAKUBAN_RUN_ID) {
      throw new ThemeError('This is a Sakuban run. Runs build what the specification says; they do not change how Sakuban looks.');
    }

    if (command === 'clear') {
      const had = clearThemeSelection(home);
      out(had ? 'Cleared. Windows keep the theme they are showing.\n' : 'No theme was chosen here.\n');
      return 0;
    }

    // command === 'set'
    const lines: string[] = [];
    let id = target!;
    if (id.toLowerCase().endsWith('.json')) {
      const path = resolve(io.cwd, id);
      const check = checkFile(path);
      if (!check.theme) return refuse(path, check);
      id = idOption ?? (id.split(/[\\/]/).pop() ?? '').slice(0, -'.json'.length).toLowerCase();
      if (!isPublishableThemeId(id)) {
        throw new ThemeError(`"${id}" cannot be a theme id. Rename the file or pass --id with lower-case letters, digits and hyphens, and not the name of a built-in theme.`);
      }
      const written = publishTheme(home, id, check.theme);
      lines.push(`Published "${check.theme.name}" as ${id} (${written}).`, contrastSummary(check.contrast));
      for (const warning of check.warnings) lines.push(`Note: ${warning}`);
    }
    selectTheme(home, id);
    lines.push(`Chose ${id}. ${WHEN}`);
    if (id !== SYSTEM_THEME) lines.push(UNDO);
    out(`${lines.join('\n')}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ThemeError) {
      err(`sakuban: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runThemeCommand(process.argv.slice(2), {
      env: process.env,
      cwd: process.cwd(),
      out: (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
      err: (text) => process.stderr.write(`${text}\n`),
    });
  } catch (error) {
    console.error(`sakuban: ${plainText(error instanceof Error ? error.message : String(error))}`);
    process.exitCode = 1;
  }
}
