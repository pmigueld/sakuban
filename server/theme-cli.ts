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
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BUILT_IN_THEME_IDS,
  CONTRAST_RULES,
  STATUS_COLORS,
  STATUS_ROLES,
  SYSTEM_THEME,
  THEME_NAME_MAX_LENGTH,
  THEME_ROLES,
  THEME_ROLE_NOTES,
  THEME_TEMPLATES,
  checkThemeFile,
  isPublishableThemeId,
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

/** Everything an agent needs to write a theme, since it cannot see the result. */
export function themeGuide(home: string): string {
  const roles = THEME_ROLES.map((role) => `  ${role.padEnd(13)} ${THEME_ROLE_NOTES[role]}`);
  const status = (appearance: 'light' | 'dark') => STATUS_ROLES.map((role) => `${role} ${STATUS_COLORS[appearance][role]}`).join(', ');
  const statusRule = CONTRAST_RULES.find((rule) => rule.text === STATUS_ROLES[0])!;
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
    '  - Text must stay readable. A theme is refused when a pairing falls below its minimum contrast:',
    ...CONTRAST_RULES.filter((rule) => !(STATUS_ROLES as readonly string[]).includes(rule.text)).map(
      (rule) => `      ${rule.text.padEnd(13)} ${`${rule.min}:1`.padEnd(6)} on ${rule.on.join(', ')}`
    ),
    '  - The colours for succeeded, warning, failed and information are not part of a theme, so that',
    `    they always mean the same thing. They must reach ${statusRule.min}:1 on ${statusRule.on.join(', ')}:`,
    `      light: ${status('light')}`,
    `      dark:  ${status('dark')}`,
    '  - "appearance" has to be the true one: "light" when the page is lighter than its text.',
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

const ratio = (value: number): string => `${(Math.floor(value * 100) / 100).toFixed(2)}:1`;

function contrastTable(findings: ContrastFinding[]): string[] {
  return findings.map((finding) => {
    const mark = finding.verdict === 'refused' ? 'REFUSED' : finding.verdict === 'low' ? 'faint' : 'ok';
    return `  ${`${finding.text} on ${finding.on}`.padEnd(24)} ${ratio(finding.ratio).padStart(8)}   minimum ${String(finding.min).padEnd(4)} ${mark}`;
  });
}

function contrastSummary(findings: ContrastFinding[]): string {
  const tightest = [...findings].sort((a, b) => a.ratio / a.min - b.ratio / b.min)[0];
  return `All ${findings.length} pairings of text and surface meet their minimum contrast. Closest to its minimum: ${tightest.text} on ${tightest.on}, ${ratio(tightest.ratio)} (minimum ${tightest.min}:1).`;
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

function refuse(io: ThemeCommandIo, path: string, check: ThemeCheck): number {
  io.err(`${path} is not accepted:`);
  for (const error of check.errors) io.err(`  - ${error}`);
  if (check.contrast.length > 0) {
    io.err('Contrast:');
    for (const line of contrastTable(check.contrast)) io.err(line);
  }
  io.err('Run `sakuban theme guide` for the format.');
  return 1;
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

export function runThemeCommand(args: string[], io: ThemeCommandIo): number {
  const home = sakubanHome(io.env);
  const [command, ...rest] = args;
  const idOption = option(rest, '--id');
  const target = rest.find((arg, index) => !arg.startsWith('--') && rest[index - 1] !== '--id');

  try {
    if (command === undefined || command === 'help' || command === '--help') {
      io.out(
        [
          'sakuban theme guide                          how to write a theme',
          'sakuban theme show                           the theme chosen here and the themes available',
          'sakuban theme check <file.json>              whether a file would be accepted, with its contrast figures',
          'sakuban theme set <id | file.json> [--id x]  use a theme; a file is published first',
          'sakuban theme clear                          forget the choice made here',
          '',
        ].join('\n')
      );
      return 0;
    }

    if (command === 'guide') {
      io.out(themeGuide(home));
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
      io.out(lines.join('\n'));
      return 0;
    }

    if (command === 'check') {
      if (!target) throw new ThemeError('Name the file to check: sakuban theme check <file.json>');
      const path = resolve(io.cwd, target);
      const check = checkFile(path);
      if (!check.theme) return refuse(io, path, check);
      io.out([`${path} is accepted as "${check.theme.name}" (${check.theme.appearance}).`, 'Contrast:', ...contrastTable(check.contrast), ''].join('\n'));
      return 0;
    }

    if (command === 'set' || command === 'clear') {
      if (io.env.SAKUBAN_RUN_ID) {
        throw new ThemeError('This is a Sakuban run. Runs build what the specification says; they do not change how Sakuban looks.');
      }
    }

    if (command === 'clear') {
      const had = clearThemeSelection(home);
      io.out(had ? 'Cleared. Windows keep the theme they are showing.\n' : 'No theme was chosen here.\n');
      return 0;
    }

    if (command === 'set') {
      if (!target) throw new ThemeError('Name a theme or a theme file: sakuban theme set <id | file.json>');
      const lines: string[] = [];
      let id = target;
      if (target.toLowerCase().endsWith('.json')) {
        const path = resolve(io.cwd, target);
        const check = checkFile(path);
        if (!check.theme) return refuse(io, path, check);
        id = idOption ?? (target.split(/[\\/]/).pop() ?? '').slice(0, -'.json'.length).toLowerCase();
        if (!isPublishableThemeId(id)) {
          throw new ThemeError(`"${id}" cannot be a theme id. Rename the file or pass --id with lower-case letters, digits and hyphens, and not the name of a built-in theme.`);
        }
        const written = publishTheme(home, id, check.theme);
        lines.push(`Published "${check.theme.name}" as ${id} (${written}).`, contrastSummary(check.contrast));
        for (const warning of check.warnings) lines.push(`Note: ${warning}`);
      } else if (idOption) {
        throw new ThemeError('--id names the theme a file is published as. It has no meaning without a file.');
      }
      selectTheme(home, id);
      lines.push(`Chose ${id}. ${WHEN}`);
      if (id !== SYSTEM_THEME) lines.push(UNDO);
      io.out(`${lines.join('\n')}\n`);
      return 0;
    }

    throw new ThemeError(`There is no "sakuban theme ${command}". Try: guide, show, check, set, clear.`);
  } catch (error) {
    if (error instanceof ThemeError) {
      io.err(`sakuban: ${error.message}`);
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
    console.error(`sakuban: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
