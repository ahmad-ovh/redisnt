import {
  BookOpenText,
  Brain,
  Coins,
  LockKey,
  Play,
  Queue,
  Shapes,
  Timer,
  TreasureChest,
  UsersThree,
  type Icon
} from '@phosphor-icons/react';
import type { KeyRecordSummary } from '@redisnt/shared';
import type { CameraMode } from '@/components/Warehouse3DView';

/** What the previous steps produced, for captions that quote real results. */
export interface ShowcaseResults {
  replies: string[];
  totalMs: number;
  keys: KeyRecordSummary[];
}

export interface ShowcaseStep {
  say: string | ((results: ShowcaseResults) => string);
  /** Commands sent together. The step waits for all of them. */
  run?: string[];
  /** Drops the in-memory index and rebuilds it from the chests. */
  reconstruct?: boolean;
  camera?: CameraMode;
  /** Opens the container holding `key`; `follow` goes on to the book it points to. */
  open?: { key: string; follow?: boolean };
  /** How long the caption stays after the work is done. */
  holdMs?: number;
}

export interface Showcase {
  id: string;
  title: string;
  blurb: string;
  icon: Icon;
  duration: string;
  steps: ShowcaseStep[];
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const highestInteger = (replies: string[]) =>
  Math.max(...replies.map((reply) => Number(reply.replace(/\D/g, '')) || 0));

const DIARY = Array.from(
  { length: 64 },
  (_, day) => `Day ${day + 1}: mined all day, found nothing, still better than reading Redis docs. `
).join('');

const squad: Showcase = {
  id: 'squad',
  title: 'Six records at once',
  blurb: 'Three bots split up and hit six chests',
  icon: UsersThree,
  duration: '7 s',
  steps: [
    {
      say: 'Six records, one command. Watch the bots split up.',
      camera: 'point_x',
      // One key per bucket chest, ordered so each bot works its own side of the room.
      run: ['MSET witch "potions" ghast "fire" spider "webs" blaze "rods" creeper "boom" zombie "brains"']
    },
    {
      say: ({ totalMs }) => `All six stored in ${seconds(totalMs)}. The key's name decides which chest it goes in.`,
      holdMs: 3200
    }
  ]
};

const types: Showcase = {
  id: 'types',
  title: 'Every kind of data',
  blurb: 'Text, lists, profiles and tags, each a different item',
  icon: Shapes,
  duration: '13 s',
  steps: [
    // Start the list fresh so replaying never fills the chest.
    { say: 'Every kind of Redis data becomes its own Minecraft item.', camera: 'point_x', run: ['DEL quests'] },
    {
      say: 'Text is paper. Lists are emeralds. Profiles are name tags. Sets are amethyst. High scores are bottles.',
      run: [
        'SET motto "never dig straight down"',
        'RPUSH quests "find diamonds" "fight the dragon" "go home"',
        'HSET player:steve job "builder" tool "pickaxe"',
        'SADD biomes desert jungle taiga',
        'ZADD scores 120 steve 95 alex'
      ]
    },
    { say: 'Here is that list. One emerald per item, in order.', open: { key: 'quests' }, holdMs: 4200 }
  ]
};

const inside: Showcase = {
  id: 'inside',
  title: 'Look inside a chest',
  blurb: 'Save a secret, then find it as an item',
  icon: TreasureChest,
  duration: '14 s',
  steps: [
    { say: 'Saving a secret. A bot has to carry it over.', camera: 'point_x', run: ['SET secret "the diamonds are under the stairs"'] },
    { say: 'There it is. One piece of paper is one record.', open: { key: 'secret' }, holdMs: 4500 },
    { say: 'Reading it back means walking over and opening the chest again.', run: ['GET secret'] },
    { say: ({ replies }) => `The bot read: ${replies[0]}`, holdMs: 2800 }
  ]
};

const gold: Showcase = {
  id: 'gold',
  title: 'Count in gold',
  blurb: 'Every +1 drops another nugget on the stack',
  icon: Coins,
  duration: '7 s',
  steps: [
    { say: 'Every +1 adds a gold nugget to the stack.', camera: 'point_x', run: ['INCR gold'], holdMs: 200 },
    { say: ({ replies }) => `${highestInteger(replies)}… and another.`, run: ['INCR gold'], holdMs: 200 },
    { say: ({ replies }) => `${highestInteger(replies)}… and one more.`, run: ['INCR gold'], holdMs: 200 },
    {
      say: ({ replies }) => `The counter says ${highestInteger(replies)}. So does the stack.`,
      open: { key: 'gold' },
      holdMs: 4200
    }
  ]
};

const race: Showcase = {
  id: 'race',
  title: 'Three bots, one chest',
  blurb: 'They all want it at once. Nobody loses data',
  icon: LockKey,
  duration: '10 s',
  steps: [
    {
      say: 'Three bots want to change the same number at the same moment.',
      camera: 'point_x',
      run: ['INCR race', 'INCR race', 'INCR race']
    },
    {
      say: ({ replies }) =>
        `The chest was locked, so they took turns. Every +1 counted: ${replies
          .map((reply) => Number(reply.replace(/\D/g, '')))
          .sort((a, b) => a - b)
          .join(', ')}.`,
      holdMs: 3800
    }
  ]
};

const book: Showcase = {
  id: 'book',
  title: 'Too big for paper',
  blurb: 'A long text gets written into an actual book',
  icon: BookOpenText,
  duration: '12 s',
  steps: [
    { say: `${DIARY.length.toLocaleString('en')} characters won't fit on one piece of paper.`, camera: 'point_x', run: [`SET diary "${DIARY}"`] },
    { say: 'So this chest only holds a compass. It points to…', open: { key: 'diary' }, holdMs: 3600 },
    { say: '…a book in the overflow chest, with the full text on its pages.', open: { key: 'diary', follow: true }, holdMs: 4800 }
  ]
};

const fuse: Showcase = {
  id: 'fuse',
  title: 'Self-destructing data',
  blurb: 'A record that deletes itself after 6 seconds',
  icon: Timer,
  duration: '14 s',
  steps: [
    { say: 'This record gets a 6 second fuse.', camera: 'point_x', run: ['SET fuse "read me quickly" EX 6'], holdMs: 200 },
    { say: 'Stored. Now we wait…', holdMs: 5200 },
    { say: 'Sending a bot to look for it.', run: ['GET fuse'], holdMs: 200 },
    {
      say: ({ replies }) => (/nil/i.test(replies[0]) ? 'Gone, exactly on time.' : `Still there: ${replies[0]}`),
      holdMs: 2800
    }
  ]
};

const memory: Showcase = {
  id: 'memory',
  title: 'Wipe its memory',
  blurb: 'Delete everything it knows. Watch it recover',
  icon: Brain,
  duration: '17 s',
  steps: [
    {
      say: 'First, some data in different corners of the room.',
      camera: 'point_x',
      run: ['SET hero "steve"', 'HSET player:alex job "miner" pet "wolf"', 'SADD loot sword shield map']
    },
    {
      say: 'Now its memory is wiped. The only copy left is in the chests, so the bots open every one.',
      camera: 'top_down',
      reconstruct: true,
      holdMs: 400
    },
    {
      say: ({ keys, totalMs }) =>
        `${keys.length} records back in ${seconds(totalMs)}. The chests really are the database.`,
      camera: 'point_x',
      holdMs: 4200
    }
  ]
};

const queue: Showcase = {
  id: 'queue',
  title: 'Run a real job queue',
  blurb: 'Orders wait in line, three workers share them out',
  icon: Queue,
  duration: '24 s',
  steps: [
    { say: 'Online shops put orders in a queue. So does this chest.', camera: 'point_x', run: ['DEL orders working finished'], holdMs: 600 },
    { say: 'Three orders come in.', run: ['RPUSH orders bread sword cake'] },
    { say: 'One emerald per order, first come, first served.', open: { key: 'orders' }, holdMs: 3400 },
    {
      say: 'Three workers grab an order at the same moment.',
      run: Array.from({ length: 3 }, () => 'LMOVE orders working LEFT RIGHT')
    },
    {
      say: ({ replies }) => `They got ${replies.map((reply) => reply.replace(/"/g, '')).join(', ')}. No order was taken twice.`,
      holdMs: 3600
    },
    {
      say: 'Finishing an order changes two chests. A script does both, or neither.',
      run: [
        `EVAL "redis.call('LREM', KEYS[1], 1, ARGV[1]) return redis.call('ZADD', KEYS[2], 1, ARGV[1])" 2 working finished bread`
      ]
    },
    { say: 'The bread is done. Real job queue software runs on these chests too.', open: { key: 'finished' }, holdMs: 4400 }
  ]
};

/** The highlights back to back, for visitors who only press one button. */
export const GRAND_TOUR: Showcase = {
  id: 'tour',
  title: 'Take the full tour',
  blurb: 'The best of it in under a minute. Sit back and watch',
  icon: Play,
  duration: '45 s',
  steps: [...squad.steps, ...types.steps, ...race.steps, ...memory.steps.slice(1)]
};

export const SHOWCASES: Showcase[] = [memory, queue, squad, types, inside, race, gold, book, fuse];
