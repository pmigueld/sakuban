/**
 * Published themes on disk: `themes/<id>.json` in the author's Sakuban folder, and the choice made
 * from outside the page in `appearance.json` beside it.
 *
 * The folder belongs to the author, not to a workspace: a cloned repository must not be able to
 * restyle the application. Anything running as the author can write it, so every file is read as
 * untrusted input: small regular files only, never through a link, and nothing from a file reaches
 * the page except what `checkThemeFile` returns. The server only ever reads here. Publishing and
 * choosing are done by the `sakuban theme` command, never through the API, so a page cannot change
 * its own theme files.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MAX_PUBLISHED_THEMES,
  SYSTEM_THEME,
  checkThemeFile,
  plainText,
  isBuiltInThemeId,
  isPublishableThemeId,
  parseThemeSelection,
  serializeThemeFile,
  type PublishedTheme,
  type ThemeFile,
  type ThemeSelection,
  type ThemesSnapshot,
} from '../src/core/theme.ts';

/** A theme is seventeen colours and a name: well under a kilobyte. */
export const MAX_THEME_FILE_BYTES = 16 * 1024;
const MAX_SELECTION_BYTES = 1024;
const SUFFIX = '.json';
/** Entries of the folder that are listed at all. The folder is the author's, but the page asks for it often. */
const MAX_FOLDER_ENTRIES = 1024;

/** The author's Sakuban folder, found the way `createContext` finds it: `SAKUBAN_HOME`, or `.sakuban` in their home folder. */
export function sakubanHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SAKUBAN_HOME ?? join(homedir(), '.sakuban'));
}

export const themesDir = (home: string): string => join(home, 'themes');
export const selectionPath = (home: string): string => join(home, 'appearance.json');
export const themePath = (home: string, id: string): string => join(themesDir(home), `${id}${SUFFIX}`);

/**
 * The text of a small regular file, or null. A link is refused rather than followed, a pipe or a
 * device is not waited on, and a file over the limit is not read at all.
 */
export function readSmallFile(path: string, maxBytes: number): string | null {
  let fd: number;
  try {
    // Where the system cannot refuse a link while opening (Windows), look first.
    if (constants.O_NOFOLLOW === undefined && lstatSync(path).isSymbolicLink()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) return null;
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    // Strict decoding: bytes that are not text make the file unusable instead of becoming U+FFFD.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface RefusedThemeFile {
  file: string;
  errors: string[];
}

export interface ThemeFolder {
  themes: PublishedTheme[];
  /** Files in the folder that are not served, and why. For the command line, never for the page. */
  refused: RefusedThemeFile[];
}

/**
 * The `.json` names in the folder, in name order. Listing stops after a fixed number of entries, so
 * a folder someone filled with a million files costs no more than a full one.
 */
function listThemeFiles(dir: string): { names: string[]; cut: boolean } | null {
  let handle;
  try {
    handle = opendirSync(dir);
  } catch {
    return null;
  }
  const names: string[] = [];
  let cut = false;
  try {
    let seen = 0;
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (++seen > MAX_FOLDER_ENTRIES) {
        cut = true;
        break;
      }
      if (entry.name.endsWith(SUFFIX)) names.push(entry.name);
    }
  } catch {
    cut = true;
  } finally {
    handle.closeSync();
  }
  return { names: names.sort(), cut };
}

const NOT_A_FOLDER = 'It is a link, or not a folder. The themes folder has to be a real folder inside the Sakuban folder: a link is not followed.';

/**
 * Which folder `themes` is, or why it cannot be used. It has to be a real folder: a link there
 * would send every read and every write to wherever it points, under names of the linker's choosing.
 * The answer names the folder by what it is on disk, so a later look can tell whether it is still
 * the same one. Node cannot open a file relative to a folder it already holds, so a folder swapped
 * for a link between two looks is caught by looking again, not prevented.
 */
function themesFolder(home: string): { state: 'missing' | 'not-a-folder' } | { state: 'folder'; identity: string } {
  try {
    const info = lstatSync(themesDir(home));
    return info.isDirectory() ? { state: 'folder', identity: `${info.dev}:${info.ino}` } : { state: 'not-a-folder' };
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'not-a-folder' };
  }
}

/** True while `themes` is still the folder `identity` names. */
function sameFolder(home: string, identity: string): boolean {
  const now = themesFolder(home);
  return now.state === 'folder' && now.identity === identity;
}

/** A filename as it can be shown: it is whatever someone put in the folder. */
const shown = (name: string): string => plainText(name).slice(0, 80);

/** Every usable theme in the folder, in name order. A missing folder is an empty one. */
export function readPublishedThemes(home: string): ThemeFolder {
  const dir = themesDir(home);
  const folder = themesFolder(home);
  if (folder.state !== 'folder') {
    return { themes: [], refused: folder.state === 'missing' ? [] : [{ file: 'themes', errors: [NOT_A_FOLDER] }] };
  }
  const listing = listThemeFiles(dir);
  if (listing === null) return { themes: [], refused: [] };
  const { names } = listing;

  const themes: PublishedTheme[] = [];
  const refused: RefusedThemeFile[] = [];
  // The limit is on files looked at, not on themes accepted, so a folder of junk costs a bounded amount.
  for (const name of names.slice(0, MAX_PUBLISHED_THEMES)) {
    const id = name.slice(0, -SUFFIX.length);
    if (!isPublishableThemeId(id)) {
      refused.push({ file: shown(name), errors: ['The filename is not a usable theme id: lower-case letters, digits and hyphens, and not the name of a built-in theme.'] });
      continue;
    }
    const text = readSmallFile(join(dir, name), MAX_THEME_FILE_BYTES);
    if (text === null) {
      refused.push({ file: shown(name), errors: [`Not a readable text file of at most ${MAX_THEME_FILE_BYTES} bytes. Links are not followed.`] });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      refused.push({ file: shown(name), errors: ['Not valid JSON.'] });
      continue;
    }
    const check = checkThemeFile(parsed);
    if (check.theme) themes.push({ id, ...check.theme });
    else refused.push({ file: shown(name), errors: check.errors });
  }
  if (names.length > MAX_PUBLISHED_THEMES) {
    refused.push({ file: `${names.length - MAX_PUBLISHED_THEMES} more`, errors: [`Only the first ${MAX_PUBLISHED_THEMES} files in the folder are read.`] });
  }
  if (listing.cut) {
    refused.push({ file: 'themes', errors: [`The folder holds more than ${MAX_FOLDER_ENTRIES} entries. Only the first ${MAX_FOLDER_ENTRIES} the system listed were looked at.`] });
  }
  // Every file was opened by its path through the folder. If the folder was swapped while that went on, none of it counts.
  if (!sameFolder(home, folder.identity)) return { themes: [], refused: [{ file: 'themes', errors: ['The folder was replaced while it was being read.'] }] };
  return { themes, refused };
}

/** The choice made with `sakuban theme set`, or null when there is none or the file is not usable. */
export function readThemeSelection(home: string): ThemeSelection | null {
  const text = readSmallFile(selectionPath(home), MAX_SELECTION_BYTES);
  if (text === null) return null;
  try {
    return parseThemeSelection(JSON.parse(text));
  } catch {
    return null;
  }
}

/** What the page is told: the usable themes and the choice. Reasons for refusal stay on this side. */
export function readThemesSnapshot(home: string): ThemesSnapshot {
  return { themes: readPublishedThemes(home).themes, selection: readThemeSelection(home) };
}

/** Something the command was asked to do and will not. The message is for the person or agent asking. */
export class ThemeError extends Error {}

/**
 * Writes beside the destination and renames into place, so a reader never sees half a file.
 * `beforeRename` may throw to call the write off once the staging file exists.
 */
function writeAtomically(path: string, text: string, beforeRename: () => void = () => {}): void {
  const staging = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    // Exclusive: a name someone left a link at is never written through.
    writeFileSync(staging, text, { flag: 'wx', mode: 0o644 });
    beforeRename();
    renameSync(staging, path);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

/** Puts a checked theme in the folder under `id`, replacing the one already there. */
export function publishTheme(home: string, id: string, theme: ThemeFile): string {
  if (!isPublishableThemeId(id)) {
    throw new ThemeError(`"${id}" cannot be a theme id. Use lower-case letters, digits and hyphens (at most 48), and not the name of a built-in theme.`);
  }
  // The file is written from the checked theme, never from the text that was handed in.
  const text = serializeThemeFile(theme);
  if (Buffer.byteLength(text) > MAX_THEME_FILE_BYTES) throw new ThemeError('The theme is too large to publish.');

  const dir = themesDir(home);
  mkdirSync(home, { recursive: true });
  try {
    // Not recursive, and not through a link: a link already at this name makes this fail, and is then refused below.
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new ThemeError(`${dir} could not be created.`);
  }
  const folder = themesFolder(home);
  if (folder.state !== 'folder') throw new ThemeError(`${dir} cannot be published to. ${NOT_A_FOLDER}`);

  const listing = listThemeFiles(dir);
  if (listing === null) throw new ThemeError(`${dir} cannot be read.`);
  if (!listing.names.includes(`${id}${SUFFIX}`) && (listing.cut || listing.names.length >= MAX_PUBLISHED_THEMES)) {
    throw new ThemeError(`${dir} already holds ${listing.cut ? 'too many files' : `${listing.names.length} theme files`} and only ${MAX_PUBLISHED_THEMES} are read. Remove one first.`);
  }
  const path = themePath(home, id);
  // Looked at again on both sides of the write: a folder swapped for a link in between is not written into knowingly.
  writeAtomically(path, text, () => {
    if (!sameFolder(home, folder.identity)) throw new ThemeError(`${dir} was replaced while the theme was being written. Nothing was published.`);
  });
  if (!sameFolder(home, folder.identity)) throw new ThemeError(`${dir} was replaced while the theme was being written. The theme was not chosen.`);
  return path;
}

/** Makes `id` the theme Sakuban's windows take up. Each one takes it up once, then the reader's own choice stands. */
export function selectTheme(home: string, id: string): ThemeSelection {
  if (id !== SYSTEM_THEME && !isBuiltInThemeId(id)) {
    const published = readPublishedThemes(home).themes.map((theme) => theme.id);
    if (!published.includes(id)) {
      const known = [SYSTEM_THEME, 'paper', 'ocean', 'dark', 'solarized-dark', 'solarized-light', ...published];
      throw new ThemeError(`There is no theme "${id}". Available: ${known.join(', ')}.`);
    }
  }
  // A new mark every time, so setting the same theme again is taken up again.
  const selection: ThemeSelection = { theme: id, generation: `${Date.now().toString(36)}-${randomBytes(8).toString('hex')}` };
  mkdirSync(home, { recursive: true });
  writeAtomically(selectionPath(home), `${JSON.stringify(selection, null, 2)}\n`);
  return selection;
}

/** Forgets the choice. Windows keep what they are showing. True when there was one to forget. */
export function clearThemeSelection(home: string): boolean {
  const had = readThemeSelection(home) !== null;
  rmSync(selectionPath(home), { force: true });
  return had;
}
