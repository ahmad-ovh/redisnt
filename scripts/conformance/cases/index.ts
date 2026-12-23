import type { Family } from '../lib/scenario.js';
import bitops from './bitops.js';
import blocking from './blocking.js';
import geo from './geo.js';
import hashes from './hashes.js';
import hyperloglog from './hyperloglog.js';
import keys from './keys.js';
import lists from './lists.js';
import pubsub from './pubsub.js';
import resp3 from './resp3.js';
import scan from './scan.js';
import scripting from './scripting.js';
import server from './server.js';
import sets from './sets.js';
import sort from './sort.js';
import sortedSets from './sorted-sets.js';
import streams from './streams.js';
import strings from './strings.js';
import transactions from './transactions.js';

export const families: Family[] = [
  strings,
  keys,
  bitops,
  hyperloglog,
  lists,
  hashes,
  sets,
  sortedSets,
  geo,
  streams,
  transactions,
  scripting,
  pubsub,
  sort,
  scan,
  blocking,
  server,
  resp3
];
