import { existsSync } from 'node:fs';
import { createContext } from '../../context.ts';
import { createRunEngine } from '../../runs/engine.ts';

const [root, home, scenario = 'ok'] = process.argv.slice(2);
const engine = await createRunEngine(createContext(root, { home }), { pollMs: 10, killGraceMs: 800 });
const [run] = await engine.start({ sectionRef: '01-intro#goals', scope: 'slice', targets: [{ agentId: 'fake', model: scenario }] });
const timer = setInterval(() => {
  if (engine.store.get(run.id)?.check?.startedAt && existsSync(engine.store.paths(run.id).scriptProc)) {
    clearInterval(timer);
    process.stdout.write(`ready ${run.id}\n`);
  }
}, 40);
setInterval(() => {}, 1000);
