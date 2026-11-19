/**
 * A custom agent: any command from the author's settings, which Sakuban can neither resume nor
 * read back. Its output format is read by the parser its config names, but that parser says
 * nothing about what the command itself can do.
 */
import { HttpError } from '../context.ts';
import type { ParserKind } from '../agents.ts';
import type { AgentAdapter } from './types.ts';

const PROMPT_PLACEHOLDER = '<context>';

/**
 * Declares no capability of its own, whatever its parser: a custom agent that prints opencode's
 * output format must never be run a second time with opencode's arguments, so it is never read
 * back and its runs are never continued in a session.
 */
export function customAdapter(parser: ParserKind): AgentAdapter {
  return {
    parser,
    capabilities: { resumeSession: false, presetSessionId: false, reportsUsage: false, readBack: false, isolation: ['off'] },
    defaultIsolation: 'off',
    defaultModel: (spec) => spec.staticModels[0] ?? null,
    notFound: (program) => `\`${program}\` (from your Sakuban config) was not found.`,

    buildLaunch(spec, input) {
      const config = spec.config;
      const extra = Array.isArray(config.extraArgs) ? config.extraArgs.filter((a) => typeof a === 'string') : [];
      const template = config.command ?? [spec.program];
      const model = input.model ?? spec.staticModels[0] ?? null;
      if (model === null && template.some((part) => part.includes('{model}'))) {
        throw new HttpError(400, `${spec.label} needs a model`);
      }
      const fill = (part: string) => part.split('{model}').join(model ?? '').split('{promptFile}').join(input.promptFile);
      const argv = template.map(fill);
      const display = [...argv];
      if (spec.prompt === 'arg') {
        argv.push(input.prompt);
        display.push(PROMPT_PLACEHOLDER);
      }
      return { argv: [...argv, ...extra], display: [...display, ...extra], stdin: spec.prompt === 'stdin' };
    },
  };
}
