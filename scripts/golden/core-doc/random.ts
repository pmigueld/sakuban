export class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.#state ^ (this.#state >>> 15), 1 | this.#state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (mixed ^ (mixed >>> 14)) >>> 0;
  }

  below(limit: number): number {
    return this.next() % limit;
  }

  pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)];
  }
}

export interface Alphabet {
  openers: readonly string[];
  pieces: readonly string[];
  most: number;
}

export function randomText(random: Random, { openers, pieces, most }: Alphabet): string {
  let text = random.pick(openers);
  const count = random.below(most + 1);
  for (let i = 0; i < count; i++) text += random.pick(pieces);
  return text;
}

export function randomDocument(random: Random, { openers, pieces, most }: Alphabet): string {
  let text = random.pick(openers);
  const count = random.below(most + 1);
  const ending = random.below(4);
  for (let i = 0; i < count; i++) {
    text += random.pick(pieces);
    if (ending === 0) text += '\n';
    else if (ending === 1) text += '\r\n';
    else if (ending === 2) text += random.below(2) === 0 ? '\n' : '\r\n';
    else if (i < count - 1) text += '\n';
  }
  return text;
}
