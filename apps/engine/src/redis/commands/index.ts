import { bitCommands } from './bits.js';
import { geoCommands } from './geo.js';
import { hashCommands } from './hashes.js';
import { hyperLogLogCommands } from './hyperloglog.js';
import { keyCommands } from './keys.js';
import { listCommands } from './lists.js';
import { scriptCommands } from './scripts.js';
import { serverCommands } from './server.js';
import { setCommands } from './sets.js';
import { sortedSetCommands } from './sortedSets.js';
import { sortCommands } from './sort.js';
import type { DataCommand } from './spec.js';
import { streamCommands } from './streams.js';
import { stringCommands } from './strings.js';

/** Every command that touches data, by upper-case name. */
export const DATA_COMMANDS: ReadonlyMap<string, DataCommand> = new Map(
  [
    ...keyCommands,
    ...sortCommands,
    ...stringCommands,
    ...bitCommands,
    ...hyperLogLogCommands,
    ...listCommands,
    ...hashCommands,
    ...setCommands,
    ...sortedSetCommands,
    ...geoCommands,
    ...streamCommands,
    ...scriptCommands,
    ...serverCommands
  ].map((command) => [command.name, command])
);
